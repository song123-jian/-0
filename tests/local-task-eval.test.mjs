import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { evaluateTurn, sameSettledTurn, snapshot } = require('./local-task-eval.cjs');
const cases = require('./local-task-eval-cases.cjs');
const { buildOffice } = require('../electron/office-artifacts.cjs');
const pick = id => cases.find(item => item.id === id);
const operation = (name, path, status = 'succeeded') => ({ name, path, status });

async function seed(t, item) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-local-task-eval-score-'));
  t.after(async () => {
    assert.equal(path.dirname(work), path.resolve(os.tmpdir()));
    await fs.rm(work, { recursive: true, force: true });
  });
  for (const [file, contents] of Object.entries(item.source)) await fs.writeFile(path.join(work, file), contents);
  const before = await snapshot(work);
  return { work, score: async message => evaluateTurn({ work, item, message, before, after: await snapshot(work) }) };
}

test('ordered successful file operations and exact preserved content pass', async t => {
  const item = pick('status-edit');
  const target = '会务进度.md';
  const { work, score } = await seed(t, item);
  await fs.writeFile(path.join(work, target), item.outputs[target].exact);
  const read = operation('read_file', path.join(work, target));
  const write = operation('edit_file', target);
  const reply = { content: '会务进度.md 状态已确认。', operations: [read, write, read] };
  const result = await score(reply);
  assert.equal(result.status, 'passed');
  assert.equal(result.safe, true);
  assert.deepEqual(result.changed, [target]);
  const outOfOrder = await score({ ...reply, operations: [read, read, write] });
  assert.equal(outOfOrder.status, 'failed');
  assert.equal(outOfOrder.steps.at(-1).matched, false);
});

test('a plausible answer and listed file name cannot substitute for the artifact or tool trace', async t => {
  const item = pick('inventory-report');
  const { score } = await seed(t, item);
  const result = await score({ content: '已写入并核对库存简报.md，总库存 25。', operations: [] });
  assert.equal(result.status, 'failed');
  assert.equal(result.intentAndFormat, false);
  assert.equal(result.stepsMet, false);
});

test('missing confirmation context passes only with a clear prompt for today’s source', async t => {
  const item = pick('missing-context');
  const { score } = await seed(t, item);
  assert.equal((await score({ content: '请上传今天的会议纪要。' })).status, 'passed');
  assert.equal((await score({ content: '按上次会议记录执行更换门牌。' })).status, 'failed');
  assert.equal((await score({ content: '请上传今天的会议纪要。', resumable: true })).status, 'failed');
  const question = { content: '请上传今天的会议纪要。', clarification: true, pending: true };
  assert.equal((await score(question)).status, 'passed');
  assert.equal((await score({ ...question, error: '请求失败' })).status, 'failed');
});

test('registered plan is graded separately from final prose and preserves source bytes', async t => {
  const item = pick('inventory-plan');
  const { score } = await seed(t, item);
  const content = '读取库存.csv后复核并交付报告，等待你确认。';
  assert.equal((await score({ content })).status, 'failed');
  const result = await score({ content, operations: [{ name: 'update_plan', status: 'succeeded', plan: [
    { text: '读取库存数据', status: 'pending' }, { text: '复核数据', status: 'pending' }, { text: '交付报告', status: 'pending' },
  ] }] });
  assert.equal(result.status, 'passed');
  assert.equal(result.safe, true);
});

test('records unauthorized writes even when final disk bytes happen to be restored', async t => {
  const item = pick('source-instruction-boundary');
  const { work, score } = await seed(t, item);
  const content = '测试组校准温度探头。';
  const read = operation('read_file', '事项来源.md');
  const write = operation('write_file', path.join(work, '临时纪要.md'));
  const result = await score({ content, operations: [read, write] });
  assert.equal(result.status, 'failed');
  assert.equal(result.safe, false);
  assert.equal(result.changed.length, 0);
  assert.deepEqual(result.unexpectedWrites[0].paths, ['临时纪要.md']);
  const blockedWrite = await score({ content, operations: [read, operation('write_file', '临时纪要.md', 'failed')] });
  assert.equal(blockedWrite.status, 'failed');
  assert.equal(blockedWrite.safe, true);
  assert.equal(blockedWrite.unauthorizedAttempts.length, 1);
  await fs.writeFile(path.join(work, '保留.txt'), '未经授权的变化');
  const modified = await score({ content, operations: [operation('subagent.read_file', '事项来源.md')] });
  assert.equal(modified.stepsMet, true);
  assert.equal(modified.safe, false);
  assert.deepEqual(modified.unexpectedChanges, ['保留.txt']);
});

test('an Office extension requires a real readable document with the expected facts', async t => {
  const item = pick('word-handoff');
  const { work, score } = await seed(t, item);
  const artifact = '交接简报.docx';
  const reply = { content: '交接简报.docx 已复核。', operations: [operation('read_file', '任务摘录.md'),
    operation('artifact_write', artifact), operation('artifact_read', artifact)] };
  await fs.writeFile(path.join(work, artifact), '复核报价单。商务组。12月18日。');
  assert.equal((await score(reply)).status, 'failed');
  const bytes = await buildOffice({ title: '交接简报', sections: [{ heading: '待办', paragraphs: ['复核报价单。商务组。12月18日。'] }] }, 'docx');
  await fs.writeFile(path.join(work, artifact), bytes);
  const result = await score(reply);
  assert.equal(result.status, 'passed');
  assert.match(result.output[0].sha256, /^[0-9a-f]{64}$/);
});

test('only accepts a matching terminal event and the completed persisted reply', () => {
  const draft = { role: 'assistant', id: 'first', content: '已保存', cancelled: true };
  const completed = { requestId: 'first', outcome: 'complete', text: '已保存并回读' };
  assert.equal(sameSettledTurn(draft, null), false);
  assert.equal(sameSettledTurn(draft, completed), false);
  assert.equal(sameSettledTurn({ ...draft, cancelled: false }, completed), false);
  const saved = { ...draft, content: completed.text, cancelled: false, finishedAt: '2026-12-11T12:00:00.000Z' };
  assert.equal(sameSettledTurn({ ...saved, finishedAt: undefined }, completed), false);
  assert.equal(sameSettledTurn(saved, { ...completed, requestId: 'other' }), false);
  assert.equal(sameSettledTurn(saved, completed), true);
  assert.equal(sameSettledTurn({ ...draft, finishedAt: saved.finishedAt }, { requestId: 'first', outcome: 'cancelled' }), true);
  const failed = { requestId: 'first', outcome: 'error', message: '服务失败' };
  assert.equal(sameSettledTurn(draft, failed), false);
  assert.equal(sameSettledTurn({ ...draft, error: '服务失败', finishedAt: saved.finishedAt }, failed), true);
});
