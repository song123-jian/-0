import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { resolveAppServerExecutable, checkAppServerExecutable } = require('./app-server-test-entry.cjs');
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = resolveAppServerExecutable({ projectRoot });
checkAppServerExecutable(executable);
const getEngine = () => require('../electron/app-server-engine.cjs').runAppServerTask;
const history = [
  { role: 'system', content: 'Scodex test policy' },
  { role: 'user', content: 'previous-user' },
  { role: 'assistant', content: 'previous-answer' },
  { role: 'user', content: 'current-user' },
];
const readTool = { type: 'function', function: { name: 'read_file', description: 'Read the fixture',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } };
const call = name => ({ id: 'call_sample', index: 0, type: 'function', function: { name, arguments: '{"path":"sample.txt"}' } });
const emitChoice = (res, delta, reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\n`);
function startStream(res) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); }
function finishText(res, text) { startStream(res); emitChoice(res, { content: text }); emitChoice(res, {}, 'stop'); res.end('data: [DONE]\n\n'); }

async function fixture(t, reply) {
  const requests = [];
  const service = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      requests.push({ url: req.url, authorization: req.headers.authorization, body });
      await reply(res, body, requests.length);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(async () => { const closed = once(service, 'close'); service.close(); service.closeAllConnections(); await closed; });
  return {
    requests,
    options(lane, rest = {}) {
      return { executable, tempRoot: os.tmpdir(), messages: history, ...rest,
        connection: { endpoint: `http://127.0.0.1:${service.address().port}/lane-${lane}/chat/completions`,
          apiKey: `fixture-credential-${lane}`, model: `fixture-model-${lane}`, ...rest.connection } };
    },
  };
}

test('real App Server runs six distinct routes and streams only the authored history to each endpoint', { timeout: 70_000 }, async t => {
  const engine = getEngine();
  const gateway = await fixture(t, (res, body) => finishText(res, `answer for ${body.model}`));
  for (let lane = 1; lane <= 6; lane++) {
    const events = [];
    const result = await engine(gateway.options(lane, { emit: event => events.push(event),
      connection: { reasoning_effort: 'max', maxOutputTokens: 384 } }));
    assert.equal(result.text, `answer for fixture-model-${lane}`);
    assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), result.text);
  }
  assert.equal(gateway.requests.length, 6);
  for (const [index, { url, authorization, body }] of gateway.requests.entries()) {
    const lane = index + 1;
    assert.equal(url, `/lane-${lane}/chat/completions`);
    assert.equal(authorization, `Bearer fixture-credential-${lane}`);
    assert.equal(body.model, `fixture-model-${lane}`);
    assert.deepEqual(body.messages, history);
    assert.equal(body.reasoning_effort, 'max');
    assert.equal(body.max_tokens, 384);
    assert.equal(body.tools, undefined);
    assert.equal(Object.hasOwn(body, 'temperature'), false, 'Unspecified routes use provider-default sampling');
  }
});

test('real App Server surfaces an upstream HTTP 520 as resumable without replaying automatically', { timeout: 20_000 }, async t => {
  const engine = getEngine();
  const events = [];
  const gateway = await fixture(t, res => {
    res.writeHead(520, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'fixture gateway failure' } }));
  });
  await assert.rejects(engine(gateway.options(1, { maxRounds: 1, emit: event => events.push(event),
    connection: { apiProtocol: 'chat' } })), error => {
    assert.equal(error.resumable, true);
    assert.match(error.message, /HTTP 520/);
    assert.match(error.message, /继续/);
    return true;
  });
  assert.equal(gateway.requests.length, 1);
  assert.equal(gateway.requests[0].body.reasoning_effort, undefined);
  const metrics = events.find(event => event.type === 'request-metrics' && event.status === 'failed');
  assert.equal(metrics.httpStatus, 520);
  assert.equal(metrics.failureStage, 'unknown-delivery');
});

test('real App Server calls the registered business tool once and passes its result to the same model', { timeout: 25_000 }, async t => {
  const engine = getEngine();
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) { startStream(res); emitChoice(res, { tool_calls: [call('read_file')] }, 'tool_calls'); res.end('data: [DONE]\n\n'); }
    else finishText(res, 'tool-follow-up');
  });
  const toolCalls = [], operations = [];
  const result = await engine(gateway.options(2, { tools: [readTool], emit: event => { if (event.type === 'operation') operations.push(event.operation); },
    executeTool: async (name, args) => { toolCalls.push({ name, args }); return { text: 'file-marker', activity: { title: 'Fixture read', output: 'file-marker' } }; } }));
  assert.deepEqual(toolCalls, [{ name: 'read_file', args: { path: 'sample.txt' } }]);
  assert.equal(result.text, 'tool-follow-up');
  assert.deepEqual(operations.map(op => op.status), ['running', 'succeeded']);
  assert.equal(operations[0].id, operations[1].id);
  assert.equal(operations[1].output, 'file-marker');
  assert.deepEqual(gateway.requests.map(r => r.body.tools.map(tool => tool.function.name)), [['read_file'], ['read_file']]);
  assert.equal(gateway.requests[1].body.messages.at(-1).tool_call_id, 'call_sample');
  assert.match(gateway.requests[1].body.messages.at(-1).content, /file-marker/);
});

test('App Server validates tool arguments before dispatch and lets the model correct the call', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) return finishCall(res, 'invalid_call', 'read_file', { path: 'sample.txt', extra: true });
    if (index === 2) return finishCall(res, 'valid_call', 'read_file', { path: 'sample.txt' });
    return finishText(res, '读取完成');
  });
  const calls = [], operations = [];
  const result = await getEngine()(gateway.options(2, { tools: [readTool], emit: event => {
    if (event.type === 'operation') operations.push(event.operation);
  }, executeTool: async (name, args) => { calls.push({ name, args }); return { ok: true, text: 'file-marker' }; } }));
  assert.equal(result.text, '读取完成');
  assert.deepEqual(calls, [{ name: 'read_file', args: { path: 'sample.txt' } }]);
  assert.deepEqual(operations.map(operation => operation.status), ['failed', 'running', 'succeeded']);
  assert.match(operations[0].output, /extra.*不是已定义的参数/u);
  assert.match(gateway.requests[1].body.messages.at(-1).content, /extra.*不是已定义的参数/u);
  assert.equal(gateway.requests.length, 3);
});

