import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import shadow from '../electron/task-intent-shadow.cjs';
import state from '../electron/task-intent-state.cjs';
import execution from '../electron/task-execution-state.cjs';

const { rebuildTaskIntentShadow, resolveTaskIntentShadowPaths } = shadow;
const hash = value => createHash('sha256').update(value).digest('hex');
const encoding = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async value => Buffer.from(value).reverse(),
  decryptStringAsync: async bytes => ({ result: Buffer.from(bytes).reverse().toString('utf8') }),
};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-shadow-'));
  const sourceProfile = path.join(root, 'legacy');
  const outputProfile = path.join(root, 'output');
  const legacy = path.join(sourceProfile, 'task-intents');
  const output = path.join(outputProfile, 'task-intent-shadow');
  await Promise.all([fs.mkdir(legacy, { recursive: true }), fs.mkdir(outputProfile)]);
  t.after(async () => {
    for (const directory of [legacy, output]) {
      const names = await fs.readdir(directory).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      if (names.length) {
        for (const file of names) await fs.unlink(path.join(directory, file));
      }
      await fs.rmdir(directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    for (const directory of [sourceProfile, outputProfile, root]) await fs.rmdir(directory);
  });
  const paths = { sourceProfile, outputProfile };
  const store = state.createTaskIntentStore(legacy, encoding);
  async function seed(conversationId, change = {}, sequence = 0) {
    const binding = { conversationId, projectId: 'test', workspaceRoot: sourceProfile,
      historyDirectory: sourceProfile, contextAccess: 'manual' };
    const saved = await store.update(binding, sequence, change, () => {});
    return path.join(legacy, hash(saved.identity) + '.bin');
  }
  function read(sql) {
    const db = new DatabaseSync(path.join(output, 'execution.sqlite'), { readOnly: true });
    try { return db.prepare(sql).all().map(row => ({ ...row })); }
    finally { db.close(); }
  }
  return { paths, seed, legacy, output, read, report: path.join(output, 'report.json') };
}

const snapshot = { number: 1, code: 'abcdef012345', spec: { schemaVersion: 1, status: 'ready' }, sources: [], sourceKeys: [] };

test('rebuilding twice preserves each legacy ciphertext and event without duplicate rows', async t => {
  const { paths, seed, read, report } = await fixture(t);
  const attemptId = randomUUID();
  const event = execution.appendExecutionEvent(null, attemptId, 'succeeded', 'high');
  const a = await seed('confirmed', { lastNumber: 1, confirmed: snapshot, officePlan: {
    sequence: 1, code: 'abcdef012345', specCode: snapshot.code, filename: 'Test.docx',
    status: 'committed', sha256: hash('test document'), execution: event,
  } });
  const b = await seed('draft', { lastNumber: 1, draft: snapshot });
  const original = await Promise.all([fs.readFile(a), fs.readFile(b)]);
  const first = await rebuildTaskIntentShadow(paths, encoding);
  assert.equal(first.records, 2);
  assert.equal(first.drafts, 1);
  assert.equal(first.confirmed, 1);
  assert.equal(first.plans, 1);
  assert.equal(first.receipts, 1);
  assert.equal(first.events, 1);
  assert.deepEqual(await rebuildTaskIntentShadow(paths, encoding), first);
  assert.deepEqual(JSON.parse(await fs.readFile(report, 'utf8')), first);
  const rows = read('SELECT record_key, ciphertext, digest, office_status, has_receipt FROM task_state');
  for (const [index, file] of [a, b].entries()) {
    const row = rows.find(entry => entry.record_key === path.basename(file, '.bin'));
    assert.deepEqual(Buffer.from(row.ciphertext), original[index]);
    assert.equal(row.digest, hash(original[index]));
    assert.equal(row.has_receipt, index === 0 ? 1 : 0);
    assert.equal(row.office_status, index === 0 ? 'committed' : null);
    assert.deepEqual(await fs.readFile(file), original[index]);
  }
  assert.deepEqual(read('SELECT phase FROM task_event'), [{ phase: 'succeeded' }]);
  assert.deepEqual(read('PRAGMA foreign_key_check'), []);
});

test('an unreadable record rolls back to the previous complete projection and report', async t => {
  const { paths, seed, read, report } = await fixture(t);
  await seed('prior');
  await rebuildTaskIntentShadow(paths, encoding);
  const before = read('SELECT digest FROM task_state');
  const originalReport = await fs.readFile(report);
  const invalid = await seed('invalid');
  await fs.writeFile(invalid, 'damaged test record');
  await assert.rejects(rebuildTaskIntentShadow(paths, encoding), /无法解密或格式无效/u);
  assert.deepEqual(read('SELECT digest FROM task_state'), before);
  assert.deepEqual(await fs.readFile(report), originalReport);
  assert.equal(await fs.readFile(invalid, 'utf8'), 'damaged test record');
});

test('a source change during decryption invalidates the new snapshot', async t => {
  const { paths, seed, read, report } = await fixture(t);
  await seed('changing');
  await rebuildTaskIntentShadow(paths, encoding);
  const before = read('SELECT digest FROM task_state');
  const originalReport = await fs.readFile(report);
  const updating = { ...encoding, decryptStringAsync: async ciphertext => {
    await seed('changing', { lastNumber: 1, draft: snapshot }, 1);
    return encoding.decryptStringAsync(ciphertext);
  } };
  await assert.rejects(rebuildTaskIntentShadow(paths, updating), /来源|摘要发生变化/u);
  assert.deepEqual(read('SELECT digest FROM task_state'), before);
  assert.deepEqual(await fs.readFile(report), originalReport);
});

test('a source without task records produces an empty projection without an encryption key', async t => {
  const { paths, legacy, read } = await fixture(t);
  await fs.rmdir(legacy);
  const result = await rebuildTaskIntentShadow(paths, { isAsyncEncryptionAvailable: () => assert.fail('No records need decryption') });
  assert.equal(result.records, 0);
  assert.equal(result.events, 0);
  assert.deepEqual(read('SELECT record_key FROM task_state'), []);
});

test('the output cannot be the source, its ancestor or a child directory', async t => {
  const { paths, legacy } = await fixture(t);
  for (const destination of [paths.sourceProfile, path.dirname(paths.sourceProfile), legacy]) {
    assert.throws(() => resolveTaskIntentShadowPaths(paths.sourceProfile, destination), /相互独立/u);
  }
});
