import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuestionDrafts, questionDraftKey } from '../src/lib/question-drafts.js';

test('Pending answers stay isolated across chats and retain text while switching', () => {
  const store = createQuestionDrafts();
  const a = questionDraftKey('a', 'message', 'question');
  const b = questionDraftKey('b', 'message', 'question');
  const saved = { choices: { 0: 2 }, custom: { 0: '保留长中文答复' }, busy: false, error: '重试' };
  store.set(a, saved);
  assert.equal(store.get(b).custom[0], undefined);
  store.prune(['a', 'b'].map(id => ({ id, messages: [{ id: 'message', pending: true, inputQuestion: { id: 'question' } }] })));
  assert.equal(store.get(a), saved);
});

test('Completion, cancellation, changed questions and deleted chats release their drafts once', () => {
  const store = createQuestionDrafts();
  const ids = ['complete', 'cancel', 'changed', 'deleted', 'pending'];
  const keys = ids.map(id => questionDraftKey(id, 'message', 'question'));
  for (const key of keys) store.set(key, { busy: true });
  let notifications = 0;
  const off = store.subscribe(() => notifications++);
  const chats = ids.filter(id => id !== 'deleted').map(id => ({ id, messages: [{ id: 'message',
    pending: id === 'pending' || id === 'changed', inputQuestion: id === 'cancel' ? undefined : { id: id === 'changed' ? 'next' : 'question' } }] }));
  store.prune(chats);
  assert.deepEqual(keys.map(key => store.has(key)), [false, false, false, false, true]);
  assert.equal(notifications, 1);
  store.prune(chats);
  assert.equal(notifications, 1);
  off();
  store.delete(keys.at(-1));
  assert.equal(store.has(keys.at(-1)), false);
  assert.equal(notifications, 1);
});
