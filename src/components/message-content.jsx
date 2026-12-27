import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Clipboard, Code2, FileCode2, FileText, LoaderCircle, Maximize2, MessageSquareText, Pause, ShieldAlert, WrapText, X } from 'lucide-react';
import { currentPlanStep, formatCompletionTime, formatDuration, hasFinalAnswerBoundary, latestTranscriptPlan, messageDisplayEntries, messageProgressLabel, messageProgressState, modelWaitElapsedMs, parseInline, parseMessageBlocks, progressElapsedMs, reviewTranscriptEntry, showTranscriptProgress, transcriptFinalOffset } from '../lib/message-presentation.js';
import { AgentApproval } from './transcript-events.jsx';
import { HighlightedCode } from './highlighted-code.jsx';
import { ActivitySummary } from './activity/ActivityTimeline.jsx';
import { ProcessPanel } from './activity/ProcessPanel.jsx';
import { messagePathName, parseLocalPaths, sourceLocationLabel } from '../lib/message-paths.js';
import { deliveryPresentation } from '../lib/delivery-report.js';
import { taskFile } from '../lib/task-results.js';
import { processSummaryTarget } from '../lib/task-process.js';
import { DeliveryReport } from './DeliveryReport.jsx';
import './task-transcript.css';

const DeliveryPathContext = createContext(null);

function DeliveryArtifactButton({ artifact }) {
  if (!artifact.open) return <span className="delivery-unavailable" title={artifact.title}>{artifact.label}</span>;
  return <button type="button" className="delivery-artifact-link" title={artifact.title} aria-label={'预览交付文件 ' + artifact.title} onClick={artifact.open}>
    <FileText size={15} aria-hidden="true" /><span>{artifact.label}</span>
  </button>;
}

function linkedDeliveryPaths(content, pathOf) {
  const found = new Set();
  const inline = tokens => {
    for (const token of tokens) {
      const path = token.type === 'path' && pathOf(token);
      if (path) found.add(path);
      if (token.children && token.type !== 'link') inline(token.children);
    }
  };
  const blocks = content => {
    for (const block of content) {
      if (block.type === 'quote') blocks(block.children);
      else if (block.type === 'list') block.items.forEach(blocks);
      else if (block.type === 'table') [block.header, ...block.rows].forEach(row => row.forEach(cell => inline(parseInline(cell))));
      else if (block.type !== 'rule' && block.type !== 'code') inline(parseInline(block.text));
    }
  };
  blocks(parseMessageBlocks(content));
  return found;
}

function PathButton({ token, onPath }) {
  const resolveArtifact = useContext(DeliveryPathContext);
  const artifact = resolveArtifact?.(token);
  if (artifact) return <DeliveryArtifactButton artifact={artifact} />;
  const name = token.label || messagePathName(token.path);
  if (!onPath) return token.code ? <code>{name}</code> : name;
  const { path, line, endLine, column } = token;
  const source = line || token.relative;
  const location = sourceLocationLabel(token);
  return <button type="button" className={'message-path-link' + (source ? ' message-source-link' : '')} title={name}
    aria-label={(source ? '定位源码：' : '打开文件或文件夹：') + name + (location ? '，' + location : '')}
    onClick={() => onPath(path, source ? { path, line, endLine, column } : undefined)}>
    <FileText size={15} aria-hidden="true" />{token.code ? <code>{name}</code> : name}
    {location && <span className="message-source-location" aria-hidden="true"> ({location})</span>}
  </button>;
}

export function MessagePaths({ text, onPath }) {
  return parseLocalPaths(text).map((token, index) => token.type === 'path' ? <PathButton key={index} token={token} onPath={onPath} /> : <React.Fragment key={index}>{token.text}</React.Fragment>);
}

function Inline({ text, tokens = parseInline(text), onPath }) {
  return tokens.map((token, index) => {
    if (token.type === 'text') return <React.Fragment key={index}>{token.text}</React.Fragment>;
    if (token.type === 'break') return <br key={index} />;
    if (token.type === 'code') return <code key={index}>{token.text}</code>;
    if (token.type === 'path') return <PathButton key={index} token={token} onPath={onPath} />;
    if (token.type === 'link') return <a key={index} href={token.href} target="_blank" rel="noreferrer"><Inline tokens={token.children} /></a>;
    const Tag = token.type;
    return <Tag key={index}><Inline tokens={token.children} onPath={onPath} /></Tag>;
  });
}

