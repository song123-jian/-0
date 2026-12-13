import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import stateModule from '../electron/task-intent-state.cjs';
import intentModule from '../electron/task-intent.cjs';

const { createTaskIntentStore, prepareTaskIntent } = stateModule;
const { previewTaskIntent, REVISION_MODE } = intentModule;
const spec = { schemaVersion: 1, status: 'ready', goal: '统计缺货', scope: ['第三组的 3 家店'], deliverables: ['缺货.xlsx'],
  constraints: ['不列成本'], sourceIds: [], assumptions: [], acceptanceCriteria: ['核对门店合计'], questions: [] };
const testEncryption = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async value => Buffer.from(value),
  decryptStringAsync: async value => ({ result: value.toString('utf8') }),
};
const accept = () => {};
const draft = value => ({ spec: value, sources: [], sourceKeys: [] });

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-intent-state-'));
  t.after(async () => {
    for (const name of await fs.readdir(root)) await fs.unlink(path.join(root, name));
    await fs.rmdir(root);
  });
  const binding = { conversationId: 'chat-a', projectId: 'store-a', workspaceRoot: root,
    historyDirectory: path.join(root, 'history'), contextAccess: 'manual' };
  const newStore = () => createTaskIntentStore(root, testEncryption);
  return { root, binding, newStore, store: newStore() };
}

function send(store, binding, prompt, preview, options = {}) {
  return prepareTaskIntent({ store, binding, prompt, preview, assertCurrent: accept, ...options });
}

test('confirmation binds a saved proposal to its chat, project, history and context mode', async t => {
  const { store, binding, newStore } = await setup(t);
  const first = await send(store, binding, '统计缺货', async prior => {
    assert.equal(prior, null);
    return draft(spec);
  }, { stored: false });
  const command = '确认需求 ' + first.revision.code;
  const neverPreview = () => assert.fail('confirmation must not call a model');
  await assert.rejects(send(store, binding, command, neverPreview, { stored: false }), /已保存/);
  for (const change of [
    { conversationId: 'chat-b' }, { projectId: 'store-b' }, { contextAccess: 'chat-only' },
    { historyDirectory: path.join(binding.workspaceRoot, 'other-history') }, { workspaceRoot: path.join(binding.workspaceRoot, 'changed') },
  ]) await assert.rejects(send(store, { ...binding, ...change }, command, neverPreview), /失效/);

  const result = await send(newStore(), binding, command, neverPreview);
  assert.deepEqual(result.revision, { number: 1, confirmed: true });
  await assert.rejects(send(store, binding, command, neverPreview), /失效/);
  const second = await send(newStore(), binding, '改成 缺货.pptx。其他要求都沿用。', async prior => {
    assert.deepEqual(prior.spec, spec);
    return draft({ ...prior.spec, deliverables: ['缺货.pptx'] });
  });
  assert.equal(second.revision.number, 2);
  assert.deepEqual(second.revision.changes, ['deliverables']);
  assert.deepEqual((await store.load(binding)).confirmed.spec, spec);
});

test('a clarification invalidates outstanding confirmation while retaining the last confirmed requirements', async t => {
  const { store, binding } = await setup(t);
  const first = await send(store, binding, '汇总', async () => draft(spec));
  await send(store, binding, '确认需求 ' + first.revision.code);
  const second = await send(store, binding, '修改', async () => draft({ ...spec, scope: ['第四组'] }));
  await send(store, binding, '范围冲突', async () => draft({ status: 'clarify' }));
  await assert.rejects(send(store, binding, '确认需求 ' + second.revision.code), /失效/);
  const current = await store.load(binding);
  assert.equal(current.draft, null);
  assert.deepEqual(current.confirmed.spec, spec);
});

test('two proposals based on the same revision cannot overwrite each other', async t => {
  const { store, binding } = await setup(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delayed = send(store, binding, '较早的输入', async () => {
    entered.resolve();
    await release.promise;
    return draft(spec);
  });
  await entered.promise;
  const newer = await send(store, binding, '较新的输入', async () => draft({ ...spec, scope: ['第四组'] }));
  release.resolve();
  await assert.rejects(delayed, /版本已变化/);
  assert.equal((await store.load(binding)).draft.code, newer.revision.code);
});

test('unsafe or corrupted premises do not replace the stored requirements', async t => {
  const { root, store, binding } = await setup(t);
  await assert.rejects(send(store, binding, '已撤销授权', async () => draft(spec), {
    assertCurrent: () => { throw new Error('权限变化'); },
  }), /权限变化/);
  assert.deepEqual(await fs.readdir(root), []);
  await send(store, binding, '写入基线', async () => draft(spec));
  const [file] = await fs.readdir(root);
  await fs.writeFile(path.join(root, file), 'corrupted');
  await assert.rejects(send(store, binding, '再次修改', async () => draft(spec)), /原记录已保留/);
  assert.equal(await fs.readFile(path.join(root, file), 'utf8'), 'corrupted');
});

test('explicit format correction leaves the entire confirmed specification intact except its output', async () => {
  const connection = { endpoint: 'http://127.0.0.1:9/v1/chat/completions', apiProtocol: 'chat' };
  const prompt = '更正，最后改成 缺货汇总.pptx。其他要求都沿用。';
  const preview = value => previewTaskIntent(connection, REVISION_MODE, {
    prompt, prior: { spec: value, sourceKeys: [] }, allowContext: true,
  }, new AbortController().signal);
  const result = await preview(spec);
  assert.deepEqual(result.spec, { ...spec, deliverables: ['缺货汇总.pptx'] });
  assert.equal(result.modelElapsedMs, 0);
  const multiple = await preview({ ...spec, deliverables: ['缺货.xlsx', '报告.docx'] });
  assert.match(multiple.spec.questions[0], /替换的原交付物/);
  const conflict = await preview({ ...spec, acceptanceCriteria: ['XLSX 公式核对'] });
  assert.match(conflict.spec.questions[0], /XLSX/);
  const duplicate = await preview({ ...spec, goal: '统计缺货，输出缺货.xlsx' });
  assert.equal(duplicate.spec.goal, '统计缺货，输出缺货汇总.pptx');
  const ambiguous = await preview({ ...spec, goal: '参考缺货.xlsx并统计缺货' });
  assert.match(ambiguous.spec.questions[0], /目标仍引用原交付物/);
});
