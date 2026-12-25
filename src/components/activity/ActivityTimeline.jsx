import React, { useState } from 'react';
import { activityGroupState, activityRowOpen } from '../../lib/activity-model.js';
import { ActivityGroup } from './ActivityGroup.jsx';
import { ActivityRow } from './ActivityRow.jsx';
import './activity.css';

export function ActivityTimeline({ entries, message, renderText, renderResult, onOpenFile, onBrowser, onServices }) {
  const [choices, setChoices] = useState(() => new Map());
  const active = message.pending && message.phase !== 'paused' && !message.approval && !message.inputQuestion;
  function setOpen(key, open) {
    setChoices(previous => new Map(previous).set(key, open));
  }

  function renderRow({ operation, index }) {
    const key = 'row:' + operation.id;
    const manualFailure = message.contextAction && message.error && operation.name === 'context_compaction' && operation.status === 'failed';
    return <React.Fragment key={key}>
      <ActivityRow operation={manualFailure ? { ...operation, output: message.error } : operation} index={index}
        open={activityRowOpen(operation, choices)} onToggle={open => setOpen(key, open)} active={active}
        onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices} />
      {renderResult?.(operation)}
    </React.Fragment>;
  }

  return entries.map(entry => {
    if (entry.type === 'text') return renderText(entry);
    if (!entry.entries) return renderRow(entry);
    const { key, running, open } = activityGroupState(entry.entries, active, choices);
    return <ActivityGroup key={key} entries={entry.entries} running={running} open={open}
      onToggle={next => setOpen(key, next)}>{entry.entries.map(renderRow)}</ActivityGroup>;
  });
}
