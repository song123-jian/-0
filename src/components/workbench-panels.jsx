import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowRight, Badge, BookOpen, Braces, Calculator, Check, Clipboard, Clock3, FileCode2, FileSpreadsheet, FolderOpen, Image, LayoutGrid, ListTodo, MessageSquare, Pencil, Pin, Plus, Puzzle, RefreshCw, Search, Settings2, ShieldCheck, SquarePen, Terminal, Trash2, X } from 'lucide-react';
import { WORK_MODES, workMode } from '../lib/modes.js';
import { chatSearchPattern } from '../lib/chat-search.js';
import { recentTaskRows, recentTaskStates, taskOverviewStats } from '../lib/recent-tasks.js';
import { SearchHighlight } from './search-highlight.jsx';

const MODE_ICONS = { answer: MessageSquare, plan: ListTodo, code: Braces, office: FileSpreadsheet };
export function ModeIcon({ mode, size = 18 }) {
  const Icon = MODE_ICONS[mode] || MessageSquare;
  return <Icon size={size} strokeWidth={1.8} />;
}

const HOME_SUGGESTIONS = ['概览当前项目的结构与关键文件', '检查当前改动并指出风险', '把当前目标拆成可执行步骤'];

export function Dashboard({ projectName, draft = false, showSuggestions = false, onSuggestion }) {
  return <div className={'workspace-home' + (draft ? ' draft-home' : '')}>
    <div className="workspace-home-content">
      <span className="workspace-home-mark" aria-hidden="true"><SquarePen size={43} strokeWidth={1.2}/></span>
      <h1>{projectName ? <>我们应该在<span>{projectName}</span>中做些什么？</> : '我们要做些什么？'}</h1>
      {showSuggestions && <div className="workspace-home-suggestions">{HOME_SUGGESTIONS.map(suggestion =>
        <button key={suggestion} type="button" onClick={() => onSuggestion?.(suggestion)}>{suggestion}<ArrowRight size={15}/></button>)}</div>}
    </div>
  </div>;
}

function TaskOverview({ conversations, requests, scheduledState, onFilters, onOpenView }) {
  const summary = taskOverviewStats({ conversations, requests, scheduledState });
  return <section className="task-overview" aria-label="任务概览">
    <div className="task-overview-heading"><div><h2>任务概览</h2><p>从同一处查看本地对话、定时任务和团队任务入口。</p></div></div>
    <div className="task-overview-grid">
      <button type="button" className="task-overview-card" data-task-overview="running" onClick={() => onFilters({ scope: 'all', state: 'running' })}>
        <span>运行中</span><strong>{summary.local.running}</strong><small>本地对话任务</small>
      </button>
      <button type="button" className="task-overview-card" data-task-overview="attention" onClick={() => onFilters({ scope: 'all', state: 'attention' })}>
        <span>待处理</span><strong>{summary.local.attention}</strong><small>需要批准、回复或检查</small>
      </button>
      <button type="button" className="task-overview-card" data-task-overview="recoverable" onClick={() => onFilters({ scope: 'all', state: 'recoverable' })}>
        <span>可继续</span><strong>{summary.local.recoverable}</strong><small>从原对话恢复任务</small>
      </button>
      <button type="button" className="task-overview-card" data-task-overview="scheduled" onClick={() => onOpenView('tasks')}>
        <span>定时任务</span><strong>{summary.scheduled.enabled}</strong>
        <small>启用中 · {summary.scheduled.running} 项运行 · {summary.scheduled.failed} 条失败记录</small>
      </button>
      <button type="button" className="task-overview-card" data-task-overview="team" onClick={() => onOpenView('team')}>
        <span>团队任务</span><strong>{summary.team.linked}</strong>
        <small>本机已关联对话 · {summary.team.running} 项运行 · {summary.team.attention + summary.team.recoverable} 项待处理或可继续</small>
      </button>
    </div>
  </section>;
}

