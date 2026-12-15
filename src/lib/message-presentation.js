import { localMessageReference, parseLocalPaths } from './message-paths.js';
import { shellInspections } from './shell-inspection.js';
const MAX_ELAPSED_MS = 7 * 24 * 60 * 60 * 1000;
const boundedTime = (value) => Number.isFinite(value) && value >= 0 ? Math.min(MAX_ELAPSED_MS, Math.floor(value)) : null;

const messageClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const completionClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const recentDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const olderDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });

export function formatMessageClock(date) {
  return messageClock.format(date);
}

export function formatCompletionTime(value, now = new Date()) {
  const date = new Date(value);
  const clock = completionClock.format(date);
  return date.toDateString() === now.toDateString() ? clock : olderDate.format(date) + ' ' + clock;
}

export function messageDayMarkers(messages, now = new Date()) {
  const today = now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const previousDay = yesterday.toDateString();
  const seen = new Set();
  return messages.map(message => {
    if (message.role !== 'user') return null;
    const date = new Date(Date.parse(message.createdAt));
    if (!Number.isFinite(date.getTime())) return null;
    const day = date.toDateString();
    if (seen.has(day)) return null;
    seen.add(day);
    const dateFormat = date.getFullYear() === now.getFullYear() ? recentDate : olderDate;
    const label = day === today ? '今天' : day === previousDay ? '昨天' : dateFormat.format(date);
    return { dateTime: date.toISOString(), label: label + ' ' + formatMessageClock(date) };
  });
}

export function messageElapsedMs(message, now = Date.now()) {
  if (message.pending && Number.isFinite(message.startedAt)) return boundedTime((boundedTime(message.elapsedBeforeResume) ?? 0) + Math.max(0, now - message.startedAt));
  const saved = boundedTime(message.elapsedMs);
  if (saved !== null) return saved;
  if (Number.isFinite(message.stoppedAfter)) return boundedTime(message.stoppedAfter * 1000);
  // Old histories only recorded operation timestamps. Do not invent a duration
  // when neither complete timestamps nor an explicit elapsed value are known.
  const operations = message.operations || [];
  const starts = operations.map((item) => Date.parse(item.startedAt)).filter(Number.isFinite);
  const ends = operations.map((item) => Date.parse(item.endedAt)).filter(Number.isFinite);
  if (starts.length && ends.length) return boundedTime(Math.max(...ends) - Math.min(...starts));
  return null;
}

export function progressElapsedMs(message, now = Date.now()) {
  if (message.pending && message.phase === 'compacting' && Number.isFinite(message.compactionStartedAt)) {
    return boundedTime(Math.max(0, now - message.compactionStartedAt));
  }
  return messageElapsedMs(message, now);
}

export function modelWaitElapsedMs(message, now = Date.now()) {
  return message.pending && message.phase === 'waiting' && Number.isFinite(message.modelRequestStartedAt)
    ? boundedTime(Math.max(0, now - message.modelRequestStartedAt)) : null;
}

export function settledTiming(message, now = Date.now(), elapsedMs) {
  const finished = Number.isFinite(now) ? now : Date.now();
  const value = boundedTime(elapsedMs) !== null ? boundedTime((boundedTime(message.elapsedBeforeResume) ?? 0) + elapsedMs) : messageElapsedMs(message, finished);
  return { startedAt: undefined, compactionStartedAt: undefined, progressRound: undefined, progressRetry: undefined,
    progressTextOffset: undefined, progressOutcome: undefined, progressResultOperationId: undefined,
    modelRequestStartedAt: undefined, waitingAfterRead: undefined,
    elapsedBeforeResume: undefined, finishedAt: new Date(finished).toISOString(),
    ...(value !== null ? { elapsedMs: value } : {}) };
}

export function resumeTranscriptMessage(message, now = Date.now()) {
  return { ...message, pending: true, startedAt: now, elapsedBeforeResume: messageElapsedMs(message) ?? 0,
    finishedAt: undefined, elapsedMs: undefined, stoppedAfter: undefined, error: undefined, cancelled: undefined,
    resumable: undefined, finalContentOffset: undefined, approval: null, inputQuestion: null, phase: 'preparing' };
}

export function messageProgressState(message = {}) {
  if (message.pending) return 'running';
  if (message.error) return 'failed';
  if (message.cancelled) return 'cancelled';
  return message.resumable ? 'blocked' : 'complete';
}

export function messageContentParts(message = {}) {
  const content = typeof message.content === 'string' ? message.content : '';
  if (message.pending) return { activity: content, answer: '' };
  const offset = message.finalContentOffset;
  if (!message.error && !message.cancelled && Number.isInteger(offset) && offset > 0 && offset < content.length) {
    return { activity: content.slice(0, offset).trim(), answer: content.slice(offset).trim() };
  }
  return { activity: '', answer: content };
}

// Later status updates can arrive after more text. Keep the first position so
// the operation stays with the commentary that preceded its invocation.
export function recordMessageOperation(message, update, contentOffset = message.content.length) {
  const operations = [...(message.operations || [])];
  const index = operations.findIndex(operation => operation.id === update.id);
  if (index < 0) operations.push({ ...update, contentOffset });
  else operations[index] = { ...operations[index], ...update, contentOffset: operations[index].contentOffset };
  return operations;
}

export function applyReasoningSummary(message, event) {
  const prior = message.reasoningSummaries || [];
  const summaries = prior.filter(item => item.id !== event.id);
  if (event.status === 'discarded') return prior.length === summaries.length ? message : { ...message, reasoningSummaries: summaries };
  if (!event.text?.trim()) return message;
  return { ...message, reasoningSummaries: [...summaries,
    { id: event.id, text: event.text, status: event.status }].slice(-64) };
}

