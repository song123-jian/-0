import { skillDisplayName, skillDisplayDescription } from '../../electron/skill-presentation.mjs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { chatContextExcerpt, chatSearchPattern } from '../lib/chat-search.js';
import goalValidation from '../../electron/conversation-goals.cjs';
import { ArrowLeft, ArrowUp, BookOpen, Calculator, Check, ChevronRight, FileCode2, FileSpreadsheet, FileText, FolderOpen, Globe, Image, ListChecks, LoaderCircle, MessageSquare, Monitor, Paintbrush, PanelTop, Paperclip, Pause, Pencil, Play, Plus, Presentation, Puzzle, Search, Server, ShieldAlert, ShieldCheck, Goal, Terminal, Trash2, Video, WandSparkles, X } from 'lucide-react';

const FEATURED = [
  ['documents', 'Documents', '创建和编辑文档', FileText, 'blue'],
  ['pdf', 'PDF', '阅读、创建和检查 PDF', FileText, 'red'],
  ['spreadsheets', 'Spreadsheets', '创建和编辑电子表格', FileSpreadsheet, 'green'],
  ['presentations', 'Presentations', '创建和编辑演示文稿', Presentation, 'orange'],
  ['template-creator', 'Template Creator', '创建可复用的模板', WandSparkles, 'violet'],
  ['browser', '浏览器', '浏览器操作技能指引', Globe, 'blue'],
  ['computer-use', '电脑', '电脑操作技能指引', Monitor, 'violet'],
  ['visualize', 'Visualize', '图表和交互可视化指引', Image, 'blue'],
];
const errorText = (error) => String(error?.message || error || '操作失败').replace(/^Error invoking remote method '[^']+': /, '');
const parentPath = (value) => value.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
const goalRunLabels = { running: '执行中', completed: '已完成', blocked: '需要处理', paused: '已暂停', budget: '已达到执行上限' };

function goalDurationLabel(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days) return `${days}d ${hours}h ${minutes}m`;
  if (hours) return `${hours}h ${minutes}m ${seconds}s`;
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function GoalRunStatusBar({ goal, goalRun, goalMessage, projectName, mode, startError, working, goalRequestActive, goalRequestPaused, onPause, onResume, onEdit, onClear }) {
  const [now, setNow] = useState(Date.now());
  const running = goalRun?.status === 'running';
  useEffect(() => {
    if (!running) { setNow(Date.now()); return undefined; }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, goalRun?.startedAt]);
  if (!goal) return null;
  const status = goalRunLabels[goalRun?.status] || '未开始';
  const canControl = !working && mode !== 'plan' && (!goalRequestActive ? true : goalRequestPaused || goalRun?.status === 'running');
  const canResume = goalRun && goalRun.status !== 'completed';
  const duration = goalValidation.goalElapsedMs(goalRun, now);
  const plan = goalMessage?.operations?.findLast(operation => operation.name === 'update_plan' && operation.status === 'succeeded' && operation.plan?.length)?.plan;
  const pending = canResume ? plan?.filter(step => step.status !== 'completed') || [] : [];
  const files = goalMessage?.fileChanges?.files?.filter(file => file.kind !== 'deleted') || [];
  const lastResult = goalRun.summary || (goalMessage?.fileChanges?.id ? '已保存文件修改记录' : '暂无结果');
  const nextAction = running ? '执行中' : canResume ? '手动继续' : '无安排';
  return <>
  <div className="composer-goal-run-bar" data-goal-run-status={goalRun?.status || 'idle'} role="group" aria-label="持续目标状态">
    <Goal size={15} aria-hidden="true" />
    <span className="composer-goal-run-prefix">{running ? '进行中的目标' : '目标'}</span>
    <strong className="composer-goal-run-title" title={goal}>{goal}</strong>
    <span className="composer-goal-run-meta" role="status" aria-live="polite">{status} · {goalDurationLabel(duration)}{goalRun?.rounds ? ` · ${goalRun.rounds} 轮` : ''}</span>
    <div className="composer-goal-run-actions">
      <button type="button" className="composer-goal-control" aria-label="清除持续目标" title="清除目标" disabled={working || mode === 'plan' || goalRequestActive && !canControl} onClick={onClear}><Trash2 size={15} aria-hidden="true" /></button>
      {running && goalRequestActive && !goalRequestPaused
        ? <button type="button" className="composer-goal-control" aria-label="暂停持续目标" title="暂停" disabled={!canControl} onClick={onPause}><Pause size={15} aria-hidden="true" /></button>
        : <button type="button" className="composer-goal-control" aria-label={canResume ? '继续持续目标' : '开始持续目标'} title={startError || (canResume ? '继续' : '开始')} disabled={!canControl || Boolean(startError)} onClick={onResume}><Play size={15} aria-hidden="true" /></button>}
      <button type="button" className="composer-goal-control" aria-label="编辑持续目标" title="编辑目标" disabled={working || mode === 'plan' || goalRequestActive && !canControl} onClick={onEdit}><Pencil size={15} aria-hidden="true" /></button>
    </div>
  </div>
  <details className="composer-goal-details">
    <summary>目标进度</summary>
    <dl>
      <div><dt>所属项目</dt><dd>{projectName}</dd></div>
      <div><dt>下次执行</dt><dd>{nextAction}</dd></div>
      <div><dt>上次结果</dt><dd>{lastResult}</dd></div>
      {goalMessage?.fileChanges?.id && <div><dt>已有产物</dt><dd>{files.length ? files.map(file => file.path).join('、') : '文件修改记录已保存'}</dd></div>}
      <div><dt>待处理事项</dt><dd>{pending.length ? <ul>{pending.map((step, index) => <li key={index}>{step.text}</li>)}</ul>
        : canResume ? (running ? '等待本轮结果' : '继续前核对运行记录与产物') : '无'}</dd></div>
    </dl>
  </details>
  </>;
}

