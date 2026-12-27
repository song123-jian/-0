import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { ChevronRight } from 'lucide-react';
import { taskProcessPresentation } from '../../lib/task-process.js';
import { ModelQualityNotice } from '../transcript-events.jsx';
import { ActivityTimeline } from './ActivityTimeline.jsx';

const all = 'all';
const attention = 'attention';
const recovered = 'recovered';
const unassigned = 'unassigned';

function attentionText(counts) {
  return [counts.failed > 0 && `${counts.failed} 项失败待核对`, counts.unknown > 0 && `${counts.unknown} 项结果待核实`,
    counts.deferred > 0 && `${counts.deferred} 项未执行`, counts.cancelled > 0 && `${counts.cancelled} 项已停止`].filter(Boolean).join(' · ');
}

function OverviewRow({ name, children, action, onClick, actionId }) {
  return <div className="process-overview-row"><dt>{name}</dt><dd><span>{children}</span>
    {onClick && <button type="button" className="text-tool" data-process-action={actionId} onClick={onClick}>{action}</button>}
  </dd></div>;
}

function ProcessBody({ message, entries, evidence, view, onNavigate, onPlan, onReport, details, renderResult, onOpenFile, onBrowser, onServices }) {
  const model = useMemo(() => taskProcessPresentation(message, entries, evidence), [message, entries, evidence]);
  const viewport = useRef(null), showRecords = view.mode === 'records';
  const recordFilter = useRef(null);
  const filter = view.filter || all;
  const availableFilter = filter === all || filter === attention || filter === recovered || filter === unassigned || model.stepOptions.has(filter) ? filter : all;
  const filterRows = model.records.filter(item => availableFilter === all || (availableFilter === attention && item.status && item.status !== recovered)
    || (availableFilter === recovered && item.status === recovered) || (availableFilter === unassigned && !item.step) || availableFilter === item.step?.key);
  const navigate = (target, nextFilter = all, focusFilter = false) => onNavigate({ mode: 'records', target, filter: nextFilter, focusFilter });
  const issueText = attentionText(model.counts);
  useLayoutEffect(() => {
    if (view.mode !== 'records' || !viewport.current) return;
    const list = viewport.current;
    const row = view.target && list.querySelector(`[data-process-record="${CSS.escape(view.target)}"]`);
    if (view.focusFilter) {
      recordFilter.current?.focus({ preventScroll: true });
      list.scrollTop = 0;
      return;
    }
    list.scrollIntoView({ block: 'nearest' });
    if (row) {
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
      (row.querySelector('summary, button') || row).focus({ preventScroll: true });
    } else {
      list.scrollTop = 0;
      list.focus({ preventScroll: true });
    }
  }, [view]);

  return <>
    <dl className="process-overview" aria-label="实施过程概览">
      <OverviewRow name="当前" action="查看计划" onClick={onPlan}>{model.current}</OverviewRow>
      {model.focusIssue && <OverviewRow name="需关注" action="定位记录" actionId="attention"
        onClick={() => navigate(model.focusIssue.operation.id, attention)}>{issueText}</OverviewRow>}
      <OverviewRow name="最近结果" action={model.recent?.report ? '查看交付报告' : '定位记录'} actionId="recent"
        onClick={model.recent?.report ? onReport : model.recent?.id ? () => navigate(model.recent.id) : undefined}>
        {model.recent?.text || '暂无可核对的结果'}
      </OverviewRow>
    </dl>
    {model.omissionNotice && <p className="process-record-warning" role="note">{model.omissionNotice}</p>}
    {showRecords ? <div className="process-records">
      <div className="process-record-controls">
        <button type="button" className="text-tool" data-process-action="back" onClick={() => onNavigate({ mode: 'overview', focusSummary: true })}>收起全部记录</button>
        <label>筛选记录 <select ref={recordFilter} aria-label="筛选实施记录" value={availableFilter}
          onChange={event => navigate(null, event.target.value, true)}>
          <option value={all}>全部</option><option value={attention}>需关注</option>
          <option value={recovered}>已恢复</option>
          <optgroup label="计划步骤">
            {[...model.stepOptions].map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            <option value={unassigned}>未关联步骤</option>
          </optgroup>
        </select></label>
      </div>
      <div className="process-record-scroll" aria-label="工具操作记录" role="region" tabIndex={0} ref={viewport}>
        {filterRows.length ? <ActivityTimeline records entries={filterRows} message={message} selectedId={view.target}
          onLocate={id => navigate(id)} onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices} renderResult={renderResult} />
          : <p className="process-record-empty">{model.records.length ? '没有符合筛选条件的记录。' : '本轮没有工具操作记录。'}</p>}
      </div>
      <ModelQualityNotice operations={message.operations} pending={message.pending} />
      {message.reasoningSummaries?.length > 0 && <details className="message-reasoning-summary">
        <summary>推理摘要</summary>
        {message.reasoningSummaries.map(item => <p key={item.id}>{item.text}</p>)}
      </details>}
      {details}
    </div> : <div className="process-overview-actions">
      <button type="button" className="text-tool" data-process-action="all" onClick={() => navigate(null)}>全部记录 <ChevronRight size={13} aria-hidden="true" /></button>
      {model.counts.recovered > 0 && <button type="button" className="text-tool" data-process-action="recovered"
        onClick={() => navigate(model.records.findLast(item => item.status === recovered)?.operation.id, recovered)}>已恢复 {model.counts.recovered} 项</button>}
    </div>}
  </>;
}

export function ProcessPanel({ id, summaryRef, view, message, onOpen, onClose, ...body }) {
  const state = message.pending ? 'active' : message.error || message.cancelled || message.resumable ? 'interrupted' : 'complete';
  return <details className="assistant-activity transcript-process" open={Boolean(view)} data-state={state}
    onKeyDown={event => {
      if (view && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }}>
    <summary ref={summaryRef} aria-controls={id} aria-label="实施过程" onClick={event => {
      event.preventDefault();
      if (view) onClose(); else onOpen(event.currentTarget);
    }}>
      <span>实施过程</span><ChevronRight size={14} aria-hidden="true" />
    </summary>
    <div className="assistant-activity-body" id={id}>
      {view && <ProcessBody {...body} view={view} message={message} />}
    </div>
  </details>;
}
