'use strict';

function formatChatAttachmentError(error, kind = 'file') {
  const folder = kind === 'folder';
  if (error?.name === 'NotFoundError' || ['ENOENT', 'ENOTDIR'].includes(error?.code)) {
    return folder ? '文件夹已不存在或已移动，请重新添加。' : '文件或文件夹已不存在或已移动，请重新添加。';
  }
  if (['NotAllowedError', 'SecurityError'].includes(error?.name) || ['EACCES', 'EPERM'].includes(error?.code)) {
    return folder ? '系统不允许读取该文件夹，请检查访问权限。' : '系统不允许读取该附件，请检查访问权限。';
  }
  const raw = typeof error?.message === 'string' ? error.message : typeof error === 'string' ? error : '';
  const message = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/u, '').trim();
  // Preserve known localized explanations and literal format/unit labels, not raw OS or IPC diagnostics.
  const localized = message.replace(/^“[^”\r\n]*”(?=超过 8 MB。$)/u, '文件').replace(/\b(?:PNG|JPEG|WebP|MP4|WebM|MB)\b/gu, '');
  if (message.length <= 300 && !/[\x00-\x1f\x7f]/u.test(message)
    && /^\p{Script=Han}/u.test(localized) && !/\p{Script=Latin}/u.test(localized)) return message;
  if (folder) return '文件夹清单读取失败，请确认文件夹可用后重试。';
  if (kind === 'drop') return '无法添加拖入的附件，请从文件管理器重新拖入。';
  return '无法读取此附件，请确认文件可用后重新添加。';
}

module.exports = { formatChatAttachmentError };
