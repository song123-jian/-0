import chatContinuation from '../../electron/chat-continuation.cjs';

const { isTextOnlyIntent } = chatContinuation;
const chatBodyDelivery = /(?:^|[\n。.!！?？；;])\s*(?:请\s*)?(?:直接|仅|只)在(?:本次|当前)?(?:会话|对话|聊天)(?:中|里)\s*(?:交付|给出|回复)\s*(?:以上|上述|以下|[一二三四五六七八九十百\d]+项)?(?:纯文本|文本|正文|内容|要点|答案)(?=[\s。.!！?？；;，,]|$)/u;

export const CHAT_OUTPUTS = [
  { kind: 'document', label: '文档', mode: 'office', skills: /(?:^|[:/\s-])(?:documents?|docx|word)(?:$|[:/\s-])|文档/i, prompt: '请创建一份 Word 文档（.docx）。' },
  { kind: 'presentation', label: '演示文稿', mode: 'office', skills: /(?:^|[:/\s-])(?:presentations?|pptx?|slides)(?:$|[:/\s-])|演示文稿/i, prompt: '请创建一份演示文稿（.pptx）。' },
  { kind: 'spreadsheet', label: '电子表格', mode: 'office', skills: /(?:^|[:/\s-])(?:spreadsheets?|excel|xlsx)(?:$|[:/\s-])|电子表格/i, prompt: '请创建一份 Excel 电子表格（.xlsx）。' },
  { kind: 'site', label: '站点', mode: 'code', skills: /(?:^|[:/\s-])(?:sites?|websites?|frontend)(?:$|[:/\s-])|站点|前端/i, prompt: '请在当前工作区创建一个可本地预览的站点。' },
];

export function getChatOutput(kind, draft = '') {
  if (kind && (isTextOnlyIntent(draft) || chatBodyDelivery.test(draft))) return undefined;
  return CHAT_OUTPUTS.find(output => output.kind === kind);
}

export function selectChatOutput(chat, output) {
  let draft = chat.draft || '';
  const prior = getChatOutput(chat.draftOutputKind)?.prompt;
  if (prior && draft === prior) draft = '';
  else if (prior && draft.endsWith('\n\n' + prior)) draft = draft.slice(0, -prior.length - 2);
  return { draft: draft ? `${draft}\n\n${output.prompt}` : output.prompt, draftOutputKind: output.kind };
}