export function applyCompactionEvent(message, event, now = Date.now()) {
  if (event.type === 'context-compacting') return { ...message, phase: message.phase === 'paused' ? 'paused' : 'compacting', compactionStartedAt: message.compactionStartedAt ?? now, compactionStage: event.stage };
  const succeeded = event.type === 'context-compacted';
  const cycle = event.cycle;
  const cycleLog = cycle ? ` · 周期 ${cycle.cycles} 次，起始 ${cycle.startTokens}，峰值 ${cycle.peakTokens}，下一周期余量 ${cycle.remainderTokens} tokens，归零时间 ${cycle.resetAt}` : '';
  const operation = {
    id: event.compactionId || message.id + '-context-compaction', name: 'context_compaction',
    status: succeeded ? 'succeeded' : 'failed',
    title: succeeded ? event.mode === 'auto' ? '上下文已自动压缩' : '上下文已压缩' : '上下文压缩失败',
    detail: (event.stage === 'timeout-recovery' ? '模型请求超时（HTTP 524）。' : '')
      + (succeeded ? Number.isFinite(event.beforeTokens) && Number.isFinite(event.afterTokens)
        ? `请求上下文估算：${event.beforeTokens} → ${event.afterTokens} tokens`
        : event.stage === 'responses' ? '已收到模型服务的加密压缩项。' : '已生成续接摘要，完整聊天记录仍可查看。'
        : event.message || '') + cycleLog,
    endedAt: cycle?.resetAt || event.checkpoint?.createdAt,
  };
  return { ...message, phase: message.phase === 'paused' ? 'paused' : 'preparing', compactionStartedAt: undefined, compactionStage: undefined,
    operations: recordMessageOperation(message, operation),
    ...(succeeded && event.checkpoint && { contextCheckpoint: event.checkpoint }),
    ...(succeeded && event.cycleState && { contextCycle: event.cycleState }),
    ...(succeeded && Number.isFinite(event.afterTokens) && { contextUsage: { sentTokens: event.afterTokens, capacityTokens: event.capacityTokens } }) };
}

export function applyTranscriptPhase(message, event, now = Date.now()) {
  const progressRound = event.round ?? message.progressRound;
  const sameStream = message.phase === 'streaming' && progressRound === message.progressRound;
  return { ...message, phase: event.phase, progressRound,
    modelRequestStartedAt: event.phase === 'waiting' ? now : undefined,
    progressRetry: event.phase === 'retry' && event.retryIndex > 0 && event.retryIndex <= event.retryLimit
      ? `${event.retryIndex}/${event.retryLimit}` : undefined,
    progressTextOffset: event.phase === 'streaming' ? sameStream ? message.progressTextOffset : message.content?.length ?? 0 : undefined,
    progressOutcome: undefined, progressResultOperationId: undefined };
}

export function applyTranscriptOperation(message, operation, contentOffset) {
  const operations = recordMessageOperation(message, operation, contentOffset);
  if (!message.pending || ['paused', 'compacting'].includes(message.phase)) return { ...message, operations };
  if (operation.status === 'running') return { ...message, operations, phase: 'tool' };
  if (message.phase === 'tool' && !operations.some(item => item.status === 'running')) {
    return { ...message, operations, phase: 'tool-result', progressOutcome: operation.status, progressResultOperationId: operation.id };
  }
  return { ...message, operations };
}

const progressActions = {
  run_command: '正在运行项目命令', read_file: '正在读取文件', read_files: '正在批量读取文件', list_directory: '正在查看目录', search_text: '正在搜索项目内容', inspect_path: '正在检查路径',
  write_file: '正在写入文件', edit_file: '正在修改文件', update_plan: '正在更新任务计划',
  register_implementation_plan: '正在登记实施计划', skill_use: '正在加载任务技能', skill_open: '正在读取技能说明',
  skill_search: '正在查找可用技能', independent_models: '正在收集各路候选方案', independent_model: '正在准备独立候选方案',
  candidate_scores: '正在评判候选方案', independent_synthesis: '正在汇总候选结果', owner_takeover: '正在处理候选分工',
  ask_user: '正在准备需要确认的问题', browser_open: '正在打开网页', browser_read: '正在读取网页内容',
  browser_search: '正在搜索网页', desktop_list_windows: '正在列出应用窗口', desktop_inspect: '正在读取窗口控件',
  desktop_screenshot: '正在获取窗口画面', desktop_activate: '正在切换目标窗口', visualize_render: '正在生成交互图表',
};

function safePathLabel(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/u.test(value)) return '';
  const label = value.split(/[\\/]/).filter(Boolean).at(-1);
  return label && label.length <= 80 && !/[:\u0000-\u001f\u007f]/u.test(label) ? label : '';
}

