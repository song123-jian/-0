'use strict';

const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('./atomic-file.cjs');
const { validOfficePlan } = require('./task-office-run.cjs');

const MAX_FILE_BYTES = 128 * 1024;
const confirmationPrefix = /^确认需求(?:\s|$)/u;
const confirmation = /^确认需求\s+([a-f0-9]{12})[。.]?$/iu;

function validSnapshot(snapshot) {
  return snapshot === null || (snapshot && Number.isSafeInteger(snapshot.number)
    && /^[a-f0-9]{12}$/u.test(snapshot.code) && snapshot.spec?.schemaVersion === 1 && snapshot.spec.status === 'ready'
    && Array.isArray(snapshot.sources) && Array.isArray(snapshot.sourceKeys)
    && snapshot.sourceKeys.length === snapshot.sources.length && snapshot.sourceKeys.every(key => /^[a-f0-9]{64}$/u.test(key)));
}

async function decodeTaskIntentState(encryption, ciphertext) {
  try {
    if (ciphertext.length > MAX_FILE_BYTES) throw new Error('oversized intent state');
    const { result } = await encryption.decryptStringAsync(ciphertext);
    const state = JSON.parse(result);
    if (state.version !== 1 || !Number.isSafeInteger(state.sequence) || state.sequence < 1
      || !Number.isSafeInteger(state.lastNumber) || state.lastNumber < 0
      || !validSnapshot(state.draft) || !validSnapshot(state.confirmed)
      || (state.officePlan != null && !validOfficePlan(state.officePlan))
      || (state.officeReady !== undefined && typeof state.officeReady !== 'boolean')) throw new Error('invalid intent state');
    return state;
  } catch (error) {
    throw new Error('旧版需求记录无法解密或格式无效。', { cause: error });
  }
}

function createTaskIntentStore(directory, encryption) {
  let writes = Promise.resolve();

  function identityOf(binding) {
    if (!binding?.conversationId || !binding.workspaceRoot || !binding.historyDirectory || !binding.contextAccess) {
      throw new Error('请先保存会话，再确认需求规格。');
    }
    return JSON.stringify([
      binding.conversationId, binding.projectId, binding.workspaceRoot, binding.historyDirectory, binding.contextAccess,
    ]);
  }

  function fileFor(identity) { return path.join(directory, createHash('sha256').update(identity).digest('hex') + '.bin'); }

  async function load(binding) {
    const identity = identityOf(binding);
    const target = fileFor(identity);
    if (!await encryption.isAsyncEncryptionAvailable()) throw new Error('系统加密不可用，无法保存需求规格。');
    try {
      if ((await fs.stat(target)).size > MAX_FILE_BYTES) throw new Error('oversized intent state');
      const state = await decodeTaskIntentState(encryption, await fs.readFile(target));
      if (state.identity !== identity) throw new Error('invalid intent state identity');
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, identity, sequence: 0, lastNumber: 0, draft: null, confirmed: null };
      throw new Error('已保存的需求版本无法读取，原记录已保留。', { cause: error });
    }
  }

  function update(binding, sequence, change, assertCurrent) {
    const operation = writes.then(async () => {
      const current = await load(binding);
      assertCurrent();
      if (current.sequence !== sequence) throw new Error('需求版本已变化，请查看最新回复后重试。');
      const next = { ...current, ...change, sequence: sequence + 1 };
      const encrypted = await encryption.encryptStringAsync(JSON.stringify(next));
      if (encrypted.length > MAX_FILE_BYTES) throw new Error('需求规格超出保存上限。');
      assertCurrent();
      await atomicWrite(fileFor(current.identity), encrypted);
      return next;
    });
    writes = operation.catch(() => {});
    return operation;
  }

  return { load, update };
}

async function prepareTaskIntent({ store, binding, stored = true, prompt, preview, assertCurrent }) {
  if (!binding) {
    if (confirmationPrefix.test(prompt)) throw new Error('请在已保存的会话里确认需求规格。');
    const { sourceKeys, ...intent } = await preview(null);
    return intent;
  }
  const state = await store.load(binding);
  assertCurrent();
  if (!stored && (state.sequence || confirmationPrefix.test(prompt))) throw new Error('请在已保存的会话里确认或修正需求规格。');
  if (state.officePlan?.status === 'prepared' && state.officePlan.sequence === state.sequence) {
    throw new Error('办公计划的保存回执待核对。请先使用该计划编号核对原文件，再修正规格。');
  }
  if (confirmationPrefix.test(prompt)) {
    const code = prompt.match(confirmation)?.[1].toLowerCase();
    const draft = state.draft;
    if (!draft || code !== draft.code) throw new Error('确认编号无效或已失效，请核对最新的需求版本。');
    await store.update(binding, state.sequence, { draft: null, confirmed: draft, officeReady: true, officePlan: null }, assertCurrent);
    return { spec: draft.spec, sources: draft.sources, revision: { number: draft.number, confirmed: true }, modelElapsedMs: 0 };
  }
  const { sourceKeys, ...intent } = await preview(state.confirmed);
  assertCurrent();
  if (intent.spec.status === 'clarify') {
    await store.update(binding, state.sequence, { draft: null, officeReady: false, officePlan: null }, assertCurrent);
    return intent;
  }
  const draft = { number: state.lastNumber + 1, code: randomBytes(6).toString('hex'), spec: intent.spec, sources: intent.sources, sourceKeys };
  await store.update(binding, state.sequence, { draft, lastNumber: draft.number, officeReady: false, officePlan: null }, assertCurrent);
  const changes = state.confirmed ? Object.keys(intent.spec).filter(field => {
    if (field === 'sourceIds') return JSON.stringify(sourceKeys) !== JSON.stringify(state.confirmed.sourceKeys);
    return JSON.stringify(intent.spec[field]) !== JSON.stringify(state.confirmed.spec[field]);
  }) : [];
  return { ...intent, revision: { number: draft.number, code: draft.code, changes } };
}

module.exports = { MAX_FILE_BYTES, createTaskIntentStore, decodeTaskIntentState, prepareTaskIntent };
