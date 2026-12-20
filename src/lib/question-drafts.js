const emptyDraft = Object.freeze({ choices: {}, custom: {}, busy: false, error: '' });

export const questionDraftKey = (conversationId, messageId, questionId) => `${conversationId}\0${messageId}\0${questionId}`;

export function createQuestionDrafts() {
  const entries = new Map(), listeners = new Set();
  const notify = () => listeners.forEach(listener => listener());
  return {
    get: key => entries.get(key) || emptyDraft,
    has: key => entries.has(key),
    set(key, value) { entries.set(key, value); notify(); },
    delete(key) { if (entries.delete(key)) notify(); },
    prune(conversations = []) {
      if (!entries.size) return;
      const chats = new Map(conversations.map(chat => [chat.id, chat]));
      let changed = false;
      for (const key of entries.keys()) {
        const [chatId, messageId, questionId] = key.split('\0');
        const message = chats.get(chatId)?.messages?.find(item => item.id === messageId);
        if (!message?.pending || message.inputQuestion?.id !== questionId) {
          entries.delete(key);
          changed = true;
        }
      }
      if (changed) notify();
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