function CodeBlock({ block, onApplyCode }) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setCopied(false); setError(''); }, [block.text]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(block.text); setCopied(true); setError(''); }
    catch { setError('复制失败，请选择代码后复制'); }
  };
  return <div className="message-code-block">
    <div className="message-code-toolbar"><span><Code2 size={16} aria-hidden="true" />{['text', 'plaintext', 'txt'].includes(block.language) ? '纯文本' : block.language || '代码'}</span><div>
      <button type="button" className="text-tool" aria-label="代码自动换行" aria-pressed={wrapped} title="代码自动换行" onClick={() => setWrapped(value => !value)}><WrapText size={15} aria-hidden="true" /><span className="code-action-label">换行</span></button>
      <button type="button" className="text-tool" aria-label={copied ? '已复制代码' : '复制代码'} title={copied ? '已复制' : '复制代码'} onClick={copy}>{copied ? <Check size={15} /> : <Clipboard size={15} />}<span className="code-action-label">{copied ? '已复制' : '复制'}</span></button>
      {onApplyCode && block.closed && <button type="button" className="text-tool apply-code" aria-label="放入编辑器" title="放入编辑器" onClick={() => onApplyCode(block.text, block.language)}><FileCode2 size={15} /><span className="code-action-label">放入编辑器</span></button>}
    </div></div>
    <pre className={wrapped ? 'message-code-wrapped' : undefined} tabIndex={0} aria-label="代码内容"><code data-language={block.language || undefined}><HighlightedCode text={block.text} language={block.language} complete={block.closed} /></code></pre>
    {error && <p className="message-copy-error" role="alert">{error}</p>}
  </div>;
}

function MessageTable({ block, onPath }) {
  const dialog = useRef(null);
  const trigger = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setCopied(false); setError(''); }, [block.source]);
  useEffect(() => { if (expanded && !dialog.current.open) dialog.current.showModal(); }, [expanded]);

  async function copy() {
    try { await navigator.clipboard.writeText(block.source); setCopied(true); setError(''); }
    catch { setError('表格复制失败'); }
  }

  const copyButton = <button type="button" className="text-tool" aria-label="复制表格 Markdown" onClick={copy}>
    {copied ? <Check size={15} aria-hidden="true" /> : <Clipboard size={15} aria-hidden="true" />}
    {copied ? '已复制' : '复制表格'}
  </button>;
  const table = <div className="message-table-scroll" tabIndex={0} role="region" aria-label="回复表格">
    <table>
      <thead><tr>{block.header.map((cell, column) => <th key={column} scope="col" style={{ textAlign: block.alignment[column] }}><Inline text={cell} onPath={onPath} /></th>)}</tr></thead>
      <tbody>{block.rows.map((row, index) => <tr key={index}>{block.header.map((_, column) => <td key={column} style={{ textAlign: block.alignment[column] }}><Inline text={row[column] || ''} onPath={onPath} /></td>)}</tr>)}</tbody>
    </table>
  </div>;
  const copyError = error && <p className="message-copy-error" role="alert">{error}</p>;

  return <div className="message-table-block">
    <div className="message-code-toolbar">
      {copyButton}
      <button type="button" className="text-tool" ref={trigger} aria-label="展开表格" onClick={() => setExpanded(true)}><Maximize2 size={15} aria-hidden="true" />展开</button>
    </div>
    {table}
    {!expanded && copyError}
    {expanded && <dialog className="message-table-dialog" ref={dialog} aria-label="展开的回复表格" onClose={() => {
      setExpanded(false);
      trigger.current?.focus();
    }}>
      <div className="message-code-toolbar">
        {copyButton}
        <button type="button" className="text-tool" aria-label="关闭展开的表格" onClick={() => dialog.current.close()}><X size={15} aria-hidden="true" />关闭</button>
      </div>
      {table}
      {copyError}
    </dialog>}
  </div>;
}