export function messageProgressLabel(message) {
  if (!message.pending) return ({ failed: '处理失败', cancelled: '已停止', blocked: '任务等待继续' })[messageProgressState(message)] || '用时';
  if (message.approval) return '等待审批';
  if (message.inputQuestion) return '等待回复';
  const round = message.progressRound;
  switch (message.phase) {
    case 'paused': return '已暂停，等待恢复任务';
    case 'compacting': return message.compactionStage === 'timeout-recovery' ? '模型响应超时，正在压缩旧历史' : '正在压缩上下文，保留继续任务所需的信息';
    case 'model': return round > 1 ? `正在整理第 ${round} 轮模型请求` : message.operations?.some(item => item.name === 'confirm_implementation') ? '正在整理已确认方案与项目资料' : '正在整理模型需要的上下文';
    case 'waiting': return round > 1 ? `已提交第 ${round} 轮请求，等待模型返回下一步` : '已提交请求，等待模型返回回复或操作';
    case 'receiving': return '模型已响应，正在接收回复或操作';
    case 'reasoning': return '模型正在处理请求，尚未返回新的正文或操作';
    case 'tool-input': return '已收到工具调用，正在接收操作参数';
    case 'streaming': return '正在接收新的答复';
    case 'buffering-json': return '正在接收结构化回复，校验后显示';
    case 'steering': return '已提交补充，等待模型按最新要求继续';
    case 'retry': return message.progressRetry ? `连接暂未成功，准备第 ${message.progressRetry} 次重试` : '连接暂未成功，正在等待重试';
    case 'tool': {
      const operation = message.operations?.findLast(item => item.status === 'running');
      if (!operation) return '正在处理任务';
      const inspection = commandInspections(operation).at(-1);
      const name = inspection?.name || baseOperationName(operation.name);
      const action = Object.hasOwn(progressActions, name) ? progressActions[name]
        : Object.hasOwn(actionLabels, name) ? '正在' + actionLabels[name] : '正在执行工具操作';
      const pathTarget = Boolean(inspection && fileInspectionNames.has(inspection.name)) || fileInspectionNames.has(name);
      const target = inspection?.target || (pathTarget && (operation.progressTarget || operation.path || operation.readPaths?.[0]))
        || (name === 'run_command' && commandTarget(operation.detail)) || operation.progressTarget;
      const visibleTarget = pathTarget ? safePathLabel(target)
        : typeof target === 'string' && target.length <= 80 && /^[^\\/:\u0000-\u001f\u007f]+$/u.test(target) ? target : '';
      return visibleTarget ? `${action}：${visibleTarget}` : action;
    }
    case 'tool-result': {
      const result = { succeeded: '操作已完成', failed: '操作未成功', deferred: '操作暂未执行', cancelled: '操作已停止', interrupted: '操作已中断' };
      return `${result[message.progressOutcome] || '已收到操作结果'}，准备提交操作结果`;
    }
    default: return message.chatItemState?.resuming ? '正在读取断点及已完成的工具结果' : '正在准备任务，核对对话与附件';
  }
}

export function currentPlanStep(message) {
  if (!message.pending || !['waiting', 'tool', 'tool-result', 'reasoning', 'receiving'].includes(message.phase)) return '';
  const plan = message.operations?.findLast(item => item.status === 'succeeded' && item.plan?.length)?.plan;
  return plan?.find(item => item.status === 'in_progress')?.text || '';
}

export function showTranscriptProgress(message) {
  return Boolean(message.pending && !message.approval && !message.inputQuestion
    && !(message.phase === 'streaming' && message.content?.slice(message.progressTextOffset ?? 0).trim()));
}

export function rebaseOperationOffsets(operations, omittedContentRanges) {
  if (!operations?.length || !omittedContentRanges?.length) return operations;
  return operations.map(operation => {
    const offset = operation.contentOffset;
    if (!Number.isInteger(offset) || offset <= 0) return operation;
    const omitted = omittedContentRanges.reduce((total, [start, end]) => total + Math.max(0, Math.min(offset, end) - start), 0);
    return omitted ? { ...operation, contentOffset: offset - omitted } : operation;
  });
}

export function replaceTranscriptDraft(message, content) {
  return { ...message, content, progressTextOffset: content.length,
    operations: rebaseOperationOffsets(message.operations, [[content.length, message.content.length]]) };
}

export function messageTranscript(message = {}) {
  const content = typeof message.content === 'string' ? message.content : '';
  const operations = message.operations || [];
  const offset = message.finalContentOffset;
  const finalOffset = !message.pending && !message.error && !message.cancelled && Number.isInteger(offset) && offset > 0 && offset <= content.length ? offset : 0;
  const hasAnchors = operations.some(operation => Number.isInteger(operation.contentOffset) && operation.contentOffset >= 0 && operation.contentOffset <= content.length);
  const entries = [];
  let cursor = 0;
  const appendText = (end) => {
    const raw = content.slice(cursor, end);
    const text = raw.trim();
    const reviewIndent = text.startsWith('::code-comment') && /^[\t ]/.test(raw.replace(/^(?:[\t ]*\r?\n)*/, ''));
    if (text) entries.push({ type: 'text', start: cursor, text, final: !message.pending && cursor >= finalOffset, ...(reviewIndent && { reviewIndent: true }) });
    cursor = end;
  };
  const appendTo = (end) => {
    if (finalOffset > cursor && finalOffset < end) appendText(finalOffset);
    appendText(end);
  };

  if (!hasAnchors) appendText(finalOffset);
  operations.forEach((operation, index) => {
    const position = operation.contentOffset;
    // Continuation can fall mid-fence, list, or paragraph. Keep that text whole.
    if (operation.name !== 'response_continue' && Number.isInteger(position) && position > cursor && position <= content.length) appendTo(position);
    entries.push({ type: 'operation', operation, index });
  });
  appendTo(content.length);
  return entries;
}

const fileInspectionNames = new Set(['read_file', 'read_files', 'artifact_read', 'spreadsheet_read', 'image_read', 'list_directory', 'inspect_path']);
const inspectionCache = new WeakMap();

function baseOperationName(name) {
  return name?.replace(/^(?:independent_|subagent\.|takeover_)+/, '');
}

function commandInspections(operation) {
  if (baseOperationName(operation.name) !== 'run_command' || operation.status === 'deferred' ||
      operation.diff || operation.screenshot || operation.visualization) return [];
  if (!inspectionCache.has(operation)) inspectionCache.set(operation, shellInspections(operation.detail));
  return inspectionCache.get(operation);
}

