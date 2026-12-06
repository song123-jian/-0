// Loopback fixture for the production renderer, preload, main process and model runtime.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { EXECUTION_FIELDS, MODEL_TIMEOUT_LABELS } = require('../electron/model-execution-policy.cjs');
const { wait } = require('./agent-workflow-ui.cjs');

const json = JSON.stringify;
const evidenceFile = 'execution-evidence.txt', targetFile = 'execution-output.js';
const defaults = Object.fromEntries(Object.entries(EXECUTION_FIELDS).map(([key, v]) => [key, v.default]));
const durations = { responseHeaderTimeoutSec: 1, responseChunkTimeoutSec: 2, sseIdleTimeoutSec: 1, subagentStallTimeoutSec: 3 };
const title = '路由管控', save = '.model-form-footer .model-save-button';
const limits = '#model-execution-title + .model-name-row input';
const field = id => '#model-execution-' + id;
const score = n => ({ correctness: n, consistency: n, evidence: n, constraints: n, verifiability: n, risk: n });
const full = (res, message) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }));
};
const tool = (res, name, args) => full(res, { content: '', tool_calls: [{ id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: json(args) } }] });
const frame = (delta, finish_reason = null) => 'data: ' + json({ choices: [{ delta, finish_reason }] }) + '\n\n';
const candidateText = role => `${role} candidate: write, then inspect ${targetFile}.`;