function Blocks({ blocks, onApplyCode, onPath }) {
  return blocks.map((block, index) => {
    if (block.type === 'code') return <CodeBlock key={index} block={block} onApplyCode={onApplyCode} />;
    if (block.type === 'heading') { const Tag = 'h' + block.level; return <Tag key={index}><Inline text={block.text} onPath={onPath} /></Tag>; }
    if (block.type === 'rule') return <hr key={index} />;
    if (block.type === 'quote') return <blockquote key={index}><Blocks blocks={block.children} onApplyCode={onApplyCode} onPath={onPath} /></blockquote>;
    if (block.type === 'list') {
      const Tag = block.ordered ? 'ol' : 'ul';
      return <Tag key={index} start={block.start}>{block.items.map((item, itemIndex) => {
        const checked = block.taskItems?.[itemIndex];
        const task = checked !== null && checked !== undefined;
        return <li key={itemIndex} className={task ? 'message-task-item' : undefined}>
          {task && <input className="message-task-checkbox" type="checkbox" checked={checked} disabled readOnly aria-label={checked ? '已完成' : '未完成'} />}
          {task ? <div className="message-task-content"><Blocks blocks={item} onApplyCode={onApplyCode} onPath={onPath} /></div>
            : <Blocks blocks={item} onApplyCode={onApplyCode} onPath={onPath} />}
        </li>;
      })}</Tag>;
    }
    if (block.type === 'table') return <MessageTable key={index} block={block} onPath={onPath} />;
    return <p key={index}><Inline text={block.text} onPath={onPath} /></p>;
  });
}

export function MessageContent({ content, onApplyCode, onPath }) {
  const blocks = useMemo(() => parseMessageBlocks(content), [content]);
  return <div className="assistant-message-content"><Blocks blocks={blocks} onApplyCode={onApplyCode} onPath={onPath} /></div>;
}

export function MessageProgress({ message }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!message.pending) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [message.pending, message.startedAt, message.compactionStartedAt, message.modelRequestStartedAt]);
  const elapsed = progressElapsedMs(message, now);
  const waiting = modelWaitElapsedMs(message, now);
  const state = messageProgressState(message);
  const label = messageProgressLabel(message);
  const step = currentPlanStep(message);
  const phaseTiming = message.pending && message.phase === 'compacting' && Number.isFinite(message.compactionStartedAt);
  const inferred = !message.pending && !Number.isFinite(message.elapsedMs) && !Number.isFinite(message.stoppedAfter) && elapsed !== null;
  const finishedAt = !message.pending && Number.isFinite(Date.parse(message.finishedAt)) ? Date.parse(message.finishedAt) : null;
  if (state === 'complete' && elapsed === null && finishedAt === null) return null;
  const StatusIcon = message.approval ? ShieldAlert : message.inputQuestion ? MessageSquareText
    : message.phase === 'paused' ? Pause : LoaderCircle;
  return <div className="message-progress" data-state={state} data-attention={message.pending && StatusIcon !== LoaderCircle ? true : undefined}>
    {(state !== 'complete' || elapsed !== null) && <span className="message-progress-label" role={state === 'complete' ? undefined : 'status'}>
      {message.pending && <StatusIcon size={14} className={StatusIcon === LoaderCircle ? 'spin' : undefined} aria-hidden="true" />}<span>{label}</span>
    </span>}
    {elapsed !== null && <span className="message-elapsed" title={inferred ? '根据历史操作记录起止时间计算' : phaseTiming ? '本次上下文压缩用时' : '本条回复的实际处理时长'}>
      {waiting !== null && `等待 ${formatDuration(waiting)} · 总用时 `}{formatDuration(elapsed)}{inferred && <span className="message-time-note">（操作耗时）</span>}
    </span>}
    {finishedAt !== null && <time className="message-finished-at" dateTime={message.finishedAt} title={new Date(finishedAt).toLocaleString('zh-CN')}>
      {elapsed !== null && <span aria-hidden="true">· </span>}{state === 'cancelled' ? '停止于' : state === 'complete' ? '完成于' : '结束于'} {formatCompletionTime(finishedAt)}
    </time>}
    {step && <span className="message-progress-step">当前步骤：{step}</span>}
  </div>;
}

function ReviewComments({ comments, onPath }) {
  if (!comments.length) return null;
  return <details open className="review-comments">
    <summary><MessageSquareText size={16} aria-hidden="true" /><strong>{comments.length} 条代码审查评论</strong></summary>
    <ol>{comments.map((comment) => {
      const label = sourceLocationLabel(comment);
      const title = <>
        {comment.priority !== null && <span className="review-comment-priority" data-priority={comment.priority}>P{comment.priority}</span>}
        <strong>{comment.title}</strong>
        <span className="review-comment-file" title={comment.file}>{comment.file}{label && ` · ${label}`}</span>
      </>;
      return <li className="review-comment" key={JSON.stringify(comment)}>
        {onPath ? <button className="review-comment-jump" type="button"
          onClick={() => onPath(comment.file, { path: comment.file, line: comment.line, endLine: comment.endLine })}>{title}</button>
          : <div className="review-comment-jump">{title}</div>}
        <p>{comment.body}</p>
      </li>;
    })}</ol>
  </details>;
}

