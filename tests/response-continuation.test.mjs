import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');
const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'fixture' };
const reply = (content, finish_reason = 'stop', tool_calls) => new Response(JSON.stringify({ choices: [{ message: { content, ...(tool_calls ? { tool_calls } : {}) }, finish_reason }] }), { headers: { 'content-type': 'application/json' } });
const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }];
test('length continues text without replaying successful tools and disables tools during continuation', async () => {
  const requests = [], events = []; let executions = 0;
  const responses = [reply(null, 'tool_calls', [{ id: 'call_read', type: 'function', function: { name: 'read_file', arguments: '{}' } }]), reply('已经核对真实文件。第一部分', 'length'), reply('，第二部分完成。')];
  const result = await runModelTask({ connection, messages: [{ role: 'user', content: '检查文件' }], tools, emit: e => events.push(e), executeTool: async () => { executions++; return { ok: true, content: '真实文件' }; }, fetchImpl: async (_url, init) => { requests.push(JSON.parse(init.body)); return responses.shift(); } });
  assert.equal(executions, 1); assert.equal(requests.length, 3); assert.equal(requests[2].tool_choice, 'none');
  assert.match(requests[2].messages.at(-1).content, /续写/); assert.equal(result.text.slice(result.finalContentOffset), '已经核对真实文件。第一部分，第二部分完成。');
  assert.ok(events.some(e => e.type === 'operation' && e.operation.name === 'response_continue'));
});
test('continuation removes only an exact repeated boundary', async () => {
  const boundary = '这是第一部分末尾已经展示过的完整句子，用于验证续写边界。'; let calls = 0;
  const result = await runModelTask({ connection, messages: [], fetchImpl: async () => calls++ ? reply(boundary + '新增结果。') : reply('前文。' + boundary, 'length') });
  assert.equal(result.text, '前文。' + boundary + '新增结果。');
});
test('structured JSON can be completed before any tool is executed', async () => {
  let calls = 0, executions = 0;
  const result = await runModelTask({ connection: { ...connection, toolProtocol: 'json' }, messages: [], tools, executeTool: async () => { executions++; }, fetchImpl: async () => calls++ ? reply('验收完成。"}') : reply('{"type":"final","content":"', 'length') });
  assert.equal(result.text, '验收完成。'); assert.equal(executions, 0);
});
test('filtered responses and truncated tool arguments are never automatically continued or executed', async () => {
  for (const response of [reply('部分内容', 'content_filter'), reply(null, 'length', [{ id: 'call_bad', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }])]) {
    let calls = 0, executions = 0;
    await assert.rejects(runModelTask({ connection, messages: [], tools, executeTool: async () => { executions++; }, fetchImpl: async () => { calls++; return response; } }), /过滤|不完整|截断/);
    assert.equal(calls, 1); assert.equal(executions, 0);
  }
});
test('consecutive repeated prose is displayed once while repeated code is preserved', async () => {
  const paragraph = '先核对当前项目中的交接文档和实际源码，再按已授权步骤修改并执行定向验证，随后更新交接记录。';
  const code = '```text\n' + paragraph + '\n\n' + paragraph + '\n```';
  const result = await runModelTask({ connection, messages: [], fetchImpl: async () => reply(paragraph + '\n\n' + paragraph + '\n\n' + code) });
  assert.equal(result.text, paragraph + '\n\n' + code);
});
