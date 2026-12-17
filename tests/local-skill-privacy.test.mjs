import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createLocalSkillPrivacy, privateModelFetch } from '../electron/local-skill-privacy.cjs';

async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'scodex-local-skill-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'local.json');
}

test('private chats are sealed before exposure, survive restart, and never enter sync payloads', async t => {
  const file = await setup(t);
  const privacy = createLocalSkillPrivacy(file);
  const local = { conversations: [{ id: 'work', messages: [{ content: 'synthetic-private-marker' }] }, { id: 'public' }], composerDraft: { text: 'local draft' } };
  assert.equal(privacy.has('work'), false);
  privacy.seal('work');
  privacy.seal('work');
  const reopened = createLocalSkillPrivacy(file);
  assert.equal(reopened.has('work'), true);
  assert.equal(reopened.has('other'), false);
  assert.deepEqual(reopened.outboundLibrary(local).conversations.map(chat => chat.id), ['public']);
  assert.equal(JSON.stringify(reopened.outboundLibrary(local)).includes('synthetic-private-marker'), false);
  assert.deepEqual(reopened.withLocalChats({ conversations: [{ id: 'work', messages: [] }, { id: 'other' }] }, local).conversations,
    [{ id: 'other' }, local.conversations[0]]);
});

test('a corrupt local ledger cannot silently enable a public route', async t => {
  const file = await setup(t);
  await writeFile(file, '{broken');
  const privacy = createLocalSkillPrivacy(file);
  assert.throws(() => privacy.outboundLibrary({ conversations: [] }), /隔离记录/);
  assert.throws(() => privacy.seal('work'), /隔离记录/);
  assert.throws(() => privacy.has('work'), /隔离记录/);
});

test('private transport denies a route change, proxy and unknown target on every dispatch', async () => {
  const endpoint = 'http://127.0.0.1:31012/v1/chat/completions';
  let owns = true;
  const calls = [];
  const request = privateModelFetch(endpoint, () => owns, async (url, options) => { calls.push([url, options]); return 'ok'; });
  assert.equal(await request(endpoint, { method: 'POST', redirect: 'follow' }), 'ok');
  assert.equal(calls[0][1].redirect, 'error');
  await assert.rejects(request('http://127.0.0.1:31013/v1/chat/completions', { method: 'POST' }), /本机/);
  await assert.rejects(request('https://example.invalid/v1/chat/completions', { method: 'POST' }), /本机/);
  await assert.rejects(request(endpoint, { method: 'POST', proxyUrl: 'http://proxy.invalid' }), /本机/);
  owns = false;
  await assert.rejects(request(endpoint, { method: 'POST' }), /本机/);
  assert.equal(calls.length, 1);
});

test('both fork kinds inherit privacy before publication, and sharing checks source and target', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'scodex-private-share-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const file = path.join(temp, 'local.json');
  const privacy = createLocalSkillPrivacy(file);
  privacy.seal('source');
  privacy.inherit('source', 'chat-fork');
  privacy.inherit('source', 'message-fork');
  privacy.inherit('open', 'public-fork');
  const reopened = createLocalSkillPrivacy(file);
  assert.throws(() => reopened.assertShareable('source', 'open'), /仅限本机/);
  assert.throws(() => reopened.assertShareable('open', 'chat-fork'), /仅限本机/);
  assert.throws(() => reopened.assertShareable('message-fork'), /仅限本机/);
  assert.doesNotThrow(() => reopened.assertShareable('open', 'public-fork'));
  const library = { activeId: 'chat-fork', conversations: ['open', 'source', 'chat-fork', 'message-fork'].map(id => ({ id })) };
  assert.deepEqual(reopened.outboundLibrary(library), { activeId: '', conversations: [{ id: 'open' }] });
});
