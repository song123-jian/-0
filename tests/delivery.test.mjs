import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
test('command verification reports retain individual results without attributing unrelated outputs', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'app.cjs'), 'module.exports = 1;');
  const output = report => '验收程序输出\r\n' + JSON.stringify({ entry: 'another-app.exe', version: '1.2.3', ...report }, null, 2);
  const failed = operation('run_command', '.', 2, { detail: 'node --test tests/app.test.mjs', exitCode: 0,
    output: output({ status: 'passed', checks: { exit: true, restart: false } }) });
  const passed = operation('run_command', '.', 3, { detail: 'pwsh -File run-validation.ps1', exitCode: 0,
    output: output({ sha256: 'a'.repeat(64), checks: 5, exit_code: 0 }) });
  const replayed = { ...passed, id: 'replayed', replayed: true };
  const ignored = operation('run_command', '.', 4, { detail: 'pwsh -File unrelated.ps1', exitCode: 0, output: '{"status":"passed"}' });
  const result = await finish(root, [operation('write_file', 'app.cjs', 1), failed, passed, replayed, ignored]);
  assert.deepEqual(result.checks.reports, { passed: 1, failed: 1, passedChecks: 5 });
  assert.equal(result.checks.commands, 0);
  assert.equal(result.checks.ui, false);
  assert.deepEqual(result.checks.missing, ['app.cjs']);
  assert.notEqual(result.status, 'ready');
});

test('a structured verification report is bound to the current file hash and reports recovery', async t => {
  const root = await fixture(t);
  const target = path.join(root, 'app.cjs');
  await fs.writeFile(target, 'module.exports = 2;');
  const hash = crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex');
  const jsonReport = (status, checks, version = '1.2.0', sha256 = hash) => JSON.stringify({ entry: 'app.cjs', version, status, sha256, checks });
  const write = operation('write_file', 'app.cjs', 1, { hash });
  const failed = operation('run_command', '.', 2, { detail: 'node --test tests/app.test.mjs', exitCode: 0,
    output: jsonReport('failed', { load: true, restart: false }) });
  const passed = operation('run_command', '.', 3, { detail: 'node --test tests/app.test.mjs', exitCode: 0,
    output: jsonReport('passed', { load: true, restart: true }) });
  const recovered = await finish(root, [write, failed, passed]);
  assert.equal(recovered.status, 'ready');
  assert.deepEqual(recovered.checks.missing, []);
  assert.deepEqual(recovered.checks.reports, { passed: 1, failed: 0, passedChecks: 2, recovered: 1 });

  const mismatch = { ...passed, id: 'wrong-hash', output: jsonReport('passed', { load: true, restart: true }, '1.2.0', 'b'.repeat(64)) };
  const unverified = await finish(root, [write, mismatch]);
  assert.deepEqual(unverified.checks.missing, ['app.cjs']);
  assert.notEqual(unverified.status, 'ready');
});

test('a newer passing report supersedes a historical failure for the same entry and checks', async t => {
  const root = await fixture(t);
  const target = path.join(root, 'app.cjs');
  await fs.writeFile(target, 'module.exports = 3;');
  const hash = crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex');
  const report = (version, status, checks, sha256) => JSON.stringify({ entry: 'app.cjs', version, status, sha256, checks });
  const operations = [operation('write_file', 'app.cjs', 1, { hash }),
    operation('run_command', '.', 2, { detail: 'node --test tests/app.test.mjs', exitCode: 0,
      output: report('1.2.0', 'failed', { startup: false }, 'a'.repeat(64)) }),
    operation('run_command', '.', 3, { detail: 'node --test tests/app.test.mjs', exitCode: 0,
      output: report('1.3.0', 'passed', { startup: true }, hash) })];
  const result = await finish(root, operations);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.checks.reports, { passed: 1, failed: 0, passedChecks: 1, superseded: 1 });
});

test('a verification command cannot cover unrelated or later file versions', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'app.cjs'), 'module.exports = 1;');
  await fs.writeFile(path.join(root, 'worker.cjs'), 'module.exports = 2;');
  const writes = [operation('write_file', 'app.cjs', 1), operation('write_file', 'worker.cjs', 2)];
  const unrelated = operation('run_command', '.', 3, { detail: 'node --test tests/unrelated.test.mjs', exitCode: 0 });
  const result = await finish(root, [...writes, unrelated]);
  assert.deepEqual(result.checks.missing, ['app.cjs', 'worker.cjs']);
  const workerTest = operation('run_command', '.', 4, { detail: 'node --test tests/worker.test.mjs', exitCode: 0 });
  const workerOnly = await finish(root, [...writes, unrelated, workerTest]);
  assert.deepEqual(workerOnly.checks.missing, ['app.cjs']);
  assert.equal(workerOnly.checks.verifiedWrites, 1);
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

test('temporary build and virtual-environment files are classified separately and do not become missing validations', async t => {
  const root = await fixture(t);
  const relative = '.build/optimization-p0/toolchain/venv/Lib/site-packages/pip/entry_points.txt';
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, 'generated');
  const result = await finish(root, [operation('write_file', relative, 1)], {
    fileChanges: { files: [{ path: relative, kind: 'added', lastWriteAt: 1001 }] },
  });
  assert.equal(result.checks.fileSummary.temporary, 1);
  assert.equal(result.checks.writes, 0);
  assert.equal(result.checks.verifiedWrites, 0);
  assert.deepEqual(result.checks.missing, []);
  assert.equal(result.issues.includes('写入后验证尚未完成，请查看缺少验证的文件。'), false);
});

test('an explicitly linked deliverable remains verifiable when it is stored under a temporary build directory', async t => {
  const root = await fixture(t);
  const relative = '.build/exports/final-report.md';
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, '# Final report\n');
  const result = await finish(root, [operation('write_file', relative, 1), operation('read_file', relative, 2)],
    { text: '[交付](.build/exports/final-report.md)' });
  assert.equal(result.status, 'ready');
  assert.equal(result.checks.writes, 1);
  assert.equal(result.checks.verifiedWrites, 1);
  assert.equal(result.checks.fileSummary.temporary, 1);
  assert.deepEqual(result.artifacts.map(file => file.path), [relative]);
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

