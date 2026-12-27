import React, { useState } from 'react';
import { activityGroupState, activityRowOpen, baseOperationName } from '../../lib/activity-model.js';
import { CircleAlert, ListCollapse, LoaderCircle, SquareTerminal } from 'lucide-react';
import { groupHeading } from '../../lib/activity-format.js';
import { operationSummary } from '../../lib/message-presentation.js';
import { ActivityGroup } from './ActivityGroup.jsx';
import { ActivityRow } from './ActivityRow.jsx';
import './activity.css';

export function ActivitySummary({ entry, active, controls, target, expanded, onOpen }) {
  const entries = entry.entries || [entry];
  const running = active && entries.some(({ operation }) => operation.status === 'running');
  const { issues } = groupHeading(entries);
  const count = predicate => entries.filter(({ operation }) => operation.status === 'succeeded' && predicate(baseOperationName(operation.name))).length;
  const commands = count(name => name === 'run_command');
  const searches = count(name => name === 'browser_search');
  const other = entries.filter(({ operation }) => operation.status !== 'succeeded'
    || !['run_command', 'browser_search'].includes(baseOperationName(operation.name)));
  const otherCaption = other.length === 1 ? operationSummary(other[0].operation).caption
    : other.length ? groupHeading(other).caption : '';
  const caption = [commands && `已运行 ${commands} 条命令`, searches && `已搜索网页 ${searches} 次`, otherCaption,
    running && '进行中'].filter(Boolean).join(' · ');
  const Icon = running ? LoaderCircle : issues ? CircleAlert : entry.operation?.name === 'context_compaction' ? ListCollapse : SquareTerminal;
  return <button type="button" className="transcript-activity-summary" aria-controls={controls} aria-expanded={expanded}
    onClick={onOpen} data-activity-id={target}>
    <Icon size={14} className={running ? 'spin' : undefined} aria-hidden="true" />
    <span>{caption || '查看工具操作'}{issues ? ` · ${issues}` : ''}</span>
  </button>;
}

const recordLabels = { failed: '操作失败', unknown: '结果待核实', cancelled: '已停止', deferred: '未执行', recovered: '操作已恢复' };

export function ActivityTimeline({ entries, message, renderText, renderResult, records, selectedId, onLocate, onOpenFile, onBrowser, onServices }) {
  const [choices, setChoices] = useState(() => new Map());
  const active = message.pending && message.phase !== 'paused' && !message.approval && !message.inputQuestion;
  function setOpen(key, open) {
    setChoices(previous => new Map(previous).set(key, open));
  }

  function renderRow({ operation, index, status, recoveredBy, recoveryKind }) {
    const key = 'row:' + operation.id;
    const manualFailure = message.contextAction && message.error && operation.name === 'context_compaction' && operation.status === 'failed';
    const open = activityRowOpen(operation, choices);
    const row = <ActivityRow operation={manualFailure ? { ...operation, output: message.error } : operation} index={index}
      open={open} onToggle={next => setOpen(key, next)} active={active} onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices} />;
    if (!records) return <React.Fragment key={key}>{row}{renderResult?.(operation)}</React.Fragment>;
    return <div key={key} className="process-record" data-process-record={operation.id} data-process-state={status || undefined}
      data-selected={selectedId === operation.id || undefined} tabIndex={-1}>
      <div className="process-record-main">{row}{open && renderResult?.(operation)}</div>
      {status && <div className="process-record-state">
        <span>{status === 'recovered' && recoveryKind === 'superseded' ? '旧版本已由新版替代' : recordLabels[status]}</span>
        {recoveredBy && <button className="text-tool" type="button" onClick={() => onLocate(recoveredBy)}>查看后续记录</button>}
      </div>}
    </div>;
  }

  return entries.map(entry => {
    if (entry.type === 'text') return renderText(entry);
    if (!entry.entries) return renderRow(entry);
    const { key, running, open } = activityGroupState(entry.entries, active, choices);
    return <ActivityGroup key={key} entries={entry.entries} running={running} open={open}
      onToggle={next => setOpen(key, next)}>{entry.entries.map(renderRow)}</ActivityGroup>;
  });
}
