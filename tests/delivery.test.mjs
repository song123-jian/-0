import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import policy from '../electron/delivery-policy.cjs';
import { buildDelivery } from '../electron/delivery-evidence.cjs';

test('only implementation tasks request the six-section report', () => {
  assert.equal(policy.deliveryKind({ mode: 'plan', implementationRequested: true }), 'plan');
  assert.equal(policy.deliveryKind({ mode: 'answer', readOnly: true, implementationRequested: true }), 'answer');
  assert.equal(policy.deliveryKind({ mode: 'office', implementationRequested: true }), 'artifact');
  assert.equal(policy.deliveryInstruction('answer'), '');
  assert.match(policy.deliveryInstruction('plan'), /范围、当前实现、需要改造/);
  assert.match(policy.deliveryInstruction('plan'), /从 1 开始连续编号/);
  assert.match(policy.deliveryInstruction('plan'), /交付使用（只读方案）/);
  for (const title of policy.DELIVERY_SECTIONS) assert.ok(policy.deliveryInstruction('implementation').includes(title));
});
test('delivery metadata drops invalid paths, fields, counts and schema versions', () => {
  assert.equal(policy.normalizeDelivery({ status: 'ready' }), null);
  const metadata = policy.normalizeDelivery({ version: 1, kind: 'artifact', status: 'ready',
    artifacts: [{ path: '../secret.txt', size: 2, mtimeMs: 1 }, { path: 'report.md', size: 3, mtimeMs: 2, content: 'private' }],
    checks: { writes: -3 }, arbitrary: 'private' });
  assert.deepEqual(metadata.artifacts, [{ path: 'report.md', size: 3, mtimeMs: 2 }]);
  assert.equal(metadata.checks.writes, 0);
  assert.equal(metadata.arbitrary, undefined);
});
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-delivery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'report.md'), '# 核对后的正文\n');
  return root;
}
const operation = (name, target, index, extra = {}) => ({ id: String(index), name, path: target,
  status: 'succeeded', endedAt: new Date(1000 + index).toISOString(), ...extra });
const finish = (root, operations, extra = {}) => buildDelivery({ workspaceRoot: root, kind: 'implementation',
  operations, terminal: { type: 'complete', text: '[交付](report.md)', ...extra } });