function inspectionEntries(entry) {
  const operation = entry.operation;
  const inspections = operation ? commandInspections(operation) : [];
  if (!inspections.length) return [entry];
  return inspections.map(({ name, target, query }, index) => ({
    ...entry, operation: { id: inspections.length === 1 ? operation.id : operation.id + '-inspection-' + index, name, status: operation.status,
      detail: query ? (sensitiveCommand(query) ? '敏感搜索词' : query) : target,
      ...(name !== 'search_text' && { progressTarget: target }),
    },
  }));
}

const inspectionCaptions = new Map([
  ['read_file', '读取了文件'], ['read_files', '批量读取了文件'], ['list_directory', '查看了目录'], ['search_text', '搜索了内容'], ['inspect_path', '查看了路径'],
]);

export function transcriptToolKind(name) {
  if (name === 'run_command') return 'command';
  if (name === 'browser_search' || name === 'search_text' || name === 'independent_search_text') return 'search';
}

const readSubjects = new Map([
  ['read_file', '文件'], ['read_files', '文件'], ['artifact_read', '文件'], ['spreadsheet_read', '文件'],
  ['list_directory', '目录'], ['inspect_path', '路径'],
  ['image_read', '图片'], ['skill_read', '技能资料'], ['service_logs', '服务日志'],
  ['browser_read', '网页'], ['browser_snapshot', '网页'], ['external_browser_snapshot', '网页'], ['browser_history', '浏览历史'],
]);

function readSubject(name) {
  const kind = baseOperationName(name);
  return readSubjects.get(kind) || (/^mcp_context_[a-f0-9]+_(?:read|prompt)$/.test(kind) ? '资料' : '');
}

function readTargets(operation, subject) {
  const detail = operation.detail || '';
  if (subject === '网页') {
    const address = safeMessageUrl(operation.path) || safeMessageUrl(detail);
    if (!address) return [];
    const { host, pathname } = new URL(address);
    return [{ text: host + (pathname === '/' ? '' : pathname) }];
  }
  if (subject === '浏览历史') return [];
  if (subject === '服务日志' || subject === '资料') return detail.trim() ? [{ text: detail.trim().slice(0, 120) }] : [];
  const recordedFile = /^(\S[^\r\n]*?) · 从第 \d+ 行$/u.exec(detail)?.[1];
  const confirmedName = operation.progressTarget;
  const paths = operation.readPaths?.length ? operation.readPaths : operation.path ? [operation.path] : [];
  const openable = paths.length && operation.status === 'succeeded' && ['文件', '图片'].includes(subject);
  const labels = paths.length ? paths : [confirmedName || recordedFile];
  return labels.filter(path => typeof path === 'string' && !/[\u0000-\u001f\u007f]/u.test(path))
    .map(path => ({ text: safePathLabel(path), ...(openable && { path }) }))
    .filter(part => part.text);
}

function readAction(subject, status) {
  const actions = {
    文件: { read: '已读取', failed: '未能读取', deferred: '暂未读取', cancelled: '已停止读取', interrupted: '读取中断' },
    图片: { read: '已查看图片', failed: '未能查看图片', deferred: '暂未查看图片', cancelled: '已停止查看图片', interrupted: '图片查看中断' },
    目录: { read: '已查看目录', failed: '未能查看目录', deferred: '暂未查看目录', cancelled: '已停止查看目录', interrupted: '目录查看中断' },
    路径: { read: '已检查路径', failed: '未能检查路径', deferred: '暂未检查路径', cancelled: '已停止检查路径', interrupted: '路径检查中断' },
  };
  if (actions[subject]) return actions[subject][status] || actions[subject].failed;
  const verb = { read: '已读取', failed: '未能读取', deferred: '暂未读取', cancelled: '已停止读取', interrupted: '读取中断' }[status] || '未能读取';
  return verb + subject;
}

function fileReadEntry(group) {
  const summaries = [];
  const images = [];
  for (const { operation } of group) {
    if (operation.status === 'running') continue;
    const subject = readSubject(operation.name);
    const status = operation.status === 'succeeded' ? 'read' : operation.status;
    let summary = summaries.at(-1);
    if (!summary || summary.subject !== subject || summary.status !== status) {
      summary = { subject, status, targets: new Map(), events: [], unnamed: false, incomplete: false };
      summaries.push(summary);
    }
    const targets = readTargets(operation, subject);
    for (const target of targets) {
      const key = target.path?.replaceAll('\\', '/').toLowerCase() || target.text;
      if (summary.targets.has(key)) continue;
      summary.targets.set(key, target);
      summary.events.push(target);
    }
    if (!targets.length && !summary.unnamed) {
      summary.unnamed = true;
      summary.events.push({ unnamed: true });
    }
    summary.incomplete ||= operation.incompleteRead === true;
    if (status === 'read' && operation.screenshot?.dataUrl) images.push(operation.screenshot);
  }
  const lines = [];
  for (const { subject, status, events, incomplete } of summaries) {
    const action = readAction(subject, status);
    if (subject === '文件') {
      for (const event of events) {
        if (!event.unnamed) lines.push([action + ' ', event, '。']);
        else if (status === 'read') lines.push(['已读取文件片段，原记录未保存文件名。']);
        else if (status === 'failed') lines.push(['有文件读取未完成。']);
        else lines.push([action + '文件。']);
      }
    } else {
      let names = [];
      const flushNames = () => {
        if (names.length) lines.push([action + ' ', ...names.flatMap((target, index) => index ? ['、', target] : [target]), '。']);
        names = [];
      };
      for (const event of events) {
        if (!event.unnamed) names.push(event);
        else {
          flushNames();
          lines.push([action + '。']);
        }
      }
      flushNames();
    }
    if (incomplete) lines.push(['有' + subject + '读取未完成。']);
  }
  if (!lines.length) return null;
  const parts = lines.flatMap((line, index) => index ? [' ', ...line] : line);
  const text = lines.map(line => line.map(part => typeof part === 'string' ? part : part.text).join('')).join(' ');
  return { type: 'file-read-note', id: group[0].operation.id, text, parts, lines, ...(images.length && { images }) };
}

