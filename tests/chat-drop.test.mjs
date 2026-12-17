import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyDroppedItems } from '../src/lib/chat-drop.js';

test('directory drops are separated from files before attachment parsing', () => {
  const file = { name: 'notes.txt' };
  const folder = { name: 'project' };
  const result = classifyDroppedItems([
    { kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false }) },
    { kind: 'file', getAsFile: () => folder, webkitGetAsEntry: () => ({ isDirectory: true, name: 'project' }) },
    { kind: 'string', getAsFile: () => ({ name: 'ignored' }) },
  ]);
  assert.deepEqual(result.files, [file]);
  assert.deepEqual(result.folders, [{ file: folder, name: 'project' }]);
});
test('older drag sources still use the file list when entries are unavailable', () => {
  const fallback = [{ name: 'old.txt' }];
  assert.deepEqual(classifyDroppedItems([{ kind: 'string' }], fallback), { files: fallback, folders: [] });
});

test('directory entries stay folders when Chromium supplies no File object', () => {
  const fallback = [{ name: 'project' }];
  const result = classifyDroppedItems([
    { kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({ isDirectory: true, name: 'project' }) },
  ], fallback);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.folders, [{ file: null, name: 'project' }]);
});
