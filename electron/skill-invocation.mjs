// Pure composer mention parsing shared with focused tests. It never reads Skill files.
export function skillMentionAt(value, start = String(value || '').length, end = start) {
  const text = String(value || '');
  if (!Number.isInteger(start) || start < 0 || start > text.length || end !== start) return null;
  const before = text.slice(0, start);
  let fence = '';
  for (const line of before.split(/\r?\n/u)) {
    const marker = /^[ \t]{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (!marker) continue;
    if (!fence) fence = marker;
    else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
  }
  if (fence || before.split('`').length % 2 === 0) return null;
  const match = /(?:^|[\s(（，,])([$@])([\p{L}\p{N}._:/+\-]{0,1024})$/u.exec(before);
  if (!match) return null;
  const offset = match[0].indexOf(match[1]);
  return { start: match.index + offset, end: start, marker: match[1], query: match[2].toLocaleLowerCase() };
}

export function insertSkillMention(value, mention, name) {
  if (!mention || !name) return null;
  const text = String(value || '');
  const insertion = '$' + name + ' ';
  return { value: text.slice(0, mention.start) + insertion + text.slice(mention.end), caret: mention.start + insertion.length };
}
