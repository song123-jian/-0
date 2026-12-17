function defaultEntries({ images, attachments, folderAttachments, fileContext, contextName }) {
  const entries = [];
  for (const [kind, items] of [['image', images], ['file', attachments], ['folder', folderAttachments],
    ['context', fileContext || contextName ? [fileContext || contextName] : []]]) {
    if (Array.isArray(items)) items.forEach((item, index) => entries.push({ key: `${kind}:${index}`, kind, index, item }));
  }
  return entries;
}

function orderedChatAttachments(materials, selectionOrders) {
  const entries = defaultEntries(materials);
  if (selectionOrders) {
    return entries.sort((a, b) => (selectionOrders.get(a.item) ?? Number.MAX_SAFE_INTEGER)
      - (selectionOrders.get(b.item) ?? Number.MAX_SAFE_INTEGER));
  }
  if (!Array.isArray(materials.attachmentOrder)) return entries;
  const remaining = new Map(entries.map(entry => [entry.key, entry]));
  const ordered = [];
  for (const key of materials.attachmentOrder.slice(0, entries.length)) {
    if (!remaining.has(key)) continue;
    ordered.push(remaining.get(key));
    remaining.delete(key);
  }
  return [...ordered, ...remaining.values()];
}

// The saved order contains only positions in the other fields, never paths or file content.
function chatAttachmentOrder(materials, selectionOrders) {
  const ordered = orderedChatAttachments(materials, selectionOrders);
  const defaults = defaultEntries(materials);
  return ordered.some((entry, index) => entry.key !== defaults[index].key) ? ordered.map(entry => entry.key) : undefined;
}

function normalizeChatAttachmentOrder(source, normalized) {
  if (!Array.isArray(source.attachmentOrder) || ['images', 'attachments', 'folderAttachments'].some(field =>
    (Array.isArray(source[field]) ? source[field].length : 0) !== (normalized[field]?.length || 0))) return undefined;
  return chatAttachmentOrder({ ...normalized, attachmentOrder: source.attachmentOrder });
}

module.exports = { orderedChatAttachments, chatAttachmentOrder, normalizeChatAttachmentOrder };