test('a real file with a later read is usable and carries no source content', async t => {
  const root = await fixture(t);
  const result = await finish(root, [operation('write_file', 'report.md', 1), operation('read_file', 'report.md', 2)]);
  assert.equal(result.status, 'ready');
  assert.equal(result.artifacts[0].path, 'report.md');
  assert.equal(result.checks.verifiedWrites, 1);
  assert.equal(JSON.stringify(result).includes('核对后的正文'), false);
});
test('an earlier read and a success claim cannot satisfy write verification', async t => {
  const root = await fixture(t);
  const result = await finish(root, [operation('read_file', 'report.md', 1), operation('write_file', 'report.md', 2)],
    { text: '全部已通过，交付使用。' });
  assert.equal(result.status, 'pending');
  assert.deepEqual(result.checks.missing, ['report.md']);
});
test('missing outputs and no action cannot produce a completed delivery', async t => {
  const root = await fixture(t);
  const result = await finish(root, [operation('write_file', 'absent.md', 1), operation('read_file', 'absent.md', 2)]);
  assert.notEqual(result.status, 'ready');
  assert.equal(result.artifacts.length, 0);
  assert.equal((await finish(root, [])).status, 'incomplete');
});
test('failed then successful verification uses actual final evidence', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'app.js'), 'export const answer = 42;');
  const ops = [operation('write_file', 'app.js', 1),
    operation('run_command', '.', 2, { detail: 'node --test tests/app.test.mjs', status: 'failed', exitCode: 1 }),
    operation('run_command', '.', 3, { detail: 'node --test tests/app.test.mjs', exitCode: 0 })];
  assert.equal((await finish(root, ops)).status, 'ready');
  assert.equal((await finish(root, ops)).checks.commands, 1);
  assert.equal((await finish(root, ops.slice(0, 2))).status, 'pending');
});
test('UI changes require functional verification and a screenshot alone is insufficient', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'app.jsx'), 'export default () => null;');
  const ops = [operation('write_file', 'app.jsx', 1),
    operation('run_command', '.', 2, { detail: 'node --test tests/render.test.mjs', exitCode: 0 }),
    operation('desktop_screenshot', '.', 3)];
  assert.equal((await finish(root, ops)).status, 'pending');
  ops.push(operation('run_command', '.', 4, { detail: 'node tests/app-ui.cjs', exitCode: 0 }));
  assert.equal((await finish(root, ops)).status, 'ready');
});
test('required review and blocked goals override usable artifacts', async t => {
  const root = await fixture(t);
  const operations = [operation('write_file', 'report.md', 1), operation('read_file', 'report.md', 2)];
  const result = await buildDelivery({ workspaceRoot: root, kind: 'artifact', operations,
    terminal: { type: 'complete', text: '[交付](report.md)' }, execution: { roleCollaboration: { requiredReview: true } } });
  assert.equal(result.status, 'pending');
  assert.notEqual((await finish(root, operations, { goalStatus: 'blocked' })).status, 'ready');
});
test('deleted and revoked artifacts stay out of the current-turn list', async t => {
  const root = await fixture(t);
  const ops = [operation('write_file', 'report.md', 1), operation('read_file', 'report.md', 2)];
  assert.equal((await finish(root, ops, { fileChanges: { files: [{ path: 'report.md', kind: 'deleted' }] } })).artifacts.length, 0);
  const revoked = await finish(root, ops, { fileChanges: { undone: true, files: [] } });
  assert.equal(revoked.artifacts.length, 0);
  assert.notEqual(revoked.status, 'ready');
});
test('outside paths and internal temporary results are checked before listing', async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'tmp'));
  await fs.writeFile(path.join(root, 'tmp', 'temporary.md'), '中间结果');
  const ops = [operation('write_file', 'tmp/temporary.md', 1), operation('read_file', 'tmp/temporary.md', 2)];
  assert.equal((await finish(root, ops, { text: '已完成' })).artifacts.length, 0);
  assert.notEqual((await finish(root, [operation('write_file', '../outside.md', 1)])).status, 'ready');
});

test('an execution command is recognized without pretending its exit code verifies the result', async t => {
  const root = await fixture(t);
  const command = operation('run_command', '.', 1, { detail: 'npm run build', exitCode: 0 });
  const result = await finish(root, [command]);
  assert.equal(result.status, 'pending');
  assert.equal(result.checks.commands, 0);
  assert.equal((await finish(root, [command,
    operation('run_command', '.', 2, { detail: 'npm test', exitCode: 0 })])).status, 'ready');
});

test('command-generated writes need later verification and also cover UI changes', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'main.jsx'), 'export default () => null;');
  const command = operation('run_command', '.', 2, { detail: 'node build.mjs', exitCode: 0, trackedWritePaths: ['report.md'] });
  const files = { files: [{ path: 'report.md', kind: 'added', lastWriteAt: Date.parse(command.endedAt) }] };
  assert.notEqual((await finish(root, [operation('read_file', 'report.md', 1), command], { fileChanges: files })).status, 'ready');
  assert.equal((await finish(root, [command, operation('read_file', 'report.md', 3)], { fileChanges: files })).status, 'ready');
  const ui = { files: [{ path: 'main.jsx', kind: 'added', lastWriteAt: Date.parse(command.endedAt) }] };
  assert.notEqual((await finish(root, [command,
    operation('run_command', '.', 3, { detail: 'node --test tests/main.test.mjs', exitCode: 0 })], { fileChanges: ui })).status, 'ready');
});