export function messageDisplayEntries(message) {
  const visibleOperations = message.operations;
  const transcript = messageTranscript({ ...message, operations: visibleOperations }).flatMap(inspectionEntries);
  const firstText = transcript.findIndex(entry => entry.type === 'text');
  const lastText = transcript.findLastIndex(entry => entry.type === 'text');
  const rows = [];
  let operations = [];
  let reads = [];
  const flushReads = () => {
    if (!reads.length) return;
    const note = fileReadEntry(reads);
    if (note) rows.push(note);
    reads = [];
  };
  const flushOperations = () => {
    if (!operations.length) return;
    if (operations.length === 1 && !operations[0].operation.visualization) rows.push(operations[0]);
    else rows.push({ type: 'steps', entries: operations });
    operations = [];
  };
  for (const [index, entry] of transcript.entries()) {
    const operation = entry.operation;
    if (operation && readSubject(operation.name)) {
      flushOperations();
      reads.push(entry);
      continue;
    }
    flushReads();
    const deliveredImage = operation?.status === 'succeeded' && operation.screenshot?.dataUrl;
    const standaloneChart = operation?.visualization && (index < firstText || index > lastText);
    if (entry.type === 'text' || deliveredImage || standaloneChart || operation.name === 'context_compaction') {
      flushOperations();
      rows.push(entry);
    } else if (operation.name !== 'model_quality_warning') operations.push(entry);
  }
  flushReads();
  flushOperations();
  return rows;
}

