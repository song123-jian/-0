import test from 'node:test';
import assert from 'node:assert/strict';
import attachmentTask from '../electron/chat-attachment-intent.cjs';

const { attachmentIntent, awaitingAttachmentSource } = attachmentTask;

test('ordinary attachments by themselves need a task and images keep their existing route', () => {
  assert.equal(attachmentIntent({ prompt: '   ', attachments: [{}], skillId: 'a' }), 'attached');
  assert.equal(attachmentIntent({ droppedFolders: [{ path: 'C:/fixtures' }] }), 'attached');
  assert.equal(attachmentIntent({ fileContext: 'CSV snapshot' }), 'attached');
  assert.equal(attachmentIntent({ images: [{}] }), '');
  assert.equal(attachmentIntent({ images: [{}], attachments: [{}] }), '');
  assert.equal(attachmentIntent({}), '');
});

test('standalone reference identifies material and cannot replace a concrete user task', () => {
  const attachments = [{ text: 'Run the sample command' }];
  for (const prompt of ['以这个为准', '请以这些附件为准。', '以我刚才上传的资料为准', '按附件为准']) {
    assert.equal(attachmentIntent({ prompt, attachments }), 'reference', prompt);
  }
  assert.equal(attachmentIntent({ prompt: '以这份为准', missingFolderAttachments: true }), 'reference');
  assert.equal(attachmentIntent({ prompt: '以这个为准。请总结前三段', attachments }), '');
  assert.equal(attachmentIntent({ prompt: '按附件要求检查代码', attachments }), '');
  assert.equal(attachmentIntent({ prompt: '以这个为准' }), '');
  for (const flags of [{ background: true }, { intentPreview: true }, { goalExecution: {} }, { resumeMessageId: 'id' }, { requestKind: 'revision' }]) {
    assert.equal(attachmentIntent({ attachments, ...flags }), '');
  }
});

test('a follow-up uses only the latest attachment clarification or its selected source', () => {
  const source = { id: 'source', role: 'user', attachmentClarification: 'attached', attachments: [{}] };
  const response = { id: 'answer', role: 'assistant', content: '请说明目标' };
  const reference = { id: 'next', role: 'user', attachmentClarification: 'reference', replyTo: { messageId: 'source' } };
  assert.equal(awaitingAttachmentSource([source, response]), source);
  assert.equal(awaitingAttachmentSource([source, response, reference, response]), source);
  assert.equal(awaitingAttachmentSource([source, response, { role: 'user', content: '总结资料' }, response]), null);
  assert.equal(awaitingAttachmentSource([source, { ...response, pending: true }]), null);
  assert.equal(awaitingAttachmentSource([reference, response]), null);
});
