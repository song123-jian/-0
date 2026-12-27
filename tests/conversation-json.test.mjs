import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readConversationJson, writeConversationJson } = require('../electron/conversation-json.cjs');
const { stageAtomicFile } = require('../electron/atomic-file.cjs');

async function fixture(t) {
  const parent = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(parent, 'scodex-conversation-json-'));
  t.after(async () => {
    assert.equal(path.dirname(await realpath(root)), parent);
    await rm(root, { recursive: true });
  });
  return root;
}

const library = { version: 2, conversations: [{ id: '甲', messages: [{ content: '隔离🧪数据: [\\"}]' }] }, null], activeId: '甲' };

test('chat JSON works across UTF-8 chunk boundaries with formatting and reordered keys', async t => {
  const file = path.join(await fixture(t), 'old.json');
  await writeFile(file, JSON.stringify(library, null, 2));
  const parsed = await readConversationJson(file, { chunkBytes: 2 });
  assert.deepEqual({ ...parsed }, library);
  await writeFile(file, JSON.stringify(library.conversations));
  assert.deepEqual(await readConversationJson(file, { chunkBytes: 3 }), library.conversations);
});

test('plain and gzip writes preserve the JSON representation and can be read back', async t => {
  const root = await fixture(t);
  const expected = JSON.stringify(library);
  for (const compressed of [false, true]) {
    const file = path.join(root, compressed ? 'chat.json.gz' : 'chat.json');
    assert.equal(await writeConversationJson(file, library, { compressed }), Buffer.byteLength(expected));
    assert.deepEqual({ ...await readConversationJson(file, { compressed, chunkBytes: 3 }) }, library);
    if (!compressed) assert.equal(await readFile(file, 'utf8'), expected);
  }
});

test('streaming limits decoded record bytes and aggregate envelope data before publication', async t => {
  const file = path.join(await fixture(t), 'chat.json');
  const value = { metadata: '甲', conversations: [{ id: 'new', content: '乙🧪' }] };
  const record = Buffer.byteLength(JSON.stringify(value.conversations[0]));
  await writeConversationJson(file, value, { maxRecordBytes: record });
  const seen = [];
  await readConversationJson(file, { chunkBytes: 2, maxRecordBytes: record, onConversation: chat => seen.push(chat) });
  assert.deepEqual(seen, value.conversations);
  await assert.rejects(readConversationJson(file, { chunkBytes: 2, maxRecordBytes: record - 1, onConversation() {} }), { code: 'SCODEX_BACKUP_RECORD_SIZE' });
  await assert.rejects(readConversationJson(file, { maxMetadataBytes: 16, onConversation() {} }), /描述信息过大/u);
  await assert.rejects(writeConversationJson(file, value, { maxRecordBytes: record - 1 }), { code: 'SCODEX_BACKUP_RECORD_SIZE' });
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(value));
});

test('malformed or oversized input and staged output preserve the previous file', async t => {
  const root = await fixture(t);
  const file = path.join(root, 'chat.json');
  await writeFile(file, 'previous');
  const limit = Buffer.byteLength(JSON.stringify(library));
  await assert.rejects(writeConversationJson(file, library, { maxBytes: limit - 1 }), { code: 'SCODEX_BACKUP_SIZE' });
  assert.equal(await readFile(file, 'utf8'), 'previous');
  await assert.rejects(stageAtomicFile(file, handle => handle.writeFile('candidate'), {
    verify() { throw Error('verification failed'); },
  }), /verification failed/u);
  assert.equal(await readFile(file, 'utf8'), 'previous');
  assert.deepEqual(await readdir(root), ['chat.json']);
  assert.equal(await writeConversationJson(file, library, { maxBytes: limit }), limit);
  await assert.rejects(readConversationJson(file, { maxBytes: limit - 1, chunkBytes: 7 }), { code: 'SCODEX_BACKUP_SIZE' });
  for (const malformed of ['{"conversations":[1,]}', '{"conversations":[{}]} trailing', '{"conversations": ["\\']) {
    await writeFile(file, malformed);
    await assert.rejects(readConversationJson(file, { chunkBytes: 4 }), SyntaxError);
  }
  await assert.rejects(readConversationJson(path.join(root, 'missing.json')), { code: 'ENOENT' });
});
