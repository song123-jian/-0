import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import office from '../electron/task-office-run.cjs';
import intent from '../electron/task-intent-state.cjs';
import executionState from '../electron/task-execution-state.cjs';
import tabular from '../electron/task-office-tabular.cjs';

const { officeCommand, runOfficeCommand } = office;
const { createTaskIntentStore, prepareTaskIntent } = intent;
const { appendExecutionEvent } = executionState;
const { tabularPlan, buildTabular } = tabular;
const encryption = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async value => Buffer.from(value),
  decryptStringAsync: async value => ({ result: value.toString('utf8') }),
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const filename = '复核.docx';
const specification = { schemaVersion: 1, status: 'ready', goal: '核对库存', scope: [], deliverables: [filename],
  constraints: [], sourceIds: [], assumptions: [], acceptanceCriteria: ['合计正确'], questions: [] };

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-office-state-'));
  const ledger = path.join(root, 'ledger');
  const target = path.join(root, filename);
  let store = createTaskIntentStore(ledger, encryption);
  const binding = { conversationId: 'office-case', projectId: 'office-test', workspaceRoot: root,
    historyDirectory: root, contextAccess: 'manual' };
  const assertCurrent = () => {};
  const send = (prompt, spec = specification) => prepareTaskIntent({ store, binding, prompt, assertCurrent,
    preview: () => ({ spec, sources: [], sourceKeys: [] }) });
  const created = await send('核对库存');
  await send('确认需求 ' + created.revision.code);

  async function run(prompt, options = {}) {
    return runOfficeCommand({ command: officeCommand(prompt), store, binding, assertCurrent,
      readCurrent: async () => [], resolveTarget: async () => target, authorize: async () => {},
      approve: () => assert.fail('No new approval for a saved receipt'),
      generate: () => assert.fail('No new model request for a saved receipt'),
      track: () => assert.fail('No new write for a saved receipt'),
      emit: () => {}, stageDirectory: root, ...options });
  }
  const plan = await run('制定办公计划 1');
  const code = plan.text.match(/执行办公计划 ([a-f0-9]{12})/u)[1];
  const execute = '执行办公计划 ' + code;

  t.after(async () => {
    for (const file of await fs.readdir(ledger)) await fs.unlink(path.join(ledger, file));
    await fs.rmdir(ledger);
    for (const file of await fs.readdir(root)) await fs.unlink(path.join(root, file));
    await fs.rmdir(root);
  });
  const reload = () => { store = createTaskIntentStore(ledger, encryption); };
  const load = () => store.load(binding);
  async function prepare(bytes, evidence = {}) {
    const state = await load();
    await store.update(binding, state.sequence, {
      officePlan: { ...state.officePlan, status: 'prepared', sha256: sha256(bytes), sequence: state.sequence + 1, ...evidence },
    }, assertCurrent);
  }
  async function stage(bytes) {
    const attemptId = randomUUID();
    const temporary = path.join(root, 'office-' + attemptId + '.docx');
    await fs.writeFile(temporary, bytes, { flag: 'wx' });
    const { dev, ino } = await fs.lstat(temporary, { bigint: true });
    await prepare(bytes, { fileId: dev.toString() + ':' + ino.toString(),
      execution: appendExecutionEvent(undefined, attemptId, 'committing', 'normal') });
    return temporary;
  }
  return { execute, load, prepare, reload, run, send, stage, store, target };
}

