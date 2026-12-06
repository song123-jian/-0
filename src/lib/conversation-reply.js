export function createReplyReference(message) {
  if (!message || !['user', 'assistant'].includes(message.role) || typeof message.id !== 'string') return null;
  const excerpt = String(message.content || '').replace(/\s+/gu, ' ').trim().slice(0, 180)
    || (message.images?.length ? '[图片消息]' : message.attachments?.length ? '[附件消息]' : '[消息]');
  return { messageId: message.id, role: message.role, excerpt };
}

export function resolveReplyReference(messages, reference) {
  if (typeof reference?.messageId !== 'string' || !Array.isArray(messages)) return null;
  return createReplyReference(messages.find(message => message.id === reference.messageId));
}