function createExecutionService() {
  const records = [], errors = [];
  let active = 0, peak = 0, failures = 0, resumeReads = 0, resumeStarted = false;
  async function handle(req, res) {
    const id = req.url.split('/')[2], route = MODEL_MODES.find(mode => mode.id === id);
    assert.ok(route);
    const { role } = route;
    assert.equal(req.headers.authorization, `Bearer local-execution-key-${id}`);
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.model, id + '-execution-fixture');
    const text = body.messages.map(item => typeof item.content === 'string' ? item.content : '').join('\n');
    const last = body.messages.at(-1).content;
    const system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
    if (id === 'subagent' && body.tools?.some(item => item.function.name === 'connection_probe')) {
      assert.equal(body.reasoning_effort, 'max'); assert.equal(last, '你好'); assert.equal(body.stream, true);
      records.push({ scenario: 'HTTP2', id, stage: 'probe' });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end(frame({ content: '你好' }, 'stop') + 'data: [DONE]\n\n');
    }
    const scenario = text.match(/EXEC_(RESUME|LONG|HEADERS|CHUNK|IDLE|CANCEL|TOTAL|STALL|CHILD|HTTP2)\b/)?.[1];
    assert.ok(scenario, 'Unclassified test request');
    const stage = system.includes('平等、独立处理同一任务') ? 'candidate' : system.includes('的独立方案评分者') ? 'scores' : system.includes('复审自己原始方案') ? 'review' : 'answer';
    const record = { scenario, id, stage, began: Date.now() };
    records.push(record);
    const sse = () => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); };
    const main = id === 'main';
    if (scenario === 'CHILD' && !main) {
      assert.equal(id, 'subagent');
      assert.ok(!body.tools.some(item => ['write_file', 'subagent_start'].includes(item.function.name)));
      if (last.includes('HOLD')) {
        record.child = 'hold'; sse(); res.write(frame({ content: 'saved-child-partial' }));
        const timer = setInterval(() => res.write(': heartbeat\n\n'), 100);
        res.on('close', () => { clearInterval(timer); record.closed = Date.now(); });
        return;
      }
      record.child = last.includes('FOLLOWUP') ? 'followup' : 'queued';
      if (record.child === 'followup') assert.match(text, /saved-child-partial/);
      return full(res, { content: 'fixture-child-' + record.child + '-done' });
    }
    if (scenario === 'CHILD') {
      assert.ok(body.tools.some(item => item.function.name === 'subagent_start'));
      const steps = body.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
      assert.ok(steps.every(item => item.ok !== false));
      const start = variant => tool(res, 'subagent_start', { task: 'EXEC_CHILD ' + variant, mode: 'analysis' });
      const waitTask = id => tool(res, 'subagent_wait', { task_id: id, wait_ms: 5_000 });
      if (!steps.length) return start('HOLD');
      if (steps.length === 1) return start('QUEUED');
      if (steps.length === 2) { assert.equal(steps[1].status, 'queued'); return waitTask(steps[0].id); }
      if (steps.length === 3) {
        assert.equal(steps[2].status, 'error'); assert.match(steps[2].error, /没有有效进展/);
        assert.equal(steps[2].result, 'saved-child-partial'); return waitTask(steps[1].id);
      }
      if (steps.length === 4) {
        assert.equal(steps[3].status, 'complete'); assert.equal(steps[3].result, 'fixture-child-queued-done');
        return tool(res, 'subagent_resume', { task_id: steps[0].id, task: 'EXEC_CHILD FOLLOWUP' });
      }
      if (steps.length === 5) return waitTask(steps[0].id);
      assert.equal(steps[5].status, 'complete'); assert.equal(steps[5].result, 'fixture-child-followup-done');
      return full(res, { content: 'delegate completed' });
    }
    if (scenario === 'HEADERS' || scenario === 'CANCEL') return;
    if (scenario === 'CHUNK') { sse(); res.write(frame({ reasoning_content: 'first data block' })); return; }
    if (scenario === 'IDLE' || scenario === 'TOTAL' || scenario === 'LONG' && stage === 'candidate' && main) {
      sse();
      // Long run also receives real progress. Heartbeats only preserve transport liveness.
      res.write(scenario === 'IDLE' ? ': heartbeat\n\n' : frame({ reasoning_content: 'fixture progress' }));
      const timer = setInterval(() => {
        if (scenario === 'LONG' && Date.now() - record.began >= 121_000) return res.end(frame({ content: candidateText(role) }, 'stop'));
        res.write(scenario === 'IDLE' ? ': heartbeat\n\n' + frame({}) : frame({ reasoning_content: 'fixture progress' }));
      }, scenario === 'LONG' ? 300 : 100);
      res.on('close', () => { clearInterval(timer); record.closed = Date.now(); });
      return;
    }
    if (scenario === 'STALL' && stage === 'candidate' && main) { sse(); res.write(': paused stream\n\n'); return; }
    if (stage === 'candidate') {
      assert.ok(!body.tools.some(item => ['write_file', 'run_command'].includes(item.function.name)));
      const toolResults = body.messages.filter(item => item.role === 'tool');
      if (scenario === 'HTTP2' && !main) {
        assert.equal(id, 'subagent'); assert.equal(body.reasoning_effort, 'max'); assert.equal(body.stream, true);
        sse();
        if (!toolResults.length) return res.end(frame({ tool_calls: [{ index: 0, id: 'call_' + randomUUID(), type: 'function',
          function: { name: 'read_file', arguments: json({ path: evidenceFile }) } }] }, 'tool_calls') + 'data: [DONE]\n\n');
        assert.equal(toolResults.length, 1);
        assert.match(toolResults[0].content, /execution-checkpoint-seed/);
        return res.end(frame({ content: candidateText(role) }, 'stop') + 'data: [DONE]\n\n');
      }
      if (scenario === 'RESUME' && main) {
        if (!resumeReads) { resumeReads++; return tool(res, 'read_file', { path: evidenceFile }); }
        if (!failures) {
          assert.match(toolResults.at(-1)?.content || '', /execution-checkpoint-seed/);
          failures++;
          sse(); res.end(frame({ content: 'unfinished-draft-592' }));
          return;
        }
        assert.match(last, /未完成草稿.*\nunfinished-draft-592/);
        assert.match(last, /"tool":"read_file".*execution-checkpoint-seed/);
        assert.ok(!text.includes(candidateText('explorer')), 'Other lanes must stay private');
        assert.equal(toolResults.length, 0, 'Complete read pair is data, not a pending call');
        if (!resumeStarted) { failures++; res.writeHead(503); res.end('{}'); return; }
        return full(res, { content: candidateText(role) });
      }
      if (scenario === 'RESUME') {
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, 80)); active--;
      }
      return full(res, { content: candidateText(role) });
    }
    if (stage === 'scores') return full(res, { content: json({ evaluations: [{ proposalId: role, scores: score(['RESUME', 'HTTP2'].includes(scenario) ? 10 : 0), critique: 'fixture' }] }) });
    if (stage === 'review') return full(res, { content: json({ scores: score(10), summary: '已核对', findings: [] }) });
    if (scenario === 'RESUME' || scenario === 'HTTP2') {
      assert.ok(main && (scenario === 'HTTP2' || resumeStarted), 'Unexpected implementation route or stage');
      const steps = body.messages.filter(item => item.role === 'tool');
      if (!steps.length) return tool(res, 'register_implementation_plan', { fragments: [{ id: 'exec-test', owner: role, title: '验收输出', source: candidateText(role), files: [targetFile] }] });
      if (steps.length === 1) return tool(res, 'write_file', { path: targetFile, expected_hash: 'new', content: 'export const ok = true;\n', plan_fragment: 'exec-test' });
    }
    full(res, { content: 'SCODEX-EXECUTION-ACCEPTANCE' });
  }
  return { handle, records, errors, resume: () => { resumeStarted = true; }, counts: () => ({ peak, failures, resumeReads }) };
}

