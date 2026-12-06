export function chatSearchPattern(value) {
  const terms = String(value || '').slice(0, 200).trim().split(/\s+/).filter(Boolean);
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return escaped.length ? new RegExp(escaped.join('\\s+'), 'iu') : null;
}

export function chatSearchExcerpt(chat, pattern) {
  if (!pattern) return '';
  const excerpt = value => {
    const text = String(value || '');
    const match = pattern.exec(text);
    if (!match) return null;
    const start = Math.max(0, match.index - 44);
    const end = Math.min(text.length, match.index + match[0].length + 64);
    return (start ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
  };
  if (excerpt(chat.title) !== null) return '';
  for (let index = (chat.messages?.length || 0) - 1; index >= 0; index -= 1) {
    const snippet = excerpt(chat.messages[index].content);
    if (snippet !== null) return snippet;
  }
  return excerpt(chat.draft);
}

export function chatContextExcerpt(chat, pattern) {
  if (!chat || chat.archivedAt || !pattern) return null;
  const messages = (chat.messages || []).filter(item => ['user', 'assistant'].includes(item.role)
    && !item.pending && !item.error && !item.cancelled && !item.resumable && item.content?.trim());
  const match = messages.findLast(item => pattern.test(item.content));
  const message = match || (pattern.test(chat.title) ? messages.at(-1) : null);
  if (!message) return null;
  const text = message.content.replaceAll('\0', '');
  const index = match ? text.search(pattern) : 0;
  const start = Math.max(0, index - 120);
  const end = Math.min(text.length, start + 640);
  const truncated = start > 0 || end < text.length;
  const excerpt = text.slice(start, end).trim();
  return { path: chat.title, kind: 'chat', truncated,
    content: `${message.role === 'user' ? '用户' : '助手'}${truncated ? '（节选）' : ''}：\n${start ? '…' : ''}${excerpt}${end < text.length ? '…' : ''}` };
}