function ToolItem({ icon: Icon, label, description, tone = '', checked, trailing, className = '', ...props }) {
  return <button type="button" className={'composer-menu-item ' + className} title={description ? `${label} · ${description}` : label} {...props}>
    <span className={'composer-item-icon ' + tone}><Icon size={18} aria-hidden="true" /></span>
    <span className="composer-item-copy"><span>{label}</span>{description && <small>{description}</small>}</span>
    {checked ? <Check size={16} className="composer-item-check" /> : trailing ? <ChevronRight size={16} /> : null}
  </button>;
}

export function ComposerTools({ workspaceRoot, directory, projectName, useWorkspace = true, skills, conversations, activeId, activeSkill, mode, goal, goalRun, goalEditRequest, onGoalEditOpened, goalRequestActive = false, goalStartError, onGoalStart, contextAccess, permissionPolicy, permissionUnavailable, busy, running, onFile, onImage, onVideo, onMediaAnalysis, onFolder, onWorkbench, onAppSnapshot, onProjectSources, onResearch, onSketch, commandRequest, onMode, onGoal, onSkill, onChat, onTool, onView, onContextPermission, onPermission, onCalculator }) {
  const [panel, setPanel] = useState(null);
  const [page, setPage] = useState('tools');
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState(null);
  const [folderPath, setFolderPath] = useState('');
  const [folderLoading, setFolderLoading] = useState(false);
  const [searchResult, setSearchResult] = useState({ items: [], truncated: false });
  const [searching, setSearching] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const { objective: goalObjective, error: goalValidationError } = goalValidation.validateConversationGoal(goalDraft);
  const goalError = goalObjective ? goalValidationError : '';
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const rootRef = useRef(null);
  const popoverRef = useRef(null);
  const triggerRef = useRef(null);
  const commandFocus = useRef('');
  const permissionsRef = useRef(null);
  const restricted = contextAccess === 'chat-only';
  const full = permissionPolicy?.sandboxMode === 'danger-full-access' && permissionPolicy?.approvalPolicy === 'never';
  const ask = permissionPolicy?.sandboxMode === 'workspace-write' && permissionPolicy?.approvalPolicy === 'on-request'
    && !permissionPolicy?.networkAccess && !permissionPolicy?.allowLocalBinding;
  const readOnly = permissionPolicy?.sandboxMode === 'read-only' && permissionPolicy?.approvalPolicy === 'never'
    && !permissionPolicy?.networkAccess && !permissionPolicy?.allowLocalBinding;
  const permissionLabel = restricted ? '仅对话' : permissionUnavailable ? '执行权限' : full ? '完全访问'
    : ask ? '请求批准' : readOnly ? '只读' : '自定义权限';
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const orderedSkills = useMemo(() => {
    const used = new Set();
    const featured = FEATURED.flatMap(([key, label, description, icon, tone]) => {
      const skill = skills.find((item) => !used.has(item.id) && (item.name.toLowerCase().split(':').pop() === key || item.id.toLowerCase().includes('/' + key + '/')));
      if (!skill) return [];
      used.add(skill.id);
      return [{ skill, label, description, icon, tone }];
    });
    return [...featured, ...skills.filter((skill) => !used.has(skill.id)).map((skill) => ({ skill, label: skillDisplayName(skill), description: skillDisplayDescription(skill), icon: BookOpen, tone: 'green' }))];
  }, [skills]);
  const visibleSkills = normalizedQuery ? orderedSkills.filter(({ skill, label }) => `${label} ${skill.name} ${skill.description}`.toLocaleLowerCase().includes(normalizedQuery)).slice(0, 30) : orderedSkills.slice(0, 8);
  const matchingChats = useMemo(() => {
    const pattern = chatSearchPattern(normalizedQuery);
    if (!pattern || restricted) return [];
    const matches = [];
    for (const chat of conversations) {
      if (chat.id === activeId) continue;
      const quote = chatContextExcerpt(chat, pattern);
      if (quote) matches.push({ chat, quote });
      if (matches.length >= 12) break;
    }
    return matches;
  }, [conversations, normalizedQuery, restricted, activeId]);
  const goalRunLabel = goalRunLabels[goalRun?.status];
  const goalDescription = goalRunLabel
    ? `目标${goalRunLabel}${goalRun.rounds ? ` · ${goalRun.rounds} 轮` : ''}`
    : goal ? '编辑当前对话目标' : '设置本次对话目标';

  const dismiss = (restoreFocus = false) => {
    const target = panel === 'permissions' ? permissionsRef.current : triggerRef.current;
    setPanel(null);
    if (restoreFocus) requestAnimationFrame(() => target?.focus());
  };
  const open = (next) => {
    if (panel === next) { dismiss(); return; }
    commandFocus.current = '';
    setError(''); setQuery(''); setPage('tools'); setGoalDraft(goal || '');
    setPanel(next);
  };
  const run = async (action) => {
    setWorking(true); setError('');
    try { if (await action() !== false) dismiss(true); }
    catch (caught) { setError(errorText(caught)); }
    finally { setWorking(false); }
  };

  useEffect(() => {
    if (!panel) return;
    const dismissOnOutside = (event) => { if (!rootRef.current?.contains(event.target)) setPanel(null); };
    const dismissOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setPanel(null);
      (panel === 'permissions' ? permissionsRef : triggerRef).current?.focus();
    };
    const frame = requestAnimationFrame(() => {
      const requested = commandFocus.current;
      commandFocus.current = '';
      const preferred = page === 'goal' ? '#composer-goal' : requested === 'search' ? '#composer-search'
        : requested === 'skill' ? '.composer-installed-skill:enabled, .composer-all-skills' : '.composer-menu-item:enabled';
      const menu = popoverRef.current;
      (menu?.querySelector(preferred) || menu?.querySelector('input:enabled, textarea:enabled, button:enabled'))?.focus();
    });
    document.addEventListener('pointerdown', dismissOnOutside);
    document.addEventListener('keydown', dismissOnEscape, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', dismissOnOutside);
      document.removeEventListener('keydown', dismissOnEscape, true);
    };
  }, [panel, page, commandRequest]);

  useEffect(() => { setPanel(null); }, [activeId, workspaceRoot]);

  useEffect(() => {
    if (!commandRequest || commandRequest.conversationId !== activeId) return;
    commandFocus.current = commandRequest.kind;
    setError(''); setQuery(''); setPage(commandRequest.kind === 'goal' ? 'goal' : 'tools');
    setGoalDraft(goal || ''); setPanel('tools');
  }, [commandRequest, activeId]);

  useEffect(() => {
    if (!goalEditRequest || goalEditRequest.conversationId !== activeId) return;
    setError('');
    setGoalDraft(goalEditRequest.goal);
    setPage('goal');
    setPanel('tools');
    onGoalEditOpened(goalEditRequest);
  }, [activeId, goalEditRequest, onGoalEditOpened]);

  useEffect(() => {
    if (!useWorkspace || panel !== 'tools' || page !== 'files' || !folderPath) return;
    let cancelled = false;
    setFolder(null); setFolderLoading(true); setError('');
    window.scodex.listDirectory(folderPath).then((result) => { if (!cancelled) setFolder(result); })
      .catch((caught) => { if (!cancelled) setError(errorText(caught)); })
      .finally(() => { if (!cancelled) setFolderLoading(false); });
    return () => { cancelled = true; };
  }, [panel, page, folderPath, useWorkspace]);

  useEffect(() => {
    let cancelled = false;
    setSearchResult({ items: [], truncated: false });
    if (!useWorkspace || panel !== 'tools' || page !== 'tools' || !normalizedQuery || restricted) { setSearching(false); return; }
    setSearching(true);
    const timer = setTimeout(() => window.scodex.searchWorkspace(normalizedQuery)
      .then((result) => { if (!cancelled) setSearchResult(result); })
      .catch((caught) => { if (!cancelled) setError(errorText(caught)); })
      .finally(() => { if (!cancelled) setSearching(false); }), 180);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [panel, page, normalizedQuery, workspaceRoot, restricted, useWorkspace]);

  const browse = (path = directory || workspaceRoot) => { setError(''); setFolder(null); setFolderPath(path); setPage('files'); };
  const handleKeys = (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.target.tagName === 'TEXTAREA' || event.target.tagName === 'INPUT' && !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const elements = [...popoverRef.current.querySelectorAll('button:not(:disabled), input, textarea')].filter((item) => item.getClientRects().length);
    const current = elements.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? elements.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + elements.length) % elements.length;
    event.preventDefault(); elements[next]?.focus();
  };

  return <div className="composer-tool-picker" ref={rootRef}>
    <button ref={triggerRef} type="button" className={'icon-button composer-action composer-plus ' + (panel === 'tools' ? 'selected' : '')} aria-label="添加工具和上下文" title="添加工具和上下文" aria-haspopup="dialog" aria-expanded={panel === 'tools'} aria-controls={panel === 'tools' ? 'composer-tools-popover' : undefined} onClick={() => open('tools')}><Plus size={19} strokeWidth={2} /></button>
    <button ref={permissionsRef} type="button" className={'icon-button composer-action composer-permission ' + (restricted || !full ? 'restricted' : '')} aria-label="更改权限" title={permissionLabel} disabled={permissionUnavailable} aria-haspopup="dialog" aria-expanded={panel === 'permissions'} aria-controls={panel === 'permissions' ? 'composer-permissions-popover' : undefined} onClick={() => open('permissions')}>{full && !restricted ? <ShieldAlert size={15} /> : <ShieldCheck size={15} />}<span>{permissionLabel}</span></button>
    {mode === 'plan' && <button type="button" className="composer-mode-chip" aria-label="退出计划模式" title="计划模式 · 只读" onClick={() => run(() => onMode('answer'))}><ListChecks size={15} aria-hidden="true" /><span>计划</span></button>}
    {goal && mode !== 'plan' && goalRun?.status !== 'running' && <button type="button" className="composer-mode-chip" aria-label="打开对话目标" title="对话目标" disabled={busy || running} onClick={() => { setGoalDraft(goal); setPage('goal'); setPanel('tools'); }}><Goal size={15} aria-hidden="true" /><span>目标</span></button>}

    {panel && <div className={'composer-popover ' + (panel === 'permissions' ? 'permission-popover' : page === 'files' ? 'composer-files-popover' : '')} id={panel === 'permissions' ? 'composer-permissions-popover' : 'composer-tools-popover'} ref={popoverRef} role="dialog" aria-label={panel === 'permissions' ? '权限与访问' : page === 'files' ? '文件和文件夹' : '添加工具和上下文'} aria-modal="false" onKeyDown={handleKeys} onBlur={(event) => { if (event.relatedTarget && !rootRef.current?.contains(event.relatedTarget)) setPanel(null); }}>
      {panel === 'permissions' ? <>
        <div className="composer-popover-heading"><strong>权限与访问</strong><button className="icon-button" aria-label="关闭权限面板" onClick={() => dismiss(true)}><X size={17} /></button></div>
        {onContextPermission && <button type="button" role="switch" aria-checked={restricted} aria-label="仅对话" className="permission-option composer-context-permission"
          disabled={working || busy || running} onClick={() => run(() => onContextPermission(restricted ? 'manual' : 'chat-only'))}>
          <ShieldCheck size={20} aria-hidden="true" /><span><strong>仅对话</strong><small>{restricted ? '已开启，点击恢复手动添加附件和技能。' : '开启后移除待发送的附件和技能，保留文字。'}</small></span>
          {restricted && <Check size={17} aria-hidden="true" />}
        </button>}
        <div className="composer-menu-scroll permission-options" role="radiogroup" aria-label="工作区执行权限">
          <button type="button" role="radio" aria-checked={readOnly} className={'permission-option ' + (readOnly ? 'selected' : '')} disabled={working || busy || running} onClick={() => run(() => onPermission('read-only'))}><ShieldCheck size={20} /><span><strong>只读</strong><small>仅在工作区内查看资料和运行只读命令。</small></span>{readOnly && <Check size={17} />}</button>
          <button type="button" role="radio" aria-checked={ask} className={'permission-option ' + (ask ? 'selected' : '')} disabled={working || busy || running} onClick={() => run(() => onPermission('request-approval'))}><ShieldCheck size={20} /><span><strong>请求批准</strong><small>允许在工作区内运行命令，越过沙箱需批准。</small></span>{ask && <Check size={17} />}</button>
          <button type="button" role="radio" aria-checked={full} className={'permission-option ' + (full ? 'selected' : '')} disabled={working || busy || running} onClick={() => run(() => onPermission('full-access'))}><ShieldAlert size={20} /><span><strong>完全访问</strong><small>文件和网络不受沙箱限制，不请求批准。</small></span>{full && <Check size={17} />}</button>
        </div>
      </> : <>
        {page === 'tools' && <div className="composer-popover-heading"><strong>添加</strong><button className="icon-button" aria-label="关闭工具菜单" onClick={() => dismiss(true)}><X size={17} /></button></div>}
        {page !== 'tools' && <div className="composer-popover-heading"><button className="icon-button" aria-label="返回工具菜单" onClick={() => { setPage('tools'); setError(''); }}><ArrowLeft size={17} /></button><strong>{page === 'files' ? '文件和文件夹' : '对话目标'}</strong><button className="icon-button" aria-label="关闭工具菜单" onClick={() => dismiss(true)}><X size={17} /></button></div>}
        <div className="composer-menu-scroll" aria-busy={working || searching || folderLoading}>
          {page === 'tools' && <>
            {!normalizedQuery && <div className="composer-menu-group composer-primary-actions">
              <ToolItem icon={Paperclip} label="添加照片和文件" disabled={working || restricted || busy} onClick={() => run(() => onFile())} />
              {useWorkspace && <ToolItem icon={FolderOpen} label="文件和文件夹" trailing disabled={working || restricted || busy} onClick={() => browse()} />}
              <ToolItem icon={Video} label="添加视频" disabled={working || restricted || busy} onClick={() => run(onVideo)} />
              {onMediaAnalysis && <ToolItem icon={Image} label="识别图片文字" disabled={working || restricted || busy} onClick={() => run(() => onMediaAnalysis('ocr'))} />}
              {onMediaAnalysis && <ToolItem icon={FileText} label="转写媒体片段" disabled={working || restricted || busy} onClick={() => run(() => onMediaAnalysis('speech'))} />}
              {projectName && <ToolItem icon={FolderOpen} label="项目文件夹" description={projectName} trailing disabled={working || restricted || busy} onClick={() => browse(workspaceRoot)} />}
              {onProjectSources && <ToolItem icon={BookOpen} label="项目资料" trailing disabled={working || restricted || busy} onClick={() => { dismiss(true); onProjectSources(); }} />}
              {onResearch && <ToolItem icon={Globe} label="项目研究" trailing disabled={working || restricted || busy} onClick={() => { dismiss(); onResearch(); }} />}
              {onCalculator && <ToolItem icon={Calculator} label="计算器" onClick={() => run(onCalculator)} />}
              {onWorkbench && <ToolItem icon={PanelTop} label="附加 Scodex 工作台" description="当前窗口截图" disabled={working || restricted || busy} onClick={() => { dismiss(true); onWorkbench(); }} />}
              {onAppSnapshot && <ToolItem icon={Monitor} label="应用快照" trailing disabled={working || restricted || busy} onClick={() => { dismiss(); onAppSnapshot(); }} />}
              <ToolItem icon={Goal} className="composer-goal-entry" label="目标" description={goalDescription} checked={Boolean(goal)} disabled={busy || running && !goalRequestActive} onClick={() => { setGoalDraft(goal || ''); setPage('goal'); }} />
              <ToolItem icon={ListChecks} label="计划模式" description="只读规划" aria-pressed={mode === 'plan'} checked={mode === 'plan'} disabled={busy || running} onClick={() => run(() => onMode(mode === 'plan' ? 'answer' : 'plan'))} />
              <ToolItem icon={Paintbrush} tone="green" label="绘图" description="绘制草图" disabled={working || busy || restricted || !onSketch}
                onClick={() => { dismiss(); onSketch(); }} />
            </div>}
            <div className="composer-menu-group">
              <div className="composer-menu-caption" role="heading" aria-level="3"><span>本轮技能</span></div>
              {visibleSkills.map(({ skill, label, description, icon, tone }) => <ToolItem key={skill.id} className="composer-installed-skill" icon={icon} tone={tone} label={label} description={description} aria-pressed={activeSkill?.id === skill.id} checked={activeSkill?.id === skill.id} disabled={working || restricted || busy || running} onClick={() => run(() => onSkill(skill))} />)}
              {!visibleSkills.length && <p className="composer-menu-empty">{normalizedQuery ? '没有匹配的技能' : '暂无已安装技能'}</p>}
              {!normalizedQuery && <ToolItem icon={BookOpen} className="composer-all-skills" label="全部技能" description={'查看 ' + skills.length + ' 项技能与使用说明'} trailing onClick={() => run(() => onView('skills'))} />}
            </div>
            {!normalizedQuery && <div className="composer-menu-group">
              <div className="composer-menu-caption" role="heading" aria-level="3"><span>更多工具</span></div>
              <ToolItem icon={Image} tone="blue" label="图片" description="附加图片到当前消息" disabled={working || restricted || busy} onClick={() => run(onImage)} />
              {useWorkspace && <ToolItem icon={FolderOpen} label="浏览工作区文件夹" description="浏览文件并附加文件夹资料" trailing disabled={working || restricted || busy} onClick={() => browse()} />}
              <ToolItem icon={Globe} tone="blue" label="浏览器" description="打开内置浏览器与工具标签" onClick={() => run(() => onTool('browser'))} />
              <ToolItem icon={Terminal} label="终端" description="打开当前工作区的集成终端" onClick={() => run(() => onTool('terminal'))} />
              <ToolItem icon={Server} tone="green" label="运行与预览" description="查看或管理当前项目的开发服务" onClick={() => run(() => onTool('services'))} />
              <ToolItem icon={Puzzle} label="插件中心" description="插件和 MCP 连接" trailing onClick={() => run(() => onView('plugins'))} />
            </div>}
            {normalizedQuery && <div className="composer-menu-group composer-search-results">
              <div className="composer-menu-caption"><span>文件和聊天</span>{searching && <LoaderCircle size={16} className="spin" />}</div>
              {!restricted && searchResult.items.map((item) => <ToolItem key={item.path} icon={item.directory ? FolderOpen : FileCode2} label={item.name} description={item.relative} trailing={item.directory} disabled={working || busy} onClick={() => item.directory ? browse(item.path) : run(() => onFile(item.path))} />)}
              {matchingChats.length > 0 && <div className="composer-menu-caption"><span>引用聊天片段</span></div>}
              {matchingChats.map(({ chat, quote }) => <ToolItem key={chat.id} icon={MessageSquare} label={chat.title} aria-label={'引用聊天片段 ' + chat.title} description={quote.content.replace(/\s+/g, ' ').slice(0, 110)} disabled={working || busy} onClick={() => run(() => onChat(chat.id, normalizedQuery))} />)}
              {!searching && !searchResult.items.length && !matchingChats.length && <p className="composer-menu-empty">没有匹配的文件或聊天</p>}
              {searchResult.truncated && <p className="composer-menu-note">搜索达到范围上限，请缩短目录范围或使用更具体的文件名。</p>}
              {restricted && <p className="composer-menu-note">仅对话权限下不附加文件或聊天片段。</p>}
            </div>}
          </>}
          {page === 'files' && <>
            <div className="composer-folder-path" title={folder?.directory || folderPath}><FolderOpen size={16} /><span>{folder?.directory || folderPath}</span>{folder && folder.directory !== folder.root && <button className="icon-button" aria-label="返回上级文件夹" onClick={() => browse(parentPath(folder.directory))}><ArrowUp size={16} /></button>}</div>
            <ToolItem icon={Paperclip} label="选择文件…" description="本机文件" disabled={working || busy || restricted} onClick={() => run(() => onFile())} />
            <ToolItem icon={FolderOpen} tone="orange" label="附加此文件夹" description="发送时限量读取 Markdown/TXT 正文，仅本轮使用" disabled={working || busy || restricted || !folder} onClick={() => run(() => onFolder(folder))} />
            <div className="composer-menu-caption"><span>当前文件夹</span>{folderLoading && <LoaderCircle size={16} className="spin" />}</div>
            {folder?.items.map((item) => <ToolItem key={item.path} icon={item.directory ? FolderOpen : FileCode2} label={item.name} description={item.directory ? undefined : '附加文件'} trailing={item.directory} disabled={working || busy || restricted} onClick={() => item.directory ? browse(item.path) : run(() => onFile(item.path))} />)}
            {folder && !folder.items.length && <p className="composer-menu-empty">文件夹为空</p>}
          </>}
          {page === 'goal' && <form className="composer-goal-form" onSubmit={(event) => { event.preventDefault(); if (!working && !busy && (!running || goalRequestActive) && !goalError) run(() => onGoal(goalObjective)); }}>
            <label htmlFor="composer-goal">希望这次对话达成什么？</label>
            <textarea id="composer-goal" value={goalDraft} onChange={(event) => setGoalDraft(event.target.value)} placeholder="例如：完成一个可运行的小程序，并说明验证方法。" aria-invalid={Boolean(goalError)} aria-describedby={goalError ? "composer-goal-error" : undefined} rows={5} />
            <p>保存只记录目标。开始后会持续执行；暂停、关闭程序或遇到阻塞后，需要你手动继续。恢复时先核对已有结果。</p>
            {goalError && <p id="composer-goal-error" role="alert">{goalError}</p>}
            {goalRun && <p role="status">{({ running: '执行中', completed: '模型报告完成', blocked: '需要处理阻塞', paused: '已暂停' })[goalRun.status] || '未开始'}。{goalRun.summary}</p>}
            <button type="button" className="primary-button" title={goalStartError || undefined} disabled={working || busy || running || Boolean(goalStartError || goalValidationError)} onClick={() => run(() => onGoalStart(goalObjective))}>{goalObjective === goal && goalRun && goalRun.status !== 'completed' ? '继续目标执行' : '开始目标执行'}</button>
            <div><button type="button" className="secondary-button" disabled={working || !goal || busy || running && !goalRequestActive} onClick={() => run(() => onGoal(''))}>清除目标</button><button className="primary-button" type="submit" disabled={working || busy || running && !goalRequestActive || Boolean(goalError)}>保存目标</button></div>
          </form>}
        </div>
        {page === 'tools' && <div className="composer-menu-search"><label htmlFor="composer-search">文件和聊天</label><div><Search size={17} /><input id="composer-search" aria-label="搜索文件或聊天" placeholder="输入内容以搜索文件或聊天" value={query} maxLength={160} onChange={(event) => { setQuery(event.target.value); setError(''); }} />{query && <button className="icon-button" aria-label="清除文件和聊天搜索" onClick={() => setQuery('')}><X size={15} /></button>}</div></div>}
      </>}
      {error && <p className="composer-menu-error" role="alert">{error}</p>}
    </div>}
  </div>;
}
