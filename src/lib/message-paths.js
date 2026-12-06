const drivePath = /^[a-z]:[\\/]/i;
const absolutePath = value => drivePath.test(value) || /^\/(?!\/)[^\s]/.test(value);
const invalidCharacters = /[\x00-\x1f\x7f<>|?*\x60]/;
const positiveLocation = value => Number.isSafeInteger(value) && value > 0;

export function localMessageReference(value, { relative = false, encoded = false } = {}) {
  if (typeof value !== 'string' || value.length > 4096 || invalidCharacters.test(value)) return null;
  let target = value.trim();
  if (/^file:\/\//i.test(target)) {
    // Do not turn remote file URLs or encoded network paths into local paths.
    if (!/^file:\/\/\/(?!\/)/i.test(target) || target.includes('\\')) return null;
    target = target.slice('file://'.length);
    encoded = true;
  }
  const location = target.match(/#L(\d+)(?:-L?(\d+))?$|:(\d+)(?:-(\d+)|:(\d+))?$/i);
  let line, endLine, column;
  if (location) {
    line = Number(location[1] || location[3]);
    endLine = (location[2] || location[4]) === undefined ? undefined : Number(location[2] || location[4]);
    column = location[5] === undefined ? undefined : Number(location[5]);
    if (!positiveLocation(line) || (endLine !== undefined && (!positiveLocation(endLine) || endLine < line)) || (column !== undefined && !positiveLocation(column))) return null;
    target = target.slice(0, location.index);
  }
  if (encoded && target.includes('%')) {
    try { target = decodeURIComponent(target); } catch { return null; }
  }
  target = target.replace(/^\/([a-z]:[\\/])/i, '$1');
  if (!target || invalidCharacters.test(target) || /[:#]/.test(target.replace(/^[a-z]:(?=[\\/])/i, '')) || /^[\\/]{2}/.test(target)) return null;
  const isRelative = !absolutePath(target);
  if (isRelative) {
    if (!relative || /^[\\/]/.test(target)) return null;
    target = target.replace(/^\.[\\/]/, '');
    // A Markdown relative destination must look like a local file, not a bare anchor or protocol.
    if (!target || target.split(/[\\/]/).some(part => !part || part === '.' || part === '..') || !/[^\\/\s]+\.[\p{L}\p{N}_+-]+$/u.test(target) && line === undefined) return null;
  }
  return { path: target, ...(line !== undefined && { line }), ...(endLine !== undefined && { endLine }),
    ...(column !== undefined && { column }), ...(isRelative && { relative: true }) };
}

export function localMessagePath(value) { return localMessageReference(value)?.path ?? null; }

export function sourceLocationLabel({ line, endLine, column } = {}) {
  if (!line) return '';
  return (endLine && endLine > line ? `第 ${line}–${endLine} 行` : `第 ${line} 行`) + (column ? `，第 ${column} 列` : '');
}

export function messagePathName(value) {
  const text = String(value || '').replace(/[\\/]+$/, '');
  return text.split(/[\\/]/).filter(Boolean).at(-1) || '附件';
}

export function parseLocalPaths(value) {
  const text = String(value || '');
  const tokens = [];
  const pattern = /["'\x60]([a-z]:[\\/][^\r\n"'\x60]+)["'\x60]|[a-z]:[\\/][^\s<>"'|?*\x60，。；！？、）]+/gi;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > 0 && /[\w/\\]/.test(text[match.index - 1])) continue;
    let display = match[1] || match[0].replace(/[.,;!)}\]]+$/, '');
    const target = localMessageReference(display);
    if (!target) continue;
    const start = match.index + (match[1] ? 1 : 0);
    if (start > offset) tokens.push({ type: 'text', text: text.slice(offset, start) });
    tokens.push({ type: 'path', text: display, ...target });
    offset = start + display.length;
  }
  if (offset < text.length) tokens.push({ type: 'text', text: text.slice(offset) });
  return tokens;
}
