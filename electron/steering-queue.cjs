const { normalizeChatImages } = require('./chat-images.cjs');
const { normalizeAttachmentRecords, assertChatVideoImageLimit } = require('./chat-attachments.cjs');
const { normalizeFileContextMeta } = require('./file-context.cjs');
const { normalizeChatAttachmentOrder } = require('./chat-attachment-order.cjs');

const MAX_PENDING = 20;
const MAX_TEXT_LENGTH = 64000;

function createSteeringQueue() {
  const pending = [];
  const seen = new Set();
  const listeners = new Set();
  let closed = false;
  return {
    enqueue(input) {
      if (closed) throw new Error('任务已结束，引导未提交。');
      if (!input || typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.id)) throw new Error('引导标识无效。');
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      const images = normalizeChatImages(input.images);
      const attachments = normalizeAttachmentRecords(input.attachments);
      assertChatVideoImageLimit(images, attachments);
      const fileContext = typeof input.fileContext === 'string' ? input.fileContext : '';
      const fileContextMeta = normalizeFileContextMeta(input.fileContextMeta, fileContext);
      if (fileContext.length > 1_048_576 || fileContext.includes('\0')) throw Error('附加的文件上下文过长或无效。');
      if (text.length > MAX_TEXT_LENGTH || text.includes('\0') || !(text || images.length || attachments.length || fileContext.trim())) {
        throw Error('请填写 64000 字以内的引导内容或添加附件。');
      }
      if (pending.length >= MAX_PENDING) throw new Error('待处理的引导过多，请等待模型接收。');
      if (seen.has(input.id)) throw Error('此引导已提交。');
      const attachmentOrder = normalizeChatAttachmentOrder(input, { images, attachments, fileContext });
      seen.add(input.id);
      pending.push({ id: input.id, text, ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}),
        ...(fileContext ? { fileContext } : {}), ...(fileContext && fileContextMeta ? { fileContextMeta } : {}),
        ...(attachmentOrder ? { attachmentOrder } : {}) });
      for (const listener of listeners) { try { listener(); } catch {} }
      return true;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('引导监听器无效。');
      if (closed) return () => {};
      listeners.add(listener);
      if (pending.length) { try { listener(); } catch {} }
      return () => listeners.delete(listener);
    },
    withdraw(id) {
      const index = pending.findIndex((item) => item.id === id);
      if (index < 0) return false;
      pending.splice(index, 1);
      return true;
    },
    get closed() { return closed; },
    drain() { return pending.splice(0); },
    close() { closed = true; listeners.clear(); return pending.splice(0); },
  };
}

module.exports = { createSteeringQueue };