const noInlineMessages = [];

function TranscriptPlan({ revision, pending, ref }) {
  const plan = revision?.plan;
  if (!plan) return null;
  const done = plan.filter(step => step.status === 'completed').length;
  const current = plan.find(step => step.status === 'in_progress');
  const state = done === plan.length && pending ? ' · 计划步骤已完成，任务尚未交付' : '';
  return <details className="transcript-plan" ref={ref}>
    <summary aria-label="查看任务计划">任务计划 {done}/{plan.length}{revision.planRevision > 0 && ` · 第 ${revision.planRevision} 版`}{state}</summary>
    <ol>{plan.map((step, index) => <li key={index} data-state={step.status}><span>{({ completed: '已完成', in_progress: '进行中', pending: '待处理' })[step.status]}</span>{step.text}</li>)}</ol>
    {current && pending && <p>当前步骤 {current.text}</p>}
  </details>;
}

export function AssistantTranscript({ message, onApplyCode, onPath, onApproval, onOpenFile, onBrowser, onServices, renderResult, question,
  details, deliveryChange, artifactInvalid, workspaceRoot, onDeliveryFile, auxiliaryNotice, afterContent,
  inlineMessages = noInlineMessages, renderInlineMessage }) {
  const panelId = useId();
  const summary = useRef(null), source = useRef(null), restore = useRef(null);
  const planRef = useRef(null), reportRef = useRef(null);
  const [processView, setProcessView] = useState(null);
  useLayoutEffect(() => {
    if (!processView && restore.current) {
      const { element, viewport, offset } = restore.current;
      restore.current = null;
      const target = element.isConnected ? element : summary.current;
      target?.focus({ preventScroll: true });
      if (target === element && viewport?.isConnected) {
        viewport.scrollTop += target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset;
      } else target?.scrollIntoView({ block: 'nearest' });
    } else if (processView?.focusSummary) {
      summary.current?.focus({ preventScroll: true });
      summary.current?.nextElementSibling?.scrollIntoView({ block: 'nearest' });
    }
  }, [processView]);
  function openActivity(element, target) {
    const viewport = element.closest('.conversation-scroll');
    source.current = { element, viewport, offset: viewport ? element.getBoundingClientRect().top - viewport.getBoundingClientRect().top : 0 };
    setProcessView(target ? { mode: 'records', target } : { mode: 'overview', focusSummary: true });
  }
  function closeActivity() {
    restore.current = source.current;
    source.current = null;
    setProcessView(null);
  }
  function focusSection(element) {
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: 'nearest' });
  }
  const separate = hasFinalAnswerBoundary(message) || Boolean(message.delivery && !message.error && !message.cancelled);
  const { entries, answer, comments } = useMemo(() => {
    const comments = new Map();
    const parse = entry => {
      const parsed = reviewTranscriptEntry(message, entry);
      for (const comment of parsed.comments) if (comments.size < 50) comments.set(JSON.stringify(comment), comment);
      return { ...entry, text: parsed.text };
    };
    const entries = messageDisplayEntries(message, inlineMessages).map(entry => entry.type === 'text' && (!separate || !entry.final) ? parse(entry) : entry);
    const answer = separate ? parse({ type: 'text', text: (message.content || '').slice(transcriptFinalOffset(message, inlineMessages)).trim(), final: true }).text : '';
    return { entries, answer, comments: Array.from(comments.values()) };
  }, [message.content, message.operations, message.pending, message.finalContentOffset, message.error, message.cancelled, separate, inlineMessages]);

  const progress = showTranscriptProgress(message);
  const settled = !message.pending;
  const interrupted = settled && Boolean(message.error || message.cancelled || message.resumable);
  const plan = latestTranscriptPlan(message);
  const evidence = deliveryPresentation(message, deliveryChange, artifactInvalid);
  const knownArtifacts = useMemo(() => new Map((message.delivery?.artifacts || [])
    .map(value => taskFile(workspaceRoot, value.path)).filter(Boolean).map(file => [file.key, file.relative])), [message.delivery, workspaceRoot]);
  const visibleArtifacts = new Set((evidence?.artifacts || []).map(artifact => taskFile(workspaceRoot, artifact.path)?.key));
  const pathOf = token => token.line ? '' : knownArtifacts.get(taskFile(workspaceRoot, token.path)?.key) || '';
  const artifactPath = evidence && (token => {
    const path = pathOf(token);
    if ((!path && !token.label) || token.line) return null;
    return { label: token.label || messagePathName(token.path), title: path || token.path,
      ...(path && visibleArtifacts.has(taskFile(workspaceRoot, path)?.key) && onDeliveryFile && { open: () => onDeliveryFile(path) }) };
  });
  const inline = useMemo(() => knownArtifacts.size ? linkedDeliveryPaths(answer, token => token.line ? '' :
    knownArtifacts.get(taskFile(workspaceRoot, token.path)?.key) || '') : new Set(), [answer, knownArtifacts, workspaceRoot]);
  const artifacts = evidence && onDeliveryFile && evidence.artifacts.filter(file => !inline.has(file.path));
  const renderText = content => <MessageContent content={content} onPath={onPath} onApplyCode={!message.error && !message.cancelled ? onApplyCode : undefined} />;
  const activityEntries = useMemo(() => entries.filter(entry => entry.operation || entry.entries), [entries]);
  const hasActivity = activityEntries.length > 0 || message.reasoningSummaries?.length > 0 || Boolean(details)
    || message.operations?.some(item => item.name === 'model_quality_warning');
  return <div className="assistant-transcript">
    <div className="transcript-flow">{entries.map(entry => {
      if (entry.type === 'text') return (!separate || !entry.final) && entry.text && <MessageContent key={'text-' + entry.start}
        content={entry.text} onPath={onPath} onApplyCode={entry.final && !message.error ? onApplyCode : undefined} />;
      if (entry.type === 'user') return <React.Fragment key={entry.item.message.id}>{renderInlineMessage?.(entry.item)}</React.Fragment>;
      const id = (entry.entries || [entry])[0].operation.id;
      const active = message.pending && message.phase !== 'paused';
      const target = processSummaryTarget(entry, active);
      return <ActivitySummary key={id} entry={entry} active={active} controls={panelId} target={target}
        expanded={processView?.target === target} onOpen={event => {
          if (processView?.target === target && source.current?.element === event.currentTarget) closeActivity();
          else openActivity(event.currentTarget, target);
        }} />;
    })}</div>
    {(progress || interrupted || settled && message.finishedAt) && <MessageProgress message={message} />}
    {message.approval && <AgentApproval key={message.approval.id} approval={message.approval} onApproval={onApproval} />}
    {question}
    <TranscriptPlan revision={plan} pending={message.pending} ref={planRef} />
    {auxiliaryNotice}
    <ReviewComments comments={comments} onPath={onPath} />
    {separate && (message.operations || []).filter(item => item.visualization).map(item => <React.Fragment key={item.id}>{renderResult?.(item)}</React.Fragment>)}
    {evidence ? <DeliveryPathContext.Provider value={artifactPath}>
      <div ref={reportRef} tabIndex={-1} className="transcript-report-anchor"><DeliveryReport answer={separate ? answer : ''} evidence={evidence} renderText={renderText}
        artifacts={artifacts?.length > 0 && <ul className="delivery-artifacts" aria-label="本轮交付文件">
          {artifacts.map(file => <li key={file.path}><DeliveryArtifactButton artifact={{ label: messagePathName(file.path), title: file.path, open: () => onDeliveryFile(file.path) }} /></li>)}
        </ul>} /></div>
    </DeliveryPathContext.Provider> : separate && answer && renderText(answer)}
    {afterContent}
    {hasActivity && <ProcessPanel id={panelId} summaryRef={summary} view={processView} message={message} entries={activityEntries}
      evidence={!artifactInvalid && !deliveryChange?.undone && !deliveryChange?.undoPending && !deliveryChange?.unavailable ? evidence : null}
      onOpen={openActivity} onClose={closeActivity} onNavigate={setProcessView}
      onPlan={plan ? () => {
        if (!planRef.current) return;
        planRef.current.open = true;
        focusSection(planRef.current.querySelector('summary'));
      } : undefined} onReport={evidence ? () => focusSection(reportRef.current) : undefined}
      details={details} onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices} renderResult={!separate ? renderResult : undefined} />}
  </div>;
}
