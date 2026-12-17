import { skillDisplayName, skillDisplayDescription } from '../../electron/skill-presentation.mjs';
import React, { useMemo, useState } from 'react';
import { ArrowRight, BarChart3, BookOpen, CalendarClock, Check, ChevronRight, CircleAlert, Clock3, ExternalLink, FileCode2, FileSpreadsheet, FolderOpen, GitBranch, Globe, Image, Keyboard, LoaderCircle, MessageSquare, Pause, Play, Puzzle, RefreshCw, Search, Settings, ShieldAlert, Square, Target, Terminal, Wrench } from 'lucide-react';
import { TOOL_CATALOG, TOOL_GROUPS } from '../lib/tool-catalog.js';

const PLATFORM_LABELS = {
  native: '本机可用',
  compatible: '本机兼容',
  'desktop-reference': '桌面参考',
  unsupported: '未支持',
  unverified: '待验证',
};

const STATUS_LABELS = {
  queued: '已排队',
  prepared: '已准备',
  preparing: '准备中',
  model: '模型执行',
  tool: '工具执行',
  paused: '已暂停',
  waiting: '等待审批',
  running: '运行中',
  completed: '已完成',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已停止',
};

const RUN_FILTER_LABELS = { all: '全部状态', running: '运行中', paused: '已暂停', waiting: '待审批' };
const RUN_EVENT_LABELS = {
  'run-created': '已创建运行',
  'run-prepared': '运行契约已固定',
  phase: '执行阶段更新',
  approval: '等待权限审批',
  'input-question': '等待补充输入',
  paused: '任务已暂停',
  resumed: '任务已恢复',
  'auto-handoff-state': '自动交接状态更新',
  'executor-switch-queued': '模型切换已排队',
  'executor-changed': '执行模型已切换',
  'executor-switch-expired': '模型切换已过期',
  'steering-queued': '补充需求已排队',
  'steering-dispatching': '补充需求正在交付',
  'steering-accepted': '补充需求已接收',
  'steering-deferred': '补充需求已延后',
  'goal-state': 'Goal 状态更新',
  'turn/completed': '运行已结束',
};

const TOOL_STATE_LABELS = {
  ready: '可用',
  enabled: '已启用',
  disabled: '已停用',
  configured: '已配置',
  reference: '参考',
  'needs-permission': '需要权限',
  'needs-workspace': '需要工作区',
  'needs-config': '需要配置',
};

const TOOL_AUTH_LABELS = {
  workspace: '项目工作区',
  permission: '执行权限',
  model: '模型连接',
  plugin: '插件配置',
  mcp: 'MCP 连接',
  none: '无需额外授权',
};

const DESKTOP_QUICK_ACTIONS = [
  { id: 'new-chat', label: '新建聊天', detail: '从自然语言开始一项任务', icon: Target, openId: 'new-chat' },
  { id: 'recent', label: '最近聊天', detail: '恢复或切换最近的任务', icon: Clock3, openId: 'recent' },
  { id: 'tasks', label: '计划任务', detail: '查看计划、历史和重试', icon: CalendarClock, openId: 'tasks' },
  { id: 'team', label: '团队任务', detail: '查看指派、交接和审阅', icon: FolderOpen, openId: 'team' },
  { id: 'tools', label: '工具与扩展', detail: '管理工具、技能和 MCP', icon: Puzzle, openId: 'tools' },
  { id: 'settings', label: '设置与权限', detail: '调整模型、授权和工作台', icon: Settings, openId: 'setting:agent' },
];

const DESKTOP_START_SCENARIOS = [
  { id: 'office', label: '日常办公', detail: '报告、表格和办公成品', icon: FileSpreadsheet, prompt: '请协助我完成一项日常办公任务。先确认交付目标、资料范围和格式，再给出可核验的结果。' },
  { id: 'analysis', label: '数据分析', detail: '整理数据、计算并解释结论', icon: BarChart3, prompt: '请协助我完成一次数据分析。先确认数据来源、口径和输出格式，再进行计算并说明验证方法。' },
  { id: 'materials', label: '资料整理', detail: '汇总文件、提炼重点和出处', icon: BookOpen, prompt: '请协助我整理一组资料。先确认文件范围和交付结构，再提炼重点并保留可追溯出处。' },
  { id: 'presentation', label: '演示制作', detail: '搭建结构、内容和可编辑成品', icon: Image, prompt: '请协助我制作一份演示文稿。先确认受众、目标和页数，再给出结构、内容和可编辑成品。' },
];