async function runExecutionUi({ evalPage, click, settings, restart, check, workspace, server, service, key, command, delegation, http2Fallback, skipLong }) {
  const numberValues = () => evalPage(`Object.fromEntries([...document.querySelectorAll(${json(limits)})].map(e=>[e.id.replace('model-execution-',''),Number(e.value)]))`);
  const config = () => evalPage('window.scodex.getModelConnection()');
  const saveConfig = (value) => evalPage(`window.scodex.saveModelConnection(${json(value)})`);
  const routeTab = () => click('.model-config-tabs [role=tab]', title);
  const entered = async (id, value) => {
    await click(field(id));
    await command('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await command('Input.insertText', { text: String(value) });
    await key('Tab', 9);
    await wait(async () => (await numberValues())[id] === value, id);
  };
  await fs.writeFile(path.join(workspace, evidenceFile), 'execution-checkpoint-seed\n', { flag: 'wx' });
  const configured = { ...(await config()), retryLimit: 6, multiModelEnabled: true };
  for (const { id } of MODEL_MODES) {
    const address = `http://127.0.0.1:${server.address().port}/execution/${id}/v1`, model = id + '-execution-fixture';
    const enabled = !http2Fallback || ['main', 'subagent'].includes(id);
    for (const [key, v] of Object.entries({ baseUrl: address, model, models: [model], toolProtocol: 'native', routeEnabled: enabled, independentEnabled: enabled })) configured[modeField(id, key)] = v;
    configured[id === 'main' ? 'apiKey' : id + 'ApiKey'] = 'local-execution-key-' + id;
  }
  if (http2Fallback) configured.subagentReasoningEffort = 'max';
  await saveConfig(configured);
  if (http2Fallback) return check('Model 2 short probe, HTTP/2 fallback and independent completion', async () => {
    await restart();
    await settings(); await click('.model-config-tabs [role=tab]', '模型2');
    await click('[aria-label="测试模型2连接"]');
    const probeStatus = await wait(() => evalPage(`(() => {
      const text = document.querySelector('.model-config-panel:not([hidden]) .model-actions + [role=status]')?.textContent;
      return text?.startsWith('连接') && text;
    })()`), 'Model 2 short probe', 50000);
    assert.match(probeStatus, /^连接成功（短请求） · HTTP 200/);
    assert.match(probeStatus, /系统网络 · 原生调用 · max/);
    assert.deepEqual(service.records, [{ scenario: 'HTTP2', id: 'subagent', stage: 'probe' }]);
    await click('[aria-label="主页"]'); await click('.reference-new-chat');
    await evalPage(`(() => {
      const events = window.__scodexHttp2Events = [];
      const off = window.scodex.onChatEvent(event => {
        events.push(event);
        if (['complete', 'error', 'cancelled'].includes(event.type)) off();
      });
    })()`);
    await click('[aria-label="输入工作内容"]');
    await command('Input.insertText', { text: `请核对项目资料后实施代码修改：新建 ${targetFile}。EXEC_HTTP2` });
    await click('[aria-label="发送消息"]');
    const events = await wait(() => evalPage(`['complete', 'error', 'cancelled'].includes(window.__scodexHttp2Events.at(-1)?.type) && window.__scodexHttp2Events`), 'HTTP/2 task terminal event', 40000);
    assert.equal(events.at(-1).type, 'complete', events.at(-1).message);
    await wait(() => evalPage('document.querySelector(".message-list")?.innerText.includes("SCODEX-EXECUTION-ACCEPTANCE")'), 'Completed response in the chat');
    const operations = events.flatMap(item => item.operation ? [item.operation] : []);
    const fallback = operations.filter(op => op.name === 'independent_network_transport' && op.title.startsWith('模型2'));
    assert.equal(fallback.length, 1);
    assert.match(fallback[0].detail, /系统网络通道失败（ERR_HTTP2_PROTOCOL_ERROR），本次请求尝试直连备用通道/);
    const lane = operations.filter(op => op.name === 'independent_model' && op.title.startsWith('模型2'));
    assert.ok(lane.filter(op => op.status === 'running').every(op => op.detail.includes('第 1/10 次尝试')));
    assert.equal(lane.at(-1)?.status, 'succeeded');
    const candidate = JSON.parse(lane.at(-1).output);
    assert.equal(candidate.model, 'subagent-execution-fixture');
    assert.deepEqual(candidate.evidence.map(item => [item.path, item.ok]), [[evidenceFile, true]]);
    for (const name of ['independent_read_file', 'write_file']) assert.equal(operations.filter(op => op.name === name && op.status === 'succeeded').length, 1, name);
    assert.equal(await fs.readFile(path.join(workspace, targetFile), 'utf8'), 'export const ok = true;\n');
    assert.equal(service.records.filter(item => item.id === 'subagent' && item.stage === 'candidate').length, 2);
    assert.deepEqual(service.errors, []);
    return { probeStatus, injectedFault: 'ERR_HTTP2_PROTOCOL_ERROR before headers', fallback: fallback[0].detail, candidate: candidate.model, candidateAttempt: 1, readCount: 1, writeCount: 1, taskCompleted: true };
  });
  if (delegation) return check('Actual delegated queue, stall and partial follow-up', async () => {
    await saveConfig({ ...(await config()), subagentMaxConcurrent: 1, responseChunkTimeoutSec: 6, sseIdleTimeoutSec: 6, subagentStallTimeoutSec: 1 });
    const events = await evalPage(`(async()=>{
      const requestId=crypto.randomUUID(), events=[];
      let resolve; const terminal=new Promise(done=>{resolve=done});
      const off=window.scodex.onChatEvent(event=>{ if(event.requestId!==requestId) return; events.push(event); if(['complete','error','cancelled'].includes(event.type)) resolve(event); });
      try {await window.scodex.sendMessage({requestId,projectId:'fixture',mode:'code',executionEnabled:true,prompt:'协调两个有界子任务。EXEC_CHILD',messages:[]}); await terminal; return events;}
      finally {off();}
    })()`);
    assert.deepEqual(service.errors, []);
    assert.equal(events.at(-1).type, 'complete', events.at(-1).message);
    const children = service.records.filter(record => record.child);
    assert.deepEqual(children.map(record => record.child), ['hold', 'queued', 'followup']);
    assert.ok(children[1].began - children[0].began >= 850, 'queued work started before the configured stall');
    return { sharedLimit: 1, queued: true, timedOutChildPreservedPartial: true, resumedWithoutRerunningSibling: true };
  });
  await restart(); await settings(); await routeTab();
  await check('Six model labels, shared defaults, isolated role save and restart', async () => {
    assert.deepEqual(await evalPage('[...document.querySelectorAll(".model-route-row strong")].map(e=>e.textContent)'), MODEL_MODES.map(route => route.label));
    assert.deepEqual(await numberValues(), defaults);
    await entered('subagentMaxConcurrent', 1);
    await click('.model-config-tabs [role=tab]', '模型2');
    await click('.model-role-save', '保存模型2');
    await wait(() => evalPage('document.querySelector(".model-message[role=status]")?.textContent.includes("已单独保存")'), 'Role save');
    assert.equal((await config()).subagentMaxConcurrent, 2);
    await routeTab(); assert.equal((await numberValues()).subagentMaxConcurrent, 1);
    for (const [id, value] of Object.entries(durations)) await entered(id, value);
    await click(save);
    await wait(async () => (await config()).subagentMaxConcurrent === 1, 'Shared limits saved');
    await restart(); await settings(); await routeTab();
    assert.deepEqual(await numberValues(), { ...defaults, ...durations, subagentMaxConcurrent: 1 });
    assert.equal(await evalPage(`Array.from(document.querySelectorAll(${json(limits)})).every(e=>e.offsetWidth>0 && e.getBoundingClientRect().right<=innerWidth)`), true);
    return { defaults, persisted: await numberValues() };
  });

  await check('Ten attempts, only failed model resumes, no early write', async () => {
    await click('[aria-label="主页"]'); await click('.reference-new-chat');
    await click('[aria-label="输入工作内容"]');
    await command('Input.insertText', { text: `请核对项目资料后实施代码修改：新建 ${targetFile}。EXEC_RESUME` });
    await click('[aria-label="发送消息"]');
    await wait(() => evalPage('document.querySelector(".message-error")?.innerText.includes("未返回有效候选")'), 'Candidate attempts exhausted', 45000);
    assert.deepEqual(service.counts(), { peak: 1, failures: 10, resumeReads: 1 });
    await assert.rejects(fs.access(path.join(workspace, targetFile)), { code: 'ENOENT' });
    assert.equal(service.records.filter(item => item.scenario === 'RESUME' && item.stage === 'candidate' && item.id !== 'main').length, 5);
    service.resume(); await click('.continue-message');
    await wait(() => evalPage('document.querySelector(".message-list")?.innerText.includes("SCODEX-EXECUTION-ACCEPTANCE")'), 'Continued answer', 40000);
    assert.equal(await fs.readFile(path.join(workspace, targetFile), 'utf8'), 'export const ok = true;\n');
    assert.equal(service.records.filter(item => item.scenario === 'RESUME' && item.stage === 'candidate' && item.id !== 'main').length, 5);
    assert.deepEqual(service.errors, []);
    return { attempts: 10, peakQueuedCandidateRequests: 1, completedLanesNotRepeated: 5, completeReadPairResent: true, fileWrittenOnlyAfterContinuation: true };
  });

  const invoke = async (scenario, { candidate = false, cancel = false } = {}) => {
    await evalPage(`(()=>{
      const requestId=crypto.randomUUID(), events=[];
      const probe=window.__scodexExecutionProbe={events};
      const off=window.scodex.onChatEvent(event=>{
        if(event.requestId!==requestId) return;
        events.push(event);
        if (${cancel} && event.type==='phase' && event.phase==='waiting') void window.scodex.cancelMessage(requestId);
        if (['complete','error','cancelled'].includes(event.type)) { probe.terminal=true; off(); }
      });
      void window.scodex.sendMessage({ requestId, projectId:'fixture', prompt:${json(candidate ? `请实施代码修改并查对项目资料。EXEC_${scenario}` : `解释设置。EXEC_${scenario}`)},
        modelMode:'main', model:'main-execution-fixture', mode:${json(candidate ? 'code' : 'plan')}, executionEnabled:${candidate}, messages:[] })
        .then(()=>{probe.settled=true},error=>{probe.error=String(error);off()});
    })()`);
    const result = await wait(() => evalPage(`(()=>{const p=window.__scodexExecutionProbe;return p?.error || (p?.settled && p?.terminal) ? p : null})()`), scenario, scenario === 'LONG' ? 158_000 : 20_000);
    assert.equal(result.error, undefined, scenario);
    assert.ok(['complete', 'error', 'cancelled'].includes(result.events.at(-1)?.type), `${scenario} missing the terminal event`);
    return result.events;
  };
  const verifyTimeout = async (scenario, code) => {
    const events = await invoke(scenario);
    assert.equal(events.find(item => item.type === 'request-metrics')?.networkErrorCode, code, `${scenario}: ${events.at(-1)?.message || events.at(-1)?.type}`);
  };
  const withLimits = async values => saveConfig({ ...(await config()), ...values });
  await check('Separated header, transport gap, SSE idle and user stop in diagnostics', async () => {
    await withLimits({ responseChunkTimeoutSec: 1, sseIdleTimeoutSec: 2 });
    await verifyTimeout('HEADERS', 'MODEL_HEADERS_TIMEOUT');
    await verifyTimeout('CHUNK', 'MODEL_CHUNK_TIMEOUT');
    assert.equal((await invoke('CANCEL', { cancel: true })).at(-1).type, 'cancelled');
    await withLimits({ responseChunkTimeoutSec: 2, sseIdleTimeoutSec: 1 });
    await verifyTimeout('IDLE', 'MODEL_SSE_IDLE');
    await withLimits({ requestTotalTimeoutSec: 1 });
    await verifyTimeout('TOTAL', 'MODEL_REQUEST_TOTAL_TIMEOUT');
    await withLimits({ requestTotalTimeoutSec: 0, sameTaskAttempts: 1, sseIdleTimeoutSec: 8, responseChunkTimeoutSec: 8, subagentStallTimeoutSec: 1 });
    const stalled = await invoke('STALL', { candidate: true });
    assert.equal(stalled.at(-1).type, 'error'); assert.equal(stalled.at(-1).resumable, undefined); // No conversation identity in this probe.
    const lane = stalled.find(item => item.operation?.name === 'independent_model' && item.operation.status === 'failed');
    assert.match(lane.operation.detail, /长时间没有有效进展/);
    await settings(); await click('.model-config-tabs [role=tab]', '用量与诊断');
    await click('[aria-label="模型用量与诊断"] summary');
    const detail = await evalPage('document.querySelector("[aria-label=模型用量与诊断]").innerText');
    for (const label of Object.values(MODEL_TIMEOUT_LABELS)) assert.ok(detail.includes(label), label);
    return { distinctTimeouts: Object.keys(MODEL_TIMEOUT_LABELS), manualStop: true };
  });

  if (skipLong) return;
  await check('Real candidate with progress passes the former 120 second deadline', async () => {
    await withLimits({ requestTotalTimeoutSec: 0, responseChunkTimeoutSec: 2, sseIdleTimeoutSec: 2, subagentStallTimeoutSec: 2 });
    const events = await invoke('LONG', { candidate: true });
    const request = service.records.find(item => item.scenario === 'LONG' && item.stage === 'candidate' && item.id === 'main');
    assert.ok(request?.closed - request?.began >= 121_000);
    assert.equal(events.find(item => item.operation?.name === 'independent_models' && item.operation.status !== 'running').operation.status, 'succeeded');
    assert.equal(events.at(-1).type, 'complete');
    assert.deepEqual(service.errors, []);
    return { candidateMs: request.closed - request.began, configuredTotalSeconds: 0, stallSeconds: 2, notStoppedAt120Seconds: true };
  });
}

module.exports = { createExecutionService, runExecutionUi };
