import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clipboard, FileCode2, FileText, LoaderCircle, Maximize2, MessageSquareText, Pause, ShieldAlert, WrapText, X } from 'lucide-react';
import { currentPlanStep, formatCompletionTime, formatDuration, messageDisplayEntries, messageProgressLabel, messageProgressState, modelWaitElapsedMs, parseInline, parseMessageBlocks, progressElapsedMs, reviewTranscriptEntry, showTranscriptProgress } from '../lib/message-presentation.js';
import { AgentApproval, TranscriptEvent, TranscriptEventGroup, TranscriptOverview, ModelQualityNotice } from './transcript-events.jsx';
import { HighlightedCode } from './highlighted-code.jsx';
import { MessageImageGallery } from './message-image-gallery.jsx';
import { messagePathName, parseLocalPaths, sourceLocationLabel } from '../lib/message-paths.js';

function PathButton({ token, onPath }) {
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
    <div className="message-code-toolbar"><span>{block.language || '代码'}</span><div>
      <button type="button" className="text-tool" aria-label="代码自动换行" aria-pressed={wrapped} title="代码自动换行" onClick={() => setWrapped(value => !value)}><WrapText size={15} aria-hidden="true" />换行</button>
      <button type="button" className="text-tool" aria-label="复制代码" onClick={copy}>{copied ? <Check size={15} /> : <Clipboard size={15} />}{copied ? '已复制' : '复制'}</button>
      {onApplyCode && block.closed && <button type="button" className="text-tool apply-code" onClick={() => onApplyCode(block.text, block.language)}><FileCode2 size={15} />放入编辑器</button>}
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

export function AssistantTranscript({ message, onApplyCode, onPath, onApproval, onOpenFile, onBrowser, onServices, renderResult, question }) {
  // Consecutive tools move into a group as the turn streams. Keep disclosure state with the operation ID.
  const [expandedOperations, setExpandedOperations] = useState(() => new Set());
  const setOperationOpen = (id, open) => setExpandedOperations(current => {
    const next = new Set(current);
    if (open) next.add(id);
    else next.delete(id);
    return next;
  });
  const { entries, comments } = useMemo(() => {
    const comments = new Map();
    const entries = messageDisplayEntries(message).map(entry => {
      if (entry.type !== 'text') return entry;
      const parsed = reviewTranscriptEntry(message, entry);
      for (const comment of parsed.comments) if (comments.size < 50) comments.set(JSON.stringify(comment), comment);
      return { ...entry, text: parsed.text };
    });
    return { entries, comments: Array.from(comments.values()) };
  }, [message.content, message.operations, message.pending, message.finalContentOffset, message.error, message.cancelled]);
  const progress = showTranscriptProgress(message);
  const activityRunning = message.pending && message.phase !== 'paused' && !message.approval && !message.inputQuestion;
  const renderEntry = entry => {
    if (entry.type === 'file-read-note') return <React.Fragment key={'read-' + entry.id}>
      <div className="message-file-read">{(entry.lines || [entry.parts]).map((line, lineIndex) => <p key={lineIndex} className="message-file-read-line">
        {line.map((part, index) => typeof part === 'string' ? part : part.path && onOpenFile
          ? <button key={index} type="button" className="message-path-link" title={part.text} onClick={() => onOpenFile(part.path)}>{part.text}</button>
          : <React.Fragment key={index}>{part.text}</React.Fragment>)}
      </p>)}</div>
      {entry.images && <MessageImageGallery images={entry.images} label="已读取" />}
    </React.Fragment>;
    if (entry.type === 'text') return entry.text && <MessageContent key={'text-' + entry.start} content={entry.text} onPath={onPath} onApplyCode={entry.final && !message.error ? onApplyCode : undefined} />;
    if (entry.entries) {
      const key = 'activity-' + entry.entries[0].operation.id;
      return <TranscriptEventGroup key={key} entry={entry} active={activityRunning} renderEntry={renderEntry} />;
    }
    const { operation, index } = entry;
    const failedManualCompaction = message.contextAction && message.error && operation.name === 'context_compaction' && operation.status === 'failed';
    return <React.Fragment key={'operation-' + operation.id}>
      <TranscriptEvent operation={failedManualCompaction ? { ...operation, output: message.error } : operation} index={index}
        open={expandedOperations.has(operation.id)} onOpenChange={open => setOperationOpen(operation.id, open)}
        onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices} />
      {renderResult?.(operation)}
    </React.Fragment>;
  };
  return <div className="assistant-transcript">
    {!message.pending && <MessageProgress message={message} />}
    <ModelQualityNotice operations={message.operations} pending={message.pending} />
    {message.reasoningSummaries?.length > 0 && <details className="message-reasoning-summary">
      <summary>推理摘要</summary>
      {message.reasoningSummaries.map(item => <p key={item.id}>{item.text}</p>)}
    </details>}
    {entries.map(entry => renderEntry(entry))}
    {message.operations?.length > 0 && <TranscriptOverview operations={message.operations} onOpenFile={onOpenFile} />}
    <ReviewComments comments={comments} onPath={onPath} />
    {message.approval && <AgentApproval key={message.approval.id} approval={message.approval} onApproval={onApproval} />}
    {question}
    {progress && <MessageProgress message={message} />}
  </div>;
}
