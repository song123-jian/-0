import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clipboardFiles } from '../src/lib/clipboard-files.js';
import { MAX_CHAT_IMAGES, prepareChatImages } from '../src/lib/chat-images.js';

const require = createRequire(import.meta.url);
const { normalizeChatImages, modelMessageContent } = require('../electron/chat-images.cjs');
const { normalizeLibrary } = require('../electron/conversations.cjs');

test('clipboard files include screenshots and copied documents without changing text-only paste', () => {
  const screenshot = new File(['png'], 'screenshot.png');
  const document = new File(['notes'], 'notes.md', { type: 'text/markdown' });
  assert.deepEqual(clipboardFiles({ files: [], items: [{ kind: 'string', getAsFile: () => null }] }), []);
  assert.deepEqual(clipboardFiles({ files: [document], items: [] }), [document]);
  const [image] = clipboardFiles({ files: [], items: [{ kind: 'file', getAsFile: () => screenshot }] });
  assert.equal(image.type, 'image/png');
  assert.equal(image.name, 'screenshot.png');
  assert.equal(image.size, screenshot.size);
});

test('twenty images survive input and model normalization; the twenty-first is refused', async () => {
  assert.equal(MAX_CHAT_IMAGES, 20);
  const dataUrl = 'data:image/jpeg;base64,' + Buffer.from('valid-image').toString('base64');
  const images = Array.from({ length: 20 }, (_, index) => ({ name: `image-${index}.jpg`, dataUrl }));
  assert.equal(normalizeChatImages(images).length, 20);
  assert.equal(modelMessageContent('看图', images).length, 21);
  const library = normalizeLibrary({ conversations: [{ messages: [{ role: 'user', content: '看图', images }] }] });
  assert.equal(library.conversations[0].messages[0].images.length, 20);
  await assert.rejects(prepareChatImages(Array.from({ length: 21 }, () => new File([], 'image.png', { type: 'image/png' }))), /20 张图片/);
});
