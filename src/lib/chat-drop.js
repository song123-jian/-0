export function classifyDroppedItems(items, fallbackFiles = []) {
  const dropped = [];
  for (const item of Array.from(items || [])) {
    if (item?.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry?.();
    const file = item.getAsFile?.() || null;
    if (entry?.isDirectory) dropped.push({ kind: 'folder', file, name: entry.name || file?.name || '文件夹' });
    else if (file) dropped.push({ kind: 'file', file });
  }
  return dropped.length ? dropped : Array.from(fallbackFiles || [], file => ({ kind: 'file', file }));
}
