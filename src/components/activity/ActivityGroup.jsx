import React, { useId } from 'react';
import { BookOpen, ChevronRight, ListChecks, LoaderCircle, Pencil, Search, SquareTerminal, Wrench } from 'lucide-react';
import { groupHeading } from '../../lib/activity-format.js';

const icons = { read: BookOpen, command: SquareTerminal, search: Search, web: Search, edit: Pencil, plan: ListChecks };

export function ActivityGroup({ entries, running, open, onToggle, children }) {
  const id = useId();
  const { primary, caption, issues } = groupHeading(entries);
  const Icon = running ? LoaderCircle : icons[primary] || Wrench;
  const label = [caption, running && '进行中', issues].filter(Boolean).join('，');
  return <details className="activity-group agent-operation-group" data-group="steps" open={open}
    data-state={running ? 'running' : issues ? 'attention' : 'complete'}>
    <summary className="activity-line" aria-controls={id} aria-label={label} onClick={event => {
      event.preventDefault();
      onToggle(!open);
    }}>
      <Icon size={14} className={running ? 'spin' : undefined} aria-hidden="true" />
      <span className="activity-label">{caption}</span>
      {running && <span className="activity-live" role="status">进行中</span>}
      <ChevronRight size={13} className="activity-chevron" aria-hidden="true" />
    </summary>
    <div className="activity-children agent-operation-body" id={id}>{children}</div>
  </details>;
}