export function RecentPanel({ conversations, projects, activeProjectId, activeId, busy, requests, scheduledState, filters, onFilters,
  onSelect, onResult, onNew, onOpenView, projectName, archived, onToggleArchived, onManage, historyError, onContextMenu, onContextKey, guide }) {
  const [search, setSearch] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selection, setSelection] = useState([]);
  const searchInput = useRef(null);
  const { scope, state } = filters;
  const pattern = useMemo(() => chatSearchPattern(search), [search]);
  const rows = useMemo(() => recentTaskRows(conversations, { projects, activeProjectId, requests, archived, scope, state, pattern }),
    [conversations, projects, activeProjectId, requests, archived, scope, state, pattern]);
  const manageableIds = useMemo(() => new Set(rows.filter(row => row.canManage).map(row => row.chat.id)), [rows]);
  const selectedIds = selection.filter(id => manageableIds.has(id));
  const selectedSet = new Set(selectedIds);
  const selectedAll = manageableIds.size > 0 && selectedIds.length === manageableIds.size;
  useEffect(() => {
    setSelection(current => current.every(id => manageableIds.has(id)) ? current : current.filter(id => manageableIds.has(id)));
  }, [manageableIds]);
  const updateFilters = (update) => {
    setSelection([]);
    onFilters(update);
  };
  const changeSearch = (value) => {
    setSelection([]);
    setSearch(value);
  };
  const applyBatch = async () => {
    if (await onManage(archived ? 'restore' : 'archive', selectedIds)) setSelection([]);
  };
  const clearSearch = () => {
    changeSearch('');
    searchInput.current?.focus();
  };
  const emptyText = pattern ? '没有找到匹配的对话。'
    : archived ? '此范围内没有已归档的对话。'
      : state !== 'all' ? '此范围内没有符合状态的任务。' : '此范围内还没有最近对话。';

  return <section className="tool-view history-view recent-view">
    <div className="tool-heading">
      <div><h1>最近</h1><p>{projectName || '普通对话'}</p></div>
      <button className="primary-button" onClick={onNew} disabled={busy}><Plus size={16} />新建对话</button>
    </div>
    <div className="history-content">
      {guide}
      {!archived && <TaskOverview conversations={conversations} requests={requests} scheduledState={scheduledState}
        onFilters={updateFilters} onOpenView={onOpenView} />}
      <div className="recent-toolbar" role="group" aria-label="筛选与搜索">
        <div className="recent-task-controls">
          <label className="recent-task-filter"><span>项目范围</span>
            <select value={scope} onChange={event => updateFilters({ scope: event.target.value })}>
              <option value="current">{activeProjectId ? '当前项目及普通对话' : '普通对话'}</option>
              <option value="all">所有项目及普通对话</option>
            </select>
          </label>
          {!archived && <label className="recent-task-filter"><span>任务状态</span>
            <select value={state} onChange={event => updateFilters({ state: event.target.value })}>
              {recentTaskStates.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>}
          {!archived && <button type="button" className="secondary-button" aria-pressed={state === 'attention'}
            onClick={() => updateFilters({ state: state === 'attention' ? 'all' : 'attention' })}>待处理</button>}
          <button type="button" className="secondary-button recent-archive-toggle" onClick={() => { setSelection([]); onToggleArchived(); }} disabled={busy}>
            <Archive size={16} aria-hidden="true" />{archived ? '返回最近聊天' : '已归档聊天'}
          </button>
          <button type="button" className="secondary-button recent-batch-toggle" aria-pressed={batchMode} disabled={busy}
            onClick={() => { setSelection([]); setBatchMode(value => !value); }}>批量管理</button>
        </div>
        <div className="history-search recent-search">
          <Search size={17} aria-hidden="true" />
          <input ref={searchInput} type="search" aria-label="搜索对话" placeholder="搜索标题或对话内容" value={search} maxLength={200} onChange={event => changeSearch(event.target.value)} onKeyDown={event => {
            if (event.key === 'Escape' && search && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              clearSearch();
            }
          }} />
          {search && <button type="button" className="icon-button small" aria-label="清除搜索" title="清除搜索" onClick={clearSearch}><X size={15} aria-hidden="true" /></button>}
          <span role="status">{rows.length} 个对话</span>
        </div>
      </div>
      {batchMode && <div className="recent-batch-actions" role="group" aria-label="批量操作">
        <button type="button" className="secondary-button" disabled={busy || !manageableIds.size}
          onClick={() => setSelection(selectedAll ? [] : [...manageableIds])}>
          {selectedAll ? '清空选择' : archived ? '全选可恢复' : '全选可归档'}
        </button>
        <span role="status">已选 {selectedIds.length} 个</span>
        <button type="button" className="primary-button recent-batch-apply" disabled={busy || Boolean(historyError) || requests.length > 0 || !selectedIds.length}
          onClick={applyBatch}>{archived ? '恢复所选' : '归档所选'}</button>
        {historyError ? <span>{historyError}</span> : requests.length > 0 && <span>任务运行期间暂停提交</span>}
      </div>}
      <div className="history-list">{rows.map(({ chat, snippet, messageId, status, projectName: owner, hasResult, canManage }) => {
        const preview = snippet || chat.messages.findLast(item => item.role === 'user')?.content?.slice(0, 140) || chat.draft || '尚未发送消息';
        const queueCount = chat.queuedMessages?.length || 0;
        return <article key={chat.id} data-chat-id={chat.id} tabIndex={0} onContextMenu={e => onContextMenu?.(e, chat.id)} onKeyDown={e => onContextKey?.(e, chat.id)} className={'history-card ' + (chat.id === activeId ? 'selected' : '')}>
          {batchMode && <input className="recent-task-checkbox" type="checkbox" aria-label={'选择对话 ' + chat.title}
            checked={selectedSet.has(chat.id)} disabled={busy || !canManage}
            onChange={event => setSelection(current => event.target.checked ? [...current, chat.id] : current.filter(id => id !== chat.id))} />}
          <div className={'history-mode mode-' + chat.mode}><ModeIcon mode={chat.mode} /></div>
          <div className="history-card-main">
            <button type="button" className="history-open" onClick={() => onSelect(chat.id, messageId)} disabled={busy}>
              <strong>{chat.pinned && <Pin size={13} aria-hidden="true" />}<SearchHighlight text={chat.title || ''} pattern={pattern} /></strong>
              <span><SearchHighlight text={preview} pattern={snippet ? pattern : null} /></span>
            </button>
            <div className="history-meta">
              {status && <span className="recent-task-state" data-state={status.id}>{status.label}</span>}
              {queueCount > 0 && !archived && <span>待发送 {queueCount} 条</span>}
              {chat.unreadResult && <span className="chat-unread-badge">有新结果</span>}
              <span className="recent-task-owner"><FolderOpen size={13} aria-hidden="true" />{owner}</span>
              <span>{workMode(chat.mode).label}</span>
              <span><Clock3 size={12} aria-hidden="true" />{new Date(chat.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
            </div>
          </div>
          {hasResult && <button type="button" className="secondary-button recent-task-result" aria-label={'查看任务结果 ' + chat.title} onClick={() => onResult(chat.id)} disabled={busy}>查看结果</button>}
        </article>;
      })}</div>
      {!rows.length && <div className="history-empty"><Clock3 size={26} aria-hidden="true" /><p>{emptyText}</p></div>}
    </div>
  </section>;
}

export function HistoryPanel({ conversations, activeId, busy, onSelect, onNew, onRename, onDelete, onPin, onArchive }) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);
  const [title, setTitle] = useState('');
  const [deleting, setDeleting] = useState(null);
  const filtered = useMemo(() => conversations.filter((chat) => `${chat.title}\n${chat.messages.map((item) => item.content).join('\n')}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt)), [conversations, search]);
  return <section className="tool-view history-view"><div className="tool-heading"><div><h1>对话记录</h1><p>按任务保留上下文，保存在当前电脑</p></div><button className="primary-button" onClick={onNew} disabled={busy}><Plus size={16} />新建对话</button></div>
    <div className="history-content"><label className="history-search"><Search size={17} /><input aria-label="搜索对话" placeholder="搜索标题或对话内容" value={search} onChange={(event) => setSearch(event.target.value)} /><span>{filtered.length} 个对话</span></label>
      {busy && <p className="history-hint">生成结束或停止后，可切换和管理对话。</p>}
      <div className="history-list">{filtered.map((chat) => <article key={chat.id} className={`history-card ${chat.id === activeId ? 'selected' : ''}`}>
        <div className={`history-mode mode-${chat.mode}`}><ModeIcon mode={chat.mode} /></div>
        <div className="history-card-main">{editing === chat.id ? <form className="history-rename" onSubmit={(event) => { event.preventDefault(); if (title.trim()) { onRename(chat.id, title.trim()); setEditing(null); } }}><input aria-label="对话标题" autoFocus maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} /><button className="icon-button small" title="保存标题" aria-label="保存标题" disabled={!title.trim()}><Check size={15} /></button><button className="icon-button small" type="button" aria-label="取消重命名" onClick={() => setEditing(null)}><X size={15} /></button></form> : <button className="history-open" onClick={() => onSelect(chat.id)} disabled={busy}><strong>{chat.pinned && <Pin size={13} />}{chat.title}</strong><span>{chat.messages.filter((item) => item.role === 'user').at(-1)?.content.slice(0, 140) || chat.draft || '尚未发送消息'}</span></button>}
          <div className="history-meta"><span>{workMode(chat.mode).label}</span><span>{chat.messages.length} 条消息</span><span><Clock3 size={12} />{new Date(chat.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span></div></div>
        <div className="history-actions">{deleting === chat.id ? <><span>删除此对话？</span><button className="danger-button" disabled={busy} onClick={() => { onDelete(chat.id); setDeleting(null); }}>确认删除</button><button className="text-tool" onClick={() => setDeleting(null)}>取消</button></> : <><button className={`icon-button ${chat.pinned ? 'is-pinned' : ''}`} disabled={busy} aria-label={chat.pinned ? '取消置顶' : '置顶对话'} onClick={() => onPin(chat.id)} title="置顶"><Pin size={15} /></button><button className="icon-button" disabled={busy} aria-label={`重命名 ${chat.title}`} title="重命名" onClick={() => { setEditing(chat.id); setTitle(chat.title); }}><Pencil size={15} /></button><button className="icon-button" disabled={busy} aria-label={`归档 ${chat.title}`} title="归档" onClick={() => onArchive(chat.id)}><Archive size={15} /></button><button className="icon-button" disabled={busy} aria-label={`删除 ${chat.title}`} title="删除" onClick={() => setDeleting(chat.id)}><Trash2 size={15} /></button></>}</div>
      </article>)}</div>{!filtered.length && <div className="history-empty"><Search size={26} /><p>没有匹配的对话，试试其他关键词。</p></div>}
    </div></section>;
}

