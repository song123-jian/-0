'use strict';

const FILE_CONTEXT_KINDS = new Set(['file', 'chat', 'table', 'folder', 'workbench', 'conversation']);
const NON_SOURCE_KINDS = new Set(['folder', 'workbench']);

function normalizeFileContextMeta(value, content) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !FILE_CONTEXT_KINDS.has(value.kind)
    || typeof value.sourceResolved !== 'boolean'
    || typeof value.truncated !== 'boolean') return null;
  const hasContent = typeof content === 'string' && Boolean(content.trim()) && !content.includes('\0');
  return {
    kind: value.kind,
    sourceResolved: value.sourceResolved && !value.truncated && hasContent && !NON_SOURCE_KINDS.has(value.kind),
    truncated: value.truncated,
  };
}

function hasQualifiedFileContextText(content, meta) {
  return normalizeFileContextMeta(meta, content)?.sourceResolved === true;
}

function hasQualifiedAttachmentText(records) {
  return Array.isArray(records) && records.some(item => item?.parsed === true
    && item.truncated !== true && item.parseStatus === 'parsed'
    && typeof item.text === 'string' && Boolean(item.text.trim()));
}

function hasQualifiedTextSource({ attachments, fileContext, fileContextMeta } = {}) {
  return hasQualifiedAttachmentText(attachments) || hasQualifiedFileContextText(fileContext, fileContextMeta);
}

module.exports = {
  FILE_CONTEXT_KINDS,
  normalizeFileContextMeta,
  hasQualifiedFileContextText,
  hasQualifiedAttachmentText,
  hasQualifiedTextSource,
};
