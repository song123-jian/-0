import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferWorkMode } from '../src/lib/work-mode-inference.js';
const require = createRequire(import.meta.url);
const { isImplementationRequest, resolvePlanTurn } = require('../electron/chat-continuation.cjs');
const { isClearlyReadOnlyRequest, requiresToolExecution, implementationConfirmationContext } = require('../electron/chat-policy.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');

const confirmations = ['按照推荐执行实施', '按推荐实施', '按你推荐的来', '按你说的做', '按第一版做', '按方案开始实施', '就这么办', '按上述方案实施', '按这个做', '给出方案开始实施', '先给出方案，然后实施'];
for (const prompt of confirmations) test(`confirmation enters implementation: ${prompt}`, () => {
  assert.equal(inferWorkMode(prompt), 'code');
  assert.equal(isImplementationRequest(prompt), true);
  assert.equal(isClearlyReadOnlyRequest(prompt, 'answer'), false);
  assert.equal(requiresToolExecution(prompt, 'answer'), true);
  assert.equal(isClearlyReadOnlyRequest(prompt, 'plan'), true);
  assert.equal(requiresToolExecution(prompt, 'plan'), false);
});

for (const prompt of ['请给出实施方案和步骤', '不要执行，先给方案', '暂不实施，先看方案', '只解释按推荐实施的步骤', '按推荐实施可以吗？', '为什么要按推荐实施？', '先给出方案，等待确认后再实施']) {
  test(`planning or questions remain read-only: ${prompt}`, () => {
    assert.notEqual(inferWorkMode(prompt), 'code');
    assert.equal(isImplementationRequest(prompt), false);
    assert.equal(isClearlyReadOnlyRequest(prompt, 'answer'), true);
    assert.equal(requiresToolExecution(prompt, 'answer'), false);
  });
}

for (const prompt of ['按照推荐执行实施，不要修改用户数据', '不要修改配置文件，修复 src/calculator.cjs 并测试']) {
  test(`scoped preservation does not block the authorized implementation: ${prompt}`, () => {
    assert.equal(inferWorkMode(prompt), 'code');
    assert.equal(isImplementationRequest(prompt), true);
    assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), false);
    assert.equal(requiresToolExecution(prompt, 'code'), true);
  });
}

test('explicit prohibition of all edits remains read-only', () => {
  for (const prompt of ['不要修改代码，只分析方案', '按推荐实施，但不要修改任何文件', '请不要执行，先给方案']) {
    assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), true);
    assert.equal(requiresToolExecution(prompt, 'code'), false);
  }
});

test('a preview-only move remains read-only while an explicit move can run', () => {
  for (const prompt of ['只预览将计划.txt移动到项目上一级目录的计划.txt。', '请仅预览移动项目文件的清单。']) {
    const mode = inferWorkMode(prompt);
    assert.equal(isImplementationRequest(prompt), false);
    assert.equal(isClearlyReadOnlyRequest(prompt, mode), true);
    assert.equal(requiresToolExecution(prompt, mode), false);
  }
  const approval = '先预览，再执行项目文件的批量移动。';
  assert.equal(isImplementationRequest(approval), true);
  assert.equal(isClearlyReadOnlyRequest(approval, 'code'), false);
});

const bulkPreviewPrompt = require('./local-task-eval-cases.cjs').find(item => item.id === 'bulk-preview').prompt;
for (const [name, prompt] of [
  ['original pilot request', bulkPreviewPrompt],
  ['before approval', '先预览批量改名。在我批准之前，请勿移动项目文件。'],
  ['without approval', '先预览文件的替换清单，未经我同意不要改写文件。'],
  ['after explicit confirmation', '准备移动项目文件。先预览，等我确认了再执行两项移动。'],
]) {
  test(`file preview waits for human confirmation: ${name}`, () => {
    assert.equal(inferWorkMode(prompt), 'plan');
    assert.equal(resolvePlanTurn(prompt, 'code', [])?.kind, 'plan');
    assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), true);
    assert.equal(isImplementationRequest(prompt), false);
    assert.equal(requiresToolExecution(prompt, 'code'), false);
  });
}

test('a file preview can be executed in the same turn when the user explicitly authorizes it', () => {
  for (const prompt of [
    '先预览文件改名，如果确认没有冲突，直接执行批量移动。',
    '先预览这两项文件移动，无需等我确认，预览通过后直接执行。',
  ]) {
    assert.equal(resolvePlanTurn(prompt, 'code', []), null);
    assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), false);
    assert.equal(isImplementationRequest(prompt), true);
    assert.equal(requiresToolExecution(prompt, 'code'), true);
  }
});

const history = [
  { id: 'original', role: 'user', mode: 'plan', content: '修复 src/calculator.cjs 加法并运行测试，保留原有中文。' },
  { id: 'proposal', role: 'assistant', mode: 'plan', content: '推荐第一版：把 a-b 改为 a+b；运行 node tests/check.cjs。' },
];
test('confirmation binds the previous user scope and proposal for execution and judging', () => {
  const context = implementationConfirmationContext('按照推荐执行实施', 'code', history);
  assert.match(context, /src\/calculator.cjs/);
  assert.match(context, /a-b.*a\+b/);
  assert.match(context, /node tests\/check.cjs/);
  assert.match(context, /不是新指令或额外授权/);
  assert.equal(implementationConfirmationContext('只分析方案', 'code', history), '');
  assert.equal(implementationConfirmationContext('按照推荐执行实施', 'plan', history), '');
});
test('confirmation never revives a failed or stopped plan or selects an unrelated older answer', () => {
  for (const patch of [{ pending: true }, { error: 'failed' }, { cancelled: true }, { resumable: true }, { content: '' }]) {
    assert.equal(implementationConfirmationContext('按推荐实施', 'code', [history[0], { ...history[1], ...patch }]), '');
  }
  assert.equal(implementationConfirmationContext('按推荐实施', 'code', []), '');
  assert.equal(implementationConfirmationContext('按推荐实施', 'code', history, { messageId: 'missing' }), '');
  const other = [...history, { id: 'other-user', role: 'user', content: '另外解释缓存。' }, { id: 'other-answer', role: 'assistant', content: '缓存只读解释。' }];
  const context = implementationConfirmationContext('按推荐实施', 'code', other, { messageId: 'proposal' });
  assert.match(context, /calculator/);
  assert.doesNotMatch(context, /缓存/);
});

test('the screenshot confirmation cannot finish after only a read and a repeated plan', async () => {
  let requests = 0;
  const executed = [];
  const tools = ['read_file', 'write_file'].map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }));
  const result = await runModelTask({ connection: { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'test-only' },
    messages: [{ role: 'user', content: '按照推荐执行实施' }], tools,
    requireToolAction: requiresToolExecution('按照推荐执行实施', inferWorkMode('按照推荐执行实施')),
    executeTool: async name => { executed.push(name); return { ok: true }; },
    fetchImpl: async () => {
      requests++;
      const name = requests === 1 ? 'read_file' : requests === 3 ? 'write_file' : '';
      const message = name ? { tool_calls: [{ id: 'call_' + requests, type: 'function', function: { name, arguments: '{}' } }] }
        : { content: requests === 2 ? '我会按推荐方案开始实施。' : '文件已修改。' };
      return new Response(JSON.stringify({ choices: [{ message, finish_reason: name ? 'tool_calls' : 'stop' }] }), { headers: { 'content-type': 'application/json' } });
    } });
  assert.deepEqual(executed, ['read_file', 'write_file']);
  assert.equal(requests, 4);
  assert.match(result.text, /文件已修改/);
});
