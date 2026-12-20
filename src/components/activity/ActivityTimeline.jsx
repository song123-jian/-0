import React, { useState } from 'react';
import { activityGroupState } from '../../lib/activity-model.js';
import { ActivityGroup } from './ActivityGroup.jsx';
import { ActivityRow } from './ActivityRow.jsx';
import './activity.css';

export function ActivityTimeline({ entries, message, renderText, renderResult, onOpenFile, onBrowser, onServices, expandAll = false }) {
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
        open={choices.get(key) ?? expandAll} onToggle={open => setOpen(key, open)} active={active}
        onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices} />
      {renderResult?.(operation)}
    </React.Fragment>;
  }

  return entries.map(entry => {
    if (entry.type === 'text') return renderText(entry);
    if (!entry.entries) return renderRow(entry);
    const { key, running, open } = activityGroupState(entry.entries, active, choices);
    const groupOpen = choices.has(key) ? open : expandAll || open;
    return <ActivityGroup key={key} entries={entry.entries} running={running} open={groupOpen}
      onToggle={next => setOpen(key, next)}>{entry.entries.map(renderRow)}</ActivityGroup>;
  });
}
