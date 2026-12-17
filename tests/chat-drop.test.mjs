import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyDroppedItems } from '../src/lib/chat-drop.js';
import attachmentOrdering from '../electron/chat-attachment-order.cjs';

const { orderedChatAttachments, chatAttachmentOrder } = attachmentOrdering;

test('mixed file and directory drops keep the order supplied by Chromium', () => {
  const file = { name: 'notes.md' };
  const folder = { name: 'project' };
  const image = { name: 'sample.png' };
  const result = classifyDroppedItems([
    { kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false }) },
    { kind: 'file', getAsFile: () => folder, webkitGetAsEntry: () => ({ isDirectory: true, name: 'project' }) },
    { kind: 'string', getAsFile: () => ({ name: 'ignored' }) },
    { kind: 'file', getAsFile: () => image },
  ]);
  assert.deepEqual(result, [{ kind: 'file', file }, { kind: 'folder', file: folder, name: 'project' }, { kind: 'file', file: image }]);
});

test('older drag sources still use the file list when entries are unavailable', () => {
  const file = { name: 'old.txt' };
  assert.deepEqual(classifyDroppedItems([{ kind: 'string' }], [file]), [{ kind: 'file', file }]);
});

test('directory entries stay folders when Chromium supplies no File object', () => {
  const result = classifyDroppedItems([
    { kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({ isDirectory: true, name: 'project' }) },
  ], [{ name: 'project' }]);
  assert.deepEqual(result, [{ kind: 'folder', file: null, name: 'project' }]);
});

test('saved positions reflect selection order after a removal and a later addition', () => {
  const removed = { name: 'notes.md' };
  const folder = { name: 'project', path: 'private-folder-path' };
  const image = { name: 'sample.png' };
  const added = { name: 'notes.md' };
  const positions = new WeakMap([[removed, 1], [folder, 2], [image, 3], [added, 4]]);
  const materials = { images: [image], attachments: [added], folderAttachments: [folder] };
  const attachmentOrder = chatAttachmentOrder(materials, positions);
  assert.deepEqual(attachmentOrder, ['folder:0', 'image:0', 'file:0']);
  assert.deepEqual(orderedChatAttachments({ ...materials, attachmentOrder }).map(entry => entry.item), [folder, image, added]);
});
