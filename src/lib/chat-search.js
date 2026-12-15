import { conversationDisplayMessages } from './conversation-workflow.js';

const PALETTE_CHAT_LIMIT = 20;

export function chatSearchPattern(value) {
  const terms = String(value || '').slice(0, 200).trim().split(/\s+/).filter(Boolean);
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return escaped.length ? new RegExp(escaped.join('\\s+'), 'iu') : null;
}

export function findChatSearchMatch(chat, pattern, messages) {
  if (!pattern || pattern.test(chat.title || '')) return { snippet: '' };
  const storedMessages = chat.messages || [];
  const visibleMessages = messages ?? (chat.archivedAt ? storedMessages : conversationDisplayMessages(storedMessages, chat.queuedMessages));
  const excerpt = value => {
    const text = String(value || '');
    const match = pattern.exec(text);
    if (!match) return null;
    const start = Math.max(0, match.index - 44);
    const end = Math.min(text.length, match.index + match[0].length + 64);
    return (start ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
  };
  for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
    const message = visibleMessages[index];
    const snippet = excerpt(message.content);
    if (snippet !== null) return { snippet, messageId: message.id };
  }
  const snippet = excerpt(chat.draft);
  return snippet === null ? null : { snippet };
}

export function findPaletteChatMatches(conversations, pattern) {
  if (!pattern) return [];
  const ordered = conversations.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const titles = [];
  const previews = [];
  for (const chat of ordered) {
    if (pattern.test(chat.title || '')) {
      titles.push({ chat, snippet: '' });
      if (titles.length === PALETTE_CHAT_LIMIT) return titles;
    } else if (previews.length < PALETTE_CHAT_LIMIT) {
      const match = findChatSearchMatch(chat, pattern);
      if (match) previews.push({ chat, ...match });
    }
  }
  return [...titles, ...previews].slice(0, PALETTE_CHAT_LIMIT);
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
    fileContextMeta: { kind: 'chat', sourceResolved: !truncated && Boolean(excerpt), truncated },
    content: `${message.role === 'user' ? '用户' : '助手'}${truncated ? '（节选）' : ''}：\n${start ? '…' : ''}${excerpt}${end < text.length ? '…' : ''}` };
}
