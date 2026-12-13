import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { snapshot, mergeSnapshots, restoreLocalResponsesCheckpoints } = require('../electron/sync-snapshot.cjs');
const chat = (id, content) => ({ id, title: id, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', messages: [{ id: id + '-msg', role: 'user', content }] });
const data = entries => ({ library: { version: 2, activeId: entries[0]?.id, conversations: entries }, preferences: {} });
test('independent device additions merge and simultaneous edits preserve both', () => {
  const base = data([chat('same', 'base')]);
  const merged = mergeSnapshots(base, data([chat('same', 'local'), chat('a', 'A')]), data([chat('same', 'remote'), chat('b', 'B')]));
  assert.equal(merged.conflicts, 1); assert.equal(merged.snapshot.library.conversations.length, 4);
  assert.ok(merged.snapshot.library.conversations.some(c => c.messages[0].content === 'remote'));
  assert.equal(mergeSnapshots(merged.snapshot, merged.snapshot, merged.snapshot).conflicts, 0);
});
test('local deletion wins against a remote edit and keeps independent remote additions', () => {
  const base = data([chat('keep', 'keep'), chat('removed', 'old')]);
  const local = data([chat('keep', 'keep')]);
  assert.equal(mergeSnapshots(base, local, base).snapshot.library.conversations.length, 1);
  const merged = mergeSnapshots(base, local, data([chat('keep', 'keep'), chat('removed', 'new'), chat('other', 'other')]));
  assert.deepEqual(merged.snapshot.library.conversations.map(c => c.id).sort(), ['keep', 'other']);
});
test('portable snapshot excludes credentials, permission settings and project bindings', () => {
  const s = data([{ ...chat('id', 'body'), projectId: 'machine-project', composerDraft: { text: 'local per-chat draft' } }]);
  s.preferences = { fontSize: 18, contextAccess: 'manual', apiKey: 'secret' };
  s.library.composerDraft = { text: 'unsent private draft', projectId: 'machine-project' };
  const result = snapshot(s); assert.deepEqual(result.preferences, { fontSize: 18 });
  assert.equal(result.library.conversations[0].projectId, undefined);
  assert.equal(result.library.conversations[0].composerDraft, undefined);
  assert.equal(result.library.composerDraft, undefined);
  assert.throws(() => snapshot({ library: {} }), /有效聊天库/);
});

test('Responses provider state stays on the source device and survives a chat sync', () => {
  const local = data([chat('local', 'request')]);
  const message = { id: 'reply', role: 'assistant', content: '已完成', contextCheckpoint: {
    engine: 'responses', throughId: 'local-msg', sourceHash: '1'.repeat(64), scope: '2'.repeat(64),
    binding: '3'.repeat(64), createdAt: '2026-11-01T00:00:00Z',
    window: [{ type: 'compaction', encrypted_content: 'fixture state' }],
  } };
  local.library.conversations[0].messages.push(message);
  const merged = snapshot(local).library;
  const reply = merged.conversations[0].messages[1];
  assert.equal(reply.contextCheckpoint, undefined);
  restoreLocalResponsesCheckpoints(merged, local.library);
  assert.deepEqual(reply.contextCheckpoint, message.contextCheckpoint);
  const changed = snapshot(local).library;
  changed.conversations[0].messages[1].content = '另一台设备修改的回答';
  restoreLocalResponsesCheckpoints(changed, local.library);
  assert.equal(changed.conversations[0].messages[1].contextCheckpoint, undefined);
});
