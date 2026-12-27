import { skillDisplayName, skillDisplayDescription } from '../../electron/skill-presentation.mjs';
import { McpConnections } from './mcp-connections.jsx';
import { PluginMarketplace, ManagedPluginActions, PluginStatus } from './plugin-marketplace.jsx';
import { PluginMcpImport } from './plugin-mcp-import.jsx';
import { SkillMatchPanel } from './skill-match-panel.jsx';
import { SkillVersionPanel } from './skill-version-panel.jsx';
import { canUseSkill } from '../lib/skill-availability.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, BookOpen, CalendarClock, Check, ChevronDown, ChevronRight, Clock3, ExternalLink, Filter,
  Files, FolderOpen, LoaderCircle, Paperclip, Pause, Pencil, Play, Plus, Puzzle, RefreshCw, Search,
  Settings, Sparkles, Trash2, X,
} from 'lucide-react';

const FREQUENCIES = [
  ['once', '仅一次'], ['daily', '每天'], ['weekdays', '工作日'], ['weekly', '每周'], ['monthly', '每月'],
];
const TIMEZONES = ['Asia/Shanghai', 'Asia/Tokyo', 'UTC', 'America/Los_Angeles', 'Europe/London'];
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const CATEGORY_LABELS = { all: '全部', workspace: 'Scodex', personal: '个人', system: '系统' };

function frequencyLabel(task) {
  const label = FREQUENCIES.find(([id]) => id === task.frequency)?.[1] || '每天';
  if (task.frequency === 'weekly') return `每周${WEEKDAYS[task.weekday]}`;
  if (task.frequency === 'monthly') return `每月 ${task.monthDay} 日`;
  if (task.frequency === 'once') return `仅一次 · ${task.date}`;
  return label;
}

function displayNextRun(task) {
  if (!task.nextRunAt) return task.enabled ? '等待下次执行' : '已停用';
  try { return new Intl.DateTimeFormat('zh-CN', { timeZone: task.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(task.nextRunAt)); }
  catch { return task.nextRunAt; }
}

function taskScheduleSummary(task) {
  if (!task.enabled) return `已暂停 · ${frequencyLabel(task)}`;
  if (!task.nextRunAt) return `等待下次执行 · ${frequencyLabel(task)}`;
  const nextRun = new Date(task.nextRunAt);
  if (!Number.isFinite(nextRun.getTime())) return displayNextRun(task);
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: task.timezone,
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
    });
    const readParts = (date) => Object.fromEntries(formatter.formatToParts(date)
      .filter((part) => part.type !== 'literal').map(({ type, value }) => [type, Number(value)]));
    const nextParts = readParts(nextRun);
    const nowParts = readParts(new Date());
    const dateLabel = nextParts.year === nowParts.year && nextParts.month === nowParts.month && nextParts.day === nowParts.day
      ? '今天'
      : `${nextParts.month}月${nextParts.day}日`;
    const timeLabel = nextParts.minute === 0
      ? `${nextParts.hour}时`
      : `${nextParts.hour}:${String(nextParts.minute).padStart(2, '0')}`;
    const frequency = task.frequency === 'once' ? '仅一次' : frequencyLabel(task);
    return `${dateLabel} ${timeLabel} · ${frequency}`;
  } catch {
    return `${displayNextRun(task)} · ${frequencyLabel(task)}`;
  }
}

function defaultDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function taskAttachmentSize(size) {
  if (!Number.isFinite(size)) return '';
  return size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function TaskEditor({ task, onClose, onSave, projects, activeProjectId }) {
  const availableProjects = projects.filter((project) => !project.archivedAt);
  const defaultProjectId = activeProjectId || availableProjects[0]?.id || '';
  const [form, setForm] = useState(() => task ? { ...task } : {
    name: '', prompt: '', projectId: defaultProjectId, attachments: [], frequency: 'daily', time: '09:00', timezone: 'Asia/Shanghai',
    date: defaultDate(), weekday: 1, monthDay: 1, enabled: true,
  });
  const [saving, setSaving] = useState(false);
  const [choosingAttachments, setChoosingAttachments] = useState(false);
  const [error, setError] = useState('');
  const change = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const chooseAttachments = async () => {
    setChoosingAttachments(true);
    setError('');
    try {
      const chosen = await window.scodex.chooseScheduledTaskAttachments();
      const merged = [...(form.attachments || [])];
      const seen = new Set(merged.map((item) => item.path.toLowerCase()));
      for (const item of chosen || []) if (!seen.has(item.path.toLowerCase())) { merged.push(item); seen.add(item.path.toLowerCase()); }
      if (merged.length > 10) throw new Error('每项定时任务最多附加 10 个文件。');
      change('attachments', merged);
    } catch (chooseError) { setError(chooseError.message || '添加附件失败。'); }
    finally { setChoosingAttachments(false); }
  };
  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try { await onSave(form, task?.id); onClose(); }
    catch (saveError) { setError(saveError.message || '保存失败。'); }
    finally { setSaving(false); }
  };
  return <div className="modal-backdrop task-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form className="task-editor" role="dialog" aria-modal="true" aria-labelledby="task-editor-title" onSubmit={submit}>
      <div className="task-editor-heading"><h2 id="task-editor-title">{task ? '编辑定时任务' : '设置定时任务'}</h2><button className="icon-button" type="button" title="关闭" aria-label="关闭" onClick={onClose}><X size={17} /></button></div>
      <div className="task-editor-body">
      <label className="task-field task-prompt-field"><span>任务说明</span><textarea autoFocus required maxLength={16000} value={form.prompt} onChange={(event) => change('prompt', event.target.value)} placeholder="说明要定期完成的工作，例如：整理项目进度并列出下一步。" /></label>
      <label className="task-field"><span>任务名称</span><input maxLength={100} value={form.name} onChange={(event) => change('name', event.target.value)} placeholder="可留空，使用说明首行" /></label>
      <label className="task-field"><span>所属项目</span><select required value={form.projectId || defaultProjectId} onChange={(event) => change('projectId', event.target.value)}>
        {!form.projectId && !defaultProjectId && <option value="">请选择项目</option>}
        {form.projectId && !availableProjects.some((project) => project.id === form.projectId) && <option value={form.projectId} disabled>原项目不可用，请重新选择</option>}
        {availableProjects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select></label>
      <div className="task-field task-attachment-field"><span>附件</span>
        <button className="secondary-button task-attachment-add" type="button" disabled={choosingAttachments || saving} onClick={chooseAttachments}>{choosingAttachments ? <LoaderCircle size={15} className="spin" /> : <Paperclip size={15} />}添加附件</button>
        {(form.attachments || []).length > 0 && <details className="task-attachment-disclosure">
          <summary aria-label={`任务附件 ${(form.attachments || []).length} 项`} title="展开或收起任务附件">
            <Paperclip size={16} aria-hidden="true" />
            <span>{form.attachments[0].name}{form.attachments.length > 1 ? ` 等 ${form.attachments.length} 项` : ''}</span>
            <small>{form.attachments.length} 项</small>
            <ChevronRight size={15} className="task-attachment-chevron" aria-hidden="true" />
          </summary>
          <div className="task-attachment-list" aria-label="任务附件详情">{form.attachments.map((item, index) => <div className="task-attachment-row" key={`${item.path}-${item.sha256}`}>
            <Files size={17} aria-hidden="true" /><span className="task-attachment-copy"><strong>{item.name}</strong><small>{taskAttachmentSize(item.size)} · {item.mimeType}</small></span>
            <button className="icon-button" type="button" aria-label={`移除附件 ${item.name}`} title="移除附件" onClick={() => change('attachments', form.attachments.filter((_entry, entryIndex) => entryIndex !== index))}><X size={15} /></button>
          </div>)}</div>
        </details>}
      </div>
      <div className="task-schedule-fields">
        <label className="task-field"><span>重复</span><select value={form.frequency} onChange={(event) => change('frequency', event.target.value)}>{FREQUENCIES.map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
        {form.frequency === 'once' && <label className="task-field"><span>日期</span><input type="date" required value={form.date} onChange={(event) => change('date', event.target.value)} /></label>}
        {form.frequency === 'weekly' && <label className="task-field"><span>星期</span><select value={form.weekday} onChange={(event) => change('weekday', Number(event.target.value))}>{WEEKDAYS.map((day, index) => <option value={index} key={day}>{day}</option>)}</select></label>}
        {form.frequency === 'monthly' && <label className="task-field"><span>日期</span><input type="number" min="1" max="31" value={form.monthDay} onChange={(event) => change('monthDay', Number(event.target.value))} /></label>}
      </div>
      <div className="task-schedule-fields task-time-fields">
        <label className="task-field"><span>时间</span><input type="time" required value={form.time} onChange={(event) => change('time', event.target.value)} /></label>
        <label className="task-field"><span>时区</span><select value={form.timezone} onChange={(event) => change('timezone', event.target.value)}>{TIMEZONES.map((zone) => <option value={zone} key={zone}>{zone === 'Asia/Shanghai' ? '中国时间 (Asia/Shanghai)' : zone}</option>)}</select></label>
      </div>
      <details className="task-advanced"><summary>高级设置</summary><p>任务使用当前模型连接与助手工作模式执行，不会自动读取本机文件或运行系统命令。</p></details>
      {error && <div className="inline-error" role="alert"><AlertTriangle size={15} />{error}</div>}
      </div>
      <div className="task-editor-actions"><button className="secondary-button" type="button" onClick={onClose}>取消</button><button className="primary-button" disabled={saving || !form.prompt.trim()}>{saving && <LoaderCircle className="spin" size={15} />}{task ? '保存' : '创建任务'}</button></div>
    </form>
  </div>;
}

function TaskRunDisclosure({ run }) {
  const [expanded, setExpanded] = useState(false);
  const label = run.status === 'running' ? '正在执行' : run.status === 'succeeded' ? '执行成功' : '执行失败';
  const date = new Date(run.startedAt);
  const validDate = Number.isFinite(date.getTime());
  const timeLabel = validDate
    ? date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : run.startedAt;
  const fullTime = validDate ? date.toLocaleString('zh-CN') : run.startedAt;
  const output = String(run.output || '').trim();
  const compactOutput = output.replace(/\s+/g, ' ');
  const preview = compactOutput.length > 112 ? `${compactOutput.slice(0, 112)}...` : compactOutput || '等待模型返回结果。';
  const icon = run.status === 'running' ? <LoaderCircle size={16} className="spin" /> : run.status === 'succeeded' ? <Check size={16} /> : <AlertTriangle size={16} />;

  return <details className={`task-run-row ${run.status}`} data-run-id={run.id} onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary className="task-run-summary" aria-label={`${label}，${fullTime}，${preview}`} title={expanded ? '收起运行详情' : '展开运行详情'}>
      <span className={`task-run-status ${run.status}`}>{icon}</span>
      <strong className="task-run-label">{label}</strong>
      <time className="task-run-time" dateTime={validDate ? date.toISOString() : undefined} title={fullTime}>{timeLabel}</time>
      <span className="task-run-preview" title={output || undefined}>{preview}</span>
      <ChevronRight size={16} className="task-run-chevron" />
    </summary>
    <div className="task-run-details"><p className="task-run-output">{output || '等待模型返回结果。'}</p></div>
  </details>;
}

export function ScheduledTasksPanel({ state, projects = [], activeProjectId = '', backgroundBusy = false, onBackground, onRefresh, onCreate, onUpdate, onRemove, onEnable, onRun }) {
  const [selectedId, setSelectedId] = useState('');
  const [editorTask, setEditorTask] = useState(undefined);
  const [runningId, setRunningId] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const filterWrapRef = useRef(null);
  const filterButtonRef = useRef(null);
  const searchButtonRef = useRef(null);
  const tasks = state?.tasks || [];
  const runs = state?.runs || [];
  const background = state?.background;
  const backgroundLabel = backgroundBusy ? '正在同步后台调度'
    : background?.error ? '后台调度失败'
      : !background?.available ? '后台调度不可用'
        : !background.enabled ? '仅在程序运行期间执行'
          : background.registered ? (background.inProcess ? '窗口关闭后继续执行' : background.sessionOnly ? '后台助手已启动' : 'Windows 计划任务已登记') : '等待已启用的任务';
  useEffect(() => {
    if (!filterOpen) return undefined;
    const closeOnOutside = (event) => {
      if (!filterWrapRef.current?.contains(event.target)) setFilterOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setFilterOpen(false);
      filterButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [filterOpen]);
  const projectName = (task) => projects.find((project) => project.id === task.projectId)?.name || (task.projectId ? '所属项目不可用' : '未绑定项目');
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const filteredTasks = useMemo(() => tasks.filter((task) => {
    if (statusFilter === 'enabled' && !task.enabled) return false;
    if (statusFilter === 'paused' && task.enabled) return false;
    if (!normalizedSearch) return true;
    const searchable = `${task.name} ${task.prompt} ${frequencyLabel(task)} ${projectName(task)}`.toLocaleLowerCase();
    return searchable.includes(normalizedSearch);
  }), [tasks, statusFilter, normalizedSearch, projects]);
  useEffect(() => {
    if (selectedId && !filteredTasks.some((task) => task.id === selectedId)) setSelectedId('');
  }, [filteredTasks, selectedId]);
  const selected = filteredTasks.find((task) => task.id === selectedId);
  const enabledTasks = filteredTasks.filter((task) => task.enabled);
  const pausedTasks = filteredTasks.filter((task) => !task.enabled);
  const selectedRuns = runs.filter((run) => run.taskId === selectedId).slice(0, 8);
  const latestRun = selectedRuns[0];
  const lastResult = selectedRuns.find(run => run.status !== 'running');
  const projectUnavailable = selected && !projects.some(project => project.id === selected.projectId && !project.archivedAt);
  const pendingAction = projectUnavailable ? '重新选择所属项目'
    : latestRun?.status === 'running' ? '等待本次运行结束'
      : lastResult?.status === 'failed' ? '查看失败记录，处理后可手动运行'
        : '无';
  const saveTask = async (form, id) => {
    const next = id ? await onUpdate(id, form) : await onCreate(form);
    if (!id) {
      const created = next?.tasks?.find((task) => !tasks.some((existing) => existing.id === task.id));
      if (created) {
        setStatusFilter('all');
        setSearchQuery('');
        setSearchOpen(false);
        setSelectedId(created.id);
      }
    }
    return next;
  };
  const runSelected = async () => {
    if (!selected) return;
    setRunningId(selected.id);
    try { await onRun(selected.id); }
    finally { setRunningId(''); }
  };
  const renderTaskRows = (items) => items.map((task) => <button key={task.id}
    className={`scheduled-task-item ${task.id === selectedId ? 'selected' : ''}`}
    aria-current={task.id === selectedId ? 'true' : undefined}
    onClick={() => setSelectedId(task.id)}>
    <span className="scheduled-task-copy"><strong>{task.name}</strong><small>{taskScheduleSummary(task)}</small></span>
  </button>);
  return <section className="tool-view scheduled-view">
    <aside className="scheduled-sidebar">
      <div className="scheduled-sidebar-heading">
        <h1>定时任务</h1>
        <div className="scheduled-heading-actions">
          <div className="scheduled-filter-wrap" ref={filterWrapRef}>
            <button ref={filterButtonRef} className="icon-button" type="button" title="筛选任务" aria-label="筛选任务" aria-expanded={filterOpen} onClick={() => setFilterOpen((open) => !open)}><Filter size={16} /></button>
            {filterOpen && <div className="scheduled-filter-popover" role="group" aria-label="任务状态筛选">
              {[['all', '全部'], ['enabled', '已开启'], ['paused', '已暂停']].map(([value, label]) => <button key={value} type="button" aria-pressed={statusFilter === value} onClick={() => { setStatusFilter(value); setFilterOpen(false); }}>{label}</button>)}
            </div>}
          </div>
          <button ref={searchButtonRef} className="icon-button" type="button" title={searchOpen ? '关闭搜索' : '搜索任务'} aria-label={searchOpen ? '关闭搜索' : '搜索定时任务'} aria-expanded={searchOpen} onClick={() => { setSearchOpen((open) => !open); setSearchQuery(''); }}><Search size={16} /></button>
          <button className="icon-button" type="button" title="刷新任务" aria-label="刷新任务" disabled={backgroundBusy} onClick={onRefresh}><RefreshCw size={16} /></button>
        </div>
      </div>
      {searchOpen && <label className="scheduled-search-field"><Search size={15} aria-hidden="true" /><input autoFocus type="search" aria-label="搜索定时任务" placeholder="搜索任务" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setSearchOpen(false); setSearchQuery(''); searchButtonRef.current?.focus(); } }} /><button type="button" aria-label="清除搜索" title="清除搜索" disabled={!searchQuery} onClick={() => setSearchQuery('')}><X size={14} /></button></label>}
      <button className="scheduled-new-button" onClick={() => setEditorTask(null)}><Plus size={16} />新建任务</button>
      <div className="scheduled-task-list">
        {statusFilter !== 'paused' && enabledTasks.length > 0 && <section className="scheduled-task-group" aria-label="已开启的定时任务"><div className="scheduled-list-label">已开启</div>{renderTaskRows(enabledTasks)}</section>}
        {statusFilter !== 'enabled' && pausedTasks.length > 0 && <section className="scheduled-task-group" aria-label="已暂停的定时任务"><div className="scheduled-list-label">已暂停</div>{renderTaskRows(pausedTasks)}</section>}
        {filteredTasks.length === 0 && <p className="scheduled-empty-list">{normalizedSearch ? '没有找到匹配的任务' : statusFilter === 'paused' ? '暂无已暂停的任务' : '暂无已安排的任务'}</p>}
      </div>
      <div className={`scheduled-runtime-note ${background?.error ? 'has-error' : ''}`} aria-busy={backgroundBusy}>
        <label className="scheduled-background-toggle"><span>退出后继续执行</span><input type="checkbox" role="switch" aria-label="退出后继续执行" checked={Boolean(background?.enabled)} disabled={!background?.available || backgroundBusy} onChange={(event) => onBackground(event.target.checked)} /></label>
        <div className="scheduled-background-status" role="status">{backgroundBusy ? <LoaderCircle size={15} className="spin" /> : background?.error ? <AlertTriangle size={15} /> : <Clock3 size={15} />}<span>{backgroundLabel}</span></div>
        {background?.enabled && <span>{background.inProcess ? '窗口关闭后仍在本机运行；重启电脑后请重新打开程序。' : background.sessionOnly ? '当前登录期间有效；重启电脑后请重新打开程序。' : '当前 Windows 用户需保持登录。'}</span>}
        {background?.error && <p role="alert">{background.error}</p>}
      </div>
    </aside>
    <div className="scheduled-main">
      {selected ? <div className="scheduled-detail-scroll">
        <section className="scheduled-detail-heading"><div className="task-large-icon"><CalendarClock size={22} /></div><div className="scheduled-title-copy"><h2>{selected.name}</h2><p>{frequencyLabel(selected)} · {selected.time} · {selected.timezone}</p><span className="scheduled-project-label"><FolderOpen size={14} />{projectUnavailable ? '所属项目不可用' : projectName(selected)}</span></div><span className={`task-state-label ${selected.enabled ? 'enabled' : ''}`}>{selected.enabled ? '已启用' : '已停用'}</span></section>
        <section className="scheduled-description"><h3>任务说明</h3><p>{selected.prompt}</p>
          <dl className="scheduled-run-overview">
            <div className="scheduled-next-run"><dt>下次执行</dt><dd>{displayNextRun(selected)}</dd></div>
            <div><dt>上次结果</dt><dd>{lastResult
              ? <><strong>{lastResult.status === 'succeeded' ? '执行成功' : '执行失败'}</strong>{lastResult.output && <span>{lastResult.output.slice(0, 160)}</span>}</>
              : '暂无结果'}</dd></div>
            <div><dt>待处理事项</dt><dd>{pendingAction}</dd></div>
          </dl>
        </section>
        <div className="scheduled-detail-actions"><button className="primary-button" disabled={runningId === selected.id || latestRun?.status === 'running'} onClick={runSelected}>{runningId === selected.id ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}立即运行</button><button className="secondary-button" onClick={() => setEditorTask(selected)}><Pencil size={15} />编辑</button><button className="secondary-button" onClick={() => onEnable(selected.id, !selected.enabled)}>{selected.enabled ? <Pause size={15} /> : <Play size={15} />}{selected.enabled ? '暂停' : '启用'}</button><button className="icon-button" title="删除任务" aria-label="删除任务" onClick={() => { if (window.confirm(`删除“${selected.name}”？执行记录会保留。`)) onRemove(selected.id); }}><Trash2 size={16} /></button></div>
        <section className="task-runs"><div className="task-runs-heading"><h3>运行记录</h3><span>{selectedRuns.length} 条</span></div>{selectedRuns.map((run) => <TaskRunDisclosure key={run.id} run={run} />)}{selectedRuns.length === 0 && <div className="task-runs-empty">运行记录会显示在这里。</div>}</section>
      </div> : <div className="scheduled-empty-state"><div className="scheduled-empty-icon"><CalendarClock size={36} /></div><h2>安排任务</h2><p>Scodex 可以帮你处理持续性任务，让你不必每次手动开始。</p><button className="primary-button scheduled-empty-action" onClick={() => setEditorTask(null)}>新建任务</button></div>}
    </div>
    {editorTask !== undefined && <TaskEditor task={editorTask} projects={projects} activeProjectId={activeProjectId} onClose={() => setEditorTask(undefined)} onSave={saveTask} />}
  </section>;
}

function skillCategory(skill) {
  if (skill.originScope === 'workspace' || skill.id.startsWith('workspace:')) return 'workspace';
  if (skill.originScope === 'plugin') return 'system';
  if (skill.source.startsWith('plugins/cache/') || skill.source.startsWith('marketplaces/')) return 'system';
  return 'personal';
}

function AddMenu({ onInstallSkill, onOpenConfig }) {
  const [open, setOpen] = useState(false);
  return <div className="extension-add-menu"><button className="primary-button" aria-expanded={open} onClick={() => setOpen((value) => !value)}><Plus size={15} />添加<ChevronDown size={13} /></button>
    {open && <div className="extension-add-popover"><button onClick={() => { setOpen(false); onInstallSkill(); }}><BookOpen size={15} /><span><strong>安装本地 Skill</strong><small>选择 SKILL.md，导入完整技能包</small></span></button><button onClick={() => { setOpen(false); onOpenConfig(); }}><Settings size={15} /><span><strong>配置 MCP 插件</strong><small>管理 Scodex 的 MCP 连接与工具</small></span></button></div>}
  </div>;
}

export function PluginCenterPanel({ section, skills, plugins, preferences, projectId, currentMode, conversations = [], onSelectSkill, selectedSkill, activeSkill, onToggleSkill, onRefresh, onInstallSkill, onRemoveSkill, onOpenConfig, onUseSkill, onUseMcpContext }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [scope, setScope] = useState(section === 'mcp' ? 'mcp' : 'installed');
  const [manageSection, setManageSection] = useState(section === 'skills' ? 'skills' : 'plugins');
  useEffect(() => setManageSection(section === 'skills' ? 'skills' : 'plugins'), [section]);
  const disabledIds = preferences.disabledSkillIds || [];
  const localSkills = skills.filter((skill) => `${skillDisplayName(skill)} ${skill.description} ${skill.source}`.toLowerCase().includes(search.toLowerCase()));
  const filteredSkills = localSkills.filter((skill) => category === 'all' || skillCategory(skill) === category);
  const filteredPlugins = plugins.filter((plugin) => `${plugin.name} ${plugin.provider}`.toLowerCase().includes(search.toLowerCase()));
  const availableSkills = skills.filter((skill) => canUseSkill(preferences, skill));
  const bundledCount = skills.filter(skill => skill.originScope === 'bundled').length;
  const shownSkillCount = manageSection === 'skills' ? filteredSkills.filter((skill) => canUseSkill(preferences, skill)).length : availableSkills.length;
  const currentSkill = selectedSkill && skills.find((skill) => skill.id === selectedSkill.id);
  const heading = manageSection === 'skills' ? '技能' : '插件';
  const openMcp = () => { setManageSection('plugins'); setScope('mcp'); };
  const verification = useMemo(() => {
    const proofs = new Map();
    for (const chat of conversations) {
      if ((chat.projectId || '') !== projectId) continue;
      for (const message of chat.messages) {
        if (message.pending) continue;
        for (const { skillProof, name, status, endedAt } of message.operations || []) {
          if (name !== 'skill_verified' || status !== 'succeeded' || !skillProof) continue;
          const key = skillProof.id + '\0' + skillProof.version;
          if (!proofs.has(key) || endedAt > proofs.get(key).endedAt) proofs.set(key, { ...skillProof, endedAt });
        }
      }
    }
    return proofs;
  }, [conversations, projectId]);
  const pluginStatus = plugin => {
    const members = plugin.sessionSkills || [];
    const proof = members.map(skill => verification.get(skill.id + '\0' + skill.version)).filter(Boolean)
      .sort((left, right) => right.endedAt.localeCompare(left.endedAt))[0];
    const permission = preferences.contextAccess === 'chat-only' ? '仅对话权限' : !preferences.skillsEnabled ? '技能已停用'
      : preferences.pluginsEnabled === false || plugin.managed && !plugin.enabled ? '插件已停用' : '';
    const usable = members.filter(skill => canUseSkill(preferences, skill));
    const dependency = skill => currentMode === 'plan' ? skill.planBlocked : skill.blocked;
    const blocked = permission || (!usable.length ? (members.length ? '随包技能已停用'
      : plugin.hostConnector ? '需原版连接器宿主' : '未发现可调用的随包技能')
      : usable.every(dependency) ? dependency(usable[0]) : '');
    return { installed: true, discovered: true, available: !blocked, proof, blocked };
  };
  const catalogStatus = (id, commit) => {
    const plugin = plugins.find(item => item.managedId === id && item.commit === commit);
    return plugin && pluginStatus(plugin);
  };
  return <section className="tool-view extension-center">
    <aside className="extension-sidebar"><div className="extension-sidebar-title"><span>自定义</span><Search size={15} /></div>
      <button className={manageSection === 'plugins' ? 'active' : ''} onClick={() => { setManageSection('plugins'); setSearch(''); }}><Puzzle size={16} />插件</button>
      <button className={manageSection === 'skills' ? 'active' : ''} onClick={() => { setManageSection('skills'); setSearch(''); }}><BookOpen size={16} />技能<span className="extension-count">{shownSkillCount}</span></button>
      <div className="extension-sidebar-divider" />
      <h3>已安装</h3>
      {manageSection === 'plugins' ? <p>{plugins.length ? `${plugins.length} 个本地插件包` : '未安装任何插件'}</p> : <p>{skills.length ? `${availableSkills.length} 项技能可用` : '未找到本地技能'}</p>}
      {manageSection === 'plugins' && <><div className="extension-sidebar-divider" /><h3>插件目录</h3><p>从 Scodex 与本机 .codex 只读发现</p></>}
    </aside>
    <main className="extension-main">
      <div className="extension-heading"><div><h1>{heading}</h1><p>{manageSection === 'plugins' ? '管理本机已安装插件包与 MCP 配置' : '通过任务专用技能扩展 Scodex'}</p></div>
        <div className="extension-toolbar"><label className="extension-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={`搜索${heading}`} aria-label={`搜索${heading}`} /></label><button className="icon-button" title="重新读取本地能力" aria-label="重新读取本地能力" onClick={onRefresh}><RefreshCw size={16} /></button><button className="icon-button" title="打开 MCP 插件配置" aria-label="打开 MCP 插件配置" onClick={openMcp}><Settings size={16} /></button>{manageSection === 'skills' && <button className="primary-button" onClick={onInstallSkill}><Plus size={15} />添加技能</button>}{manageSection === 'plugins' && <AddMenu onInstallSkill={onInstallSkill} onOpenConfig={openMcp} />}</div>
      </div>
      {manageSection === 'plugins' ? <>
        <div className="extension-segment" role="tablist" aria-label="插件范围"><button className={scope === 'installed' ? 'selected' : ''} onClick={() => setScope('installed')} role="tab" aria-selected={scope === 'installed'}>已安装</button><button className={scope === 'public' ? 'selected' : ''} onClick={() => setScope('public')} role="tab" aria-selected={scope === 'public'}>公开目录</button><button className={scope === 'mcp' ? 'selected' : ''} onClick={() => setScope('mcp')} role="tab" aria-selected={scope === 'mcp'}>MCP 连接</button></div>
        {scope === 'mcp' ? <McpConnections onUseContext={onUseMcpContext} /> : scope === 'installed' ? <div className="extension-content"><h2>本机插件包</h2>{filteredPlugins.length ? <div className="plugin-grid">{filteredPlugins.map(plugin => {
          const status = pluginStatus(plugin);
          const kind = [plugin.sessionSkills?.length ? '技能' : '', plugin.mcpConfigPath ? 'MCP 配置' : '', plugin.hostConnector ? '应用连接器' : ''].filter(Boolean).join('、');
          const requirements = [...new Set(plugin.sessionSkills?.flatMap(skill => (skill.requiredMcp || '').split(',').map(name => name.trim())).filter(Boolean))];
          return <article className="plugin-row" key={plugin.id}>
            <div className="plugin-icon"><Puzzle size={17} /></div>
            <div className="plugin-row-copy"><strong>{plugin.name}</strong>
              <span>{kind || '本机插件包'} · {plugin.provider}</span>
              <small title={plugin.path}>{plugin.source}{plugin.version ? ` · ${plugin.version}` : ''}</small>
              {plugin.codexEnabled !== null && <small>Codex {plugin.codexEnabled ? '已启用' : '已停用'}</small>}
              <PluginStatus {...status} />
              <p className="plugin-permissions">权限 · {requirements.length ? `项目访问与 MCP（${requirements.join('、')}）` : '读取技能，执行按当前任务权限'}{status.blocked && ` · ${status.blocked}`}</p>
              <div className="plugin-row-actions">
                {plugin.mcpConfigPath && <PluginMcpImport configPath={plugin.mcpConfigPath} onImported={onRefresh} label="接入 MCP" />}
                {plugin.managed && <ManagedPluginActions plugin={plugin} onChanged={onRefresh} />}
              </div>
            </div>
          </article>;
        })}</div> : <div className="extension-empty"><Puzzle size={25} /><strong>{search ? '没有匹配的插件包' : '当前没有已发现的插件包'}</strong></div>}</div> : <PluginMarketplace search={search} onChanged={onRefresh} getStatus={catalogStatus} />}
        <p className="extension-runtime-note">插件缓存仅提供本地技能文件；外部工具需配置并连接 MCP 服务后才能使用。</p>
      </> : <>
        <div className="extension-content skills-center-content"><div className="skills-center-header"><h2>已安装</h2><span>{bundledCount} 项随程序内置 · 共 {skills.length} 项本地技能</span></div><div className="skill-category-tabs" role="tablist" aria-label="技能来源分类">{Object.entries(CATEGORY_LABELS).map(([id, label]) => <button key={id} className={category === id ? 'selected' : ''} onClick={() => setCategory(id)} role="tab" aria-selected={category === id}>{label}</button>)}</div>
          {filteredSkills.length ? <div className="skills-center-grid"><div className="skills-center-list">{filteredSkills.map((skill) => {
            const enabled = !disabledIds.includes(skill.id);
            return <article className={`skills-center-row ${currentSkill?.id === skill.id ? 'selected' : ''}`} key={skill.id}>
              <button className="skills-center-open" onClick={() => onSelectSkill(skill)}><span className="skill-icon"><BookOpen size={16} /></span><span className="skill-row-copy"><strong>{skillDisplayName(skill)}</strong><small>{skillDisplayDescription(skill)}</small></span></button>
              <button className={`skill-enable-toggle ${enabled ? 'enabled' : ''}`} role="switch" aria-checked={enabled} aria-label={`${enabled ? '停用' : '启用'}技能 ${skillDisplayName(skill)}`} onClick={() => onToggleSkill(skill.id, !enabled)}><span /></button>
            </article>;
          })}</div>
            <div className="skills-center-detail">{currentSkill ? <>
              <div className="skill-detail-head"><div className="skill-icon large"><BookOpen size={20} /></div><div><h2>{skillDisplayName(currentSkill)}</h2><p>{skillDisplayDescription(currentSkill)}</p></div></div>
              <div className="skill-source"><span>来源</span><span>{currentSkill.sourceLabel || '本机技能目录'}</span></div>
              {(currentSkill.declaredVersion || currentSkill.manageable) && <div className="skill-source"><span>声明版本</span><span>{currentSkill.declaredVersion || '未声明'}</span></div>}
              <div className="skill-source"><span>调用方式</span><span>{currentSkill.allowImplicitInvocation === false ? '仅显式调用' : '自动选择与显式调用'}</span></div>
              {currentSkill.metadataIssue && <p role="alert">{currentSkill.metadataIssue}</p>}
              {currentSkill.defaultPrompt && <div className="skill-default-prompt"><h3>推荐提示</h3><p>{currentSkill.defaultPrompt}</p><button className="secondary-button" disabled={!canUseSkill(preferences, currentSkill)} onClick={() => onUseSkill(currentSkill, { toggle: false, useDefaultPrompt: true })}>使用推荐提示</button></div>}
              {currentSkill.requiredMcp && <div className="dependency-notice"><AlertTriangle size={16} /><span>此技能声明依赖外部工具。执行前会核对该工具是否连接、可用且已获准。</span></div>}
              <details className="skill-readme"><summary>查看原文和技术详情</summary><p>原始名称 <code>{currentSkill.name}</code></p><p>文件来源 <code>{currentSkill.source}</code></p><p>来源标识 <code>{currentSkill.id}</code></p>{currentSkill.dependencies?.length > 0 && <p>依赖声明 <code>{currentSkill.dependencies.map(item => item.type + '/' + item.value).join('、')}</code></p>}{currentSkill.requiredMcp && <p>声明的外部依赖 <code>{currentSkill.requiredMcp}</code></p>}<pre>{currentSkill.content}</pre></details>
              <SkillMatchPanel key={`${projectId}:${currentSkill.id}`} skillId={currentSkill.id} />
              {currentSkill.skillChecks && <details className="skill-match-panel"><summary>技能检查</summary>
                {currentSkill.skillChecks.beforeTool.map((check, index) => <p key={index}><code>{check.tools.join('、')}</code> 执行前核对 <code>{check.requireFiles.join('、')}</code></p>)}
                {currentSkill.skillChecks.verification && <p>指定验证在 <code>{currentSkill.skillChecks.verification.cwd}</code> 执行 <code>{currentSkill.skillChecks.verification.command}</code>，至少 {currentSkill.skillChecks.verification.minAssertions} 项通过。</p>}
              </details>}
              {currentSkill.manageable && <SkillVersionPanel key={`${projectId}:${currentSkill.id}`} skillId={currentSkill.id} onChanged={() => onRefresh({ notify: false })} />}
              <div className="skill-detail-actions"><button className="primary-button" disabled={!canUseSkill(preferences, currentSkill)} onClick={() => onUseSkill(currentSkill)}><Sparkles size={15} />{activeSkill?.id === currentSkill.id ? '当前对话已启用' : '设为本轮技能'}</button>{currentSkill.manageable && <div className="skill-management-actions"><button className="secondary-button danger" aria-label={`卸载技能 ${skillDisplayName(currentSkill)}`} onClick={() => { if (window.confirm(`确定卸载技能“${skillDisplayName(currentSkill)}”？文件会移入可恢复隔离目录。`)) onRemoveSkill(currentSkill.id); }}><Trash2 size={15} />卸载</button></div>}</div>
            </> : <div className="extension-empty"><BookOpen size={25} /><strong>选择一项技能</strong><p>查看本机技能的来源和使用说明。</p></div>}</div>
          </div> : <div className="extension-empty"><BookOpen size={25} /><strong>{search ? '没有匹配的技能' : '这个分类中没有技能'}</strong><p>本地技能来自 Scodex、个人目录和已安装插件包。</p></div>}
        </div><p className="extension-runtime-note">内置技能随程序提供指引与配套文件。外部工具、插件连接、账号和授权仍需检查。只有主动发送消息且权限允许时，所选技能内容才会提交给模型。</p>
      </>}
    </main>
  </section>;
}