const MODEL_STATE_LABELS = {
  configured: '已配置',
  connected: '已连接',
  unavailable: '暂不可用',
  invalid: '认证失败',
  error: '连接异常',
  missing: '未配置',
};

function formatTime(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return '暂无时间';
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

function platformClass(status) {
  return `desktop-platform-status desktop-platform-status-${String(status || 'unverified').replace(/[^a-z-]/g, '')}`;
}

function requestApproval(request, conversations) {
  const chat = conversations.find(item => item.id === request.conversationId);
  const message = chat?.messages?.find(item => item.id === request.requestId);
  return message?.approval || null;
}

function requestLabel(request, conversations, projects) {
  const chat = conversations.find(item => item.id === request.conversationId);
  const project = projects.find(item => item.id === (request.projectId || chat?.projectId));
  return {
    chat,
    project,
    title: chat?.title || '聊天任务',
    projectName: project?.name || (request.projectId || chat?.projectId ? '项目' : '普通对话'),
  };
}

function statusLabel(request, approval) {
  if (approval) return STATUS_LABELS.waiting;
  if (request.paused) return STATUS_LABELS.paused;
  return STATUS_LABELS[request.phase] || STATUS_LABELS.running;
}

function runEventLabel(event = {}) {
  const label = RUN_EVENT_LABELS[event.type] || event.type || '运行事件';
  if (event.type === 'phase' && event.phase) return `${label} · ${STATUS_LABELS[event.phase] || event.phase}`;
  if (event.type === 'executor-changed' && event.model) return `${label} · ${event.model}`;
  if (event.type === 'turn/completed' && event.outcome) return `${label} · ${event.outcome}`;
  return label;
}

function toolIcon(icon) {
  return {
    browser: Globe,
    chat: MessageSquare,
    clock: CalendarClock,
    file: FileCode2,
    git: GitBranch,
    image: Image,
    keyboard: Keyboard,
    plugin: Puzzle,
    project: FolderOpen,
    settings: Settings,
    skill: BookOpen,
    table: FileSpreadsheet,
    terminal: Terminal,
  }[icon] || Wrench;
}

function toolRequirement(item, { workspaceRoot, contextAccess, hasCredential }) {
  const workspaceTools = new Set(['agent-task', 'git', 'files', 'tables', 'images', 'terminal', 'services', 'reveal-project']);
  if (item.id === 'agent-task' && !hasCredential) return { state: 'needs-config', auth: TOOL_AUTH_LABELS.model };
  if (workspaceTools.has(item.id) && !workspaceRoot) return { state: 'needs-workspace', auth: TOOL_AUTH_LABELS.workspace };
  if (workspaceTools.has(item.id) && contextAccess === 'chat-only') return { state: 'needs-permission', auth: TOOL_AUTH_LABELS.permission };
  return { state: 'ready', auth: TOOL_AUTH_LABELS.none };
}

export function DesktopWorkbenchPanel({
  projectName = '普通对话',
  workspaceRoot = '',
  projects = [],
  conversations = [],
  requests = [],
  scheduledState = { tasks: [], runs: [] },
  capabilityContract,
  skills = [],
  enabledSkillIds = [],
  plugins = [],
  inventory = { sources: [], servers: [] },
  contextAccess = 'manual',
  hasCredential = false,
  apiState = 'missing',
  modelName = '',
  connectionName = '',
  localModelActive = false,
  localModelAvailable = false,
  onNewChat,
  onStartScenario,
  onReveal,
  onRefreshContract,
  onSelectChat,
  onPause,
  onResume,
  onStop,
  onOpenTasks,
  onOpenTool,
  onOpenView,
  onRunScheduledTask,
  onPrepareRun,
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState('');
  const [preparingRequestId, setPreparingRequestId] = useState('');
  const [contractNotice, setContractNotice] = useState('');
  const [runQuery, setRunQuery] = useState('');
  const [runFilter, setRunFilter] = useState('all');
  const [toolQuery, setToolQuery] = useState('');
  const [toolGroup, setToolGroup] = useState('全部');
  const platforms = capabilityContract?.platforms || [];
  const references = useMemo(() => platforms.filter(item => item.id !== 'scodex'), [platforms]);
  const approvals = requests.filter(request => requestApproval(request, conversations));
  const activeGoals = conversations.filter(chat => chat.goal && chat.goalRun && !['completed', 'cancelled'].includes(chat.goalRun.status)).slice(0, 4);
  const recoverableChats = useMemo(() => conversations.flatMap(chat => {
    const message = [...(chat.messages || [])].reverse().find(item => item.role === 'assistant' && (item.resumable || item.cancelled));
    return message ? [{ chat, message }] : [];
  }).slice(0, 4), [conversations]);
  const enabledTasks = (scheduledState?.tasks || []).filter(task => task.enabled).slice(0, 5);
  const recentRuns = (scheduledState?.runs || []).slice(0, 5);
  const currentPlatform = platforms.find(item => item.id === 'scodex');
  const filteredRequests = useMemo(() => {
    const query = runQuery.trim().toLowerCase();
    return requests.filter(request => {
      const approval = requestApproval(request, conversations);
      const { title, projectName: requestProject } = requestLabel(request, conversations, projects);
      const label = statusLabel(request, approval);
      const matchesFilter = runFilter === 'all'
        || (runFilter === 'waiting' && Boolean(approval))
        || (runFilter === 'paused' && request.paused && !approval)
        || (runFilter === 'running' && !request.paused && !approval);
      const haystack = [title, requestProject, label, request.executingModel, request.lastEvent?.type, request.lastEvent?.phase].filter(Boolean).join(' ').toLowerCase();
      return matchesFilter && (!query || haystack.includes(query));
    });
  }, [conversations, projects, requests, runFilter, runQuery]);
  const toolCatalog = useMemo(() => {
    const catalog = TOOL_CATALOG.map(item => ({
      ...item,
      typeLabel: '本机工具',
      note: item.id === 'tasks' ? `${enabledTasks.length} 项启用 · ${item.description}`
        : item.id === 'assistant' ? `${activeGoals.length} 项 Goal 进行中 · ${item.description}`
          : item.id === 'plugins' ? `${plugins.length} 个本机来源 · ${item.description}`
            : item.id === 'skills' ? `${skills.length} 项本地技能 · ${item.description}`
              : item.description,
      ...toolRequirement(item, { workspaceRoot, contextAccess, hasCredential }),
    }));
    const skillItems = skills.map(skill => ({
      id: `skill:${skill.id}`, label: skillDisplayName(skill), group: '自动化与扩展', icon: 'skill', typeLabel: '技能',
      state: enabledSkillIds.includes(skill.id) ? 'enabled' : 'disabled', auth: TOOL_AUTH_LABELS.permission,
      note: skillDisplayDescription(skill), openId: 'skills',
    }));
    const pluginItems = plugins.map(plugin => {
      const state = plugin.managed ? (plugin.enabled === false ? 'disabled' : 'enabled') : plugin.codexEnabled === false ? 'disabled' : plugin.codexEnabled === true ? 'enabled' : 'reference';
      return { id: `plugin:${plugin.id}`, label: plugin.name, group: '自动化与扩展', icon: 'plugin', typeLabel: '插件', state, auth: TOOL_AUTH_LABELS.plugin, note: plugin.managed ? `${plugin.skillsCount || 0} 项技能 · Scodex 管理` : `${plugin.provider || '本机来源'} · 连接状态由原宿主决定`, openId: 'plugins' };
    });
    const mcpItems = (inventory?.servers || []).map(server => ({
      id: `mcp:${server.id}`, label: server.name, group: '自动化与扩展', icon: 'plugin', typeLabel: 'MCP', state: server.enabled === false ? 'disabled' : 'configured', auth: TOOL_AUTH_LABELS.mcp,
      note: `${server.source || '本机配置'} · 当前未由电脑工作台直接连接`, openId: 'mcp',
    }));
    return [...catalog, ...skillItems, ...pluginItems, ...mcpItems];
  }, [activeGoals.length, contextAccess, enabledSkillIds, enabledTasks.length, hasCredential, inventory?.servers, plugins, skills, workspaceRoot]);
  const filteredTools = useMemo(() => {
    const query = toolQuery.trim().toLowerCase();
    return toolCatalog.filter(item => (toolGroup === '全部' || item.group === toolGroup)
      && (!query || `${item.label} ${item.description || ''} ${item.group} ${item.typeLabel || ''} ${item.auth || ''} ${item.note}`.toLowerCase().includes(query)));
  }, [toolCatalog, toolGroup, toolQuery]);
  const openTool = onOpenTool || onOpenView;
  const accessLabel = contextAccess === 'chat-only' ? '仅对话' : contextAccess === 'manual' ? '按任务确认' : '可使用本机';
  const modelLabel = localModelActive ? '本地模型（离线）' : MODEL_STATE_LABELS[apiState] || (hasCredential ? '已配置' : '未配置');
  const modelTone = localModelActive || ['unavailable', 'invalid', 'error', 'missing'].includes(apiState) ? 'warning' : 'ready';
  const modelDetail = localModelActive
    ? `${modelName || '本地模型'} · ${localModelAvailable ? '仅显式离线能力' : '离线模型不可用'} · 联网 GPT 仍是规划模型目标`
    : `${connectionName || modelName || '联网 GPT'} · 任务发送后显示实际连接状态`;
  const runtimeConditions = [
    { id: 'workspace', label: '项目工作区', value: workspaceRoot ? '已选择' : '未选择', detail: workspaceRoot || '打开项目后可使用本机文件能力', tone: workspaceRoot ? 'ready' : 'warning' },
    { id: 'model', label: '模型连接', value: modelLabel, detail: modelDetail, tone: modelTone },
    { id: 'network', label: '网络与恢复', value: apiState === 'connected' ? '在线' : apiState === 'unavailable' ? '等待恢复' : apiState === 'error' ? '需重试' : '按需检查', detail: recoverableChats.length ? `${recoverableChats.length} 项任务保留在会话中，可继续` : '任务状态会随会话保留，恢复在线后可继续', tone: apiState === 'connected' && !recoverableChats.length ? 'ready' : apiState === 'unavailable' || apiState === 'error' || recoverableChats.length ? 'warning' : 'ready' },
    { id: 'permission', label: '本机权限', value: accessLabel, detail: contextAccess === 'chat-only' ? '文件、终端和技能会保持受限' : '按当前权限策略执行本机动作', tone: contextAccess === 'chat-only' ? 'warning' : 'ready' },
    { id: 'scheduler', label: '后台调度', value: scheduledState?.background?.enabled ? '已启用' : '未启用', detail: scheduledState?.background?.enabled ? '退出工作台后仍可按计划运行' : '仅在工作台运行期间处理计划', tone: scheduledState?.background?.enabled ? 'ready' : 'warning' },
  ];

  const refreshContract = async () => {
    if (!onRefreshContract || refreshing) return;
    setRefreshing(true);
    try { await onRefreshContract(); }
    finally { setRefreshing(false); }
  };

  const runScheduledTask = async (id) => {
    if (!onRunScheduledTask || runningTaskId) return;
    setRunningTaskId(id);
    try { await onRunScheduledTask(id); }
    finally { setRunningTaskId(''); }
  };

  const prepareRun = async (request) => {
    if (!onPrepareRun || preparingRequestId) return;
    setPreparingRequestId(request.requestId);
    setContractNotice('');
    try {
      const result = await onPrepareRun(request);
      setContractNotice(`运行契约已固定：${String(result.runId || '').slice(0, 12)} · revision ${result.revision}`);
    } catch (error) {
      setContractNotice(String(error?.message || error || '运行契约准备失败。'));
    } finally {
      setPreparingRequestId('');
    }
  };

  return <section className="desktop-workbench-panel" aria-label="电脑端工作台" data-screen-id="desktop.workbench">
    <header className="desktop-workbench-hero">
      <div>
        <span className="desktop-workbench-eyebrow">电脑端工作台</span>
        <h1>集中管理本机任务与执行状态</h1>
        <p>{projectName} · {workspaceRoot || '尚未选择工作区'}</p>
      </div>
      <div className="desktop-workbench-actions">
        <button type="button" className="secondary-button" data-control-id="desktop.workbench.new-chat" onClick={onNewChat}><Target size={16} />新聊天</button>
        <button type="button" className="secondary-button" data-control-id="desktop.workbench.open-project" onClick={onReveal} disabled={!workspaceRoot}><FolderOpen size={16} />打开项目</button>
        <button type="button" className="icon-button" data-control-id="desktop.workbench.refresh-contract" onClick={refreshContract} disabled={refreshing} aria-label="刷新能力契约" title="刷新能力契约"><RefreshCw size={16} className={refreshing ? 'spin' : ''} /></button>
      </div>
    </header>

    <section className="desktop-workbench-section desktop-quick-access-section" aria-labelledby="desktop-quick-access-title" data-screen-id="desktop.workbench.quick-access">
      <div className="desktop-section-heading"><div><span className="desktop-section-kicker">D03 · D04 任务入口</span><h2 id="desktop-quick-access-title">电脑端快速入口</h2></div><ArrowRight size={18} /></div>
      <div className="desktop-quick-access-grid" role="group" aria-label="电脑端快速入口">
        {DESKTOP_QUICK_ACTIONS.map(({ id, label, detail, icon: Icon, openId }) => <button type="button" className="desktop-quick-access-card" data-control-id={`desktop.quick.${id}`} key={id} onClick={() => {
          if (id === 'new-chat') onNewChat?.();
          else if (id === 'tasks') onOpenTasks?.();
          else openTool?.(openId);
        }}>
          <span className="desktop-quick-access-icon"><Icon size={17} /></span>
          <span className="desktop-quick-access-copy"><strong>{label}</strong><small>{detail}</small></span>
          <ChevronRight size={15} />
        </button>)}
      </div>
      <div className="desktop-runtime-conditions" aria-label="电脑端运行条件">
        {runtimeConditions.map(item => <article className={`desktop-runtime-condition desktop-runtime-condition-${item.tone}`} data-control-id={`desktop.condition.${item.id}`} key={item.id}>
          <span>{item.label}</span><strong>{item.value}</strong><small>{item.detail}</small>
        </article>)}
      </div>
    </section>

    <section className="desktop-workbench-section desktop-start-section" aria-labelledby="desktop-start-title" data-screen-id="desktop.workbench.start">
      <div className="desktop-section-heading"><div><span className="desktop-section-kicker">G1 · 任务起步</span><h2 id="desktop-start-title">从一个交付目标开始</h2></div><Target size={18} /></div>
      <p className="desktop-start-tip">可以跳过场景，直接描述目标、约束、资料和期望产物。发送前仍会显示附件、模型和授权范围。</p>
      <div className="desktop-start-grid" role="group" aria-label="任务起步场景">
        {DESKTOP_START_SCENARIOS.map(({ id, label, detail, icon: Icon, prompt }) => <button type="button" className="desktop-start-card" data-control-id={`desktop.start.${id}`} key={id} onClick={() => { if (onStartScenario) onStartScenario(prompt); else onNewChat?.(); }}>
          <span className="desktop-start-icon"><Icon size={17} /></span>
          <span className="desktop-start-copy"><strong>{label}</strong><small>{detail}</small></span>
          <ChevronRight size={15} />
        </button>)}
      </div>
    </section>

    <div className="desktop-workbench-summary-grid" aria-label="电脑端工作台摘要" data-screen-id="desktop.workbench.summary">
      <article className="desktop-summary-card" data-control-id="desktop.summary.running"><span>运行中</span><strong>{requests.length}</strong><small>{requests.length ? '可在此暂停、继续或停止' : '当前没有执行中的任务'}</small></article>
      <article className="desktop-summary-card" data-control-id="desktop.summary.approvals"><span>待审批</span><strong>{approvals.length}</strong><small>{approvals.length ? '打开对应聊天处理权限' : '没有待处理审批'}</small></article>
      <article className="desktop-summary-card" data-control-id="desktop.summary.scheduled"><span>计划任务</span><strong>{enabledTasks.length}</strong><small>{scheduledState?.background?.enabled ? '退出后调度已启用' : '退出后调度未启用'}</small></article>
      <article className="desktop-summary-card" data-control-id="desktop.summary.projects"><span>项目</span><strong>{projects.length}</strong><small>{currentPlatform ? 'Scodex 本机执行能力已声明' : '能力契约尚未加载'}</small></article>
    </div>

    <section className="desktop-workbench-section desktop-run-overview-section" aria-labelledby="desktop-run-overview-title" data-screen-id="desktop.workbench.runs">
      <div className="desktop-section-heading desktop-run-overview-heading"><div><span className="desktop-section-kicker">P1 · M1 运行契约</span><h2 id="desktop-run-overview-title">运行状态与事件</h2></div><span className="desktop-section-count">{filteredRequests.length}/{requests.length}</span></div>
      <div className="desktop-run-toolbar">
        <label className="desktop-search-field"><Search size={15} /><input data-control-id="desktop.run.search" value={runQuery} onChange={(event) => setRunQuery(event.target.value)} placeholder="搜索任务、项目、模型或事件" aria-label="搜索运行状态" /></label>
        <div className="desktop-filter-tabs" role="group" aria-label="运行状态筛选">{Object.entries(RUN_FILTER_LABELS).map(([id, label]) => <button data-control-id={`desktop.run.filter.${id}`} key={id} type="button" className={runFilter === id ? 'active' : ''} aria-pressed={runFilter === id} onClick={() => setRunFilter(id)}>{label}</button>)}</div>
      </div>
      {filteredRequests.length === 0 ? <div className="desktop-empty-state"><Check size={18} /><span>{requests.length ? '没有匹配当前筛选的运行。' : '没有正在运行的任务。'}</span></div> : <div className="desktop-run-list">{filteredRequests.map(request => {
        const { title, projectName: requestProject } = requestLabel(request, conversations, projects);
        const approval = requestApproval(request, conversations);
        const lastEvent = request.lastEvent || request.events?.at(-1);
        return <article className="desktop-run-card" key={request.requestId}>
          <button type="button" className="desktop-run-main" data-control-id={`desktop.run.open.${request.requestId}`} onClick={() => onSelectChat?.(request.conversationId)}>
            {approval ? <CircleAlert size={18} className="desktop-status-warning" /> : request.paused ? <Pause size={18} /> : <LoaderCircle size={18} className="spin" />}
            <span><strong>{title}</strong><small>{requestProject} · {statusLabel(request, approval)}{request.executingModel ? ` · ${request.executingModel}` : ''}</small></span>
            <ArrowRight size={16} />
          </button>
          <div className="desktop-run-meta"><span>revision {request.revision || 1}</span><span>{lastEvent ? runEventLabel(lastEvent) : '等待首个事件'}</span>{request.runContract && <span>run {String(request.runContract.runId).slice(0, 12)}</span>}</div>
          {request.events?.length > 0 && <div className="desktop-run-events" aria-label="最近运行事件">{request.events.slice(-3).map((event, index) => <span key={`${event.at}-${event.type}-${index}`} title={event.at}>{runEventLabel(event)}</span>)}</div>}
          <div className="desktop-run-actions">
            {request.paused ? <button type="button" className="text-button" data-control-id={`desktop.run.resume.${request.requestId}`} onClick={() => onResume?.(request.requestId)}><Play size={14} />继续</button> : <button type="button" className="text-button" data-control-id={`desktop.run.pause.${request.requestId}`} onClick={() => onPause?.(request.requestId)}><Pause size={14} />暂停</button>}
            <button type="button" className="text-button danger" data-control-id={`desktop.run.stop.${request.requestId}`} onClick={() => onStop?.(request.requestId)}><Square size={13} />停止</button>
            <button type="button" className="text-button" data-control-id={`desktop.run.contract.${request.requestId}`} onClick={() => prepareRun(request)} disabled={preparingRequestId === request.requestId}><Check size={14} />{preparingRequestId === request.requestId ? '记录中' : request.runContract ? '刷新契约' : '固定契约'}</button>
          </div>
        </article>;
      })}</div>}
      {contractNotice && <p className="desktop-inline-notice" role="status">{contractNotice}</p>}
    </section>

    <section className="desktop-workbench-section desktop-recovery-section" aria-labelledby="desktop-recovery-title" data-screen-id="desktop.workbench.recovery">
      <div className="desktop-section-heading"><div><span className="desktop-section-kicker">D07 · 网络恢复</span><h2 id="desktop-recovery-title">待恢复任务</h2></div><RefreshCw size={18} /></div>
      {recoverableChats.length === 0 ? <div className="desktop-empty-state"><Check size={18} /><span>当前没有待恢复任务。网络中断或手动停止时，已完成操作会保留在原聊天。</span></div> : <div className="desktop-recovery-grid">{recoverableChats.map(({ chat, message }) => <button type="button" className="desktop-recovery-card" data-control-id={`desktop.recovery.open.${chat.id}`} key={chat.id} onClick={() => onSelectChat?.(chat.id)}><CircleAlert size={17} /><span><strong>{chat.title || '未命名任务'}</strong><small>{message.resumable ? '模型响应中断 · 打开聊天继续' : '任务已停止 · 打开聊天继续'}{chat.projectId ? ' · 已保留项目上下文' : ''}</small></span><ChevronRight size={15} /></button>)}</div>}
      <p className="desktop-directory-note">恢复入口只打开原聊天并保留已完成结果，不会自动重放已成功的本机操作。</p>
    </section>

    <section className="desktop-workbench-section" aria-labelledby="desktop-approval-title" data-screen-id="desktop.workbench.approvals">
        <div className="desktop-section-heading"><div><span className="desktop-section-kicker">权限边界</span><h2 id="desktop-approval-title">待处理审批</h2></div><ShieldAlert size={18} /></div>
        {approvals.length === 0 ? <div className="desktop-empty-state"><Check size={18} /><span>当前没有等待审批的任务。</span></div> : <div className="desktop-approval-list">{approvals.map(request => {
          const { title, projectName: requestProject } = requestLabel(request, conversations, projects);
          return <button type="button" className="desktop-approval-card" data-control-id={`desktop.approval.open.${request.requestId}`} key={request.requestId} onClick={() => onSelectChat?.(request.conversationId)}><ShieldAlert size={17} /><span><strong>{title}</strong><small>{requestProject} · 打开聊天处理审批</small></span><ChevronRight size={16} /></button>;
        })}</div>}
    </section>

    <div className="desktop-workbench-columns">
      <section className="desktop-workbench-section" aria-labelledby="desktop-goal-title" data-screen-id="desktop.workbench.goals">
        <div className="desktop-section-heading"><div><span className="desktop-section-kicker">持续工作</span><h2 id="desktop-goal-title">Goal 与计划</h2></div><Target size={18} /></div>
        {activeGoals.length === 0 ? <div className="desktop-empty-state"><Check size={18} /><span>没有进行中的 Goal。</span></div> : <div className="desktop-goal-list">{activeGoals.map(chat => <button type="button" className="desktop-goal-card" data-control-id={`desktop.goal.open.${chat.id}`} key={chat.id} onClick={() => onSelectChat?.(chat.id)}><Target size={17} /><span><strong>{chat.goal}</strong><small>{chat.title} · {STATUS_LABELS[chat.goalRun.status] || chat.goalRun.status} · {chat.goalRun.rounds || 0} 轮</small></span><ChevronRight size={16} /></button>)}</div>}
      </section>

      <section className="desktop-workbench-section" aria-labelledby="desktop-schedule-title" data-screen-id="desktop.workbench.schedule">
        <div className="desktop-section-heading"><div><span className="desktop-section-kicker">自动化</span><h2 id="desktop-schedule-title">定时任务</h2></div><button type="button" className="text-button" data-control-id="desktop.schedule.open" onClick={onOpenTasks}><CalendarClock size={14} />查看全部</button></div>
        {enabledTasks.length === 0 ? <div className="desktop-empty-state"><Clock3 size={18} /><span>没有启用的定时任务。</span></div> : <div className="desktop-schedule-list">{enabledTasks.map(task => <div className="desktop-schedule-card" key={task.id}><div><strong>{task.name}</strong><small>{task.nextRunAt ? `下次 ${formatTime(task.nextRunAt)}` : '等待计划时间'}</small></div><button type="button" className="text-button" data-control-id={`desktop.schedule.run.${task.id}`} onClick={() => runScheduledTask(task.id)} disabled={Boolean(runningTaskId)}>{runningTaskId === task.id ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />}立即运行</button></div>)}</div>}
        {recentRuns.length > 0 && <div className="desktop-recent-runs"><span>最近运行</span>{recentRuns.slice(0, 3).map(run => <button type="button" key={run.id} onClick={onOpenTasks}><span className={`desktop-run-dot ${run.status}`} />{run.taskName}<small>{formatTime(run.completedAt || run.startedAt)}</small></button>)}</div>}
      </section>
    </div>

    <section className="desktop-workbench-section desktop-tool-directory-section" aria-labelledby="desktop-tool-directory-title" data-screen-id="desktop.workbench.tools">
      <div className="desktop-section-heading"><div><span className="desktop-section-kicker">M1 · 工具目录</span><h2 id="desktop-tool-directory-title">电脑端工具与能力</h2></div><span className="desktop-section-count">{filteredTools.length}/{toolCatalog.length}</span></div>
      <div className="desktop-tool-directory-toolbar">
        <label className="desktop-search-field"><Search size={15} /><input data-control-id="desktop.tools.search" value={toolQuery} onChange={(event) => setToolQuery(event.target.value)} placeholder="搜索技能、插件、MCP 或本机工具" aria-label="搜索电脑端工具与能力" /></label>
        <div className="desktop-filter-tabs" role="group" aria-label="工具目录筛选">{TOOL_GROUPS.map(group => <button data-control-id={`desktop.tools.filter.${group}`} key={group} type="button" className={toolGroup === group ? 'active' : ''} aria-pressed={toolGroup === group} onClick={() => setToolGroup(group)}>{group}</button>)}</div>
      </div>
      {filteredTools.length === 0 ? <div className="desktop-empty-state"><Search size={18} /><span>没有匹配的电脑端工具或能力。</span></div> : <div className="desktop-tool-directory-grid">{filteredTools.map(item => {
        const Icon = toolIcon(item.icon);
         return <button type="button" className="desktop-tool-directory-card" data-control-id={`desktop.tool.${item.id}`} key={item.id} onClick={() => openTool?.(item.openId || item.id)}>
          <span className="desktop-tool-directory-icon"><Icon size={17} /></span>
          <span className="desktop-tool-directory-copy"><strong>{item.label}</strong><small>{item.group} · {item.typeLabel || '本机工具'} · {item.note}</small></span>
          <span className={`desktop-tool-state desktop-tool-state-${item.state}`}>{TOOL_STATE_LABELS[item.state] || item.state}</span>
          <span className="desktop-tool-auth">授权 · {item.auth || TOOL_AUTH_LABELS.none}</span>
          <ChevronRight size={15} />
        </button>;
      })}</div>}
      <p className="desktop-directory-note">目录按规划分为五组，内容来自本机已读取的真实能力和既有导航。技能、插件、MCP 与本机工具分开显示。桌面参考平台、未连接 MCP 和外部服务不会被标记为已接入。</p>
    </section>

    <section className="desktop-workbench-section desktop-capability-section" aria-labelledby="desktop-capability-title" data-screen-id="desktop.workbench.platform-reference">
      <div className="desktop-section-heading"><div><span className="desktop-section-kicker">规划映射</span><h2 id="desktop-capability-title">电脑端能力与平台参考</h2></div><span className="desktop-contract-version">{capabilityContract?.contractVersion || 'scodex.platform-adapter.v1'}</span></div>
       <div className="desktop-capability-grid">{platforms.map(platform => <article className="desktop-capability-card" data-control-id={`desktop.platform.${platform.id}`} key={platform.id}><div className="desktop-capability-card-head"><div><strong>{platform.label}</strong><small>{platform.adapterId}</small></div><span className={platformClass(platform.status)}>{PLATFORM_LABELS[platform.status] || platform.status}</span></div><p>{platform.auth?.note || platform.desktopSurface || '能力状态由本机契约声明。'}</p><div className="desktop-capability-tags">{Object.entries(platform.capabilities || {}).slice(0, 5).map(([id, value]) => <span key={id} className={`desktop-capability-tag ${value.state || value}`}>{id}</span>)}</div>{platform.status === 'desktop-reference' && <small className="desktop-capability-note"><ExternalLink size={12} />仅作为电脑端内容参考，不创建外部连接</small>}</article>)}</div>
    </section>
  </section>;
}

