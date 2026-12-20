import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FolderClosed, MessageSquare } from 'lucide-react';

export function WorkspaceSwitcher({ projects = [], activeId, disabled, onSelect }) {
  const [position, setPosition] = useState(null);
  const [switching, setSwitching] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  const open = Boolean(position);
  const options = [{ id: '', name: '普通对话' }, ...projects.filter(project => !project.archivedAt)];
  const buttons = () => [...(menu.current?.querySelectorAll('button:not(:disabled)') || [])];
  const close = (focus = false) => { setPosition(null); if (focus) trigger.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => (menu.current?.querySelector('[aria-current="true"]:not(:disabled)') || buttons()[0])?.focus());
    const outside = event => { if (!root.current?.contains(event.target)) close(); };
    const resize = () => close();
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', resize);
    };
  }, [open]);

  const onKeyDown = event => {
    if (!open) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = buttons();
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    event.preventDefault(); items[next].focus();
  };

  return <div className="reference-app-menu" ref={root} onKeyDown={onKeyDown}
    onBlur={event => { if (event.relatedTarget && !root.current?.contains(event.relatedTarget)) close(); }}>
    <button className="workspace-switch-trigger" ref={trigger} type="button" aria-label="切换工作区"
      title={'切换工作区 · ' + (options.find(option => option.id === activeId)?.name || '普通对话')}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'workspace-switcher' : undefined}
      onClick={() => {
        if (open) { close(true); return; }
        const rect = trigger.current.getBoundingClientRect();
        setPosition({ left: Math.round(rect.left), top: Math.round(rect.bottom + 5) });
      }}><FolderClosed size={18} aria-hidden="true" /><strong>{options.find(option => option.id === activeId)?.name || '工作区'}</strong><ChevronDown size={12} /></button>
    {open && <div className="reference-app-menu-content" id="workspace-switcher" role="dialog" aria-label="切换工作区"
      ref={menu} style={{ ...position, '--workspace-switch-top': `${position.top}px` }} aria-busy={switching}>
      <div className="workspace-switch-caption">工作区</div>
      {options.map(({ id, name }) => {
        const current = id === activeId;
        const Icon = id ? FolderClosed : MessageSquare;
        return <button key={id} type="button" aria-current={current || undefined} title={name} disabled={disabled || switching}
          onClick={async () => {
            setSwitching(true);
            try { if (await onSelect(id) !== false) close(true); }
            finally { setSwitching(false); }
          }}><Icon size={16} aria-hidden="true" /><span>{name}</span>{current && <Check size={15} aria-hidden="true" />}</button>;
      })}
    </div>}
  </div>;
}