test('an approved job stopped in the queue records cancellation and can reopen with fresh approval', async t => {
  const { execute, load, run, reload, target } = await setup(t);
  const controller = new AbortController();
  const operations = [];
  let notifyQueued;
  const queued = new Promise(resolve => { notifyQueued = resolve; });
  const abandoned = run(execute + ' 高优先级', {
    signal: controller.signal,
    assertCurrent: () => controller.signal.throwIfAborted(),
    approve: async () => {},
    emit: event => operations.push(event.operation),
    acquire: signal => {
      notifyQueued();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  const rejected = assert.rejects(abandoned, { name: 'AbortError' });
  await queued;
  controller.abort();
  await rejected;
  reload();
  const inspect = execute.replace('执行', '查看');
  assert.match((await run(inspect)).text, /已停止/u);
  await assert.rejects(fs.access(target), { code: 'ENOENT' });
  const stopped = (await load()).officePlan.execution.events;
  assert.deepEqual(stopped.map(event => event.phase), ['approval', 'queued', 'cancelled']);
  assert(stopped.every(event => event.priority === 'high'));
  assert.equal(operations.at(-1).status, 'cancelled');
  const complete = await run(execute, {
    approve: async () => {},
    generate: async () => ({ title: '合成任务', sections: [{ heading: '结果', paragraphs: ['库存为 2。'] }] }),
    track: action => action(),
  });
  assert.equal(complete.operations, 1);
  const plan = (await load()).officePlan;
  assert.equal(plan.status, 'committed');
  const resumed = plan.execution.events.slice(stopped.length);
  assert.deepEqual(resumed.map(event => event.phase), ['approval', 'queued', 'generating', 'committing', 'succeeded']);
  assert.equal(new Set(resumed.map(event => event.attemptId)).size, 1);
  assert.notEqual(resumed[0].attemptId, stopped[0].attemptId);
  assert.equal(resumed[0].sequence, stopped.at(-1).sequence + 1);
  assert.equal(plan.sha256, sha256(await fs.readFile(target)));
});

test('approval expiry stops a paused task after acquiring a slot', async t => {
  const { execute, load, run, target } = await setup(t);
  const expired = new AbortController();
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 300_000);
    return expired.signal;
  });
  let reachedPause;
  const paused = new Promise(resolve => { reachedPause = resolve; });
  let released = 0;
  const execution = run(execute, {
    approve: async () => {},
    acquire: async () => () => { released++; },
    readCurrent: async signal => {
      if (!signal) return [];
      reachedPause();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  const rejected = assert.rejects(execution, /批准已过期/u);
  await paused;
  expired.abort(new DOMException('expired', 'TimeoutError'));
  await rejected;
  assert.equal(released, 1);
  assert.equal((await load()).officePlan.execution.events.at(-1).phase, 'failed');
  await assert.rejects(fs.access(target), { code: 'ENOENT' });
});

test('a stop after publishing retains a verified receipt and prevents a duplicate write', async t => {
  const { execute, load, reload, run, store, target } = await setup(t);
  const controller = new AbortController();
  const operations = [];
  const result = await run(execute, {
    signal: controller.signal,
    assertCurrent: () => controller.signal.throwIfAborted(),
    store: { ...store, async update(binding, sequence, change, check) {
      if (change.officePlan?.status === 'committed') {
        assert.equal(sha256(await fs.readFile(target)), change.officePlan.sha256);
        controller.abort();
      }
      return store.update(binding, sequence, change, check);
    } },
    approve: async () => {},
    generate: async () => ({ title: '合成任务', sections: [{ heading: '结果', paragraphs: ['库存为 2。'] }] }),
    track: action => action(),
    emit: event => { if (event.operation) operations.push(event.operation); },
  });
  assert(controller.signal.aborted);
  assert.equal(result.operations, 1);
  assert.equal(operations.at(-1).status, 'succeeded');
  reload();
  const receipt = await run(execute);
  assert.equal(receipt.operations, 0);
  assert.equal((await load()).officePlan.status, 'committed');
});

test('a prepared receipt with the expected bytes reconciles after reopening without new writes', async t => {
  const { execute, load, prepare, reload, run, target } = await setup(t);
  const bytes = Buffer.from('recorded synthetic bytes');
  await prepare(bytes);
  await fs.writeFile(target, bytes, { flag: 'wx' });
  const before = await fs.stat(target, { bigint: true });
  reload();
  const recovered = await run(execute);
  assert.equal(recovered.type, 'complete');
  assert.equal(recovered.operations, 0);
  assert.equal((await load()).officePlan.status, 'committed');
  const after = await fs.stat(target, { bigint: true });
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(after.ino, before.ino);
});

test('a prepared link is reconciled by file identity and its abandoned stage is removed', async t => {
  const { execute, load, reload, run, stage, target } = await setup(t);
  const bytes = Buffer.from('published document fixture');
  const temporary = await stage(bytes);
  await fs.link(temporary, target);
  const before = await fs.stat(target, { bigint: true });
  reload();
  assert.equal((await run(execute)).operations, 0);
  assert.equal((await load()).officePlan.status, 'committed');
  assert.equal((await load()).officePlan.execution.events.at(-1).phase, 'succeeded');
  await assert.rejects(fs.access(temporary), { code: 'ENOENT' });
  const after = await fs.stat(target, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.deepEqual(await fs.readFile(target), bytes);
});

test('an unrelated copy with the same digest cannot be claimed as a prepared link', async t => {
  const { execute, load, reload, run, stage, target } = await setup(t);
  const bytes = Buffer.from('same contents are insufficient');
  const temporary = await stage(bytes);
  await fs.copyFile(temporary, target);
  const before = await fs.stat(target, { bigint: true });
  reload();
  await assert.rejects(run(execute), /目标文件身份与保存回执不符/u);
  assert.equal((await load()).officePlan.status, 'prepared');
  const after = await fs.stat(target, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.deepEqual(await fs.readFile(temporary), bytes);
  assert.deepEqual(await fs.readFile(target), bytes);
});

test('a missing or changed prepared target stays pending and does not dispatch again', async t => {
  const { execute, load, prepare, reload, run, send, target } = await setup(t);
  await prepare('accepted expected contents');
  reload();
  await assert.rejects(run(execute), /无法核对保存回执/);
  await fs.writeFile(target, 'other bytes', { flag: 'wx' });
  await assert.rejects(run(execute), /摘要与保存回执不符/);
  await assert.rejects(send('修改要求'), /回执待核对/);
  assert.equal((await load()).officePlan.status, 'prepared');
  assert.equal(await fs.readFile(target, 'utf8'), 'other bytes');
});

test('revocation before publishing clears the attempt and permits a fresh explicit approval', async t => {
  const { execute, load, run, target } = await setup(t);
  const doc = { title: '合成库存', sections: [{ heading: '结果', paragraphs: ['数量为 2。'] }] };
  let calls = 0;
  const options = {
    readCurrent: async () => {
      if ((await load()).officePlan.status === 'prepared') throw new Error('access revoked');
      return [];
    },
    approve: async () => { calls++; },
    generate: async () => doc,
    track: action => action(),
  };
  await assert.rejects(run(execute, options), /access revoked/);
  assert.equal((await load()).officePlan.status, 'planned');
  await assert.rejects(fs.access(target), { code: 'ENOENT' });
  const recovered = await run(execute, { ...options, readCurrent: async () => [] });
  assert.equal(recovered.type, 'complete');
  assert.equal(recovered.operations, 1);
  assert.equal(calls, 2);
  assert.equal((await load()).officePlan.status, 'committed');
});

test('network waiting survives reopening and a fresh approval commits the original plan once', async t => {
  const { execute, load, reload, run, target } = await setup(t);
  const events = [];
  const approvals = [], calls = [];
  const doc = { title: '合成库存', sections: [{ heading: '结果', paragraphs: ['数量为 2。'] }] };
  const options = {
    approve: async () => { approvals.push('approved'); },
    generate: async () => {
      calls.push('requested');
      if (calls.length === 1) throw Object.assign(new Error('network pending'), { code: 'SCODEX_OFFICE_NETWORK_PENDING' });
      return doc;
    },
    track: action => action(),
    emit: event => events.push(event),
  };
  await assert.rejects(run(execute, options), /网络暂不可用.*已保留办公计划/);
  const before = (await load()).officePlan.execution.events.at(-1);
  assert.equal(before.phase, 'failed');
  assert.equal(before.reason, 'network');
  assert.equal(events.at(-1).operation.taskExecution.phase, 'waiting_network');
  assert.equal(events.at(-1).operation.status, 'interrupted');
  await assert.rejects(fs.access(target), { code: 'ENOENT' });
  reload();
  const status = await run(execute.replace('执行', '查看'));
  assert.match(status.text, /等待网络恢复/);
  assert.equal((await run(execute, options)).operations, 1);
  const output = await fs.readFile(target);
  assert.equal((await run(execute)).operations, 0);
  assert.deepEqual(await fs.readFile(target), output);
  assert.equal(approvals.length, 2);
  assert.equal(calls.length, 2);
});

test('the confirmed XLSX snapshot yields typed and bounded integer column results', async () => {
  const source = { name: '库存.xlsx', format: 'xlsx', text: '[工作表：库存]\n条目\t数量\nA\t3\nB\t-5\nC\t10\n' };
  const rows = tabularPlan('xlsx', '整数列概览', [source]);
  assert.deepEqual(rows.slice(5), [['条目', 3, null, null, null], ['数量', 3, -5, 10, 8]]);
  assert.equal(rows[2][1], 3);
  assert((await buildTabular('xlsx', rows)).length > 4000);
  assert.throws(() => tabularPlan('xlsx', '随意创建工作簿', [source]), /整数列概览/u);
  assert.throws(() => tabularPlan('xlsx', '整数列概览', [{ ...source, format: 'text' }]), /整数列概览/u);
  assert.throws(() => tabularPlan('xlsx', '整数列概览', [{ ...source, text: source.text + '[工作表：第二页]\nA\t1\n' }]), /单个工作表/u);
  assert.throws(() => tabularPlan('xlsx', '整数列概览', [{ ...source, text: '[工作表：库存]\n数量\n999999999999999\n2\n' }]), /15 位/u);
});

test('an attachment index exports selected names as literal CSV with hashed text', async () => {
  const text = '测试档案。';
  const rows = tabularPlan('csv', '附件索引', [{ name: '=名,字.txt', text }]);
  assert.deepEqual(rows[1], ['附件 1', "'=名,字.txt", Buffer.byteLength(text), sha256(text)]);
  const bytes = await buildTabular('csv', rows);
  assert.match(bytes.toString('utf8'), /"'=名,字\.txt"/u);
  assert.throws(() => tabularPlan('csv', '附件索引', []), /至少一个/u);
});