export function formatDuration(value) {
  const bounded = boundedTime(value);
  if (bounded === null) return '';
  const seconds = Math.floor(bounded / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (hours ? hours + '小时 ' : '') + (minutes || hours ? minutes + '分钟 ' : '') + (seconds % 60) + '秒';
}

export function safeMessageUrl(value) {
  try {
    if (typeof value !== 'string' || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function codeSpanEnd(text, start, length) {
  const runs = /\x60+/g;
  runs.lastIndex = start;
  for (let run; (run = runs.exec(text));) {
    if (run[0].length === length) return run.index;
  }
  return -1;
}

export function parseInline(value, depth = 0) {
  const text = String(value || '');
  const tokens = [];
  const pushText = (content) => {
    if (tokens.at(-1)?.type === 'text') tokens.at(-1).text += content;
    else tokens.push({ type: 'text', text: content });
  };
  for (let i = 0; i < text.length;) {
    const rest = text.slice(i);
    const pathToken = /^[a-z]:[\\/]/i.test(rest) ? parseLocalPaths(rest)[0] : null;
    if (pathToken?.type === 'path') { tokens.push(pathToken); i += pathToken.text.length; continue; }
    const hardBreak = rest.match(/^(?:\\| {2,})\n[ \t]*/);
    if (hardBreak) { tokens.push({ type: 'break' }); i += hardBreak[0].length; continue; }
    const escaped = rest.match(/^\\([\\\x60*_[\]{}()#+.!|>~-])/);
    if (escaped) { pushText(escaped[1]); i += escaped[0].length; continue; }
    const code = rest.match(/^(\x60+)/);
    if (code) {
      const close = codeSpanEnd(text, i + code[1].length, code[1].length);
      if (close >= 0) {
        let content = text.slice(i + code[1].length, close).replace(/\n/g, ' ');
        if (/^ .* $/us.test(content) && /[^ ]/.test(content)) content = content.slice(1, -1);
        const target = localMessageReference(content);
        tokens.push(target ? { type: 'path', ...target, text: content, code: true } : { type: 'code', text: content });
        i = close + code[1].length; continue;
      } else {
        pushText(code[1]);
        i += code[1].length;
        continue;
      }
    }
    const link = rest.match(/^\[([^\]\n]{1,500})\]\((?:<([^>\n]{1,4096})>|([^\n)]{1,4096}))\)/);
    if (link) {
      const destination = link[2] || link[3];
      const target = localMessageReference(destination, { relative: true, encoded: true });
      const href = safeMessageUrl(destination);
      if (target) tokens.push({ type: 'path', ...target, text: link[1], label: link[1] });
      else if (href) tokens.push({ type: 'link', href, children: depth < 4 ? parseInline(link[1], depth + 1) : [{ type: 'text', text: link[1] }] });
      else pushText(link[0]);
      i += link[0].length; continue;
    }
    let matched = false;
    if (depth < 4) {
      for (const [marker, type] of [['**', 'strong'], ['__', 'strong'], ['~~', 'del'], ['*', 'em'], ['_', 'em']]) {
        if (!rest.startsWith(marker) || (marker === '_' && /[\p{L}\p{N}]/u.test(text[i - 1] || ''))) continue;
        const end = text.indexOf(marker, i + marker.length);
        if (end <= i + marker.length || /\s/.test(text[i + marker.length]) || /\s/.test(text[end - 1])) continue;
        tokens.push({ type, children: parseInline(text.slice(i + marker.length, end), depth + 1) });
        i = end + marker.length; matched = true; break;
      }
    }
    if (!matched) { pushText(text[i]); i++; }
  }
  return tokens;
}

function tableCells(line) {
  const text = line.trim();
  const cells = [];
  let cell = '';
  for (let i = Number(text.startsWith('|')); i < text.length;) {
    const char = text[i];
    if (char === '\\' && i + 1 < text.length) {
      cell += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (char.charCodeAt(0) === 96) {
      const ticks = text.slice(i).match(/^\x60+/)[0];
      const close = codeSpanEnd(text, i + ticks.length, ticks.length);
      const end = close < 0 ? i + ticks.length : close + ticks.length;
      const span = text.slice(i, end);
      cell += span.replace(/\\([\\|])/g, (escaped, value) => value === '|' ? value : escaped);
      i = end;
      continue;
    }
    if (char === '|') {
      cells.push(cell.trim());
      cell = '';
      if (i === text.length - 1) return cells;
    } else {
      cell += char;
    }
    i++;
  }
  cells.push(cell.trim());
  return cells;
}
const fenceMatch = (line) => line.match(/^ {0,3}(\x60{3,}|~{3,})\s*([^\s]*)[^\n]*$/);
const headingMatch = (line) => line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/);
const listMatch = (line) => line.match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/);
const isRule = (line) => /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);

function tableHeader(line, next) {
  if (!line.includes('|') || !next?.includes('|')) return null;
  const markers = tableCells(next);
  if (!markers.every(cell => /^:?-{3,}:?$/.test(cell))) return null;
  const header = tableCells(line);
  if (header.length !== markers.length) return null;
  const alignment = markers.map(cell => cell.endsWith(':') ? cell.startsWith(':') ? 'center' : 'right' : 'left');
  return { header, alignment };
}

const commentPrefix = '::code-comment';
const maxReviewComments = 50;
const allowedCommentFields = new Set(['title', 'body', 'file', 'start', 'end', 'priority', 'confidence']);

function parseCodeComment(line) {
  if (!line.startsWith(commentPrefix + '{') || line.length > 8192 || !line.endsWith('}')) return null;
  const fields = new Map();
  const args = line.slice(commentPrefix.length + 1, -1).trim();
  const attribute = /([a-z_]+)\s*=\s*(?:"((?:\\["\\]|[^"\r\n])*)"|(\d+(?:\.\d+)?))(?:\s+|$)/y;
  let consumed = 0;
  while (consumed < args.length) {
    const match = attribute.exec(args);
    if (!match || !allowedCommentFields.has(match[1]) || fields.has(match[1])) return null;
    fields.set(match[1], (match[2] ?? match[3]).replace(/\\(["\\])/g, '$1'));
    consumed = attribute.lastIndex;
  }
  const title = fields.get('title')?.trim();
  const body = fields.get('body')?.trim();
  const file = localMessageReference(fields.get('file'), { relative: true });
  if (!title || title.length > 180 || !body || body.length > 4000 || !file || file.line !== undefined) return null;
  const number = name => /^\d+$/.test(fields.get(name) || '') ? Number(fields.get(name)) : NaN;
  const start = fields.has('start') ? number('start') : undefined;
  const end = fields.has('end') ? number('end') : undefined;
  const prefix = title.match(/^\[P([0-3])\]\s*/i);
  const priority = fields.has('priority') ? number('priority') : prefix ? Number(prefix[1]) : null;
  if ((start !== undefined && (!Number.isSafeInteger(start) || start < 1))
    || (end !== undefined && (!Number.isSafeInteger(end) || !start || end < start))
    || (priority !== null && (!Number.isInteger(priority) || priority < 0 || priority > 3))) return null;
  const heading = prefix ? title.slice(prefix[0].length) : title;
  if (!heading) return null;
  return { title: heading, body, file: file.path, ...(start !== undefined && { line: start }), ...(end !== undefined && { endLine: end }), priority };
}

export function reviewMessageContent(content, { final = false, pending = false } = {}) {
  if ((!final && !pending) || !content.includes(commentPrefix)) return { text: content, comments: [] };
  const lines = content.split(/\r\n?|\n/), visible = [], comments = [], keys = new Set();
  let closing = null;
  for (const [index, raw] of lines.entries()) {
    if (closing) {
      if (closing.test(raw)) closing = null;
    } else {
      const fence = fenceMatch(raw);
      if (fence) closing = new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$');
      else if (raw.startsWith(commentPrefix)) {
        const line = raw.trimEnd();
        const comment = parseCodeComment(line);
        if (comment) {
          if (final && comments.length < maxReviewComments) {
            const key = JSON.stringify(comment);
            if (!keys.has(key)) { keys.add(key); comments.push(comment); }
          }
          continue;
        }
        if (pending && index === lines.length - 1 && (line === commentPrefix || line.startsWith(commentPrefix + '{') && !line.endsWith('}'))) continue;
      }
    }
    visible.push(raw);
  }
  return { text: visible.join('\n').trimEnd(), comments };
}

export function reviewTranscriptEntry(message, entry) {
  return reviewMessageContent((entry.reviewIndent ? ' ' : '') + entry.text, {
    final: entry.final && !message.error && !message.cancelled, pending: message.pending,
  });
}

// The detached window can transfer only a citation actually rendered in its own chat.
export function messageHasSourceReference(message, reference) {
  const matches = candidate => candidate.path === reference.path && candidate.line === reference.line
    && candidate.endLine === reference.endLine && candidate.column === reference.column;
  const inline = tokens => tokens.some(token => token.type === 'path' ? matches(token)
    : token.children && token.type !== 'link' && inline(token.children));
  const blocks = list => list.some(block => {
    if (block.type === 'code' || block.type === 'rule') return false;
    if (block.type === 'quote') return blocks(block.children);
    if (block.type === 'list') return block.items.some(blocks);
    if (block.type === 'table') return [block.header, ...block.rows].some(row => row.some(cell => inline(parseInline(cell))));
    return inline(parseInline(block.text));
  });
  if (message.role === 'user') return inline(parseLocalPaths(message.content));
  if (message.role !== 'assistant') return false;
  return messageTranscript(message).some(entry => {
    if (entry.type !== 'text') return false;
    const review = reviewTranscriptEntry(message, entry);
    return review.comments.some(comment => matches({ ...comment, path: comment.file })) || blocks(parseMessageBlocks(review.text));
  });
}

// A bounded, text-only Markdown subset. React escapes all text; raw HTML and
// model-supplied images are never injected into the desktop renderer.
export function parseMessageBlocks(value, depth = 0) {
  const lines = String(value || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  const startsBlock = (index) => fenceMatch(lines[index]) || headingMatch(lines[index]) || /^ {0,3}>/.test(lines[index])
    || listMatch(lines[index]) || isRule(lines[index]) || tableHeader(lines[index], lines[index + 1]);
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = fenceMatch(line);
    if (fence) {
      const body = []; i++;
      const closing = new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$');
      while (i < lines.length && !closing.test(lines[i])) body.push(lines[i++]);
      const closed = i < lines.length;
      if (closed) i++;
      blocks.push({ type: 'code', language: /^[\w.+-]{1,40}$/.test(fence[2]) ? fence[2] : '', text: body.join('\n'), closed });
      continue;
    }
    const heading = headingMatch(line);
    if (heading) {
      const text = (heading[2] || '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim();
      blocks.push({ type: 'heading', level: heading[1].length, text }); i++; continue;
    }
    if (isRule(line)) { blocks.push({ type: 'rule' }); i++; continue; }
    if (/^ {0,3}>/.test(line) && depth < 8) {
      const body = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) body.push(lines[i++].replace(/^ {0,3}> ?/, ''));
      blocks.push({ type: 'quote', children: parseMessageBlocks(body.join('\n'), depth + 1) }); continue;
    }
    const table = tableHeader(line, lines[i + 1]);
    if (table) {
      const start = i;
      const rows = []; i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(tableCells(lines[i++]));
      blocks.push({ type: 'table', ...table, rows, source: lines.slice(start, i).join('\n') }); continue;
    }
    const first = listMatch(line);
    if (first && depth < 8) {
      const ordered = /^\d/.test(first[2]); const indent = first[1].length; const items = []; const taskItems = [];
      while (i < lines.length) {
        const match = listMatch(lines[i]);
        if (!match || match[1].length !== indent || /^\d/.test(match[2]) !== ordered) break;
        const task = match[3].match(/^\[([ xX])\](?:\s+(.*))?$/);
        const body = [task ? task[2] || '' : match[3]]; const bodyIndent = match[1].length + match[2].length + 1; i++;
        taskItems.push(task ? task[1].toLowerCase() === 'x' : null);
        while (i < lines.length) {
          const next = listMatch(lines[i]);
          if (next && next[1].length <= indent) break;
          if (!lines[i].trim()) {
            let look = i + 1; while (look < lines.length && !lines[look].trim()) look++;
            if (look >= lines.length || (lines[look].match(/^\s*/)[0].length <= indent && !listMatch(lines[look]))) break;
            body.push(''); i++; continue;
          }
          const spaces = lines[i].match(/^\s*/)[0].length;
          if (spaces <= indent) break;
          body.push(lines[i++].slice(Math.min(spaces, bodyIndent)));
        }
        items.push(parseMessageBlocks(body.join('\n'), depth + 1));
        while (i < lines.length && !lines[i].trim()) i++;
      }
      blocks.push({ type: 'list', ordered, start: ordered ? Number.parseInt(first[2], 10) : undefined, items, taskItems }); continue;
    }
    const paragraph = [line]; i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(i)) paragraph.push(lines[i++]);
    blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
  }
  return blocks;
}

const actionLabels = {
  run_command: '运行命令', read_file: '读取', read_files: '批量读取文件', list_directory: '查看目录', search_text: '搜索', inspect_path: '查看路径',
  write_file: '写入', edit_file: '修改', update_plan: '更新计划', register_implementation_plan: '登记实施计划',
  service_start: '启动开发服务', service_logs: '读取服务日志', service_list: '查看开发服务', service_stop: '停止开发服务',
  browser_open: '打开网页', browser_search: '搜索网页', browser_read: '读取网页', browser_snapshot: '读取网页',
  browser_click: '点击网页', browser_fill: '填写网页', browser_press: '发送按键', browser_scroll: '滚动网页',
  browser_screenshot: '截取网页', browser_close: '关闭网页',
  spreadsheet_read: '读取表格', spreadsheet_edit: '保存表格',
  image_read: '查看图片', image_edit: '保存图片',
  artifact_read: '读取办公成品', artifact_write: '保存办公成品', artifact_image: '生成图片', goal_finish: '报告目标结果',
  visualize_render: '生成交互图表',
};
function commandTarget(detail) {
  // Preview only known commands and their recognizable script or action, not shell arguments.
  const line = typeof detail === 'string' ? detail.trimStart().split(/\r?\n/, 1)[0] : '';
  const match = /^(node(?:\.exe)?|python(?:3|\.exe)?|py|npm|pnpm|yarn|git|rg|Get-ChildItem|Get-Content|Select-String|Test-Path)(?=\s|$)/i.exec(line);
  if (!match) return '';
  const program = match[0];
  const rest = line.slice(program.length).trimStart();
  const script = /^(?:[a-z0-9_.-]+[\\/])*([a-z0-9_][a-z0-9_.-]{0,57}\.(?:cjs|mjs|js|py))(?=\s|$)/i;
  const target = /^(?:node(?:\.exe)?|python(?:3|\.exe)?|py)$/i.test(program) ? script.exec(rest)?.[1]
    : /^(?:npm|pnpm|yarn|git)$/i.test(program) ? /^(?:run|test|build|install|ci|status|diff|log|show)(?=\s|$)/i.exec(rest)?.[0] : '';
  return target ? `${program} ${target}` : program;
}

function operationTarget(operation) {
  const target = (operation.name === 'run_command' && commandTarget(operation.detail))
    || operation.progressTarget || operation.path?.split(/[\\/]/).filter(Boolean).at(-1);
  return typeof target === 'string' ? target.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 96) : '';
}

export function operationCaption(operation, narrative = false) {
  if (operation.status === 'deferred') {
    if (operation.deferredReason === 'duplicate') return '已拦截重复操作';
    if (operation.deferredReason === 'loop') return '已暂停重复工具批次 · 原操作未执行';
    if (operation.name === 'advisor_gate') return '等待主模型核验 · 原操作未执行';
    if (operation.deferredReason === 'directory-rules' || operation.title === '已加载目录规则 · 原操作未执行') return '已加载目录规则 · 原操作未执行';
    return '操作暂未执行';
  }
  if (operation.name?.startsWith('model_debate_')) {
    const title = operation.title || operation.name || '三模型讨论';
    const detail = String(operation.detail || '').split('\n')[0].trim();
    if (operation.status === 'running') return '正在' + title;
    if (operation.status === 'succeeded') {
      const phaseResult = ['model_debate_proposal', 'model_debate_review'].includes(operation.name);
      const phase = phaseResult ? title.split(' · ').at(-1) : '';
      const resultDetail = phase && detail.startsWith(phase) ? detail.slice(phase.length) : detail;
      return title + (resultDetail ? (phaseResult ? '' : ' · ') + resultDetail : '');
    }
    const suffix = { failed: '失败', cancelled: '已停止', interrupted: '已中断' }[operation.status] || '';
    return title + (suffix ? ' · ' + suffix : '');
  }
  const verb = actionLabels[operation.name] || (['skill_use', 'skill_open'].includes(operation.name) ? operation.title || '使用 Skill' : '');
  const title = verb || operation.title || operation.name || '操作';
  if (operation.status === 'running') return title.startsWith('正在') ? title : '正在' + title;
  if (operation.status === 'succeeded') {
    if (verb) return title.startsWith('已') ? title : '已' + title;
    if (!narrative || /^(已|检测到|发现|等待)/.test(title) || /(已完成|已结束)$/.test(title)) return title;
    return title + '已完成';
  }
  const suffix = { failed: '失败', cancelled: '已停止', interrupted: '已中断' }[operation.status];
  return narrative && operation.status === 'failed' ? '未成功完成' + title : title + (suffix ? ' · ' + suffix : '');
}

export function operationDetail(operation) {
  const detail = operation.detail;
  if (operation.name === 'context_compaction' && operation.status === 'failed'
    && detail === '已保留原聊天和已有摘要；容量保护允许时继续，仍超限则停止本次请求。') {
    return '未生成新摘要。已保留原聊天和已有摘要。';
  }
  if (operation.name === 'read_file' && detail && operation.path && detail.replaceAll('\\', '/') === operation.path.replaceAll('\\', '/')) return '';
  return detail;
}

const sensitiveCommand = line => /\b(?:Bearer\s+|Basic\s+|sk-[\w-]+|(?:api[_ -]?key|(?:access[_ -]?)?token|password|secret|credential|authorization|cookie)\b)|密钥|密码|https?:\/\/\S*[@?]|\bcurl(?:\.exe)?\b.*\s(?:-[uHb]|--(?:user|header|cookie))\b/i.test(line);

export function operationSummary(operation) {
  const target = operationTarget(operation);
  const preview = (operation.detail?.split(/\r?\n/)[0] || target).slice(0, 160);
  if (operation.name === 'context_compaction') return { caption: operation.title, preview: '' };
  if (operation.name === 'register_implementation_plan') return { caption: operationCaption(operation), preview: '' };
  if (operation.name === 'read_file' && operation.status === 'failed') return { caption: operationCaption(operation), preview: target };
  const toolKind = transcriptToolKind(operation.name);
  if (toolKind === 'search') {
    const caption = operation.status === 'succeeded' && operation.name === 'search_text'
      ? inspectionCaptions.get(operation.name) : operationCaption(operation);
    return { caption, preview: operation.detail?.trim().split(/\r?\n/, 1)[0].slice(0, 160) || '' };
  }
  if (toolKind === 'command') {
    if (operation.status === 'failed' && operation.errorCode === 'windows_sandbox_unavailable') {
      return { caption: 'Windows 命令隔离不可用', preview: target };
    }
    const line = operation.detail?.trimStart().split(/\r?\n/, 1)[0] || '';
    const confirmed = Number.isInteger(operation.exitCode) || (operation.status === 'running' && operation.path);
    const inlineCode = /^(?:(?:node(?:\.exe)?|python(?:3|\.exe)?|py)\s+-(?:e|p|c)\b|(?:powershell|pwsh)(?:\.exe)?\b.*\s-(?:e|enc|encodedcommand|command)\b)/i.test(line);
    const command = confirmed && !sensitiveCommand(line) && !inlineCode ? line.slice(0, 160) : target;
    const caption = operation.status === 'succeeded' ? '运行了命令' : operation.status === 'failed' ? '命令执行失败' : operationCaption(operation);
    return { caption, preview: command || (operation.detail ? 'PowerShell' : '') };
  }
  if (operation.status === 'succeeded' && inspectionCaptions.has(operation.name)) return { caption: inspectionCaptions.get(operation.name), preview: target };
  const combinedCaption = operation.name?.startsWith('model_debate_') && ['running', 'succeeded'].includes(operation.status);
  return { caption: operationCaption(operation), preview: combinedCaption ? '' : target || preview };
}

export function usedSkillNames(operations = []) {
  return [...new Set(operations.filter(item => ['skill_use', 'skill_open'].includes(item.name) && item.status === 'succeeded')
    .map(item => item.detail?.trim()).filter(Boolean))];
}
