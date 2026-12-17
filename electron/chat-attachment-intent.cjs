'use strict';

const { hasVideoAttachments } = require('./chat-video-format.cjs');

const CLARIFY_ATTACHMENT_TASK = '希望我用这些资料完成什么任务？';
const sourceOnlyRequest = /^(?:(?:请|就)\s*)*(?:以|按(?:照)?)\s*(?:这个|这份|这些|这几个|(?:我)?(?:刚才|刚刚)?(?:发|上传|附加|选中)的|(?:上面|以上|上述)(?:的)?)?\s*(?:附件|文件夹|文件|目录|资料|材料|内容)?\s*(?:为准|作准|作为依据)(?:\s*(?:吧|即可))?[。.!！]*$/u;

function attachmentIntent({ prompt, images, attachments, droppedFolders, fileContext, missingFolderAttachments, compactOnly,
  resumeMessageId, requestKind, background, goalExecution, intentPreview } = {}) {
  if (compactOnly || resumeMessageId !== undefined || requestKind || background || goalExecution || intentPreview) return '';
  const text = String(prompt || '').trim();
  const materials = attachments?.length || droppedFolders?.length || fileContext;
  if (!text && !images?.length && !hasVideoAttachments(attachments) && materials) return 'attached';
  if ((images?.length || materials || missingFolderAttachments === true) && sourceOnlyRequest.test(text)) return 'reference';
  return '';
}

function awaitingAttachmentSource(messages) {
  const last = messages.at(-1);
  const user = last?.role === 'assistant' && !last.pending ? messages.at(-2) : null;
  if (user?.role !== 'user' || !['attached', 'reference'].includes(user.attachmentClarification)) return null;
  const hasMaterial = message => message?.role === 'user'
    && (message.attachments?.length || message.folderAttachments?.length || message.images?.length || message.fileContext);
  if (hasMaterial(user)) return user;
  const source = messages.find(message => message.id === user.replyTo?.messageId);
  return hasMaterial(source) ? source : null;
}

module.exports = { attachmentIntent, awaitingAttachmentSource, CLARIFY_ATTACHMENT_TASK };