test('confirmed-plan and project-discovery receipts do not block a verified command delivery', async t => {
  const root = await fixture(t);
  const command = operation('run_command', '.', 3, { detail: 'node create.cjs report.md', exitCode: 0, trackedWritePaths: ['report.md'] });
  const operations = [operation('confirm_implementation', '', 1), operation('识别项目源码', root, 2), command,
    operation('read_file', path.join(root, 'report.md'), 4),
    operation('run_command', '.', 5, { detail: 'node verify.cjs report.md', exitCode: 0 })];
  const fileChanges = { files: [{ path: 'report.md', kind: 'added', lastWriteAt: Date.parse(command.endedAt) }] };
  const result = await finish(root, operations, { fileChanges });
  assert.equal(result.status, 'ready');
  assert.equal(result.checks.verifiedWrites, 1);
});

test('lookups before UI interaction or changed files and chained shell commands cannot prove UI acceptance', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'main.jsx'), 'export default () => null;');
  const ops = [operation('browser_snapshot', 'http://localhost/', 1),
    operation('browser_click', 'http://localhost/', 2),
    operation('run_command', '.', 3, { detail: 'node tests/main-ui.cjs', exitCode: 0 }),
    operation('write_file', 'main.jsx', 4),
    operation('run_command', '.', 5, { detail: 'node tests/main-ui.cjs; exit 0', exitCode: 0 }),
    operation('run_command', '.', 6, { detail: 'node --test tests/main.test.mjs', exitCode: 0 })];
  const result = await finish(root, ops);
  assert.equal(result.checks.ui, false);
  assert.equal(result.status, 'pending');
});

test('an unrelated verified file cannot verify another unknown command', async t => {
  const root = await fixture(t);
  const command = operation('run_command', '.', 1, { detail: 'node unknown.cjs', exitCode: 0 });
  const ops = [command, operation('write_file', 'report.md', 2), operation('read_file', 'report.md', 3)];
  assert.ok((await finish(root, ops)).issues.includes('部分操作的实际影响尚未核实。'));
  const linked = { ...command, trackedWritePaths: ['missing.md'] };
  assert.ok((await finish(root, [linked, ...ops.slice(1)])).issues.includes('部分操作的实际影响尚未核实。'));
});

test('a plan receipt ignores future steps but still reports unexpected writes', async t => {
  const root = await fixture(t);
  const finishPlan = operations => buildDelivery({ workspaceRoot: root, kind: 'plan', operations,
    terminal: { type: 'complete', text: '方案正文' } });
  const planned = await finishPlan([operation('update_plan', '', 1, { plan: [{ text: '用户确认后实施', status: 'pending' }] })]);
  assert.equal(planned.status, 'ready');
  const skillReceipts = await finishPlan([operation('skill_applied', '', 1), operation('skill_verified', '', 2)]);
  assert.equal(skillReceipts.status, 'ready');
  assert.deepEqual(skillReceipts.issues, []);
  const written = await finishPlan([operation('write_file', 'report.md', 1), operation('read_file', 'report.md', 2)]);
  assert.ok(written.issues.some(issue => issue.includes('只读方案含有实际写入')));
});

test('a ready receipt needs a final answer and an untouched document with explicitly linked internal output', async t => {
  const root = await fixture(t);
  const operations = [operation('write_file', 'report.md', 1), operation('read_file', 'report.md', 2)];
  assert.notEqual((await finish(root, operations, { text: '过程', finalContentOffset: 2 })).status, 'ready');
  const receipt = await finish(root, [...operations,
    operation('write_file', 'report.md', 3), operation('read_files', null, 4, { readPaths: ['report.md'] })]);
  assert.equal(receipt.status, 'ready');
  await fs.mkdir(path.join(root, 'docs'));
  await fs.writeFile(path.join(root, 'docs', 'HANDOFF.md'), '# 交付\n');
  const docOps = [operation('write_file', 'docs/HANDOFF.md', 1), operation('read_file', 'docs/HANDOFF.md', 2)];
  assert.equal((await finish(root, docOps, { text: '请看 docs/HANDOFF.md.bak' })).artifacts.length, 0);
  assert.equal((await finish(root, docOps, { text: '[交接](<docs/HANDOFF.md>)' })).artifacts.length, 1);
});

