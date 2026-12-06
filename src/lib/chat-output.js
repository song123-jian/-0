export const CHAT_OUTPUTS = [
  { kind: 'document', label: '文档', mode: 'office', skills: /(?:^|[:/\s-])(?:documents?|docx|word)(?:$|[:/\s-])|文档/i, prompt: '请创建一份 Word 文档（.docx）。' },
  { kind: 'presentation', label: '演示文稿', mode: 'office', skills: /(?:^|[:/\s-])(?:presentations?|pptx?|slides)(?:$|[:/\s-])|演示文稿/i, prompt: '请创建一份演示文稿（.pptx）。' },
  { kind: 'spreadsheet', label: '电子表格', mode: 'office', skills: /(?:^|[:/\s-])(?:spreadsheets?|excel|xlsx)(?:$|[:/\s-])|电子表格/i, prompt: '请创建一份 Excel 电子表格（.xlsx）。' },
  { kind: 'site', label: '站点', mode: 'code', skills: /(?:^|[:/\s-])(?:sites?|websites?|frontend)(?:$|[:/\s-])|站点|前端/i, prompt: '请在当前工作区创建一个可本地预览的站点。' },
];

export function getChatOutput(kind) {
  return CHAT_OUTPUTS.find(output => output.kind === kind);
}

export function selectChatOutput(chat, output) {
  let draft = chat.draft || '';
  const prior = getChatOutput(chat.draftOutputKind)?.prompt;
  if (prior && draft === prior) draft = '';
  else if (prior && draft.endsWith('\n\n' + prior)) draft = draft.slice(0, -prior.length - 2);
  return { draft: draft ? `${draft}\n\n${output.prompt}` : output.prompt, draftOutputKind: output.kind };
}
