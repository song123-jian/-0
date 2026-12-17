import assert from 'node:assert/strict';
import test from 'node:test';
import attachmentErrors from '../electron/chat-attachment-errors.cjs';

const { formatChatAttachmentError: format } = attachmentErrors;

test('browser and filesystem errors use specific Chinese reasons', () => {
  assert.equal(format(new DOMException('Missing file', 'NotFoundError')), '文件或文件夹已不存在或已移动，请重新添加。');
  assert.equal(format({ code: 'ENOTDIR', message: 'not a directory' }, 'folder'), '文件夹已不存在或已移动，请重新添加。');
  assert.equal(format({ name: 'SecurityError', message: 'Permission denied' }), '系统不允许读取该附件，请检查访问权限。');
  assert.equal(format({ code: 'EPERM', message: 'operation not permitted' }, 'folder'), '系统不允许读取该文件夹，请检查访问权限。');
});

test('existing localized messages and deliberate format labels survive the IPC boundary', () => {
  const denial = '读取工作区文件已被当前权限策略拒绝：此文件不在当前工作空间范围内。';
  assert.equal(format(new Error(denial), 'folder'), denial);
  assert.equal(format(new Error("Error invoking remote method 'chat:prepare-attachments': Error: 正在解析其他附件，请稍候再添加。")), '正在解析其他附件，请稍候再添加。');
  assert.equal(format(new Error('仅支持 PNG、JPEG 或 WebP 图片。')), '仅支持 PNG、JPEG 或 WebP 图片。');
  assert.equal(format(new Error('“test.txt”超过 8 MB。')), '“test.txt”超过 8 MB。');
});

test('unclassified renderer, drag, and folder errors do not expose raw text or stacks', () => {
  assert.equal(format(new Error('Unexpected exception')), '无法读取此附件，请确认文件可用后重新添加。');
  assert.equal(format(new Error('setData failed'), 'drop'), '无法添加拖入的附件，请从文件管理器重新拖入。');
  assert.equal(format(new Error('读取失败：ENOENT opening C:/测试'), 'folder'), '文件夹清单读取失败，请确认文件夹可用后重试。');
  assert.equal(format(new Error('附件读取失败。\nat [unexpected path]')), '无法读取此附件，请确认文件可用后重新添加。');
});
