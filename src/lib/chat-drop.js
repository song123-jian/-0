export function classifyDroppedItems(items, fallbackFiles = []) {
  const files = [];
  const folders = [];
  for (const item of Array.from(items || [])) {
    if (item?.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry?.();
    const file = item.getAsFile?.() || null;
    if (entry?.isDirectory) folders.push({ file, name: entry.name || file?.name || '文件夹' });
    else if (file) files.push(file);
  }
  if (!files.length && !folders.length) files.push(...Array.from(fallbackFiles || []));
  return { files, folders };
}
