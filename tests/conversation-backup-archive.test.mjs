import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { createBackupArchives } = require('../electron/conversation-backup-archive.cjs');
const { FORMAT, VERSION, MAX_CONVERSATIONS, buildConversationBackup, inspectConversationBackup } = require('../electron/conversation-backup.cjs');
const { readConversationJson, writeConversationJson } = require('../electron/conversation-json.cjs');
const stamp = '2026-01-02T00:00:00.000Z';
const chat = (id, content = '验证正文 ' + id) => ({ id, title: id, createdAt: stamp, updatedAt: stamp,
  messages: [{ id: `${id}-message`, role: 'user', content }] });
const library = { version: 2, conversations: [chat('kept')] };

async function setup(t) {
  const parent = await realpath(os.tmpdir());
  const dir = await mkdtemp(path.join(parent, 'scodex-archive-test-'));
  t.after(async () => {
    assert.equal(path.dirname(await realpath(dir)), parent);
    await rm(dir, { recursive: true });
  });
  const source = path.join(dir, 'incoming.json');
  const write = (records, format = FORMAT) => writeFile(source, JSON.stringify({ format, version: VERSION, conversations: records }));
  return { archive: createBackupArchives(dir), dir, source, write };
}

test('streaming import rejects a changed file and rolls back records scanned before an invalid record', async t => {
  const { archive, source, write } = await setup(t);
  await write([chat('first'), chat('second')]);
  const preview = await archive.preview(source, []);
  await write([chat('first'), chat('second', '替换后的正文')]);
  await assert.rejects(archive.import(source, preview, []), /预览后.*变化/u);
  assert.deepEqual(await archive.list([]), []);
  await write([chat('first'), chat('first')]);
  await assert.rejects(archive.import(source, preview, []), /重复/u);
  assert.deepEqual(await archive.list([]), []);
  await write([chat('first')], 'other');
  await assert.rejects(archive.import(source, preview, []), /不.*支持/u);
  assert.deepEqual(await archive.list([]), []);
});

test('archive deduplicates, previews safely, and can export a merged backup readable after reopening', async t => {
  const { archive, dir, source, write } = await setup(t);
  const long = '开始' + '长'.repeat(5000) + '末尾';
  await write([chat('kept'), chat('archived', long), chat('deleted')]);
  const existing = ['kept'];
  const preview = await archive.preview(source, existing);
  assert.deepEqual([preview.importableCount, preview.duplicateCount], [2, 1]);
  const imported = await archive.import(source, preview, existing);
  assert.deepEqual([imported.added, imported.skipped, imported.archiveEntries.length], [2, 1, 2]);
  assert.equal(imported.archiveEntries[0].messages.length, 0);
  const duplicate = await archive.preview(source, existing);
  assert.deepEqual([duplicate.importableCount, duplicate.duplicateCount], [0, 3]);
  const reopened = createBackupArchives(dir);
  assert.deepEqual(await reopened.search('末尾', new AbortController().signal), ['archived']);
  const previewChat = await reopened.read('archived', { preview: true });
  assert.equal(previewChat.messages[0].content.length, 2048);
  assert.equal(previewChat.messages[0].truncated, true);
  assert.equal((await reopened.readForRestore(['archived']))[0].messages[0].content, long);
  const duplicates = [];
  assert.deepEqual((await reopened.list(['archived'], id => duplicates.push(id))).map(record => record.id), ['deleted']);
  assert.deepEqual(duplicates, ['archived']);
  await assert.rejects(reopened.remove(['deleted', 'absent']), /归档聊天已变化/u);
  assert.ok(await reopened.read('deleted'));
  assert.equal(await reopened.remove(['deleted', 'absent'], { allowMissing: true }), 1);
  assert.equal(await createBackupArchives(dir).read('deleted'), null);
  const prefix = buildConversationBackup(library);
  const totals = { conversations: 1, messages: 1 };
  const conversations = (async function* () { yield* prefix.conversations; yield* reopened.export(existing, totals); })();
  const merged = path.join(dir, 'merged.json');
  await writeConversationJson(merged, { ...prefix, conversations });
  const exported = await readConversationJson(merged);
  assert.equal(exported.conversations[1].messages[0].content, long);
  assert.equal(inspectConversationBackup(exported, library).duplicateCount, 1);
  assert.deepEqual(totals, { conversations: 2, messages: 2 });
  const atLimit = { conversations: MAX_CONVERSATIONS, messages: 0 };
  await assert.rejects(async () => { for await (const record of reopened.export(existing, atLimit)) void record; }, /50000/u);
});