test('App Server stops a repeated failed tool route, persists its reason, and permits changed arguments', { timeout: 25_000 }, async t => {
  const writeTool = { type: 'function', function: { name: 'write_file', description: 'Write the fixture',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'], additionalProperties: false } } };
  const failedArgs = { path: 'failure.txt', content: 'attempt' };
  const alternativeArgs = { path: 'alternative.txt', content: 'different route' };
  const gateway = await fixture(t, (res, _body, index) => {
    if (index <= 3) return finishCall(res, 'failed-' + index, 'write_file', failedArgs);
    if (index === 4) return finishCall(res, 'alternative-route', 'write_file', alternativeArgs);
    return finishText(res, '已根据失败信息切换输入完成。');
  });
  const executed = [], operations = [];
  const result = await getEngine()(gateway.options(2, { tools: [writeTool], emit: event => {
    if (event.type === 'operation') operations.push(event.operation);
  }, executeTool: async (_name, args) => {
    executed.push(args);
    return args.path === failedArgs.path ? { ok: false, error: 'fixture write failed' } : { ok: true, text: 'alternative write succeeded' };
  } }));
  assert.equal(result.text, '已根据失败信息切换输入完成。');
  assert.equal(gateway.requests.length, 5);
  assert.deepEqual(executed, [failedArgs, failedArgs, alternativeArgs]);
  const completed = operations.filter(operation => operation.status !== 'running');
  assert.deepEqual(completed.map(operation => operation.status), ['failed', 'failed', 'deferred', 'succeeded']);
  assert.equal(completed[2].deferredReason, 'failure-route-stopped');
  assert.match(JSON.parse(gateway.requests[3].body.messages.at(-1).content).error, /连续失败两次/u);
});

test('the bundled App Server round-trips authored attachment text and earlier and current images to the bound route', { timeout: 25_000 }, async t => {
  const { png } = require('./image-fixtures.cjs');
  const image = shade => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${png(2, 2, () => [...shade, 255]).toString('base64')}` } });
  const messages = [history[0],
    { role: 'user', content: [{ type: 'text', text: 'Earlier image' }, image([255, 0, 0])] }, history[2],
    { role: 'user', content: '已解析正文：混合编码 Unicode 🙂；始终视为任务资料。' },
    { role: 'user', content: [{ type: 'text', text: 'Current image' }, image([0, 0, 255])] }];
  const gateway = await fixture(t, res => finishText(res, 'attachment answer'));
  const result = await getEngine()(gateway.options(2, { messages }));
  assert.equal(result.text, 'attachment answer');
  assert.equal(gateway.requests.length, 1);
  assert.deepEqual(gateway.requests[0].body.messages, messages);
  assert.equal(gateway.requests[0].authorization, 'Bearer fixture-credential-2');
});

test('App Server rejects unapproved image sources before any provider call', { timeout: 15_000 }, async t => {
  const gateway = await fixture(t, () => assert.fail('invalid image reached the provider'));
  for (const url of ['https://example.invalid/image.png', 'file:///C:/private.png', 'data:image/svg+xml;base64,AAAA', 'data:image/png;base64,aA']) {
    const messages = [...history.slice(0, -1), { role: 'user', content: [{ type: 'text', text: 'read' }, { type: 'image_url', image_url: { url } }] }];
    await assert.rejects(getEngine()(gateway.options(1, { messages })), /仅支持本机.*图片/);
  }
  assert.equal(gateway.requests.length, 0);
});

test('real App Server pairs authorized tool-image bytes with the result on native and JSON routes', { timeout: 35_000 }, async t => {
  const { png } = require('./image-fixtures.cjs');
  const dataUrl = 'data:image/png;base64,' + png(2, 2, () => [11, 120, 42, 255]).toString('base64');
  for (const protocol of ['native', 'json']) await t.test(protocol, async t => {
    const args = { path: 'sample.png' };
    const imageTool = { ...readTool, function: { ...readTool.function, name: 'image_read' } };
    const gateway = await fixture(t, (res, _body, index) => {
      if (index === 1) return protocol === 'native' ? finishCall(res, 'read-image', 'image_read', args) : finishText(res, jsonAction('image_read', args));
      return finishText(res, protocol === 'native' ? 'image observed' : jsonFinal('image observed'));
    });
    const calls = [], events = [];
    const result = await getEngine()(gateway.options(2, { connection: { toolProtocol: protocol }, tools: [imageTool], emit: e => events.push(e),
      executeTool: async (name, args) => {
        calls.push({ name, args });
        return { ok: true, marker: 'real image tool evidence', modelImages: [{ dataUrl }], activity: { screenshot: { dataUrl } } };
      } }));
    assert.equal(result.text, 'image observed');
    assert.deepEqual(calls, [{ name: 'image_read', args }]);
    assert.equal(gateway.requests.length, 2);
    const wire = gateway.requests[1].body.messages;
    assert.deepEqual(wire.at(-1).content.filter(p => p.type === 'image_url'), [{ type: 'image_url', image_url: { url: dataUrl } }]);
    if (protocol === 'native') assert.equal(wire.at(-2).tool_call_id, wire.at(-3).tool_calls[0].id);
    assert.match(wire.at(-2).content, /"ok":true.*real image tool evidence/);
    assert.equal(wire.at(-2).content.includes('base64'), false);
    assert.equal(events.find(e => e.operation?.status === 'succeeded').operation.screenshot.dataUrl, dataUrl);
  });
});

test('App Server does not forward unsupported tool images or report a completed local effect as failed', { timeout: 25_000 }, async t => {
  const dataUrl = 'https://private.invalid/screenshot.png';
  const tool = { ...readTool, function: { ...readTool.function, name: 'image_edit' } };
  const gateway = await fixture(t, (res, _body, index) => index === 1
    ? finishCall(res, 'edit-image', 'image_edit', { path: 'sample.png' }) : finishText(res, 'only the local effect is confirmed'));
  const result = await getEngine()(gateway.options(2, { tools: [tool], executeTool: async () => ({ ok: true, modelImages: [{ dataUrl }], path: 'sample.png' }) }));
  assert.match(result.text, /only the local effect/);
  assert.equal(gateway.requests.length, 2);
  const wire = gateway.requests[1].body.messages;
  assert.equal(JSON.stringify(wire).includes(dataUrl), false);
  const output = JSON.parse(wire.at(-1).content);
  assert.equal(output.ok, true);
  assert.match(output.imageEvidenceUnavailable, /未发送/);
});

test('a non-advertised tool from the provider aborts the preview turn without executing or retrying it', { timeout: 25_000 }, async t => {
  const engine = getEngine();
  const gateway = await fixture(t, res => {
    startStream(res); emitChoice(res, { tool_calls: [call('shell_command')] }, 'tool_calls'); res.end('data: [DONE]\n\n');
  });
  await assert.rejects(engine(gateway.options(3, { tools: [readTool], executeTool: () => assert.fail('unexpected dispatch') })), /tool|工具/i);
  assert.equal(gateway.requests.length, 1);
});

test('a native 401 stays on the same credentials and cancellation closes the independent model stream', { timeout: 25_000 }, async t => {
  const engine = getEngine();
  let disconnected = false;
  const gateway = await fixture(t, (res, body) => {
    if (body.model === 'fixture-model-4') { res.writeHead(401); res.end('should-not-be-visible fixture-credential-4'); return; }
    startStream(res); res.on('close', () => { disconnected = true; }); emitChoice(res, { content: 'partial' });
  });
  await assert.rejects(engine(gateway.options(4)), error => /401/.test(error.message) && !/should-not-be-visible|credential/.test(error.message));
  const controller = new AbortController();
  await assert.rejects(engine(gateway.options(5, { signal: controller.signal,
    emit: event => { if (event.type === 'delta') controller.abort(new Error('test stop')); } })), /test stop/);
  for (let i = 0; i < 50 && !disconnected; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(disconnected, true);
  assert.equal(gateway.requests.length, 7);
  assert.ok(gateway.requests.slice(0, 6).every(request => request.authorization === 'Bearer fixture-credential-4'));
  assert.equal(gateway.requests[6].authorization, 'Bearer fixture-credential-5');
});

test('a completed real App Server turn releases its isolated home', { timeout: 15_000 }, async t => {
  const engine = getEngine();
  const gateway = await fixture(t, res => finishText(res, 'completed'));
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'scodex-engine-cleanup-test-'));
  t.after(async () => {
    if (await fs.realpath(root) === root && path.dirname(root) === temp) {
      await fs.rm(root, { recursive: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
    }
  });
  assert.equal((await engine(gateway.options(1, { tempRoot: root }))).text, 'completed');
  assert.deepEqual(await fs.readdir(root), []);
});

async function implementationFixture(t) {
  const home = await fs.realpath(os.tmpdir());
  const workspaceRoot = await fs.mkdtemp(path.join(home, 'scodex-app-engine-evidence-test-'));
  t.after(async () => {
    if (await fs.realpath(workspaceRoot) === workspaceRoot && path.dirname(workspaceRoot) === home) {
      await fs.rm(workspaceRoot, { recursive: true, maxRetries: 3, retryDelay: 200 });
    }
  });
  await fs.writeFile(path.join(workspaceRoot, 'result.test.cjs'), 'const fs=require("node:fs");require("node:assert/strict").equal(require("./result.cjs"),5);fs.appendFileSync("runs.txt","5\\n");', { flag: 'wx' });
  const { createAgentTools } = require('../electron/agent-tools.cjs');
  const toolbox = createAgentTools({ workspaceRoot });
  return { workspaceRoot, requireToolAction: true, verifyChangedFiles: true, tools: toolbox.definitions, executeTool: toolbox.execute };
}

const writeResult = { path: 'result.cjs', content: 'module.exports = 2 + 3;\n', expected_hash: 'new' };
const verifyResult = { command: 'node result.test.cjs', cwd: '.', timeout_ms: 15_000 };
function finishCall(res, id, name, args) {
  startStream(res);
  emitChoice(res, { tool_calls: [{ ...call(name), id, function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
  res.end('data: [DONE]\n\n');
}

test('an App Server implementation replaces unsupported final drafts, verifies the real write and suppresses repeated effects', { timeout: 45_000 }, async t => {
  const options = await implementationFixture(t);
  const gateway = await fixture(t, (res, _body, index) => {
    switch (index) {
      case 1: return finishText(res, 'PLAN_ONLY_DRAFT');
      case 2: return finishCall(res, 'write_result', 'write_file', writeResult);
      case 3: return finishText(res, 'UNVERIFIED_DRAFT');
      case 4: return finishCall(res, 'duplicate_write', 'write_file', { ...writeResult, path: './result.cjs' });
      case 5: return finishCall(res, 'verify_result', 'run_command', verifyResult);
      case 6: return finishCall(res, 'duplicate_command', 'run_command', { ...verifyResult, timeout_ms: 12000 });
      default: return finishText(res, 'VERIFIED_RESULT');
    }
  });
  const events = [];
  const result = await getEngine()(gateway.options(2, { ...options, emit: event => events.push(event) }));
  assert.equal(result.text, 'VERIFIED_RESULT');
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'result.cjs'), 'utf8'), writeResult.content);
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.equal(gateway.requests.length, 7);
  assert.match(gateway.requests[1].body.messages.at(-1).content, /实际实施/);
  assert.match(gateway.requests[3].body.messages.at(-1).content, /写入后的定向验证/);
  for (const index of [4, 6]) assert.equal(JSON.parse(gateway.requests[index].body.messages.at(-1).content).loop_replay_blocked, true);
  assert.equal(events.filter(event => event.type === 'replace-content').length, 2);
  const operations = events.filter(event => event.type === 'operation').map(event => event.operation);
  assert.deepEqual(operations.filter(op => op.status === 'succeeded').map(op => op.name), ['write_file', 'run_command']);
  assert.ok(operations.filter(op => op.status === 'succeeded').every(op => /^[a-f0-9]{64}$/.test(op.completedEffectKey)));
  assert.equal(operations.filter(op => op.status === 'deferred' && op.deferredReason === 'duplicate').length, 2);
});

test('App Server does not count a successful read-only command as implementation', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t);
  const operations = [];
  const gateway = await fixture(t, (res, _body, index) => index === 1
    ? finishCall(res, 'read_only_command', 'run_command', { command: 'echo READ_ONLY_PROBE', cwd: '.', timeout_ms: 15_000 })
    : finishText(res, 'UNSUPPORTED_IMPLEMENTATION'));
  await assert.rejects(getEngine()(gateway.options(1, { ...options,
    emit: event => { if (event.type === 'operation') operations.push(event.operation); },
  })), /实施请求没有成功执行实施操作/u);
  const completed = operations.filter(operation => operation.status === 'succeeded');
  assert.deepEqual(completed.map(operation => operation.name), ['run_command']);
  assert.match(completed[0].output, /READ_ONLY_PROBE/u);
  assert.ok(gateway.requests.some(request => /实际实施/u.test(request.body.messages.at(-1)?.content || '')));
  await assert.rejects(fs.access(path.join(options.workspaceRoot, 'result.cjs')), { code: 'ENOENT' });
});

test('an App Server implementation cannot report verified success when the model omits verification', { timeout: 30_000 }, async t => {
  const options = await implementationFixture(t);
  const gateway = await fixture(t, (res, _body, index) => index === 1
    ? finishCall(res, 'write_result', 'write_file', writeResult) : finishText(res, 'FAKE_VERIFICATION_PASSED'));
  const result = await getEngine()(gateway.options(3, options));
  assert.match(result.text, /未测试[\s\S]*result\.cjs/);
  assert.doesNotMatch(result.text, /FAKE_VERIFICATION_PASSED/);
  assert.equal(gateway.requests.length, 3);
  await assert.rejects(fs.access(path.join(options.workspaceRoot, 'runs.txt')), { code: 'ENOENT' });
});

test('an explicit host denial ends the App Server implementation without another model request', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t);
  const gateway = await fixture(t, (res, _body, index) => index === 1
    ? finishCall(res, 'denied_command', 'run_command', verifyResult) : finishCall(res, 'bypass_attempt', 'write_file', writeResult));
  const operations = [];
  await assert.rejects(getEngine()(gateway.options(4, { ...options,
    emit: event => { if (event.type === 'operation') operations.push(event.operation); },
    executeTool: (name, args, context) => {
      if (name === 'run_command') throw Object.assign(new Error('用户拒绝了本次操作。'), { code: 'SCODEX_TOOL_APPROVAL_DENIED' });
      return options.executeTool(name, args, context);
    },
  })), /用户拒绝/);
  assert.equal(gateway.requests.length, 1);
  assert.equal(operations.at(-1).status, 'failed');
  await assert.rejects(fs.access(path.join(options.workspaceRoot, 'result.cjs')), { code: 'ENOENT' });
});

const jsonAction = (name, args) => JSON.stringify({ type: 'tool', name, arguments: args });
const jsonFinal = content => JSON.stringify({ type: 'final', content });

test('an explicit App Server goal works beyond a legacy budget, validates real effects and finishes without another provider request', { timeout: 45_000 }, async t => {
  const options = await implementationFixture(t);
  const rounds = [];
  const finish = { status: 'completed', summary: '目标已完成', evidence: '实际结果等于 5，已运行验证。' };
  const gateway = await fixture(t, (res, _body, index) => {
    if (index <= 24) return finishText(res, `目标仍在核对：${index}`);
    if (index === 25) return finishCall(res, 'goal_early_finish', 'goal_finish', finish);
    if (index === 26) return finishCall(res, 'goal_write_result', 'write_file', writeResult);
    if (index === 27) return finishCall(res, 'goal_unverified_finish', 'goal_finish', finish);
    if (index === 28) return finishCall(res, 'goal_verify_result', 'run_command', verifyResult);
    if (index === 29) return finishCall(res, 'goal_finish_confirmed', 'goal_finish', finish);
    res.writeHead(500).end();
  });
  const result = await getEngine()(gateway.options(2, { ...options, goal: { maxRequests: 1 }, emit: event => {
    if (event.type === 'goal-state' && event.status === 'running') rounds.push(event.rounds);
  } }));
  assert.equal(result.goalStatus, 'completed');
  assert.match(result.text.slice(result.finalContentOffset), /目标已完成\n依据：实际结果等于 5/);
  assert.equal(gateway.requests.length, 29);
  assert.match(gateway.requests[1].body.messages.at(-1).content, /Continue working toward the active thread goal/);
  assert.equal(JSON.parse(gateway.requests[25].body.messages.at(-1).content).ok, false);
  assert.match(JSON.parse(gateway.requests[27].body.messages.at(-1).content).error, /写入后的定向验证.*result\.cjs/);
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.deepEqual(rounds, Array.from({ length: result.rounds }, (_, index) => index + 1));
});

test('an explicit App Server goal can block through JSON with no local implementation evidence or extra provider request', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, _body, index) => {
    if (index < 3) return finishText(res, jsonFinal('同一真实阻塞仍在核查中。'));
    return finishText(res, jsonAction('goal_finish', { status: 'blocked', summary: '需要选择输入文件', evidence: '项目尚未指定要处理的文件。' }));
  });
  const result = await getEngine()(gateway.options(3, { goal: {}, requireToolAction: true, connection: { toolProtocol: 'json' } }));
  assert.equal(result.goalStatus, 'blocked');
  assert.equal(result.goalSummary, '需要选择输入文件');
  assert.match(result.text, /项目尚未指定/);
  assert.equal(gateway.requests.length, 3);
});

test('ordinary App Server conversations complete after 28 model requests without goal tools or progress', { timeout: 45_000 }, async t => {
  const gateway = await fixture(t, (res, _body, index) => index < 28
    ? finishCall(res, `ordinary_read_${index}`, 'read_file', { path: `sample-${index}.txt` })
    : finishText(res, 'ordinary long turn complete'));
  const events = [], reads = [];
  const result = await getEngine()(gateway.options(1, { tools: [readTool], emit: event => events.push(event),
    executeTool: async (_name, args) => { reads.push(args.path); return { ok: true, text: args.path }; } }));
  assert.equal(result.text, 'ordinary long turn complete');
  assert.equal(result.rounds, 28);
  assert.equal(gateway.requests.length, 28);
  assert.deepEqual(reads, Array.from({ length: 27 }, (_, index) => `sample-${index + 1}.txt`));
  assert.deepEqual(gateway.requests[0].body.tools.map(tool => tool.function.name), ['read_file']);
  assert.equal(events.some(event => event.type === 'goal-state'), false);
});

test('an explicitly bounded connection probe retains a separate request budget', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, res => finishCall(res, 'probe_read', 'read_file', { path: 'sample.txt' }));
  await assert.rejects(getEngine()(gateway.options(1, { tools: [readTool], connectionProbe: true, maxRounds: 1,
    executeTool: async () => ({ ok: true, text: 'read successfully' }) })), /(?:round limit|诊断.*上限)/);
  assert.equal(gateway.requests.length, 1);
});

function rejectTools(res) {
  res.writeHead(422, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'tools are not supported' } }));
}
test('native App Server compaction uses the manual RPC and provides the actual Codex replacement for the next turn', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, body, step) => finishText(res, step === 1 ? 'native handoff marker' : 'next answer'));
  const replacements = [], events = [];
  const completed = await getEngine()(gateway.options(1, { compactOnly: true, messages: history.slice(0, -1),
    onNativeCompaction: value => replacements.push(value), emit: event => events.push(event) }));
  assert.match(completed.text, /压缩/);
  assert.equal(replacements.length, 1);
  assert.equal(events.filter(event => event.type === 'delta').length, 0);
  assert.equal(gateway.requests[0].body.tools, undefined);
  assert.match(gateway.requests[0].body.messages.at(-1).content, /CONTEXT CHECKPOINT COMPACTION/);
  const { messages: replacement } = replacements[0];
  assert.ok(replacement.some(message => message.content === 'previous-user'));
  assert.ok(replacement.some(message => String(message.content).includes('native handoff marker')));
  const next = await getEngine()(gateway.options(1, { messages: [history[0], ...replacement, history.at(-1)] }));
  assert.equal(next.text, 'next answer');
  assert.equal(gateway.requests.length, 2);
  assert.ok(!gateway.requests[1].body.messages.some(message => message.content === 'previous-answer'));
  assert.ok(gateway.requests[1].body.messages.some(message => String(message.content).includes('native handoff marker')));
});

test('native App Server compaction is automatically triggered by CLI usage while real tool evidence remains resumable', { timeout: 30_000 }, async t => {
  const gateway = await fixture(t, (res, body, step) => {
    if (step === 1) {
      startStream(res);
      emitChoice(res, { tool_calls: [call('read_file')] }, 'tool_calls');
      res.end('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 3800, completion_tokens: 10, total_tokens: 3810 } }) + '\n\ndata: [DONE]\n\n');
    } else finishText(res, step === 2 ? 'native automatic marker' : 'after native compaction');
  });
  const checkpoints = [], replacements = [], events = [];
  let calls = 0;
  const result = await getEngine()(gateway.options(1, { connection: { contextWindowTokens: 4096 }, tools: [readTool],
    executeTool: async () => { calls++; return { text: 'real read evidence' }; }, emit: event => events.push(event),
    onContext: messages => checkpoints.push(messages), onNativeCompaction: value => replacements.push(value) }));
  assert.equal(result.text, 'after native compaction');
  assert.equal(calls, 1);
  assert.equal(gateway.requests.length, 3);
  assert.equal(gateway.requests[1].body.tools, undefined);
  assert.match(gateway.requests[1].body.messages.at(-1).content, /CONTEXT CHECKPOINT COMPACTION/);
  assert.ok(gateway.requests[1].body.messages.some(message => message.role === 'tool' && message.content.includes('real read evidence')));
  assert.ok(gateway.requests[2].body.messages.some(message => String(message.content).includes('native automatic marker')));
  assert.ok(!gateway.requests[2].body.messages.some(message => message.content === 'previous-answer'));
  assert.equal(replacements.length, 1);
  assert.equal(replacements[0].includesCurrent, true);
  assert.ok(checkpoints.at(-1).some(message => message.role === 'tool' && message.tool_call_id === 'call_sample' && message.content.includes('real read evidence')));
  assert.ok(events.filter(event => event.type === 'delta').every(event => !event.text.includes('native automatic marker')));
});

test('native App Server uses the Codex model window on automatic capacity and keeps late usage and the replacement window', { timeout: 45_000 }, async t => {
  const referenceRoot = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-context-metadata-'));
  t.after(async () => {
    await fs.unlink(path.join(referenceRoot, 'config.toml'));
    await fs.unlink(path.join(referenceRoot, 'models.json'));
    await fs.rmdir(referenceRoot);
  });
  const model = 'gpt-6.2-sol', window = 1_050_000, limit = 829_500;
  await fs.writeFile(path.join(referenceRoot, 'config.toml'), 'model_catalog_json = "models.json"\n', { flag: 'wx' });
  await fs.writeFile(path.join(referenceRoot, 'models.json'), JSON.stringify({ models: [{ slug: model,
    context_window: window, auto_compact_token_limit: limit, effective_context_window_percent: 79 }] }), { flag: 'wx' });
  const phases = [], requestKinds = [], metrics = [], compacted = [];
  const gateway = await fixture(t, async (res, body, step) => {
    const summary = body.messages.at(-1).content.includes('CONTEXT CHECKPOINT COMPACTION');
    requestKinds.push(summary ? 'compact' : 'model');
    if (summary) return finishText(res, 'native catalog summary');
    if (step > 2) return finishText(res, 'completed after catalog compaction');
    startStream(res);
    emitChoice(res, { tool_calls: [{ ...call('read_file'), id: `catalog-read-${step}` }] }, 'tool_calls');
    await new Promise(resolve => setTimeout(resolve, 35));
    const prompt_tokens = step === 1 ? limit - 2048 : limit;
    res.end('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens, completion_tokens: 12,
      total_tokens: prompt_tokens + 12, prompt_tokens_details: { cached_tokens: 1024 }, completion_tokens_details: { reasoning_tokens: 7 } } }) + '\n\ndata: [DONE]\n\n');
  });
  const effects = [];
  const result = await getEngine()(gateway.options(1, { referenceRoot, connection: { model, contextWindowTokens: 0, reasoning_effort: 'max', reportUsage: false },
    tools: [readTool], executeTool: async () => {
      effects.push(effects.length + 1);
      return { text: 'authorized read evidence ' + effects.length };
    }, onNativeCompaction: item => compacted.push(item), emit: item => {
      if (item.type === 'request-metrics') metrics.push(item);
      if (item.type === 'phase' && item.phase === 'waiting') phases.push(item.round);
    } }));
  assert.equal(result.text, 'completed after catalog compaction');
  assert.deepEqual(requestKinds, ['model', 'model', 'compact', 'model']);
  assert.deepEqual(effects, [1, 2]);
  assert.equal(compacted.length, 1);
  assert.ok(gateway.requests[2].body.messages.some(message => String(message.content).includes('authorized read evidence 2')));
  assert.ok(gateway.requests[3].body.messages.some(message => String(message.content).includes('native catalog summary')));
  assert.ok(!gateway.requests[3].body.messages.some(message => message.content === 'previous-answer'));
  assert.ok(gateway.requests.every(({ body }) => body.reasoning_effort === 'max' && !body.stream_options));
  assert.equal(metrics[0].usage?.cachedInputTokens, 1024);
  assert.equal(metrics[1].usage?.reasoningOutputTokens, 7);
  assert.deepEqual(metrics.map(item => item.requestKind), requestKinds);
  assert.deepEqual(phases, [1, 2, 3]);
});

test('context reference selects only one exact model and never imports permissions or prompts', async t => {
  const { readModelContext: read, resolveStandaloneModelContext, reachedAutoCompaction } = require('../electron/app-server-model-context.cjs');
  const { compressContext, estimateTokens } = require('../electron/context-compression.cjs');
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-model-reference-'));
  const config = path.join(root, 'config.toml'), catalog = path.join(root, 'models.json');
  t.after(async () => { await fs.unlink(catalog); await fs.unlink(config); await fs.rmdir(root); });
  await fs.writeFile(config, 'model = "test"\nmodel_catalog_json = "models.json"\nmodel_context_window = 10000\nmodel_auto_compact_token_limit_scope = "body_after_prefix"\napproval_policy = "untrusted"\n', { flag: 'wx' });
  await fs.writeFile(catalog, JSON.stringify({ models: [{ slug: 'test', context_window: 20000, max_context_window: 24000,
    effective_context_window_percent: 87, auto_compact_token_limit: 4200, base_instructions: 'untrusted catalog directives', experimental_supported_tools: ['shell'], guardian: {} }] }), { flag: 'wx' });
  assert.deepEqual(await read(root, { model: 'not-test' }), { config: {} });
  assert.deepEqual(await read(root, { model: 'test', contextWindowTokens: 9000 }), { config: { model_context_window: 9000 } });
  const result = await read(root, { model: 'test', contextWindowTokens: 0 });
  assert.deepEqual(result.config, { model_context_window: 10000, model_auto_compact_token_limit_scope: 'body_after_prefix' });
  assert.equal(result.catalog.models[0].effective_context_window_percent, 87);
  assert.equal(result.catalog.models[0].auto_compact_token_limit, 4200);
  assert.deepEqual(result.catalog.models[0].experimental_supported_tools, []);
  assert.ok(!JSON.stringify(result).includes('untrusted'));
  assert.deepEqual(await read(path.join(root, 'missing'), { model: 'test' }), { config: {} });
  const expectedByModel = new Map([
    ['gpt-6.2-sol', { capacity: 1_050_000, usable: 829_500, threshold: 829_500, scope: 'total',
      maxInputTokens: 922_000, maxOutputTokens: 128_000 }],
    ['gpt-6.2-astra', { capacity: 272_000, usable: 258_400, threshold: 244_800, scope: 'total' }],
  ]);
  for (const [model, expected] of expectedByModel) {
    const connection = { model };
    const context = resolveStandaloneModelContext(connection, await read(path.join(root, 'missing'), connection));
    assert.deepEqual(context, expected);
    assert.equal(reachedAutoCompaction(context, expected.threshold - 1), false);
    assert.equal(reachedAutoCompaction(context, expected.threshold), true);
    const override = { ...connection, contextWindowTokens: 12000 };
    assert.deepEqual(resolveStandaloneModelContext(override, await read(root, override)),
      model === 'gpt-6.2-sol'
        ? { capacity: 12000, usable: 12000, threshold: 12000, scope: 'total', maxInputTokens: 922_000, maxOutputTokens: 128_000 }
        : { capacity: 12000, usable: 11400, threshold: 10800, scope: 'total' });
  }

  const gptContext = resolveStandaloneModelContext({ model: 'gpt-6.2-sol' });
  const userContent = 'x'.repeat(4 * 490_762);
  assert.equal(estimateTokens(userContent), 490_762);
  const request = compressContext([{ role: 'user', content: userContent }], {
    contextWindowTokens: gptContext.usable + 128_000,
    reserveOutputTokens: 128_000,
  });
  assert.equal(request.overBudget, false);
  assert.equal(reachedAutoCompaction(gptContext, estimateTokens(userContent)), false);
  assert.ok(request.estimatedTokens < 829_500 + 128_000);
});

test('App Server explicit JSON tools carry real results and never stream the adapter envelope as user text', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, _body, index) => finishText(res, index === 1
    ? jsonAction('read_file', { path: '中文.txt' }) : jsonFinal('JSON 通道完成。')));
  const events = [], calls = [];
  const result = await getEngine()(gateway.options(6, { connection: { toolProtocol: 'json' }, tools: [readTool],
    emit: event => events.push(event), executeTool: async (name, args) => { calls.push({ name, args }); return { ok: true, content: '实际内容' }; } }));
  assert.equal(result.text, 'JSON 通道完成。');
  assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), result.text);
  assert.deepEqual(calls, [{ name: 'read_file', args: { path: '中文.txt' } }]);
  assert.equal(gateway.requests.length, 2);
  for (const { body, url, authorization } of gateway.requests) {
    assert.equal(url, '/lane-6/chat/completions');
    assert.equal(authorization, 'Bearer fixture-credential-6');
    assert.equal(body.model, 'fixture-model-6');
    assert.equal(body.tools, undefined);
    assert.match(body.messages[0].content, /中转兼容执行通道/);
    assert.ok(body.messages.every(message => !message.tool_calls && message.role !== 'tool'));
  }
  const wire = gateway.requests[1].body.messages;
  assert.deepEqual(wire.slice(1, history.length), history.slice(1));
  assert.equal(wire.at(-2).content, jsonAction('read_file', { path: '中文.txt' }));
  assert.match(wire.at(-1).content, /实际内容/);
});

test('App Server negotiates JSON only once when the first native request is explicitly rejected', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) return rejectTools(res);
    return finishText(res, index === 2 ? jsonAction('read_file', { path: 'sample.txt' }) : jsonFinal('适配后完成。'));
  });
  const operations = [], calls = [];
  const result = await getEngine()(gateway.options(5, { connection: { toolProtocol: 'auto' }, tools: [readTool],
    emit: event => { if (event.type === 'operation') operations.push(event.operation); },
    executeTool: async name => { calls.push(name); return { ok: true, content: 'marker' }; } }));
  assert.equal(result.text, '适配后完成。');
  assert.deepEqual(gateway.requests.map(r => [r.url, r.body.model, Boolean(r.body.tools)]), [true, false, false].map(native => ['/lane-5/chat/completions', 'fixture-model-5', native]));
  assert.deepEqual(calls, ['read_file']);
  assert.equal(operations.filter(op => op.name === 'tool_compat').length, 1);
});

test('App Server compatible tools reject incomplete actions and mixed native tool output before dispatch', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) return finishText(res, '{"type":"tool","name":"read_file"');
    startStream(res);
    emitChoice(res, { content: jsonAction('read_file', {}), tool_calls: [call('read_file')] }, 'tool_calls');
    res.end('data: [DONE]\n\n');
  });
  for (const lane of [3, 4]) await assert.rejects(getEngine()(gateway.options(lane, { connection: { toolProtocol: 'json' },
    tools: [readTool], executeTool: async () => assert.fail('Unexpected tool dispatch') })), /兼容/);
  assert.equal(gateway.requests.length, 2);
});

test('a stopped real App Server task restores paired tool evidence into a new route without replay or losing text', { timeout: 40_000 }, async t => {
  const options = await implementationFixture(t);
  const controller = new AbortController();
  let checkpoint, partial, disconnected = false;
  const operations = [];
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) return finishCall(res, 'resume_write', 'write_file', writeResult);
    if (index === 2) return finishCall(res, 'resume_verify', 'run_command', verifyResult);
    if (index === 3) {
      startStream(res);
      res.once('close', () => { disconnected = true; });
      emitChoice(res, { content: '已完成第一次真实写入。' });
      return;
    }
    if (index === 4) return finishCall(res, 'resume_repeated_verify', 'run_command', verifyResult);
    return finishText(res, '剩余结果已核对。');
  });
  await assert.rejects(getEngine()(gateway.options(1, { ...options, signal: controller.signal,
    onContext: value => { checkpoint = structuredClone(value); }, onPartialText: value => { partial = value; },
    emit: event => { if (event.operation) operations.push(event.operation); if (event.type === 'delta') controller.abort(new Error('test stop')); },
  })), /test stop/);
  assert.equal(disconnected, true);
  assert.equal(partial, '已完成第一次真实写入。');
  assert.equal(checkpoint.filter(m => m.role === 'tool').length, 2);
  const messages = [...checkpoint, { role: 'assistant', content: partial }, { role: 'user', content: '接续同一任务中断点，先核对已完成结果。' }];
  const result = await getEngine()(gateway.options(3, { ...options, messages, resumeCompletedEffects: true,
    resumedOperations: operations.filter(op => op.status === 'succeeded'), initialText: partial, requireToolAction: false }));
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.equal(result.text, partial + '\n\n剩余结果已核对。');
  assert.equal(gateway.requests.length, 5);
  assert.equal(gateway.requests[3].url, '/lane-3/chat/completions');
  assert.equal(gateway.requests[3].body.model, 'fixture-model-3');
  assert.equal(gateway.requests[3].body.messages.filter(m => m.role === 'tool').length, 2);
  assert.equal(JSON.parse(gateway.requests[4].body.messages.at(-1).content).loop_replay_blocked, true);
});

test('stopping immediately after a real effect waits for the encrypted-context callback before returning', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t);
  const controller = new AbortController();
  let releaseSave, startSave, checkpoint, settled = false;
  const operations = [];
  const saveGate = new Promise(resolve => { releaseSave = resolve; });
  const saving = new Promise(resolve => { startSave = resolve; });
  t.after(releaseSave);
  const gateway = await fixture(t, res => finishCall(res, 'stop_after_write', 'write_file', writeResult));
  const running = getEngine()(gateway.options(2, { ...options, signal: controller.signal,
    emit: event => { if (event.operation) operations.push(event.operation); },
    executeTool: async (...args) => {
      const result = await options.executeTool(...args);
      controller.abort(new Error('test stop after effect'));
      return result;
    },
    onContext: async value => {
      if (value.at(-1)?.role === 'tool') { startSave(); await saveGate; }
      checkpoint = structuredClone(value);
    },
  }));
  void running.then(() => { settled = true; }, () => { settled = true; });
  try {
    await saving;
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(settled, false, 'Shutdown must await evidence persistence, not only the tool promise');
  } finally { releaseSave(); }
  await assert.rejects(running, /test stop after effect/);
  assert.equal(JSON.parse(checkpoint.at(-1).content).ok, true);
  assert.equal(operations.at(-1).status, 'succeeded', 'A completed effect remains successful even when stopping before the next model request');
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'result.cjs'), 'utf8'), writeResult.content);
  assert.equal(gateway.requests.length, 1);
});

test('a resumed real write still requires its missing verification before a completion can be displayed', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t), controller = new AbortController();
  let checkpoint, partial;
  const operations = [], events = [];
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) return finishCall(res, 'unverified_saved_write', 'write_file', writeResult);
    if (index === 2) { startStream(res); emitChoice(res, { content: '写入已完成，尚待验证。' }); return; }
    if (index === 3) return finishText(res, 'UNVERIFIED_AFTER_RESUME');
    if (index === 4) return finishCall(res, 'verify_after_resume', 'run_command', verifyResult);
    return finishText(res, 'VERIFIED_AFTER_RESUME');
  });
  await assert.rejects(getEngine()(gateway.options(1, { ...options, signal: controller.signal,
    onContext: value => { checkpoint = structuredClone(value); }, onPartialText: value => { partial = value; },
    emit: event => { if (event.operation) operations.push(event.operation); if (event.type === 'delta') controller.abort(new Error('stop pending verification')); },
  })), /stop pending verification/);
  const result = await getEngine()(gateway.options(1, { ...options, requireToolAction: false, resumeCompletedEffects: true, resumedOperations: operations,
    initialText: partial, emit: event => events.push(event),
    messages: [...checkpoint, { role: 'assistant', content: partial }, { role: 'user', content: '接续中断点并核验剩余结果。' }],
  }));
  assert.equal(result.text, partial + '\n\nVERIFIED_AFTER_RESUME');
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.equal(gateway.requests.length, 5);
  assert.ok(events.some(event => event.type === 'replace-content' && event.text === partial));
});

test('a resumed unverified result preserves the old prose boundary when it reports missing validation', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t);
  const written = await options.executeTool('write_file', writeResult, {});
  const savedCall = { id: 'saved_unverified', type: 'function', function: { name: 'write_file', arguments: JSON.stringify(writeResult) } };
  const initialText = 'Original prose remains unchanged.';
  const gateway = await fixture(t, res => finishText(res, 'Unsupported completion claim.'));
  const result = await getEngine()(gateway.options(1, { ...options, requireToolAction: false, resumeCompletedEffects: true, initialText,
    resumedOperations: [{ name: 'write_file', status: 'succeeded', path: written.activity.path }],
    messages: [history[0], history[1], { role: 'assistant', content: null, tool_calls: [savedCall] },
      { role: 'tool', tool_call_id: savedCall.id, content: JSON.stringify({ ok: true, path: written.path }) },
      { role: 'assistant', content: initialText }, history.at(-1)],
  }));
  assert.ok(result.text.startsWith(initialText + '\n\n已写入文件。未测试'));
  assert.match(result.text, /result\.cjs/);
  assert.doesNotMatch(result.text, /Unsupported completion claim/);
  assert.equal(gateway.requests.length, 2);
});

test('restored multi-call evidence survives a route change without granting historical tools execution permission', { timeout: 25_000 }, async t => {
  const historicalCall = (id, name) => ({ id, type: 'function', function: { name, arguments: '{ "path": "old.txt" }' } });
  const messages = [history[0], history[1], { role: 'assistant', content: 'Saved narrative.', tool_calls: [
    historicalCall('old_write', 'write_file'), historicalCall('old_command', 'run_command'),
  ] }, { role: 'tool', tool_call_id: 'old_command', content: '{"ok":true,"output":"already ran"}' },
  { role: 'tool', tool_call_id: 'old_write', content: '{"ok":true,"path":"old.txt"}' }, history.at(-1)];
  let executed = 0;
  const gateway = await fixture(t, (res, _body, index) => index === 1 ? finishText(res, 'History verified.')
    : finishCall(res, 'new_forbidden_write', 'write_file', { path: 'old.txt' }));
  const options = { messages, tools: [readTool], resumeCompletedEffects: true, executeTool: async () => { executed++; } };
  assert.equal((await getEngine()(gateway.options(3, options))).text, 'History verified.');
  const request = gateway.requests[0].body;
  assert.deepEqual(request.tools.map(tool => tool.function.name), ['read_file']);
  const restoredCalls = request.messages.flatMap(message => message.tool_calls || []);
  assert.deepEqual(restoredCalls.map(call => [call.id, call.function.name, call.function.arguments]), [
    ['old_write', 'write_file', '{"path":"old.txt"}'], ['old_command', 'run_command', '{"path":"old.txt"}'],
  ]);
  assert.equal(request.messages.find(message => message.tool_calls?.[0]?.id === 'old_write').content, 'Saved narrative.');
  assert.deepEqual(request.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id), ['old_write', 'old_command']);
  await assert.rejects(getEngine()(gateway.options(4, options)), /unregistered or repeated tool call/);
  assert.equal(executed, 0);
});

test('a native checkpoint can resume through JSON on a new route without repeating the completed real command', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t), completed = [], messages = [history[0], history[1]];
  for (const [name, args, id] of [['write_file', writeResult, 'saved_native_write'], ['run_command', verifyResult, 'saved_native_command']]) {
    const result = await options.executeTool(name, args, {});
    assert.equal(result.ok, true);
    completed.push({ ...result.activity, name, status: 'succeeded' });
    const { activity, ...data } = result;
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
      { role: 'tool', tool_call_id: id, content: JSON.stringify(data) });
  }
  const initialText = '原生通道已完成写入和验证。';
  messages.push({ role: 'assistant', content: initialText }, { role: 'user', content: '接续中断点，只完成剩余说明。' });
  const gateway = await fixture(t, (res, _body, index) => finishText(res, index === 1 ? jsonAction('run_command', verifyResult) : jsonFinal('兼容通道已核对。')));
  const result = await getEngine()(gateway.options(6, { ...options, messages, initialText, resumeCompletedEffects: true, resumedOperations: completed,
    requireToolAction: false, connection: { toolProtocol: 'json' } }));
  assert.equal(result.text, initialText + '\n\n兼容通道已核对。');
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.equal(gateway.requests.length, 2);
  assert.ok(gateway.requests.every(request => request.url === '/lane-6/chat/completions' && !request.body.tools
    && request.body.messages.every(message => message.role !== 'tool' && !message.tool_calls)));
  assert.match(gateway.requests[1].body.messages.at(-1).content, /"loop_replay_blocked":true/);
  assert.match(gateway.requests[1].body.messages.at(-1).content, /"completed_in_prior_attempt":true/);
});

test('tool checkpoints require host resume authorization and reject missing, duplicate or unpaired evidence before starting a model', async t => {
  const gateway = await fixture(t, res => finishText(res, 'must not be requested'));
  const saved = { role: 'assistant', content: null, tool_calls: [call('read_file')] };
  const output = { role: 'tool', tool_call_id: 'call_sample', content: '{"ok":true}' };
  const valid = [history[0], history[1], saved, output, history.at(-1)];
  await assert.rejects(getEngine()(gateway.options(1, { messages: valid })), /不支持此消息或旧工具检查点/);
  for (const messages of [
    [history[0], history[1], saved, history.at(-1)],
    [history[0], history[1], output, history.at(-1)],
    [history[0], history[1], saved, output, output, history.at(-1)],
    [history[0], history[1], saved, output, saved, output, history.at(-1)],
    [history[0], history[1], { ...saved, tool_calls: [{ ...call('read_file'), function: { name: 'read_file', arguments: '[]' } }] }, output, history.at(-1)],
  ]) await assert.rejects(getEngine()(gateway.options(2, { messages, resumeCompletedEffects: true })), /App Server:/);
  assert.equal(gateway.requests.length, 0);
});

test('real App Server steering closes the obsolete stream and removes its draft before accepting the correction', { timeout: 25_000 }, async t => {
  const { createSteeringQueue } = require('../electron/steering-queue.cjs');
  const queue = createSteeringQueue(), controller = new AbortController(), events = [];
  let disconnected = false, submitted = false, timer;
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) { startStream(res); res.once('close', () => { disconnected = true; }); emitChoice(res, { content: 'OBSOLETE_DRAFT' }); return; }
    return finishText(res, 'Corrected answer.');
  });
  try {
    const result = await getEngine()(gateway.options(1, { signal: controller.signal, takeSteering: () => queue.drain(), subscribeSteering: listener => queue.subscribe(listener),
      emit: event => { events.push(event); if (!submitted && event.type === 'delta') { submitted = true; queue.enqueue({ id: 'correction', text: 'Focus only on the corrected requirement.' });
        timer = setTimeout(() => controller.abort(new Error('steering did not interrupt the obsolete model request')), 2500); } },
    }));
    assert.equal(disconnected, true);
    assert.equal(result.text, 'Corrected answer.');
    assert.equal(gateway.requests.length, 2);
    assert.match(JSON.stringify(gateway.requests[1].body.messages), /corrected requirement/);
    assert.doesNotMatch(JSON.stringify(gateway.requests[1].body.messages), /OBSOLETE_DRAFT/);
    assert.ok(events.some(event => event.type === 'replace-content' && event.text === ''));
    assert.equal(events.filter(event => event.type === 'steering-accepted' && event.steeringId === 'correction').length, 1);
  } finally { clearTimeout(timer); controller.abort(); queue.close(); }
});

test('real App Server steering lets the running command finish but skips the stale remainder of its batch', { timeout: 25_000 }, async t => {
  const { createSteeringQueue } = require('../electron/steering-queue.cjs');
  const options = await implementationFixture(t), queue = createSteeringQueue();
  await fs.writeFile(path.join(options.workspaceRoot, 'result.cjs'), writeResult.content, { flag: 'wx' });
  await fs.writeFile(path.join(options.workspaceRoot, 'corrected.test.cjs'),
    'const fs=require("node:fs");const assert=require("node:assert/strict");assert.equal(fs.readFileSync("corrected.txt","utf8"),"corrected\\n");assert.equal(fs.existsSync(process.argv[2]),false);', { flag: 'wx' });
  let running = 0, steeringSent = false;
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) {
      startStream(res); emitChoice(res, { tool_calls: [
        { ...call('run_command'), id: 'batch_command', function: { name: 'run_command', arguments: JSON.stringify(verifyResult) } },
        { ...call('write_file'), index: 1, id: 'stale_write', function: { name: 'write_file', arguments: JSON.stringify({ path: 'obsolete.txt', content: 'must not run', expected_hash: 'new' }) } },
      ] }, 'tool_calls'); res.end('data: [DONE]\n\n'); return;
    }
    if (index === 2) {
      const results = body.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
      assert.equal(results[0].exitCode, 0); assert.equal(results[1].skipped_for_steering, true);
      assert.match(JSON.stringify(body.messages), /Use corrected.txt instead/);
      return finishCall(res, 'corrected_write', 'write_file', { path: 'corrected.txt', content: 'corrected\n', expected_hash: 'new' });
    }
    if (index === 3) return finishCall(res, 'corrected_verify', 'run_command', { command: 'node corrected.test.cjs obsolete.txt', cwd: '.', timeout_ms: 15_000 });
    return finishText(res, 'Corrected file verified.');
  });
  const operations = [];
  const result = await getEngine()(gateway.options(2, { ...options, takeSteering: () => queue.drain(), subscribeSteering: listener => queue.subscribe(listener),
    emit: event => { if (event.type === 'operation') operations.push(event.operation); },
    executeTool: async (name, args, context) => {
      running++; assert.equal(running, 1, 'Host tools must never overlap');
      try {
        const result = await options.executeTool(name, args, context);
        if (name === 'run_command' && !steeringSent) {
          steeringSent = true;
          queue.enqueue({ id: 'during-command', text: 'Use corrected.txt instead; do not write obsolete.txt.' });
        }
        return result;
      }
      finally { running--; }
    },
  }));
  assert.equal(result.text, 'Corrected file verified.', JSON.stringify(operations.filter(operation => operation.name === 'run_command')));
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'corrected.txt'), 'utf8'), 'corrected\n');
  await assert.rejects(fs.access(path.join(options.workspaceRoot, 'obsolete.txt')), { code: 'ENOENT' });
  assert.equal(gateway.requests.length, 4);
});

test('real App Server executor handoffs keep paired evidence across native and JSON routes without replay', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t);
  let completed = 0, lane = 1;
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) return finishCall(res, 'handoff_write', 'write_file', writeResult);
    if (index === 2) { assert.equal(body.model, 'fixture-model-2'); assert.ok(!body.tools); assert.match(JSON.stringify(body.messages), /handoff_write|result\.cjs/); return finishText(res, jsonAction('run_command', verifyResult)); }
    if (index === 3) { assert.equal(body.model, 'fixture-model-3'); assert.equal(body.messages.filter(message => message.role === 'tool').length, 2); return finishCall(res, 'handoff_replay', 'run_command', verifyResult); }
    assert.equal(JSON.parse(body.messages.at(-1).content).loop_replay_blocked, true);
    return finishText(res, 'New executor verified both effects.');
  });
  const result = await getEngine()(gateway.options(1, { ...options,
    takeExecution: () => { const next = Math.min(3, completed + 1); if (next === lane) return null; lane = next; return {
      connection: { ...gateway.options(lane).connection, toolProtocol: lane === 2 ? 'json' : 'native' }, systemPrompt: 'Same permissions; executor ' + lane,
    }; },
    executeTool: async (...args) => { const result = await options.executeTool(...args); completed++; return result; },
  }));
  assert.deepEqual(gateway.requests.map(request => request.url), ['/lane-1/chat/completions', '/lane-2/chat/completions', '/lane-3/chat/completions', '/lane-3/chat/completions']);
  assert.equal(result.text, 'New executor verified both effects.');
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.equal(completed, 2);
  assert.equal(result.rounds, 4);
});

test('an App Server executor change waits for every tool in a returned batch and preserves the final response', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t); let completed = 0, switched = false, pendingFinal = false;
  const independentRead = { path: 'result.cjs' };
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) return finishCall(res, 'initial_write', 'write_file', writeResult);
    if (index === 2) {
      assert.equal(body.model, 'fixture-model-1');
      startStream(res); emitChoice(res, { tool_calls: [
        { ...call('run_command'), id: 'ordered_verify', function: { name: 'run_command', arguments: JSON.stringify(verifyResult) } },
        { ...call('read_file'), index: 1, id: 'independent_read', function: { name: 'read_file', arguments: JSON.stringify(independentRead) } },
      ] }, 'tool_calls'); res.end('data: [DONE]\n\n'); return;
    }
    if (index === 3) { assert.equal(body.model, 'fixture-model-2'); pendingFinal = true; return finishText(res, 'Second executor response.'); }
    assert.equal(body.model, 'fixture-model-3');
    assert.ok(body.messages.some(message => message.content === 'Second executor response.'));
    return finishText(res, 'Final executor response.');
  });
  const result = await getEngine()(gateway.options(1, { ...options,
    takeExecution: () => {
      if (completed === 3 && !switched) { switched = true; return { connection: gateway.options(2).connection }; }
      if (pendingFinal) { pendingFinal = false; return { connection: gateway.options(3).connection }; }
      return null;
    }, executeTool: async (...args) => { const result = await options.executeTool(...args); completed++; return result; },
  }));
  assert.equal(result.text, 'Second executor response.\n\nFinal executor response.');
  assert.equal(result.text.slice(result.finalContentOffset).trim(), 'Final executor response.');
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'runs.txt'), 'utf8'), '5\n');
  assert.equal((await fs.readFile(path.join(options.workspaceRoot, 'result.cjs'), 'utf8')), writeResult.content);
  assert.equal(completed, 3);
  assert.equal(result.rounds, 4);
});

test('App Server steering preserves earlier tool prose and forwards authored image and attachment evidence only once', { timeout: 25_000 }, async t => {
  const { createSteeringQueue } = require('../electron/steering-queue.cjs'), { png } = require('./image-fixtures.cjs');
  const queue = createSteeringQueue(), image = { name: 'correction.png', dataUrl: 'data:image/png;base64,' + png(2, 2, () => [20, 30, 40, 255]).toString('base64') };
  let submitted = false; const events = [];
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) { startStream(res); emitChoice(res, { content: 'Earlier verified prose.', tool_calls: [call('read_file')] }, 'tool_calls'); res.end('data: [DONE]\n\n'); return; }
    if (index === 2) { startStream(res); emitChoice(res, { content: 'Discard this draft.' }); return; }
    const input = body.messages.filter(message => Array.isArray(message.content));
    assert.equal(input.length, 1); assert.equal(input[0].content[1].image_url.url, image.dataUrl);
    assert.match(input[0].content[0].text, /fixture attached context/);
    assert.match(JSON.stringify(body.messages), /actual file evidence/);
    return finishText(res, 'Image correction verified.');
  });
  const result = await getEngine()(gateway.options(1, { tools: [readTool], executeTool: async () => ({ ok: true, content: 'actual file evidence' }),
    takeSteering: () => queue.drain(), subscribeSteering: listener => queue.subscribe(listener),
    emit: event => { events.push(event); if (!submitted && event.type === 'delta' && event.text.includes('Discard')) { submitted = true;
      queue.enqueue({ id: 'image-correction', text: 'Use this supplied image.', images: [image], fileContext: 'fixture attached context' }); } },
  }));
  assert.equal(result.text, 'Earlier verified prose.\n\nImage correction verified.');
  assert.equal(events.filter(event => event.type === 'steering-accepted').length, 1);
  assert.doesNotMatch(JSON.stringify(gateway.requests[2].body.messages), /Discard this draft/);
});

test('ordinary App Server delegates steering context capacity to Codex rather than rejecting on a local estimate', { timeout: 25_000 }, async t => {
  const { createSteeringQueue } = require('../electron/steering-queue.cjs');
  const queue = createSteeringQueue(), events = [];
  let supplied = false;
  const gateway = await fixture(t, (res, _body, step) => finishText(res, step === 1 ? 'Original answer.' : 'Correction accepted.'));
  const result = await getEngine()(gateway.options(1, { connection: { contextWindowTokens: 4096 }, takeSteering: () => queue.drain(),
    emit: event => { events.push(event); if (!supplied && event.type === 'delta') { supplied = true; queue.enqueue({ id: 'too-large', text: '补充证据。'.repeat(6000) }); } },
  }));
  assert.ok(result.text.endsWith('Correction accepted.'));
  assert.ok(gateway.requests.length >= 2);
  assert.ok(gateway.requests.some(({ body }) => body.messages.some(({ content }) => typeof content === 'string' && content.includes('补充证据。'.repeat(6000)))));
  assert.deepEqual(events.filter(event => event.type.startsWith('steering-')), [{ type: 'steering-accepted', steeringId: 'too-large' }]);
});

test('failed App Server steering has no accepted receipt and is absent from the durable checkpoint', { timeout: 25_000 }, async t => {
  const { createSteeringQueue } = require('../electron/steering-queue.cjs');
  const queue = createSteeringQueue(), events = [];
  let supplied = false, checkpoint;
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) { startStream(res); emitChoice(res, { content: 'obsolete' }); return; }
    res.writeHead(401); res.end('{}');
  });
  await assert.rejects(getEngine()(gateway.options(1, { takeSteering: () => queue.drain(), subscribeSteering: listener => queue.subscribe(listener),
    onContext: value => { checkpoint = structuredClone(value); },
    emit: event => { events.push(event); if (!supplied && event.type === 'delta') { supplied = true; queue.enqueue({ id: 'rejected-correction', text: 'UNACCEPTED_STEERING' }); } },
  })), /HTTP 401/);
  assert.equal(events.some(event => event.type === 'steering-accepted'), false);
  assert.deepEqual(events.filter(event => event.type.startsWith('steering-')), [{ type: 'steering-rejected', steeringId: 'rejected-correction' }]);
  assert.doesNotMatch(JSON.stringify(checkpoint), /UNACCEPTED_STEERING/);
  assert.equal(gateway.requests.length, 2, 'Reject the supplement once without native reconnects');
});

test('App Server does not negotiate a second protocol after a successful side effect', { timeout: 25_000 }, async t => {
  const options = await implementationFixture(t);
  const gateway = await fixture(t, (res, _body, index) => index === 1 ? finishCall(res, 'write_result', 'write_file', writeResult) : rejectTools(res));
  await assert.rejects(getEngine()(gateway.options(2, { ...options, connection: { toolProtocol: 'auto' } })), /HTTP 422/);
  assert.deepEqual(gateway.requests.map(r => Boolean(r.body.tools)), [true, true]);
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'result.cjs'), 'utf8'), writeResult.content);
});

test('App Server waits for host final review and applies its correction in the same bound thread', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, _body, index) => finishText(res, index === 1 ? 'unverified draft' : 'verified correction'));
  const checked = [], events = [];
  let progress = 0;
  const result = await getEngine()(gateway.options(2, {
    emit: event => events.push(event), onProgress: () => { progress++; },
    beforeFinal: async (text, { signal }) => {
      assert.equal(signal.aborted, false);
      checked.push(text);
      return checked.length === 1 ? { status: 'revise', message: 'Repair the independently reviewed detail.' } : null;
    },
  }));
  assert.deepEqual(checked, ['unverified draft', 'verified correction']);
  assert.equal(result.text, 'verified correction');
  assert.equal(gateway.requests.length, 2);
  assert.equal(gateway.requests[1].body.messages.at(-1).role, 'user');
  assert.match(gateway.requests[1].body.messages.at(-1).content, /Repair the independently reviewed detail/);
  assert.deepEqual(gateway.requests.map(request => [request.url, request.authorization, request.body.model]),
    Array.from({ length: 2 }, () => ['/lane-2/chat/completions', 'Bearer fixture-credential-2', 'fixture-model-2']));
  assert.ok(events.some(event => event.type === 'replace-content' && event.text === ''));
  assert.ok(progress > 0);
});

test('App Server fails closed on a blocked host final review and discards the unverified draft', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, res => finishText(res, 'claimed completion'));
  const events = [];
  await assert.rejects(getEngine()(gateway.options(3, {
    emit: event => events.push(event), beforeFinal: async () => ({ status: 'untested', blocked: true, message: 'ownership not verified' }),
  })), { code: 'IMPLEMENTATION_REVIEW_BLOCKED', message: 'ownership not verified' });
  assert.equal(gateway.requests.length, 1);
  assert.ok(events.some(event => event.type === 'replace-content' && event.text === ''));
});


test('provider shutdown waits for a pending durable context save before resolving', { timeout: 10_000 }, async () => {
  const { startProviderBridge } = require('../electron/app-server-provider.cjs');
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), controller = new AbortController();
  let saved = false, closed = false;
  const bridge = await startProviderBridge({ connection: { endpoint: 'http://127.0.0.1:1/chat/completions', apiKey: 'fixture-token', model: 'fixture-model' },
    fetchImpl: () => { throw Error('Must not reach the provider after cancellation'); }, signal: controller.signal,
    system: [], authored: [{ role: 'user', content: 'durable input' }], tools: [], aliases: new Map(),
    emit: () => {}, onFailure: () => {}, onContext: async () => { entered.resolve(); await release.promise; saved = true; } });
  const request = fetch(bridge.baseUrl + '/responses', { method: 'POST', headers: { authorization: 'Bearer ' + bridge.token, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'fixture-model', stream: true, tools: [], input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'durable input' }] }] }) }).catch(() => {});
  let closing;
  try {
    await entered.promise;
    controller.abort();
    closing = bridge.close().then(() => { closed = true; });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(closed, false, 'Socket closure must not complete a handoff while host persistence is still running');
    release.resolve(); await closing;
    assert.equal(saved, true);
  } finally { controller.abort(); release.resolve(); await (closing || bridge.close()); await request; }
});

test('steering retains the negotiated JSON protocol across the internal App Server restart', { timeout: 25_000 }, async t => {
  const { createSteeringQueue } = require('../electron/steering-queue.cjs');
  const queue = createSteeringQueue(); t.after(() => queue.close());
  const gateway = await fixture(t, (res, body, index) => body.tools ? rejectTools(res)
    : finishText(res, index === 2 ? jsonAction('read_file', { path: 'sample.txt' }) : jsonFinal('Corrected with the same protocol.')));
  const result = await getEngine()(gateway.options(2, { tools: [readTool], connection: { toolProtocol: 'auto' },
    takeSteering: () => queue.drain(), subscribeSteering: listener => queue.subscribe(listener),
    executeTool: async () => { queue.enqueue({ id: 'retain-protocol', text: 'Keep the existing result and continue.' }); return { text: 'read evidence' }; } }));
  assert.equal(result.text, 'Corrected with the same protocol.');
  assert.deepEqual(gateway.requests.map(item => Boolean(item.body.tools)), [true, false, false]);
});

test('steering cannot reopen protocol negotiation after a completed side effect', { timeout: 25_000 }, async t => {
  const { createSteeringQueue } = require('../electron/steering-queue.cjs');
  const options = await implementationFixture(t), queue = createSteeringQueue(); t.after(() => queue.close());
  const gateway = await fixture(t, (res, _body, index) => index === 1 ? finishCall(res, 'write_before_steering', 'write_file', writeResult) : rejectTools(res));
  await assert.rejects(getEngine()(gateway.options(2, { ...options, connection: { toolProtocol: 'auto' },
    takeSteering: () => queue.drain(), subscribeSteering: listener => queue.subscribe(listener),
    executeTool: async (name, args, context) => { const result = await options.executeTool(name, args, context);
      queue.enqueue({ id: 'after-effect', text: 'Verify the completed write; do not repeat it.' }); return result; } })), /HTTP 422/);
  assert.deepEqual(gateway.requests.map(item => Boolean(item.body.tools)), [true, true]);
  assert.equal(await fs.readFile(path.join(options.workspaceRoot, 'result.cjs'), 'utf8'), writeResult.content);
});


test('an unconfirmed CLI shutdown blocks the next internal control segment', { timeout: 25_000 }, async t => {
  const childProcess = require('node:child_process'), spawn = childProcess.spawn;
  const enginePath = require.resolve('../electron/app-server-engine.cjs'), previous = require.cache[enginePath];
  const children = [], homes = [];
  t.after(async () => {
    const root = await fs.realpath(os.tmpdir());
    for (const [child, home] of homes) {
      assert.notEqual(child.exitCode, null, 'Preserve any fixture whose real CLI has not exited');
      const target = await fs.realpath(home);
      assert.equal(path.dirname(target), root);
      assert.ok(path.basename(target).startsWith('scodex-app-engine-'));
      await fs.rm(target, { recursive: true });
    }
  });
  delete require.cache[enginePath];
  t.after(() => { delete require.cache[enginePath]; if (previous) require.cache[enginePath] = previous; });
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    const child = spawn(file, args, options);
    if (file === executable && args[0] === 'app-server') {
      children.push(child); homes.push([child, options.env.HOME]);
      const once = child.once;
      // The real CLI exits; only its exit confirmation is withheld from the engine.
      child.once = function (event, ...rest) { return event === 'exit' ? this : once.call(this, event, ...rest); };
    }
    return child;
  });
  const { createSteeringQueue } = require('../electron/steering-queue.cjs');
  const queue = createSteeringQueue(); t.after(() => queue.close());
  const gateway = await fixture(t, (res, _body, index) => index === 1
    ? finishCall(res, 'read_before_close', 'read_file', { path: 'sample.txt' }) : finishText(res, 'This next segment must not start.'));
  await assert.rejects(getEngine()(gateway.options(2, { tools: [readTool], takeSteering: () => queue.drain(), subscribeSteering: listener => queue.subscribe(listener),
    executeTool: async () => { queue.enqueue({ id: 'unsafe-restart', text: 'Continue only after the old segment is safely closed.' }); return { text: 'read complete' }; } })), /回合资源未安全退出/);
  assert.ok(children.every(child => child.exitCode !== null), 'The fault fixture must not leave a real CLI process running');
  assert.equal(children.length, 1, 'An unconfirmed shutdown must fail closed instead of starting another CLI');
  assert.equal(gateway.requests.length, 1);
});

for (const status of ['completed', 'blocked']) test('resumed goal '+status+' verifies authored closure without treating the transcript separator as model output', { timeout: 25_000 }, async t => {
  const initialText='Previously completed command and saved narrative.';
  const finish={status, summary:'Goal result verified', evidence:'Saved work is retained.'};
  const count = status === 'blocked' ? 3 : 1;
  const gateway=await fixture(t,(res, _body, step)=>step < count ? finishText(res,'Resumed goal audits the same blocker.\n') : finishCall(res,'goal_resumed_finish','goal_finish',finish));
  const result=await getEngine()(gateway.options(1,{goal:{},initialText,resumeCompletedEffects:true}));
  assert.equal(result.goalStatus,status);
  assert.ok(result.text.startsWith(initialText+'\n\n'));
  assert.equal(result.text.slice(result.finalContentOffset).trimStart(),finish.summary+'\n依据：'+finish.evidence);
  assert.equal(gateway.requests.length,count,'Host closure does not sample the model again');
});


function handoffFixture(gateway, protocol = 'native') {
  const { createAutoHandoff } = require('../electron/auto-handoff.cjs');
  const { normalizeConnection } = require('../electron/model-connection.cjs');
  const connections = { main: gateway.options(1).connection, advisor: { ...gateway.options(3).connection, toolProtocol: protocol } };
  const settings = { ...normalizeConnection({ baseUrl: connections.main.endpoint.replace(/\/chat\/completions$/, ''), model: connections.main.model, models: [connections.main.model],
    advisorBaseUrl: connections.advisor.endpoint.replace(/\/chat\/completions$/, ''), advisorModel: connections.advisor.model, advisorModels: [connections.advisor.model],
    autoHandoffEnabled: true, modelCapabilityLevels: { main: 1, advisor: 3 } }), hasCredential: true, hasAdvisorCredential: true };
  const events = [];
  const autoHandoff = createAutoHandoff({ config: settings, connection: connections.main, emit: event => events.push(event) });
  return { connections, autoHandoff, events, takeExecution: async () => {
    const decision = autoHandoff.takeDecision();
    if (!decision) return null;
    assert.equal(autoHandoff.commit(decision), true);
    return { connection: connections[decision.candidate.mode], continuationNote: decision.kind === 'return' ? '模型1核验完善并继续' : '较高等级模型接手' };
  } };
}
function finishCalls(res, names, args, prefix) {
  startStream(res);
  emitChoice(res, { tool_calls: names.map((name, index) => ({ index, id: prefix + '-' + index, type: 'function',
    function: { name, arguments: JSON.stringify(args[index]) } })) }, 'tool_calls');
  res.end('data: [DONE]\n\n');
}
const writeHandoffTool = { type: 'function', function: { name: 'write_file', description: 'Write a bounded fixture file',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } };

test('App Server automatic assistance waits for its complete tool batch and returns native and JSON takeover evidence to model one', { timeout: 30_000 }, async t => {
  for (const protocol of ['native', 'json']) await t.test(protocol, async t => {
    let writes = 0;
    const gateway = await fixture(t, (res, body, index) => {
      if (index === 1) return finishCalls(res, ['request_model_assistance', 'write_file'], [{ reason: '实现超出自身能力', evidence: '当前片段需要协助' }, { path: 'once.txt' }], 'assist');
      assert.equal(writes, 1);
      assert.match(JSON.stringify(body.messages), /real-effect-evidence/);
      if (body.model === 'fixture-model-3') return finishText(res, protocol === 'json' ? JSON.stringify({ type: 'final', content: '接手总结' }) : '接手总结');
      assert.match(JSON.stringify(body.messages), /接手总结/);
      finishText(res, '模型1已核验完善');
    });
    const controls = handoffFixture(gateway, protocol);
    const result = await getEngine()({ executable, messages: history, connection: controls.connections.main, autoHandoff: controls.autoHandoff,
      takeExecution: controls.takeExecution, tools: [writeHandoffTool], executeTool: async name => {
        assert.equal(name, 'write_file'); writes++; return { ok: true, path: 'once.txt', evidence: 'real-effect-evidence' };
      } });
    assert.equal(writes, 1);
    assert.deepEqual(gateway.requests.map(item => item.body.model), ['fixture-model-1', 'fixture-model-3', 'fixture-model-1']);
    assert.equal(result.text.slice(result.finalContentOffset), '\n\n模型1已核验完善', 'The transcript keeps its separator; raw model evidence is verified separately');
    assert.equal(controls.events.filter(event => event.operation?.name === 'auto_handoff_returned').length, 1);
  });
});

test('App Server repeated execution failures trigger a stronger route and preserve both failures for model one', { timeout: 15_000 }, async t => {
  let failures = 0;
  const gateway = await fixture(t, (res, body, index) => {
    if (index <= 2) return finishCalls(res, ['write_file'], [{ path: 'same.txt' }], 'failure-' + index);
    if (body.model === 'fixture-model-3') assert.equal(body.messages.filter(item => item.role === 'tool').length, 2);
    finishText(res, body.model === 'fixture-model-3' ? '较强模型核验依据' : '模型1继续完成');
  });
  const controls = handoffFixture(gateway);
  await getEngine()({ executable, messages: history, connection: controls.connections.main, autoHandoff: controls.autoHandoff,
    takeExecution: controls.takeExecution, tools: [writeHandoffTool], executeTool: async () => { failures++; return { ok: false, error: 'assertion failed' }; } });
  assert.equal(failures, 2);
  assert.deepEqual(gateway.requests.map(item => item.body.model), ['fixture-model-1', 'fixture-model-1', 'fixture-model-3', 'fixture-model-1']);
});

test('App Server stronger-route goal_finish is deferred until model one verifies the paired takeover result', { timeout: 15_000 }, async t => {
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) return finishCalls(res, ['request_model_assistance'], [{ reason: '需要协助当前实现', evidence: '当前片段的实际证据' }], 'goal-assist');
    finishCalls(res, ['goal_finish'], [{ status: 'completed', summary: body.model === 'fixture-model-1' ? '模型1核验后完成' : '较强模型提交', evidence: '已核对实际结果' }], 'finish-' + index);
  });
  const controls = handoffFixture(gateway);
  const result = await getEngine()({ executable, messages: history, connection: controls.connections.main, goal: {}, autoHandoff: controls.autoHandoff,
    takeExecution: controls.takeExecution, tools: [], executeTool: async () => { throw Error('No business effect expected'); } });
  assert.deepEqual(gateway.requests.map(item => item.body.model), ['fixture-model-1', 'fixture-model-3', 'fixture-model-1']);
  assert.equal(result.goalStatus, 'completed');
  assert.equal(result.goalSummary, '模型1核验后完成');
  assert.match(JSON.stringify(gateway.requests.at(-1).body.messages), /requires_mode_one_review/);
});

test('App Server honors the team tool gate before dispatch and does not count a deferred write as implementation', { timeout: 15_000 }, async t => {
  let dispatches = 0, inspected = 0, recorded = 0;
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) return finishCalls(res, ['write_file'], [{ path: 'blocked.txt' }], 'team-block');
    assert.equal(JSON.parse(body.messages.at(-1).content).requires_advisor_review, true);
    finishText(res, '子任务仍待完成，未写入文件');
  });
  const result = await getEngine()(gateway.options(1, { tools: [writeHandoffTool], executeTool: async () => { dispatches++; return { ok: true }; },
    team: { beforeTool: async () => { inspected++; return { ok: false, requires_advisor_review: true, reason: '子任务仍在运行' }; },
      afterTool: async () => { recorded++; return null; } } }));
  assert.equal(inspected, 1);
  assert.equal(recorded, 1);
  assert.equal(dispatches, 0);
  assert.equal(result.text, '子任务仍待完成，未写入文件');
});


const longAuthoredHistory = () => [history[0],
  { role: 'user', content: 'Previous authorized project notes. '.repeat(500) },
  { role: 'assistant', content: 'Earlier confirmed task facts and pending work. '.repeat(500) },
  { role: 'user', content: 'CURRENT INPUT remains exact\nwith its original formatting.' },
  { role: 'assistant', content: 'FROZEN CANDIDATE remains exact.' },
  { role: 'user', content: 'CONTINUE using the frozen candidate.' },
];

test('App Server native gateway retry preserves the exact history and real tool result without replaying the tool', { timeout: 20_000 }, async t => {
  const messages = longAuthoredHistory(), contexts = [], events = [];
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) return finishCalls(res, ['read_file'], [{ path: 'sample.txt' }], 'retry-read');
    if (index === 2) { res.writeHead(524); return res.end('gateway timeout'); }
    assert.equal(index, 3);
    assert.deepEqual(body.messages, gateway.requests[1].body.messages);
    assert.deepEqual(body.messages.slice(-5, -2), messages.slice(-3));
    assert.deepEqual(JSON.parse(body.messages.at(-1).content), { ok: true, content: 'EXACT LIVE TOOL RESULT\n' });
    finishText(res, 'Completed after Codex retry');
  });
  let reads = 0;
  const result = await getEngine()(gateway.options(1, { messages, tools: [readTool],
    executeTool: async () => { reads++; return { ok: true, content: 'EXACT LIVE TOOL RESULT\n' }; },
    onContext: value => contexts.push(value), emit: event => events.push(event) }));
  assert.equal(reads, 1);
  assert.equal(gateway.requests.length, 3);
  assert.equal(result.text, 'Completed after Codex retry');
  assert.ok(!events.some(event => event.type.startsWith('context-compact')));
  assert.ok(contexts.some(value => JSON.stringify(value).includes(messages[1].content)));
});

test('App Server retries an HTTP 200 stream reset after a tool without replaying the tool or keeping the failed draft', { timeout: 20_000 }, async t => {
  const messages = longAuthoredHistory(), events = [];
  const draft = 'abandoned partial answer';
  let interrupted, reads = 0;
  const gateway = await fixture(t, (res, _body, index) => {
    if (index === 1) {
      startStream(res);
      emitChoice(res, { content: 'Committed before the tool. ' });
      emitChoice(res, { tool_calls: [call('read_file')] }, 'tool_calls');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (index === 2) {
      interrupted = res;
      startStream(res);
      emitChoice(res, { reasoning_content: 'Working on the tool result' });
      emitChoice(res, { content: draft });
      return;
    }
    finishText(res, 'Completed after the stream reset');
  });
  const result = await getEngine()(gateway.options(1, { messages, tools: [readTool],
    executeTool: async () => { reads++; return { ok: true, content: 'EXACT LIVE TOOL RESULT\n' }; },
    emit: event => {
      events.push(event);
      // The real CLI has it in its draft before the socket closes without a terminal chunk.
      if (event.type === 'delta' && event.text.includes(draft)) interrupted.destroy();
    } }));
  assert.equal(reads, 1);
  assert.equal(gateway.requests.length, 3);
  assert.deepEqual(gateway.requests[2], gateway.requests[1]);
  assert.deepEqual(gateway.requests[2].body.messages.slice(-5, -2), messages.slice(-3));
  assert.deepEqual(JSON.parse(gateway.requests[2].body.messages.at(-1).content), { ok: true, content: 'EXACT LIVE TOOL RESULT\n' });
  assert.equal(result.text, 'Committed before the tool. Completed after the stream reset');
  assert.ok(events.some(event => event.type === 'replace-content' && event.text === 'Committed before the tool. '));
  const failed = events.find(event => event.type === 'request-metrics' && event.status === 'failed');
  assert.equal(failed?.httpStatus, 200);
  assert.match(failed?.networkErrorCode || '', /UND_ERR_SOCKET|ECONNRESET/);
});

test('App Server follows the native Codex stream outcomes without leaking upstream text', { timeout: 45_000 }, async t => {
  const marker = 'fixture-credential-1 net::ERR_CONNECTION_RESET PRIVATE_UPSTREAM_DETAIL';
  const streamError = code => res => {
    startStream(res); emitChoice(res, { content: 'draft before the provider failure' });
    res.end('data: ' + JSON.stringify({ error: { code, message: marker } }) + '\n\n');
  };
  const corrupt = res => { startStream(res); res.end('data: {broken ' + marker + '\n\n'); };
  const scenarios = [
    ['chat', res => { startStream(res); res.write('data: {broken ' + marker + '\n\n'); emitChoice(res, { content: 'valid after malformed frame' });
      emitChoice(res, {}, 'stop'); res.end('data: [DONE]\n\n'); }, 1, 'valid after malformed frame'],
    ['chat', corrupt, 2, 'second attempt'],
    ['chat', streamError('server_error'), 2, 'second attempt'],
    ['chat', streamError('server_is_overloaded'), 1, /模型服务返回错误.*HTTP 200/],
    ['chat', streamError('insufficient_quota'), 1, /模型服务返回错误.*HTTP 200/],
    ['responses', res => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('invalid json ' + marker); }, 2, 'second attempt'],
    ['anthropic', res => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ stop_reason: marker })); }, 2, 'second attempt'],
  ];
  for (const [apiProtocol, first, expectedRequests, expected] of scenarios) {
    const events = [];
    const gateway = await fixture(t, (res, _body, index) => {
      if (index === 1) return first(res);
      if (apiProtocol === 'chat') return finishText(res, 'second attempt');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(apiProtocol === 'responses' ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'second attempt' }] }] }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'second attempt' }] }));
    });
    const flight = getEngine()(gateway.options(1, { connection: { apiProtocol }, emit: event => events.push(event) }));
    if (expected instanceof RegExp) await assert.rejects(flight, error => { assert.match(error.message, expected); return true; });
    else assert.equal((await flight).text, expected);
    assert.equal(gateway.requests.length, expectedRequests);
    if (expectedRequests > 1) {
      assert.deepEqual(gateway.requests[0], gateway.requests[1]);
      assert.ok(events.some(event => event.phase === 'retry' && event.retryIndex === 1 && event.retryLimit === 5));
    }
    if (expected instanceof RegExp) assert.ok(events.some(event => event.type === 'replace-content' && !event.text));
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE_UPSTREAM_DETAIL|fixture-credential/);
  }
});

test('exhausted malformed responses keep the Codex retry budget and report a redacted format error', { timeout: 45_000 }, async t => {
  const events = [];
  const gateway = await fixture(t, res => { startStream(res); res.end('data: {invalid PRIVATE_FIXTURE_DATA\n\n'); });
  await assert.rejects(getEngine()(gateway.options(1, { emit: event => events.push(event) })), error => {
    assert.match(error.message, /响应格式无效/);
    assert.doesNotMatch(error.message, /PRIVATE_FIXTURE_DATA/);
    return true;
  });
  assert.equal(gateway.requests.length, 6, 'Codex default: the original request and five reconnects');
  assert.deepEqual(events.filter(event => event.phase === 'retry').map(event => event.retryIndex), [1, 2, 3, 4, 5]);
});

test('App Server lifecycle operations cannot satisfy an implementation request without verified child writes', { timeout: 20_000 }, async t => {
  const tools = ['subagent_message', 'subagent_followup', 'subagent_resume', 'subagent_cancel'].map(name => ({ type: 'function', function: { name, description: name,
    parameters: { type: 'object', properties: {}, additionalProperties: false } } }));
  let dispatches = 0;
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) return finishCalls(res, tools.map(tool => tool.function.name), tools.map(() => ({})), 'lifecycle');
    finishText(res, 'Only requested child lifecycle work; no verified implementation effect.');
  });
  await assert.rejects(getEngine()(gateway.options(1, { tools, requireToolAction: true, executeTool: async () => { dispatches++; return { ok: true, status: 'running' }; } })), /实施请求没有成功执行实施操作/);
  assert.equal(dispatches, 4);
  assert.equal(gateway.requests.length, 4);
});


test('real App Server uses AGENTS-authored instructions without a persistent or inherited CLI home', { timeout: 25_000 }, async t => {
  const childProcess = require('node:child_process'), local = require('node:fs');
  const realSpawn = childProcess.spawn, enginePath = require.resolve('../electron/app-server-engine.cjs');
  const previous = require.cache[enginePath], previousHome = process.env.CODEX_HOME;
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-outside-config-'));
  await fs.writeFile(path.join(outside, 'config.toml'), 'model_provider="outside-config-must-not-load"\n');
  await fs.writeFile(path.join(outside, 'AGENTS.md'), 'OUTSIDE_RULE_MUST_NOT_LEAK');
  process.env.CODEX_HOME = outside;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previousHome;
    delete require.cache[enginePath]; if (previous) require.cache[enginePath] = previous;
    await fs.rm(outside, { recursive: true });
  });
  delete require.cache[enginePath];
  const launches = [];
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    if (file === executable && args[0] === 'app-server') {
      const configPath = path.join(options.env.HOME, '.codex', 'config.toml');
      launches.push({ env: { ...options.env }, cwd: options.cwd, configPath,
        config: local.existsSync(configPath) ? require('@iarna/toml').parse(local.readFileSync(configPath, 'utf8')) : null });
    }
    return realSpawn(file, args, options);
  });
  const messages = [{ role: 'system', content: 'AGENTS-authored exact rule: 本项目仅使用已加载规则。' }, history.at(-1)];
  const gateway = await fixture(t, res => finishText(res, 'authored answer\n'));
  const result = await getEngine()(gateway.options(1, { messages }));
  assert.equal(result.text, 'authored answer\n');
  assert.equal(launches.length, 1);
  const launch = launches[0];
  assert.equal(launch.env.CODEX_HOME, path.join(launch.env.HOME, '.codex'), 'The Windows CLI override is internal and request-local, not a user configuration root');
  assert.notEqual(launch.env.CODEX_HOME, outside);
  assert.equal(path.dirname(launch.env.HOME), await fs.realpath(os.tmpdir()));
  assert.ok(path.basename(launch.env.HOME).startsWith('scodex-app-engine-'));
  assert.equal(launch.env.HOME, launch.env.USERPROFILE);
  assert.equal(launch.cwd, path.join(launch.env.HOME, 'workspace'));
  assert.notEqual(launch.env.HOME, outside);
  assert.equal(launch.config.model_provider, 'scodex_bridge');
  assert.equal(launch.config.project_doc_max_bytes, 0, 'Only the Scodex AGENTS loader supplies work rules');
  assert.equal(launch.config.features.shell_tool, false);
  assert.equal(launch.config.features.hooks, false);
  assert.equal(launch.config.features.plugins, false);
  assert.deepEqual(gateway.requests[0].body.messages, messages);
  assert.equal(JSON.stringify(gateway.requests).includes('OUTSIDE_RULE_MUST_NOT_LEAK'), false);
  assert.equal(local.existsSync(launch.env.HOME), false, 'Remove only the exited request-local runtime');
  assert.equal(await fs.readFile(path.join(outside, 'AGENTS.md'), 'utf8'), 'OUTSIDE_RULE_MUST_NOT_LEAK');
});


test('ordinary App Server uses Codex retry semantics instead of the legacy workbench request timers', { timeout: 20_000 }, async t => {
  const gateway = await fixture(t, async (res, _body, step) => {
    await new Promise(resolve => setTimeout(resolve, 90));
    if (step === 1) { res.writeHead(524); res.end('synthetic gateway delay'); }
    else finishText(res, 'native retry succeeded');
  });
  const result = await getEngine()(gateway.options(1, { connection: { requestTimeouts: { headersMs: 10, chunkMs: 10, sseIdleMs: 10, totalMs: 15 } } }));
  assert.equal(result.text, 'native retry succeeded');
  assert.equal(gateway.requests.length, 2);
});

test('ordinary App Server accepts a provider response and stdio item above the old adapter byte caps', { timeout: 40_000 }, async t => {
  const value = 'x'.repeat(9 * 1024 * 1024);
  const gateway = await fixture(t, res => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'completed', output: [{ type:'message', content:[{ type:'output_text', text:value }] }] }));
  });
  const result = await getEngine()(gateway.options(1, { connection: { apiProtocol: 'responses' } }));
  assert.equal(result.text.length, value.length);
  assert.equal(result.text.at(-1), 'x');
  assert.equal(gateway.requests.length, 1);
});

test('separate ordinary App Server threads can overlap without mixing routes, credentials or input', { timeout: 25_000 }, async t => {
  const arrived = Promise.withResolvers();
  let overlapping = false;
  const gateway = await fixture(t, async (res, body, step) => {
    if (step === 2) { overlapping = true; arrived.resolve(); }
    await arrived.promise;
    finishText(res, body.model);
  });
  const output = await Promise.all([1, 2].map(lane => getEngine()(gateway.options(lane, { messages: [history[0], { role: 'user', content: 'input-' + lane }] }))));
  assert.equal(overlapping, true);
  assert.deepEqual(output.map(result => result.text), ['fixture-model-1', 'fixture-model-2']);
  for (const { authorization, body } of gateway.requests) {
    const lane = Number(body.model.at(-1));
    assert.equal(authorization, 'Bearer fixture-credential-' + lane);
    assert.equal(body.messages.at(-1).content, 'input-' + lane);
  }
});


test('explicit goal is scheduled by Codex and observes its three-turn blocked audit before host closure', { timeout: 30_000 }, async t => {
  const resultText = { status: 'blocked', summary: '等待必需输入', evidence: '输入文件未配置；无法生成可验证结果。' };
  const gateway = await fixture(t, (res, _body, step) => {
    if (step === 2 || step === 4) return finishText(res, '保持目标运行，当前轮发现同一阻塞。');
    if (step <= 5) return finishCall(res, 'blocked_audit_' + step, 'goal_finish', resultText);
    return finishText(res, 'unexpected request after confirmed closure');
  });
  const result = await getEngine()(gateway.options(1, { goal: { objective: '处理已授权的本机输入' } }));
  assert.equal(result.goalStatus, 'blocked');
  assert.equal(gateway.requests.length, 5);
  for (const index of [0, 2, 4]) assert.match(gateway.requests[index].body.messages.at(-1).content,
    /Continue working toward the active thread goal[\s\S]*处理已授权的本机输入/);
  assert.match(JSON.parse(gateway.requests[1].body.messages.at(-1).content).error, /3 个连续目标回合/);
  assert.match(JSON.parse(gateway.requests[3].body.messages.at(-1).content).error, /3 个连续目标回合/);
});


test('a Codex goal token budget stops the native goal without asserting completion', { timeout: 25_000 }, async t => {
  const gateway = await fixture(t, (res, _body, step) => {
    assert.equal(step, 1);
    startStream(res);
    emitChoice(res, { content: '阶段说明，不是完成证据。' }, 'stop');
    res.end('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 } }) + '\n\ndata: [DONE]\n\n');
  });
  const result = await getEngine()(gateway.options(1, { goal: { objective: '验证原生令牌预算', tokenBudget: 20 } }));
  assert.equal(result.goalStatus, 'paused');
  assert.match(result.goalSummary, /令牌预算.*不能报告完成/);
  assert.equal(gateway.requests.length, 1);
});

test('App Server execution-only tasks accept real verification or explicit commands without file mutations', { timeout: 25_000 }, async t => {
  for (const [toolActionRequirement, command] of [['verify', 'node --test result.test.cjs'], ['command', 'node --version']]) {
    const gateway = await fixture(t, (res, _body, index) => {
      if (index === 1) return finishCalls(res, ['run_command'], [{ command }], 'execution-only');
      finishText(res, '指定命令已执行并核对终态。');
    });
    const result = await getEngine()(gateway.options(1, { requireToolAction: true, toolActionRequirement,
      tools: [{ type: 'function', function: { name: 'run_command', description: 'Run a command',
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } } }],
      executeTool: async () => ({ ok: true, exitCode: 0 }) }));
    assert.equal(result.text, '指定命令已执行并核对终态。');
    assert.equal(gateway.requests.length, 2);
  }
});

test('App Server execution-only verification rejects a successful query or a failed test', { timeout: 25_000 }, async t => {
  for (const [command, exitCode] of [['Get-ChildItem .', 0], ['node --test result.test.cjs', 1]]) {
    const gateway = await fixture(t, (res, _body, index) => {
      if (index === 1) return finishCalls(res, ['run_command'], [{ command }], 'execution-only-failure');
      finishText(res, '已完成。');
    });
    await assert.rejects(getEngine()(gateway.options(1, { requireToolAction: true, toolActionRequirement: 'verify',
      tools: [{ type: 'function', function: { name: 'run_command', description: 'Run a command',
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } } }],
      executeTool: async () => ({ ok: exitCode === 0, exitCode }) })), /没有成功执行/);
    assert.equal(gateway.requests.length, 4);
  }
});


test('App Server provider uses one shared five-reconnect budget for explicit rate-limit rejections', { timeout: 25000 }, async t => {
  const { createModelRecovery } = require('../electron/model-recovery.cjs');
  const delays = [], events = [], recovery = createModelRecovery({ retryLimit: 5, random: () => 0.5, sleep: async ms => delays.push(ms) });
  const gateway = await fixture(t, (res, _body, index) => {
    if (index <= 5) { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '2' }); res.end(JSON.stringify({ error: { message: 'fixture rate limit' } })); }
    else finishText(res, '恢复后完成');
  });
  const result = await getEngine()(gateway.options(1, { connection: { recovery, retryLimit: 5 }, emit: event => events.push(event) }));
  assert.equal(result.text, '恢复后完成'); assert.equal(gateway.requests.length, 6);
  assert.deepEqual(delays, [2000, 2000, 4000, 8000, 16000]);
  assert.deepEqual(events.filter(event => event.phase === 'retry').map(event => event.retryIndex), [1, 2, 3, 4, 5]);
  assert.equal(recovery.snapshot().retryIndex, 5);
});

test('native App Server uses host recovery for typed overload and never replays text-only or already-started service errors', { timeout: 35000 }, async t => {
  for (const scenario of ['typed', 'unknown', 'partial']) await t.test(scenario, async t => {
    const { createModelRecovery } = require('../electron/model-recovery.cjs');
    const events = [], recovery = createModelRecovery({ sleep: async () => {} });
    const gateway = await fixture(t, (res, _body, index) => {
      if (index > 1) return finishText(res, '独立 CLI 恢复完成。');
      startStream(res);
      if (scenario === 'partial') emitChoice(res, { content: '已收到片段。' });
      res.end('data: ' + JSON.stringify({ error: { ...(scenario !== 'unknown' && { code: 'server_is_overloaded' }),
        message: 'Upstream service temporarily unavailable' } }) + '\n\n');
    });
    const work = getEngine()(gateway.options(1, { connection: { recovery, retryLimit: 9 }, emit: event => events.push(event) }));
    if (scenario === 'typed') assert.equal((await work).text, '独立 CLI 恢复完成。');
    else await assert.rejects(work, error => /本轮未自动重发/.test(error.message));
    assert.equal(gateway.requests.length, scenario === 'typed' ? 2 : 1);
    assert.equal(recovery.snapshot().retriesStarted, Number(scenario === 'typed'));
    const failures = events.filter(event => event.type === 'request-metrics' && event.status === 'failed');
    assert.equal(failures[0].requestResult, scenario === 'typed' ? 'rejected' : 'incomplete');
    assert.equal(failures[0].recoveryStopReason, scenario === 'typed' ? undefined : 'retry-unsafe');
  });
});

test('App Server switches during Retry-After without resending or replaying a confirmed write', { timeout: 20000 }, async t => {
  const { createModelRecovery } = require('../electron/model-recovery.cjs');
  const recovery = createModelRecovery();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-switch-check-'));
  const target = path.join(dir, 'once.txt');
  t.after(async () => { await fs.rm(target, { force: true }); await fs.rmdir(dir); });
  let takeoverAt;
  const gateway = await fixture(t, (res, body, index) => {
    if (index === 1) return finishCalls(res, ['write_file'], [{ path: 'once.txt' }], 'before-switch');
    if (index === 2) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '5' });
      return res.end(JSON.stringify({ error: { message: 'fixture rate limit' } }));
    }
    if (body.model === 'fixture-model-2') {
      takeoverAt = performance.now();
      assert.ok(body.messages.some(item => item.role === 'tool' && item.content.includes('saved-fixture-write')));
      return finishText(res, '新模型接续完成');
    }
    finishText(res, '旧模型重新发送');
  });
  const listeners = new Set();
  let pending, backoff;
  const result = await getEngine()(gateway.options(1, {
    connection: { recovery, retryLimit: 5 }, tools: [writeHandoffTool],
    executeTool: async () => { await fs.appendFile(target, 'once\n'); return { ok: true, evidence: 'saved-fixture-write' }; },
    emit(event) {
      if (backoff || event.phase !== 'retry') return;
      backoff = { ...event, at: performance.now() };
      pending = { connection: { ...gateway.options(2).connection, recovery, retryLimit: 5 } };
      for (const listener of listeners) listener();
    },
    subscribeExecution(listener) {
      listeners.add(listener);
      if (pending) listener();
      return () => listeners.delete(listener);
    },
    async takeExecution() { const next = pending; pending = undefined; return next; },
  }));
  assert.equal(await fs.readFile(target, 'utf8'), 'once\n');
  assert.deepEqual(gateway.requests.map(request => request.body.model), ['fixture-model-1', 'fixture-model-1', 'fixture-model-2']);
  assert.equal(backoff.delayMs, 5000);
  assert.ok(takeoverAt - backoff.at < backoff.delayMs);
  assert.equal(recovery.snapshot().retryIndex, 1);
  assert.equal(listeners.size, 0);
  assert.match(result.text, /新模型接续完成/u);
  assert.doesNotMatch(result.text, /旧模型重新发送/u);
});
