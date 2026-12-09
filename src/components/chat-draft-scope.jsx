import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check, CircleX, FolderClosed, Laptop, Plus, Search, X } from 'lucide-react';

export function ChatDraftScope({ projects, projectId, requireProject, disabled, onProject, onCreate }) {
  const [menu, setMenu] = useState('');
  const [query, setQuery] = useState('');
  const root = useRef(null), popup = useRef(null), search = useRef(null);
  const projectButton = useRef(null), locationButton = useRef(null);
  const available = projects.filter(project => !project.archivedAt);
  const project = available.find(item => item.id === projectId);
  const chooseLabel = requireProject ? '选择本地项目' : '选择项目';
  const projectLabel = project ? '更改此聊天的项目' : chooseLabel;
  const needle = query.trim().toLocaleLowerCase();
  const matches = available.filter(item => item.name.toLocaleLowerCase().includes(needle));
  const items = () => [...(popup.current?.querySelectorAll('button:not(:disabled)') || [])];
  const trigger = () => menu === 'location' ? locationButton.current : projectButton.current;

  const close = (focus = false) => { if (focus) trigger()?.focus(); setMenu(''); };
  const open = (name) => { setQuery(''); setMenu(name); };
  const toggle = (name) => menu === name ? close(true) : open(name);
  const clear = () => {
    if (onProject('') === false) return;
    open('project');
    if (menu === 'project') search.current?.focus();
  };

  useLayoutEffect(() => {
    if (!menu) return undefined;
    search.current?.focus();
    const dismiss = event => { if (!root.current?.contains(event.target)) setMenu(''); };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [menu]);

  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing) return;
    if (!menu) {
      if (event.key === 'ArrowDown' && (event.target === locationButton.current || event.target === projectButton.current)) {
        event.preventDefault(); open(event.target === locationButton.current ? 'location' : 'project');
      }
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    const rows = items();
    if (event.key === 'Enter' && popup.current?.contains(event.target)) {
      event.preventDefault();
      const selection = rows.includes(event.target) ? event.target
        : rows.find(row => row.getAttribute('aria-current') === 'true') || rows.find(row => row.closest('.draft-project-results'));
      selection?.click();
      return;
    }
    if (!['ArrowUp', 'ArrowDown'].includes(event.key) || !rows.length || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const index = rows.indexOf(document.activeElement);
    const next = index < 0 ? (event.key === 'ArrowUp' ? rows.length - 1 : 0) : (index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length;
    rows[next].focus();
  };

  const searchField = (label) => <label className="draft-scope-search"><Search size={13} aria-hidden="true" />
    <input ref={search} type="search" aria-label={label} placeholder={label} value={query} maxLength={160} onChange={event => setQuery(event.target.value)} />
  </label>;

  return <div ref={root} className="draft-scope" onKeyDown={onKeyDown}
    onBlur={event => { if (event.relatedTarget && !root.current?.contains(event.relatedTarget)) close(); }}>
    <div className="draft-scope-anchor">
      <button ref={locationButton} type="button" className="draft-scope-chip" disabled={disabled} aria-haspopup="dialog" aria-expanded={menu === 'location'}
        aria-controls={menu === 'location' ? 'draft-location-picker' : undefined} onClick={() => toggle('location')}>
        <Laptop size={16} aria-hidden="true" /><span>此计算机</span>
      </button>
      {menu === 'location' && <div ref={popup} className="draft-scope-popup draft-location-popup" id="draft-location-picker" role="dialog" aria-label="工作位置">
        {searchField('工作位置')}
        {'此计算机'.includes(needle) ? <button type="button" aria-current="true" onClick={() => close(true)}><Laptop size={15} aria-hidden="true" /><span>此计算机</span><Check size={14} aria-hidden="true" /></button>
          : <div className="draft-scope-empty">没有匹配的工作位置</div>}
      </div>}
    </div>
    <div className="draft-scope-anchor draft-project-anchor" data-assigned={Boolean(project)}>
      <button ref={projectButton} type="button" className="draft-scope-chip draft-project-trigger" disabled={disabled} aria-label={projectLabel}
        aria-haspopup="dialog" aria-expanded={menu === 'project'} aria-controls={menu === 'project' ? 'draft-project-picker' : undefined}
        onClick={() => toggle('project')}><FolderClosed size={15} aria-hidden="true" /><span>{project?.name || chooseLabel}</span></button>
      {project && <button type="button" className="draft-clear-project" aria-label="不在项目中工作" disabled={disabled} onClick={clear}>
        <CircleX size={14} aria-hidden="true" />
      </button>}
      {project && !menu && <><span className="draft-scope-tooltip draft-project-tooltip" aria-hidden="true">更改此聊天的项目</span>
        <span className="draft-scope-tooltip draft-clear-tooltip" aria-hidden="true">不在项目中工作</span></>}
    </div>
    {menu === 'project' && <div ref={popup} className="draft-scope-popup draft-project-popup" id="draft-project-picker" role="dialog" aria-label={chooseLabel}>
        {searchField('搜索项目')}
        <div className="draft-project-results" role="group" aria-label="项目">
          {matches.map(item => <button type="button" key={item.id} aria-current={item.id === projectId || undefined} title={item.name} disabled={disabled}
            onClick={() => { if (onProject(item.id) !== false) close(true); }}>
            <FolderClosed size={15} aria-hidden="true" /><span>{item.name}</span>{item.id === projectId && <Check size={15} aria-hidden="true" />}
          </button>)}
          {!matches.length && <div className="draft-scope-empty">没有匹配的项目</div>}
        </div>
        <div className="draft-project-actions">
          <button type="button" disabled={disabled} onClick={() => { setMenu(''); onCreate(projectButton.current); }}><Plus size={15} aria-hidden="true" /><span>新建项目</span></button>
          {project && <button type="button" disabled={disabled} onClick={clear}><X size={14} aria-hidden="true" /><span>不在项目中工作</span></button>}
        </div>
    </div>}
  </div>;
}
