import { skillDisplayName } from '../electron/skill-presentation.mjs';
import modelCapabilities from '../electron/model-capabilities.cjs';
import { modeField } from '../electron/model-modes.cjs';
const { connectionCapability, compatibleEffort, resolveRequestedEffort, selectableEfforts } = modelCapabilities;
import { draftFor } from './lib/model-center.js';
import { repairableError } from './lib/model-setup.js';
import { Chooser } from './components/model-center/Chooser.jsx';
import { RoleSendConfirmation, primaryRoleTarget } from './components/model-center/RoleSelection.jsx';
import roleSetup from '../electron/role-collaboration.cjs';
import { TurnExecution } from './components/model-center/TurnExecution.jsx';
import { resolveChatModel, connectionModels, modelModeError, availableModelMode } from './lib/model-list.js';
import architectureRouting from '../electron/architecture-routing.cjs';
import contextBudget from '../electron/context-budget.cjs';
import conversationGoals from '../electron/conversation-goals.cjs';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DocumentPreview } from './components/document-preview.jsx';
import { CodeEditor } from './components/code-editor.jsx';
import { createCodeState, editorText, previewSuggestion, replaceCode } from './lib/code-editor.js';
import { codeEditorThemes } from './lib/code-highlighting.js';
import { undo, redo } from '@codemirror/commands';
import { oneDark } from '@codemirror/theme-one-dark';
import ExcelJS from 'exceljs';
import {
  Bell, Copy, SquarePen, PencilLine, Settings, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowRightLeft, ArrowUp, BookOpen, Braces, Check, ChevronDown,
  ChevronLeft, ChevronRight, CircleAlert, Info, Columns3, Crop, FileCode2,
  File as FileIcon, FileImage, FilePlus2, FileSpreadsheet, Files, FolderOpen, Image as ImageIcon, Library,
  GitBranch, Pin, Archive, CalendarClock, ListPlus, LoaderCircle, MessageSquare, MessageSquarePlus, Paperclip, Paintbrush, Reply,
  PanelBottom, PanelRight, Pause, Play, Plus, RotateCcw, RotateCw, Save, Search, Send, Sheet,
  Sparkles, StopCircle, Sun, Table2, Target, Type, Video, X, Puzzle, Clock3, Ellipsis, UsersRound,
} from 'lucide-react';
import { parseCsv, stringifyCsv } from './lib/csv.js';
import { WORK_MODES, workMode } from './lib/modes.js';
import { MAX_CHAT_IMAGES, prepareChatImage } from './lib/chat-images.js';
import { isVideoFile, prepareChatVideo } from './lib/chat-videos.js';
import { clipboardFiles } from './lib/clipboard-files.js';
import { classifyDroppedItems } from './lib/chat-drop.js';
import attachmentOrdering from '../electron/chat-attachment-order.cjs';
import attachmentTask from '../electron/chat-attachment-intent.cjs';
import videoFormat from '../electron/chat-video-format.cjs';
import attachmentErrors from '../electron/chat-attachment-errors.cjs';
import { sameLocation, recordLocation, findLocation } from './lib/navigation.js';
import { Dashboard, ModeIcon, RecentPanel } from './components/workbench-panels.jsx';
import { DesktopWorkbenchPanel } from './components/desktop-workbench-panel.jsx';
import { BrowserHandoffPairing, DesktopHandoffChooser } from './components/surface-handoff.jsx';
import { canManageRecentTask } from './lib/recent-tasks.js';
import { workspaceHomeTasks, workspaceTaskProgress } from './lib/workspace-home.js';
import { PluginCenterPanel, ScheduledTasksPanel } from './components/task-panels.jsx';
import { TeamPanel } from './components/team-panel.jsx';
import { SettingsPanel } from './components/settings-panel.jsx';
import { ModelConnectionDialog } from './components/model-connection-dialog.jsx';
import { MessageTimeline } from './components/message-timeline.jsx';
import { ChatSummaryPanel, ChatSummaryToggle } from './components/chat-summary-panel.jsx';
import { getChatOutput, selectChatOutput } from './lib/chat-output.js';
import { ComposerTools, GoalRunStatusBar } from './components/composer-tools.jsx';
import { ChatDraftScope } from './components/chat-draft-scope.jsx';
import { ProjectCreateDialog } from './components/project-create-dialog.jsx';
import { SpreadsheetSummaryDialog } from './components/spreadsheet-summary-dialog.jsx';
import { ProjectSourcesDialog } from './components/project-sources-dialog.jsx';
import { WorkspaceSwitcher } from './components/workspace-switcher.jsx';
import { libraryWithComposerDraft, switchWorkspaceDraft } from './lib/composer-draft.js';
import { chatContextExcerpt, chatSearchPattern } from './lib/chat-search.js';
import { canUseSkill } from './lib/skill-availability.js';
import { ComposerTextarea, ComposerEditorSettings } from './components/composer-textarea.jsx';
import { ComposerImageDialog } from './components/browser-screenshot-editor.jsx';
import { AppSnapshotDialog } from './components/app-snapshot-dialog.jsx';
import { ProjectResearchDialog } from './components/project-research-dialog.jsx';
import { DraftOptimizationButton, DraftOptimizationPreview, useDraftOptimization } from './components/draft-optimization.jsx';
import { ConversationQueue } from './components/conversation-queue.jsx';
import { MAX_QUEUED_MESSAGES, createQueuedMessage, changeQueuedMessages, conversationDisplayMessages, canImplementPlan, describePlan, findPlanProposal, resolvePlanTurn, IMPLEMENT_PLAN_PROMPT } from './lib/conversation-workflow.js';
import { ToolsPanel, CommandPalette } from './components/tools-panel.jsx';
import { GitPanel } from './components/git-panel.jsx';
import { InlineMessageEditor } from './components/inline-message-editor.jsx';
import { TaskFileChanges } from './components/task-file-changes.jsx';
import { TaskCollaborationDialog } from './components/task-collaboration.jsx';
import { listTasks, readTask, prepareTaskHandoff } from './lib/task-collaboration.js';
import conversationTurns from '../electron/conversation-turns.cjs';
import { AssistantTranscript, MessagePaths } from './components/message-content.jsx';
import { ComposerQuestionDock, createQuestionDrafts } from './components/input-question.jsx';
import { MessageImageGallery } from './components/message-image-gallery.jsx';
import { VisualizationFrame } from './components/visualization-frame.jsx';
import { applyCompactionEvent, applyTranscriptPhase, formatMessageClock, hasFinalAnswerBoundary, messageDayMarkers, messageHasSourceReference, resumeTranscriptMessage } from './lib/message-presentation.js';
import { applyChatItemEvent, isChatItemEvent, settleChatItemTurn } from './lib/chat-item-projection.js';
import { answerForCopy } from './lib/delivery-report.js';
import { captureTranscriptAnchor, insertSteeringMessage, updateSteeringStatus, settleSteeringChat, steeringLabel, steeringPlanLabel, applySteeringPlanOperation, includesModelHistory, continuationSource, goalResumeMessageId, isContinuationCommand, rebaseTranscriptAnchors, transcriptMessageGroups } from './lib/conversation-steering.js';
import { ConversationContext, draftContextLabel, useDraftContextEstimate } from './components/conversation-context.jsx';
import { createReplyReference, resolveReplyReference } from './lib/conversation-reply.js';
import { inferWorkMode } from './lib/work-mode-inference.js';
import { applyConversationAction, mergeConversationAction, conversationText, forkChatAtMessage, newChatRecord } from './lib/conversation-actions.js';
import { useSidebarInteractions } from './lib/use-sidebar-interactions.js';
import { CONFIGURABLE_MENU_SHORTCUTS, DEFAULT_SHORTCUTS, formatShortcut, matchesShortcut, normalizeShortcuts, shortcutFromEvent, supportsEmbeddedShortcut } from './lib/shortcuts.js';
import { WorkspaceContextMenu, WorkspaceActionDialog } from './components/workspace-context-menu.jsx';
import { SidebarFeatureNavigation, BrowserPanel, EnvironmentOutput, TerminalPanel } from './components/shell-panels.jsx';
import './components/terminal-dock.css';
import { AppMenuBar } from './components/app-menu-bar.jsx';
import { WorkbenchHelpDialog, WorkflowGuidePrompt } from './components/workbench-help-dialog.jsx';
import { WorkbenchConfetti } from './components/workbench-confetti.jsx';
import { useProjectEnvironment } from './components/local-environments.jsx';
import workbenchLogo from '../build/icon.svg';
import { appearanceDefaults, appearancePreferences, appearancePresentation } from './lib/appearance.js';

const { assertReplayTarget, isForkableAnswer, prepareTurnReplay, needsFolderReattachment, FOLDER_REPLAY_MESSAGE, turnActions, turnStamp } = conversationTurns;
const { transitionGoalRun, validateConversationGoal } = conversationGoals;

const NAVIGATION = [
  { id: 'assistant', label: '项目', icon: FolderOpen },
  { id: 'desktop', label: '电脑工作台', icon: Target },
  { id: 'recent', label: '最近', icon: Clock3 },
  { id: 'tasks', label: '定时任务', icon: CalendarClock },
  { id: 'team', label: '团队任务', icon: UsersRound },
  { id: 'plugins', label: '插件', icon: Puzzle },
  { id: 'skills', label: '技能', icon: BookOpen },
  { id: 'tools', label: '工具与操作', icon: Braces },
  { id: 'files', label: '文件与代码', icon: FileCode2 },
  { id: 'git', label: '版本控制', icon: GitBranch },
  { id: 'tables', label: '表格', icon: FileSpreadsheet },
  { id: 'images', label: '图片', icon: ImageIcon },
];

const IMAGE_FILTERS = [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }];
const CHAT_IMAGE_FILTERS = [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] }];
const CHAT_ATTACHMENT_FILTERS = [{ name: '聊天附件', extensions: ['*'] }];
const TABLE_FILTERS = [{ name: 'Excel 和 CSV', extensions: ['xlsx', 'csv', 'tsv'] }];
const CODE_FILTERS = [{ name: '文本和代码', extensions: ['*'] }];
const codeTextFile = filePath => /(?:\.(?:[cm]?js|jsx|[cm]?ts|tsx|jsonc?|css|scss|html?|py|rs|go|java|c|cpp|h|hpp|cs|vue|svelte|sh|ps1|cmd|bat|sql|md|txt|log|ya?ml|toml|ini|xml|svg|properties|gitignore|editorconfig|env(?:\.[^.\\/]+)?)|(?:^|[\\/])(?:Dockerfile|Makefile|LICENSE))$/i.test(filePath);
const DEFAULT_AGENT_SETTINGS = {
  approvalPolicy: 'on-request', sandboxMode: 'workspace-write', webSearch: 'disabled',
  outputDetail: 'default', reasoningSummary: 'auto',
  availableReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  defaultReasoningEffort: 'max', workspaceDependencies: true,
};
const REASONING_EFFORT_LABELS = { none: 'none', minimal: 'minimal', low: '轻度', medium: '中', high: '高', xhigh: '极高', max: 'Max', ultra: 'Ultra' };

function readableError(error) {
  return String(error?.message || error || '操作失败。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

const { formatChatAttachmentError } = attachmentErrors;

function executorRouteStatus(request) {
  if (!request) return '';
  const pending = Boolean(request.pendingModel);
  const model = pending ? request.pendingModel : request.executingModel;
  if (!model) return '';
  return (pending ? request.paused ? '恢复后接续 · ' : '待接续 · '
    : request.executingAutomatic ? '自动选路 · ' : '') + model;
}

const RUN_EVENT_TYPES = new Set([
  'run-prepared', 'phase', 'approval', 'input-question', 'paused', 'resumed', 'auto-handoff-state',
  'executor-switch-queued', 'executor-changed', 'executor-switch-expired', 'steering-queued',
  'steering-dispatching', 'steering-accepted', 'steering-deferred', 'steering-unknown', 'steering-rejected', 'goal-state', 'turn/completed',
]);

function summarizeRunEvent(event = {}) {
  const at = typeof event.at === 'string' && Number.isFinite(Date.parse(event.at)) ? new Date(event.at).toISOString() : new Date().toISOString();
  const summary = { type: String(event.type || 'event').slice(0, 80), at };
  for (const key of ['phase', 'outcome', 'status', 'model', 'architecture', 'task', 'routingTask', 'candidateLevel', 'reason', 'comparisonStatus', 'requestKind', 'restoreMode', 'restoreModel']) {
    if (typeof event[key] === 'string' && event[key].trim()) summary[key] = event[key].trim().slice(0, 120);
  }
  if (Number.isSafeInteger(event.serial) && event.serial >= 0) summary.serial = event.serial;
  if (typeof event.automatic === 'boolean') summary.automatic = event.automatic;
  return summary;
}

function recordRunEvent(request, event) {
  if (!request || !event || !RUN_EVENT_TYPES.has(event.type)) return false;
  const summary = summarizeRunEvent(event);
  const previous = request.events?.at(-1);
  if (previous && JSON.stringify(previous) === JSON.stringify(summary)) return false;
  request.events = [...(request.events || []), summary].slice(-18);
  request.lastEvent = summary;
  return true;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function chatAttachmentMimeType(filePath) {
  const extension = filePath.split('.').pop().toLowerCase();
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
    srt: 'text/plain', vtt: 'text/vtt',
    html: 'text/html', css: 'text/css', js: 'text/javascript', ts: 'text/typescript', py: 'text/x-python' })[extension] || 'application/octet-stream';
}

function displayPath(value) {
  return String(value || '').replaceAll('\\', '/');
}

function newCodeDocument({ path = null, content = '', hash } = {}) {
  return { id: window.crypto.randomUUID(), path, value: content, saved: content, hash, language: '', editor: { state: createCodeState(content) } };
}

const codePathKey = filePath => filePath?.replaceAll('\\', '/').toLowerCase();

function firstMessageTitle(messages) {
  const first = messages.find(item => item.role === 'user');
  return (first?.content?.trim() || first?.attachments?.[0]?.name || first?.folderAttachments?.[0]?.name || first?.images?.[0]?.name || first?.contextName || '新对话').replace(/[\r\n]+/g, ' ').slice(0, 40);
}

function App() {
  const [activeView, setActiveView] = useState('assistant');
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState({ id: 'general' });
  const [backupArchive, setBackupArchive] = useState([]);
  const [panelRequest, setPanelRequest] = useState(null);
  const [taskResultsRevision, setTaskResultsRevision] = useState(0);
  const [unavailableArtifacts, setUnavailableArtifacts] = useState(() => new Map());
  const markArtifactValidity = useCallback((turnId, path, valid) => {
    if (!turnId || !path) return;
    setUnavailableArtifacts(current => {
      const files = new Set(current.get(turnId));
      if (files.has(path) === !valid) return current;
      if (valid) files.delete(path); else files.add(path);
      const next = new Map(current);
      if (files.size) next.set(turnId, files); else next.delete(turnId);
      if (next.size > 100) next.delete(next.keys().next().value);
      return next;
    });
  }, []);
  const refreshTaskResults = useCallback(() => setTaskResultsRevision(value => value + 1), []);
  const [bottomDock, setBottomDock] = useState({ open: false, kind: 'terminal', terminal: false });
  const [environmentRuns, setEnvironmentRuns] = useState({});
  const [environmentRefreshKey, setEnvironmentRefreshKey] = useState(0);
  const runningEnvironments = useRef(new Set());
  const [inventory, setInventory] = useState(null);
  const [inventoryBusy, setInventoryBusy] = useState(false);
  const [inventoryError, setInventoryError] = useState('');
  const [panelWidth, setPanelWidth] = useState(null);
  const [navigation, setNavigation] = useState({ entries: [], index: -1 });
  const navigationRef = useRef(navigation);
  const pendingNavigation = useRef(null);
  const [appState, setAppState] = useState(null);
  const [library, setLibraryState] = useState(null);
  const libraryRef = useRef(null);
  const [chatDraft, setChatDraftState] = useState(null);
  const [chatDraftSettings, setChatDraftSettings] = useState(null);
  const [quickCollaborationByChat, setQuickCollaborationByChat] = useState({});
  const [roleOverrides, setRoleOverrides] = useState({});
  const [roleConfirmation, setRoleConfirmation] = useState(null);
  const roleConfirmRef = useRef(null);
  const finishRoleConfirmation = accepted => {
    const resolve = roleConfirmRef.current;
    roleConfirmRef.current = null;
    setRoleConfirmation(null);
    resolve?.(accepted);
    requestAnimationFrame(() => composerInputRef.current?.focus({ preventScroll: true }));
  };
  useEffect(() => () => roleConfirmRef.current?.(false), []);
  const chatDraftRef = useRef(null);
  const draftProjectChoices = useRef(new Map());
  const workspaceDraftsRef = useRef(new Map());
  const submittingDraft = useRef(null);
  const [draftSubmitting, setDraftSubmitting] = useState(false);
  const setChatDraft = useCallback((next) => {
    if (next?.id !== chatDraftRef.current?.id) draftProjectChoices.current.clear();
    chatDraftRef.current = next;
    setChatDraftState(next);
  }, []);
  const historySnapshot = useCallback((current = libraryRef.current, draft = chatDraftRef.current) =>
    libraryWithComposerDraft(current, draft), []);
  const lastChatByProject = useRef(new Map());
  const setLibrary = useCallback((update) => {
    const next = typeof update === 'function' ? update(libraryRef.current) : update;
    // Native close can arrive before React renders the last input event.
    libraryRef.current = next;
    setLibraryState(next);
  }, []);
  const [historyStatus, setHistoryStatus] = useState('loading');
  const [claudeSyncState, setClaudeSyncState] = useState({ status: 'idle', message: '' });
  const [contextTarget, setContextTarget] = useState(null);
  const [summaryPreviewChat, setSummaryPreviewChat] = useState('');
  const [questionDrafts] = useState(createQuestionDrafts);
  useEffect(() => { questionDrafts.prune(library?.conversations); }, [questionDrafts, library?.conversations]);
  const [selectionAction, setSelectionAction] = useState(null);
  const [actionDialog, setActionDialog] = useState(null);
  const [messageEditor, setMessageEditor] = useState(null);
  const [collaborationSource, setCollaborationSource] = useState('');
  const collaborationActionRef = useRef(null);
  const [showArchivedProjects, setShowArchivedProjects] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState(() => new Set());
  const [expandedProjectLists, setExpandedProjectLists] = useState(() => new Set());
  const [showArchivedChats, setShowArchivedChats] = useState(false);
  const [recentFilters, setRecentFilters] = useState({ scope: 'current', state: 'all' });
  const recentOpeningRef = useRef(false);
  const [recentOpening, setRecentOpening] = useState(false);
  const [windowSubscriptions, setWindowSubscriptions] = useState([]);
  const windowActionRef = useRef(null);
  const actionFocusRef = useRef(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [modelDialog, setModelDialog] = useState(null);
  const modelDialogOpen = Boolean(modelDialog);
  const storageBusyRef = useRef(false);
  const storageOperationRef = useRef(null);
  const lastAppSync = useRef(null);
  const [appSyncRevision, setAppSyncRevision] = useState(0);
  const [appSyncStatus, setAppSyncStatus] = useState(null);
  const preferenceSaveQueue = useRef(Promise.resolve());
  const [preferences, setPreferences] = useState({ defaultMode: 'answer', railCollapsed: false, browserPanelOpen: false, browserPanelExpanded: false, ...appearanceDefaults, defaultFileOpen: 'vscode', terminalShell: 'powershell', closeConfirmation: 'busy', sendShortcut: 'enter', shortcuts: DEFAULT_SHORTCUTS, numberShortcutMode: 'tabs', showEditorStatusBar: true, defaultFullView: false, homeSuggestions: false, defaultIndependentChat: false, skillsEnabled: true, notifyOnComplete: true, notifyOnIssues: true, notifyOnQuestions: true, notifyOnPermissions: true, notificationSound: 'default', conversationDirectory: null, compressHistory: false, autoArchiveDays: 0 });
  const shortcutBindings = useMemo(() => normalizeShortcuts(preferences.shortcuts), [preferences.shortcuts]);
  const [agentSettings, setAgentSettings] = useState(DEFAULT_AGENT_SETTINGS);
  const [skills, setSkills] = useState([]);
  const [plugins, setPlugins] = useState([]);
  const [officeDocument, setOfficeDocument] = useState(null);
  const [scheduledState, setScheduledState] = useState({ version: 1, tasks: [], runs: [] });
  const [capabilityContract, setCapabilityContract] = useState(null);
  const [scheduledBackgroundBusy, setScheduledBackgroundBusy] = useState(false);
  const [selectedSkill, setSelectedSkill] = useState(null);
  const [activeSkill, setActiveSkill] = useState(null);
  const [notice, setNotice] = useState(null);
  const [apiState, setApiState] = useState('configured');
  const [compactNavigation, setCompactNavigation] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const [compactRailOpen, setCompactRailOpen] = useState(false);
  const compactRailRef = useRef(null);
  const railCollapsed = compactNavigation ? !compactRailOpen : preferences.railCollapsed;
  useEffect(() => {
    if (!compactNavigation || !compactRailOpen) return;
    const panel = compactRailRef.current;
    const trigger = document.querySelector('[aria-controls="workbench-sidebar"]');
    const controls = () => [...(panel?.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]') || [])].filter(item => item.checkVisibility());
    controls()[0]?.focus({ preventScroll: true });
    const keys = event => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setCompactRailOpen(false);
      } else if (event.key === 'Tab') {
        const items = controls(), index = items.indexOf(document.activeElement);
        if (event.shiftKey && index <= 0) { event.preventDefault(); items.at(-1)?.focus(); }
        else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); items[0]?.focus(); }
      }
    };
    document.addEventListener('keydown', keys);
    return () => {
      document.removeEventListener('keydown', keys);
      if (panel?.contains(document.activeElement) || document.activeElement === document.body) trigger?.focus({ preventScroll: true });
    };
  }, [compactNavigation, compactRailOpen]);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const update = () => { setCompactNavigation(media.matches); setCompactRailOpen(false); };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const navigationPanelVisible = preferences.showNavigationPanel !== false;
  const browserOpen = preferences.browserPanelOpen;
  const browserExpanded = browserOpen && preferences.browserPanelExpanded;
  const [narrowWorkbench, setNarrowWorkbench] = useState(() => window.matchMedia('(max-width: 850px)').matches);
  const [workbenchFocus, setWorkbenchFocus] = useState(null);
  const canShareContext = preferences.contextAccess !== 'chat-only';
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);
  const [workbenchHelp, setWorkbenchHelp] = useState(null);
  const [confettiBurst, setConfettiBurst] = useState(0);
  const previewConfetti = () => setConfettiBurst(value => value + 1);
  useEffect(() => {
    if (!confettiBurst) return undefined;
    const timeout = setTimeout(() => setConfettiBurst(0), 1500);
    return () => clearTimeout(timeout);
  }, [confettiBurst]);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [projectSourcesProjectId, setProjectSourcesProjectId] = useState('');
  const projectDialogSource = useRef(null);
  const projectDialogFocus = useRef(null);
  const projectMenuRef = useRef(null);
  const [systemTheme, setSystemTheme] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light');
  const resolvedTheme = preferences.themeMode === 'system' ? systemTheme : preferences.themeMode;
  const appearance = appearancePresentation(preferences, resolvedTheme, appState?.windowBackdropSupported);
  const editorTheme = appearance.attributes['data-code-theme'] === 'default' ? oneDark : codeEditorThemes[resolvedTheme];

  useEffect(() => {
    const show = (event) => {
      if (event.target?.closest?.('input, textarea, select, [contenteditable="true"], .selected-text-actions')) return;
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      const element = node => node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      const scopeSelector = '.message-list, .side-chat-messages';
      const scope = element(selection?.anchorNode)?.closest(scopeSelector);
      if (!text || !selection.rangeCount || !scope || element(selection.focusNode)?.closest(scopeSelector) !== scope) { setSelectionAction(null); return; }
      const viewport = (scope.closest('.message-timeline') || scope).getBoundingClientRect();
      const rect = Array.from(selection.getRangeAt(0).getClientRects()).findLast(box => box.width && box.height
        && box.right > Math.max(viewport.left, 0) && box.left < Math.min(viewport.right, innerWidth)
        && box.bottom > Math.max(viewport.top, 0) && box.top < Math.min(viewport.bottom, innerHeight));
      if (!rect) { setSelectionAction(null); return; }
      const bottom = Math.min(rect.bottom, viewport.bottom);
      setSelectionAction({ text, x: Math.max(8, Math.min(rect.left, innerWidth - 248)), y: bottom + 104 <= innerHeight ? bottom + 8 : Math.max(8, rect.top - 96) });
    };
    const keys = (event) => { if (event.shiftKey || ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) show(event); if (event.key === 'Escape') setSelectionAction(null); };
    const dismiss = (event) => { if (!event.target?.closest?.('.selected-text-actions')) setSelectionAction(null); };
    const close = () => setSelectionAction(null);
    document.addEventListener('mouseup', show);
    document.addEventListener('keyup', keys);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => { document.removeEventListener('mouseup', show); document.removeEventListener('keyup', keys); document.removeEventListener('pointerdown', dismiss); document.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return undefined;
    const updateTheme = () => setSystemTheme(media.matches ? 'dark' : 'light');
    media.addEventListener?.('change', updateTheme);
    return () => media.removeEventListener?.('change', updateTheme);
  }, []);

  const sortedProjects = (appState?.projects || []).slice().sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name, 'zh-CN'));
  const selectedChatId = chatDraft ? null : library?.activeId;
  const currentChat = chatDraft || library?.conversations.find((item) => item.id === selectedChatId);
  const [interactionStates, setInteractionStates] = useState([]);
  useEffect(() => {
    let active = true;
    const update = value => { if (active && Array.isArray(value)) setInteractionStates(value); };
    const unsubscribe = window.scodex.onInteractionState(update);
    window.scodex.getInteractionState().then(update).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, []);
  const interactionsForChat = (chatId, root) => interactionStates.filter(item => item.owner === String(root || '').toLowerCase() + '\0' + chatId);
  const currentInteractions = interactionsForChat(currentChat?.id, workspaceRoot);
  const desktopHandoffCommand = async (type, options = {}) => {
    const result = await window.scodex.desktopHandoff({ type, conversationId: currentChat?.id, ...options });
    if (type !== 'list') setInteractionStates(result);
    return result;
  };
  const extensionHandoffCommand = async (type, options = {}) => {
    const result = await window.scodex.extensionHandoff({ type, conversationId: currentChat?.id, ...options });
    if (Array.isArray(result)) setInteractionStates(result);
    return result;
  };
  const composerProjectId = currentChat?.projectId || '';
  const composerInWorkspace = composerProjectId === (appState?.activeProjectId || '');
  const sidebarProjectId = chatDraft ? composerProjectId : appState?.activeProjectId;
  const alternateDraftProject = chatDraft && !composerInWorkspace ? composerProjectId : null;
  const scopedDraftSettings = alternateDraftProject !== null && chatDraftSettings?.projectId === alternateDraftProject ? chatDraftSettings : null;
  useEffect(() => {
    setChatDraftSettings(null);
    if (alternateDraftProject === null) return undefined;
    let current = true;
    window.scodex.getChatScopeSettings(alternateDraftProject).then(state => {
      if (current) setChatDraftSettings({ ...state, projectId: alternateDraftProject });
    }).catch(error => { if (current) setChatDraftSettings({ projectId: alternateDraftProject, agentSettingsError: readableError(error) }); });
    return () => { current = false; };
  }, [alternateDraftProject, appState?.projects]);
  useEffect(() => {
    setSummaryPreviewChat('');
    setContextTarget(target => target?.variant === 'header' ? null : target);
  }, [currentChat?.id, activeView]);
  useEffect(() => setSelectionAction(null), [currentChat?.id, appState?.activeProjectId, activeView]);
  const screenshotDraft = useMemo(() => ({ chatId: currentChat?.id }),
    [currentChat?.id, composerProjectId, appState?.activeProjectId, workspaceRoot, activeView, browserOpen, preferences.contextAccess]);
  const [composerCapture, setComposerCapture] = useState(null);
  const [windowPicker, setWindowPicker] = useState(null);
  const [researchPicker, setResearchPicker] = useState(null);
  const [composerCommandRequest, setComposerCommandRequest] = useState(null);
  const executionPickerRef = useRef(null);
  const currentDraftKey = useRef(screenshotDraft);
  useLayoutEffect(() => {
    currentDraftKey.current = screenshotDraft;
    setComposerCapture(null);
    setWindowPicker(null);
    setResearchPicker(null);
    setComposerCommandRequest(null);
  }, [screenshotDraft]);
  const activeConversations = (library?.conversations || []).filter((chat) => !chat.archivedAt);
  const sidebarRecents = activeConversations.slice().sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const recentConversations = sidebarRecents.filter((chat) => !chat.projectId || chat.projectId === appState?.activeProjectId);
  const messages = currentChat?.messages || [];
  const queuedMessages = currentChat?.queuedMessages;
  const displayMessages = useMemo(() => conversationDisplayMessages(currentChat?.messages || [], queuedMessages), [currentChat?.messages, queuedMessages]);
  const transcriptGroups = useMemo(() => transcriptMessageGroups(displayMessages), [displayMessages]);
  const { index: latestUserIndex, editMessageId, retryMessageId, resumeMessageId } = turnActions(currentChat);
  const latestTurnNeedsFolder = needsFolderReattachment(messages[latestUserIndex], messages);
  const messageDays = useMemo(() => messageDayMarkers(displayMessages), [displayMessages]);
  const prompt = currentChat?.draft || '';
  const replyTarget = resolveReplyReference(messages, currentChat?.replyTo);
  const sendMode = currentChat?.mode || preferences.defaultMode;
  const modelSelection = currentChat?.modelSelection;
  const modelArchitecture = currentChat?.modelArchitecture || '';
  const { mode: modelMode, model: selectedModel, automatic: automaticModel } = resolveChatModel(appState, currentChat);
  const automaticFallbackMode = availableModelMode(appState, modelMode, true);
  const modelAlias = appState?.connection?.[modelMode === 'main' ? 'model' : modelMode + 'Model'] === selectedModel
    ? appState?.connection?.directory?.preferences[modelMode]?.alias : '';
  const editorModelRoute = useMemo(() => ({ mode: modelMode, model: selectedModel }), [appState?.connection, modelMode, selectedModel]);
  const selectedCapability = connectionCapability(appState?.connection, modelMode, selectedModel);
  const composerSettings = scopedDraftSettings?.agentSettings || agentSettings;
  const allowedEfforts = composerSettings.availableReasoningEfforts || DEFAULT_AGENT_SETTINGS.availableReasoningEfforts;
  const composerProtocol = appState?.connection?.[modeField(modelMode, 'apiProtocol')] || 'chat';
  const availableReasoningEfforts = ['', ...selectableEfforts(selectedCapability, allowedEfforts, composerProtocol)];
  const preferredEffort = currentChat?.reasoningEffort ?? composerSettings.defaultReasoningEffort;
  const reasoningEffort = availableReasoningEfforts.includes(preferredEffort) ? preferredEffort : '';
  const browserCapability = connectionCapability(appState?.connection);
  const browserEfforts = browserCapability.efforts.filter(effort => allowedEfforts.includes(effort));
  const composerMode = currentChat?.planMode ? 'plan' : 'answer';
  const composerPermissionPolicy = alternateDraftProject === null ? appState?.permissionPolicy || agentSettings : scopedDraftSettings?.permissionPolicy;
  const composerPermissionError = alternateDraftProject === null ? appState?.agentSettingsError
    : scopedDraftSettings?.agentSettingsError || (!composerPermissionPolicy ? '正在核对此聊天的执行权限，请稍候。' : '');
  const goalStartError = !canShareContext || composerPermissionPolicy?.sandboxMode === 'read-only'
    ? '持续目标需要任务执行权限。' : composerMode === 'plan' ? '请先退出计划模式。' : composerPermissionError;
  const planProposal = useMemo(() => findPlanProposal(currentChat?.messages), [currentChat?.messages]);
  const implementablePlanId = planProposal?.proposal.id;
  const selectChatExecution = (mode, model, effort = reasoningEffort, selection = 'manual', architecture = modelArchitecture, state = appState) => {
    if (!currentChat || storageBusyRef.current || currentChat.id !== activeComposerId()) return false;
    const error = modelModeError(state, mode);
    if (error || !connectionModels(state, mode).includes(model)) {
      showNotice(error || '所选模型已不在列表中，请重新选择。');
      return false;
    }
    const support = connectionCapability(state.connection, mode, model);
    const active = [...activeRequestsRef.current.values()].find(item => item.conversationId === currentChat.id);
    if (active) active.nextSelectionChanged = true;
    updateChat(chat => {
      const previous = resolveChatModel(appState, chat);
      return { modelMode: mode, model, modelSelection: selection, modelArchitecture: selection === 'manual' ? architecture : '',
        reasoningEffort: resolveRequestedEffort(effort, support),
        modelSelections: { ...chat.modelSelections, ...(previous.model ? { [previous.mode]: previous.model } : {}), [mode]: model } };
    }, currentChat.id);
    return true;
  };
  const switchCurrentExecutor = async () => {
    const active = activeRequestsRef.current.get(currentRequest?.requestId);
    if (!active || active.conversationId !== activeComposerId() || active.switchSubmitting || storageBusyRef.current) return;
    active.switchSubmitting = true;
    setLiveRequests([...activeRequestsRef.current.values()]);
    try {
      await window.scodex.switchExecutor({ requestId: active.requestId, conversationId: active.conversationId,
        modelMode, model: selectedModel, modelSelection: 'manual', modelArchitecture, reasoningEffort });
    } catch (failure) { showNotice(readableError(failure)); }
    finally { active.switchSubmitting = false; setLiveRequests([...activeRequestsRef.current.values()]); }
  };
  const updateChat = useCallback((update, id) => {
    if (storageBusyRef.current) return;
    const draft = chatDraftRef.current;
    if (draft && (!id || id === draft.id)) { setChatDraft({ ...draft, ...update(draft) }); return; }
    setLibrary((current) => current ? { ...current,
      conversations: current.conversations.map((chat) => chat.id === (id || current.activeId) ? { ...chat, ...update(chat), updatedAt: new Date().toISOString() } : chat),
    } : current);
  }, [setChatDraft, setLibrary]);
  const setMessages = useCallback((update, id) => updateChat((chat) => {
    const next = typeof update === 'function' ? update(chat.messages) : update;
    return { messages: next, title: chat.title === '新对话' ? firstMessageTitle(next) : chat.title };
  }, id), [updateChat]);
  const setPrompt = (value) => updateChat((chat) => {
    const draft = typeof value === 'function' ? value(chat.draft || '') : value;
    return { draft, draftOutputKind: draft.trim() ? chat.draftOutputKind : undefined };
  });
  const setSendMode = (value) => updateChat(() => ({ mode: value }));
  const [fileContext, setFileContext] = useState(null);
  const [folderAttachments, setFolderAttachments] = useState([]);
  const [imageAttachments, setImageAttachments] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const showContextUsage = preferences.showContextWindowUsage === true;
  const draftEstimate = useDraftContextEstimate(prompt, currentChat?.id, showContextUsage && activeView === 'assistant');
  const draftAttachmentCount = attachments.length + imageAttachments.length + Number(Boolean(fileContext))
    + folderAttachments.filter(item => item.chatId === currentChat?.id).length;
  const draftBudgetLabel = showContextUsage ? draftContextLabel(draftEstimate, draftAttachmentCount) : '';
  const draftBudgetId = useId();
  const draftHasVideo = videoFormat.hasVideoAttachments(attachments) || canShareContext
    && messages.some(item => item.role === 'user' && videoFormat.hasVideoAttachments(item.attachments));
  const [pendingAttachments, setPendingAttachments] = useState([]);
  const attachmentSequence = useRef(0);
  const attachmentSelectionOrders = useRef(new WeakMap());
  const attachFileContext = (value) => {
    attachmentSelectionOrders.current.set(value, attachmentSequence.current++);
    setFileContext(value);
  };
  const [loadingDraftKey, setLoadingDraftKey] = useState(null);
  const loadingDraftRef = useRef(null);
  const attachmentLoading = pendingAttachments.length > 0 || loadingDraftKey === screenshotDraft;
  const [fileDragActive, setFileDragActive] = useState(false);
  const attachmentGeneration = useRef(0);
  const attachmentReading = useRef(false);
  const attachmentJobs = useRef(new Map());
  const attachmentParseTail = useRef(Promise.resolve());
  const publishAttachmentJobs = () => {
    attachmentReading.current = attachmentJobs.current.size > 0;
    setPendingAttachments([...attachmentJobs.current.values()].map(({ id, name, kind, reading, order }) => ({ id, name, kind, reading, order })));
  };
  const removePendingAttachment = (id) => {
    const job = attachmentJobs.current.get(id);
    if (!job) return;
    attachmentJobs.current.delete(id);
    job.controller?.abort();
    job.file = null;
    job.resolve(false);
    publishAttachmentJobs();
  };
  const dragDepth = useRef(0);
  const composerInputRef = useRef(null);
  const attachmentInputRef = useRef(null);
  const messageTimelineRef = useRef(null);
  const messagePositions = useRef(new Map());
  const [searchMessage, setSearchMessage] = useState(null);
  useLayoutEffect(() => {
    if (!searchMessage || activeView !== 'assistant') return;
    if (searchMessage.chatId === currentChat?.id) messageTimelineRef.current?.locateMessage(searchMessage.messageId);
    setSearchMessage(null);
  }, [searchMessage, currentChat?.id, activeView]);
  const revealFollowUpRef = useRef(null);
  useLayoutEffect(() => {
    const target = revealFollowUpRef.current;
    if (!target) return;
    revealFollowUpRef.current = null;
    if (target.chatId === currentChat?.id) messageTimelineRef.current?.revealFollowUp(target.id);
  }, [currentChat, activeView]);
  const imageInputRef = useRef(null);
  const videoInputRef = useRef(null);
  const activeRequestsRef = useRef(new Map());
  const queueContinuationRef = useRef(new Set());
  const workflowBusyRef = useRef(false);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const goalActionsRef = useRef(new Set());
  const [goalEditRequest, setGoalEditRequest] = useState(null);
  const onGoalEditOpened = useCallback(request => {
    setGoalEditRequest(current => current === request ? null : current);
  }, []);
  useLayoutEffect(() => setGoalEditRequest(null), [screenshotDraft]);
  const [liveRequests, setLiveRequests] = useState([]);
  const currentRequest = liveRequests.find((request) => request.conversationId === currentChat?.id);
  const currentGoalRequest = liveRequests.find((request) => request.conversationId === currentChat?.id && request.goalExecution);
  const sending = Boolean(currentRequest);
  const activeRequestId = currentRequest?.requestId;
  const anySending = liveRequests.length > 0;
  const finishRequest = useCallback((requestId) => {
    const request = activeRequestsRef.current.get(requestId);
    if (!request) return;
    activeRequestsRef.current.delete(requestId);
    setLiveRequests([...activeRequestsRef.current.values()]);
    if (chatDraftRef.current || libraryRef.current?.activeId !== request.conversationId) updateChat(() => ({ unreadResult: true }), request.conversationId);
  }, [updateChat]);
  const updateGoalRunForRequest = useCallback((request, status, patch = {}) => {
    const runId = request?.goalExecution?.runId;
    if (!runId) return;
    const now = Date.now();
    updateChat(chat => chat.goalRun?.runId === runId
      ? { goalRun: transitionGoalRun(chat.goalRun, status, now, patch) }
      : {}, request.conversationId);
  }, [updateChat]);
  useEffect(() => {
    if (!currentGoalRequest || currentGoalRequest.paused || currentChat?.goalRun?.status !== 'running') return undefined;
    const timer = window.setInterval(() => updateGoalRunForRequest(currentGoalRequest, 'running'), 5000);
    return () => window.clearInterval(timer);
  }, [currentGoalRequest?.requestId, currentGoalRequest?.paused, currentChat?.goalRun?.status, updateGoalRunForRequest]);
  const restoreQueuedRequest = useCallback((request) => {
    const queueItem = request?.queueItem;
    if (!queueItem || request.queueItemRestored) return;
    request.queueItemRestored = true;
    updateChat((chat) => ({
      queuedMessages: chat.queuedMessages?.some((item) => item.id === queueItem.id)
        ? chat.queuedMessages
        : [queueItem, ...(chat.queuedMessages || [])],
      queuePaused: true,
    }), request.conversationId);
  }, [updateChat]);
  const settleRequestSteering = useCallback((request, type) => {
    request.steeringTerminal = type;
    const followUps = [...request.steeringItems.values()].filter(entry => entry.ready && !entry.withdrawing && (!entry.dispatching || entry.deferred));
    updateChat(chat => settleSteeringChat(chat, request.requestId, followUps.map(entry => entry.item),
      type === 'complete' && !followUps.some(entry => entry.deferred)), request.conversationId);
  }, [updateChat]);
  const updateVisualizationState = useCallback((conversationId, messageId, visualizationId, widgetState) => setMessages((items) => items.map((item) => item.id === messageId ? {
    ...item,
    operations: item.operations?.map((operation) => operation.visualization?.id === visualizationId
      ? { ...operation, visualization: { ...operation.visualization, widgetState } } : operation),
  } : item), conversationId), [setMessages]);
  const [copiedId, setCopiedId] = useState('');

  const composerBuffersRef = useRef(new Map());
  const folderFollowUps = useRef(new Map());
  const composerSnapshotRef = useRef(null);
  // Capture each composer before switching and restore it before the next paint.
  useLayoutEffect(() => {
    const scope = composerProjectId + '\0' + preferences.contextAccess;
    const id = currentChat?.id || '';
    const previous = composerSnapshotRef.current;
    if (!previous || previous.scope !== scope || previous.id !== id) {
      if (previous && previous.contextAccess !== preferences.contextAccess) {
        composerBuffersRef.current.clear();
        folderFollowUps.current.clear();
      }
      if (previous) composerBuffersRef.current.set(previous.scope + '\0' + previous.id, previous.value);
      const saved = composerBuffersRef.current.get(scope + '\0' + id);
      const value = {
        imageAttachments: canShareContext ? saved?.imageAttachments || [] : [],
        attachments: canShareContext ? saved?.attachments || [] : [],
        fileContext: canShareContext ? saved?.fileContext || null : null,
        folderAttachments: canShareContext ? saved?.folderAttachments || [] : [],
        activeSkill: canShareContext && canUseSkill(preferences, saved?.activeSkill) ? saved.activeSkill : null,
      };
      composerSnapshotRef.current = { id, scope, contextAccess: preferences.contextAccess, value };
      setImageAttachments(value.imageAttachments); setAttachments(value.attachments);
      setFileContext(value.fileContext); setFolderAttachments(value.folderAttachments); setActiveSkill(value.activeSkill);
      attachmentGeneration.current++;
      if (attachmentJobs.current.size) {
        for (const job of attachmentJobs.current.values()) {
          job.controller?.abort();
          job.file = null;
          job.resolve(false);
        }
        attachmentJobs.current.clear();
        publishAttachmentJobs();
      }
      setFileDragActive(false); dragDepth.current = 0;
    } else {
      previous.value = { imageAttachments, attachments, fileContext, folderAttachments, activeSkill };
    }
    const bufferedDraftIds = new Set([...workspaceDraftsRef.current.values()].map(draft => draft.id));
    for (const chatId of folderFollowUps.current.keys()) {
      if (chatId !== chatDraft?.id && !bufferedDraftIds.has(chatId)
        && !library?.conversations.some(chat => chat.id === chatId && !chat.archivedAt)) folderFollowUps.current.delete(chatId);
    }
    for (const key of composerBuffersRef.current.keys()) {
      const chatId = key.slice(key.lastIndexOf('\0') + 1);
      if (chatId !== chatDraft?.id && !bufferedDraftIds.has(chatId)
        && !library?.conversations.some((chat) => chat.id === chatId)) composerBuffersRef.current.delete(key);
    }
  });

  useEffect(() => {
    const reset = () => { dragDepth.current = 0; setFileDragActive(false); };
    window.addEventListener('dragend', reset);
    window.addEventListener('drop', reset);
    window.addEventListener('blur', reset);
    return () => { window.removeEventListener('dragend', reset); window.removeEventListener('drop', reset); window.removeEventListener('blur', reset); };
  }, []);

  const [currentDirectory, setCurrentDirectory] = useState('');
  const [fileEntries, setFileEntries] = useState([]);
  const [codeDocument, setCodeDocument] = useState(null);
  const codeDocumentRef = useRef(null), codeHistory = useRef(new Map()), codeLoad = useRef(0), codeSaving = useRef(false), codeEditorRef = useRef(null);
  const [savingCode, setSavingCode] = useState(false);
  const activeFile = codeDocument?.path || null, editorValue = codeDocument?.value || '';
  const fileDirty = Boolean(codeDocument && codeDocument.value !== codeDocument.saved);
  const updateCodeDocument = (next) => { codeDocumentRef.current = next; setCodeDocument(next); };
  const onCodeEdit = (id, state, changed) => {
    const doc = codeDocumentRef.current;
    if (doc?.id !== id) return;
    doc.editor.state = state;
    if (changed) updateCodeDocument({ ...doc, value: editorText(state) });
  };
  const [loadingDirectory, setLoadingDirectory] = useState(false);

  const canvasRef = useRef(null);
  const imageSourceRef = useRef(null);
  const [imagePath, setImagePath] = useState('');
  const [imageDimensions, setImageDimensions] = useState({ width: 0, height: 0 });
  const [imageRotation, setImageRotation] = useState(0);
  const [imageBrightness, setImageBrightness] = useState(100);
  const [imageCaption, setImageCaption] = useState('');
  const [imageRevision, setImageRevision] = useState(0);
  const [imageModified, setImageModified] = useState(false);
  const imageLoadTokenRef = useRef(0);
  const imageLoaderRef = useRef(null);
  const imageDirty = imageModified || imageRotation % 4 !== 0 || imageBrightness !== 100 || Boolean(imageCaption);
  const imageStamp = [imagePath, imageRevision, imageRotation, imageBrightness, imageCaption, imageModified].join('\0');
  const [cropValue, setCropValue] = useState({ x: 0, y: 0, width: 0, height: 0 });

  const workbookRef = useRef(null);
  const tableLoaderRef = useRef(null);
  const tableLoadTokenRef = useRef(0);
  const tableHashRef = useRef(null);
  const tableSavingRef = useRef(false);
  const [tableSaving, setTableSaving] = useState(false);
  const [tablePath, setTablePath] = useState('');
  const [tableSummary, setTableSummary] = useState(null);
  const tableSummaryTrigger = useRef(null);
  const [tableKind, setTableKind] = useState('xlsx');
  const [tableSheets, setTableSheets] = useState([]);
  const [activeSheetIndex, setActiveSheetIndex] = useState(0);
  const [tableSearch, setTableSearch] = useState('');
  const [skillSearch, setSkillSearch] = useState('');
  const [tableDirty, setTableDirty] = useState(false);
  const editorSnapshotRef = useRef(null);
  editorSnapshotRef.current = { activeFile, editorValue, fileDirty, currentDirectory, tablePath, tableDirty, tableSheets, imagePath, imageDirty, imageStamp };
  const closeSnapshotRef = useRef(null);
  closeSnapshotRef.current = { unsavedFiles: fileDirty || tableDirty || imageDirty };

  useEffect(() => window.scodex.onPrepareClose(final => {
    Promise.resolve(storageOperationRef.current).catch(() => {}).then(() => {
      return window.scodex.completeClose({ final, unsavedFiles: closeSnapshotRef.current.unsavedFiles,
        library: historySnapshot() });
    }).catch(() => {});
  }), [historySnapshot]);

  const showNotice = useCallback((value) => {
    const raw = String(value || '').trim();
    if (!raw) return;
    const failed = /失败|已拒绝|无法|不允许|不可用|超出|未完成|未能|失效|错误|不存在/u.test(raw) || !/\p{Script=Han}/u.test(raw);
    const success = !failed && /^(?:已完成|已保存|已添加|已复制|已登记|已启用|已停用|已取消|已使用)/u.test(raw);
    const hasTechnicalError = failed && (!/\p{Script=Han}/u.test(raw) || /\b(?:Error|ENOENT|EPERM|EACCES|ETIMEDOUT|TypeError)\b|[A-Za-z]:\\|https?:\/\//u.test(raw));
    const next = { tone: failed ? 'error' : success ? 'success' : 'info',
      text: hasTechnicalError ? '操作未完成，请检查设置、权限或所选文件。' : raw, detail: hasTechnicalError ? raw : '' };
    setNotice(next);
    window.setTimeout(() => setNotice(current => current === next ? null : current), failed ? 9000 : 3400);
  }, []);

  const draftOptimization = useDraftOptimization({
    scope: JSON.stringify([activeView, currentChat?.id, composerProjectId, workspaceRoot]),
    draft: prompt, mode: modelMode, model: selectedModel, inputRef: composerInputRef,
    // This operates only on the unsent draft, not on the active turn or its steering queue.
    blocked: !currentChat || storageBusy || workflowBusy || attachmentLoading || draftSubmitting,
    apply: (before, after) => {
      if (prompt !== before || !currentChat?.id) return false;
      updateChat(chat => (chat.draft || '') === before ? { draft: after } : {}, currentChat.id);
      return true;
    },
    notify: value => showNotice(typeof value === 'string' ? value : readableError(value)),
  });

  useEffect(() => {
    window.scodex.updateDirtyPaths([...(fileDirty && activeFile ? [activeFile] : []), ...(tableDirty && tablePath ? [tablePath] : []), ...(imageDirty && imagePath ? [imagePath] : [])]).catch((error) => showNotice(readableError(error)));
  }, [activeFile, fileDirty, tablePath, tableDirty, imagePath, imageDirty, workspaceRoot, showNotice]);


  useEffect(() => {
    let mounted = true;
    window.scodex.getAppState().then((state) => {
      if (!mounted) return;
      setAppState(state);
      setWorkspaceRoot(state.workspaceRoot);
      setScheduledState(state.scheduledTasks || { version: 1, tasks: [], runs: [] });
      setCapabilityContract(state.capabilityContract || null);
      setLibrary(state.library);
      setBackupArchive(state.archiveEntries || []);
      const unsent = state.library?.composerDraft;
      if (unsent?.text || unsent?.goal) {
        const projectId = state.projects?.some(project => project.id === unsent.projectId && !project.archivedAt) ? unsent.projectId : '';
        const { text, mode, projectId: _savedProject, ...selection } = unsent;
        setChatDraft({ ...newChatRecord(projectId, mode), ...selection, draft: text });
      }
      setPreferences(state.preferences);
      setAgentSettings(state.agentSettings || DEFAULT_AGENT_SETTINGS);
      if (state.historyError) { setHistoryStatus('error'); showNotice(state.historyError); }
      else if (state.startupMoveRecovery?.blocked) {
        showNotice('有 ' + state.startupMoveRecovery.blocked + ' 批中断的文件移动待核对。请检查原任务与项目权限后重开。');
      } else if (state.startupMoveRecovery?.restored) {
        showNotice('已恢复 ' + state.startupMoveRecovery.restored + ' 批中断的文件移动。');
      }
      setApiState(state.hasCredential ? 'configured' : 'missing');
    }).catch((error) => showNotice(readableError(error)));
    Promise.all([window.scodex.listSkills(), window.scodex.listPlugins(), window.scodex.getLocalCapabilities()]).then(([items, pluginItems, capabilityItems]) => {
      if (mounted) { setSkills(items); setPlugins(pluginItems); setInventory(capabilityItems); }
    }).catch((error) => { if (mounted) showNotice(readableError(error)); });
    return () => { mounted = false; };
  }, [showNotice, setChatDraft]);

  useEffect(() => window.scodex.onSkillsChanged(event => {
    if (event?.projectId && event.projectId !== appState?.activeProjectId) return;
    window.scodex.listSkills().then(items => {
      setSkills(items);
      setActiveSkill(current => current ? items.find(item => item.id === current.id) || null : null);
    }).catch(error => showNotice(readableError(error)));
  }), [appState?.activeProjectId, showNotice]);

  useEffect(() => {
    if (!appState || !library) return;
    const frame = requestAnimationFrame(() => {
      const input = composerInputRef.current;
      if (input?.getClientRects().length && !input.disabled) {
        window.scodex.reportWorkbenchReady().then(ready => {
          if (ready) document.documentElement.dataset.workbenchReady = 'true';
        }).catch(() => {});
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [Boolean(appState), Boolean(library), currentChat?.id]);

  useEffect(() => {
    if (!library || !appState || library.activeId || chatDraftRef.current) return;
    setChatDraft({ ...newChatRecord(appState.activeProjectId || '', preferences.defaultMode), reasoningEffort: agentSettings.defaultReasoningEffort });
  }, [library?.activeId, appState?.activeProjectId, Boolean(library), chatDraft?.id, preferences.defaultMode, agentSettings.defaultReasoningEffort, setChatDraft]);

  useEffect(() => {
    if (!projectMenuOpen) return undefined;
    const dismiss = (event) => {
      if (event.key === 'Escape' || (event.type === 'pointerdown' && !projectMenuRef.current?.contains(event.target))) setProjectMenuOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', dismiss); };
  }, [projectMenuOpen]);

  useEffect(() => {
    if (!['tasks', 'desktop'].includes(activeView)) return undefined;
    const refresh = () => window.scodex.listScheduledTasks().then(setScheduledState).catch(() => {});
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [activeView]);

  useEffect(() => {
    if (activeView !== 'desktop') return undefined;
    let active = true;
    const refresh = () => window.scodex.getCapabilityContract().then(value => { if (active) setCapabilityContract(value); }).catch(() => {});
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [activeView]);

  useEffect(() => window.scodex.onChatItemEvent((event) => {
    if (event.auxiliaryUpdate && event.type === 'turn-execution') {
      setMessages(items => items.map(item => item.id === event.requestId && item.turnExecutionRunId === event.runId
        ? { ...item, turnExecution: event.execution } : item), event.threadId);
      return;
    }
    const request = activeRequestsRef.current.get(event.requestId);
    if (!request) return;
    if (event.runId && (event.runId === request.priorStreamRunId || request.streamRunId && event.runId !== request.streamRunId)) return;
    if (event.type === 'turn/started') {
      request.streamRunId = event.runId;
      request.resuming = event.resuming === true;
      if (event.resuming) showNotice('已启动续接，正在准备原任务断点');
    }
    if (event.type === 'turn/started' && request.goalExecution) request.goalTurnStarted = true;
    if (recordRunEvent(request, event)) setLiveRequests([...activeRequestsRef.current.values()]);
    const updateRequestMessages = (update) => setMessages(update, request.conversationId);
    const terminal = event.type === 'turn/completed';
    if (terminal) settleRequestSteering(request, event.outcome);
    if (isChatItemEvent(event)) {
      updateRequestMessages(items => {
        const next = items.map(item => applyChatItemEvent(item, event));
        if (event.type === 'turn/textRevised' || terminal) return rebaseTranscriptAnchors(items, next, event.requestId);
        if (event.type === 'item/completed' && event.item.operation?.steeringPlanReceipts?.length
          && next.some((item, index) => item.id === event.requestId && item !== items[index])) {
          return applySteeringPlanOperation(next, event.requestId, event.item.operation, {
            resumed: request.resuming && Boolean(request.streamRunId) && event.runId === request.streamRunId,
          });
        }
        return next;
      });
      if (event.type === 'item/agentMessage/delta') setApiState('connected');
      if (!terminal) return;
    }
    if (event.type === 'turn-execution') {
      updateRequestMessages(items => items.map(item => item.id === event.requestId
        ? { ...item, turnExecution: event.execution, turnExecutionRunId: event.runId } : item));
    } else if (['context-compacting', 'context-compacted', 'context-compaction-failed', 'context-compaction-deferred'].includes(event.type)) {
      updateRequestMessages(items => items.map(item => item.id === event.requestId ? applyCompactionEvent(item, event) : item));
    } else if (event.type === 'memory-references') {
      updateRequestMessages(items => items.map(item => item.id === event.requestId ? { ...item, memoryReferenceIds: event.ids } : item));
    } else if (event.type === 'context-cycle-state') {
      updateRequestMessages(items => items.map(item => item.id === event.requestId ? { ...item, contextCycle: event.state } : item));
    } else if (['context-budget', 'request-metrics'].includes(event.type) && event.requestKind !== 'compact' && event.contextCompression) {
      updateRequestMessages(items => items.map(item => item.id === event.requestId ? { ...item, ...(event.serviceId && { modelServiceId: event.serviceId }), contextUsage: {
        ...contextBudget.inputBudget(event.contextCompression.sentTokens, event.contextCompression.capacityTokens),
        ...(event.callId && { callId: event.callId }),
        messageTokens: Number.isFinite(event.contextCompression.messageTokens) ? event.contextCompression.messageTokens : null,
        toolTokens: Number.isFinite(event.contextCompression.toolTokens) ? event.contextCompression.toolTokens : null,
        toolTokensIncludedInMessages: event.contextCompression.toolTokensIncludedInMessages === true,
        breakdown: event.contextCompression.breakdown || null,
        observedAt: event.contextCompression.observedAt || null,
        serviceId: event.serviceId || event.contextCompression.serviceId || null,
        reservedOutputTokens: Number.isFinite(event.contextCompression.reservedOutputTokens)
          ? event.contextCompression.reservedOutputTokens : Number.isFinite(event.contextCompression.reserveOutputTokens) ? event.contextCompression.reserveOutputTokens : null,
        compressedUnits: Number.isFinite(event.contextCompression.compressedUnits) ? event.contextCompression.compressedUnits : 0,
        ...(event.contextCompression.overBudget && { overBudget: true }),
        windowTokens: Number.isFinite(event.contextCompression.windowTokens) ? event.contextCompression.windowTokens : null,
        ...(Number.isSafeInteger(event.contextCompression.autoCompactTokens) && { autoCompactTokens: event.contextCompression.autoCompactTokens,
          autoCompactScope: event.contextCompression.autoCompactScope }),
        ...(event.type === 'request-metrics' && event.status === 'succeeded' && Number.isSafeInteger(event.usage?.inputTokens)
          && event.usage.inputTokens >= 0 && { reportedInputTokens: event.usage.inputTokens }),
        model: event.model || '', configuredRoute: event.configuredRoute || '', executionRoute: event.executionRoute || '', architecture: event.architecture || '',
        enabledToolGroups: Array.isArray(event.enabledToolGroups) ? event.enabledToolGroups : [], toolCount: Number.isFinite(event.toolCount) ? event.toolCount : null,
      } } : item));
    } else if (event.type === 'goal-state') {
      updateGoalRunForRequest(request, event.status, { rounds: event.rounds });
    } else if (event.type === 'paused' || event.type === 'resumed') {
      const active = activeRequestsRef.current.get(event.requestId);
      if (active) {
        if (event.type === 'paused') active.pausedPhase = active.phase || 'model';
        active.paused = event.type === 'paused';
        setLiveRequests([...activeRequestsRef.current.values()]);
        if (active.goalExecution) updateGoalRunForRequest(active, event.type === 'paused' ? 'paused' : 'running');
      }
      updateRequestMessages(items => items.map((item) => item.id === event.requestId ? { ...item, phase: event.type === 'paused' ? 'paused' : activeRequestsRef.current.get(event.requestId)?.pausedPhase || item.phase } : item));
    } else if (event.type === 'auto-handoff-state') {
      request.handoffState = event.phase;
      request.handoffDetail = event.detail;
      setLiveRequests([...activeRequestsRef.current.values()]);
      if (!request.nextSelectionChanged && event.restoreMode && event.restoreModel) updateChat(chat => ({ modelMode: event.restoreMode, model: event.restoreModel,
        modelSelections: { ...chat.modelSelections, [event.restoreMode]: event.restoreModel } }), request.conversationId);
    } else if (event.type === 'executor-switch-queued') {
      request.pendingModelMode = event.modelMode;
      request.pendingModel = event.model;
      request.pendingArchitecture = event.architecture;
      request.pendingTask = architectureRouting.TASK_NAMES[event.task || event.routingTask] || '';
      request.pendingCandidateLevel = event.candidateLevel || '';
      request.pendingReason = event.reason || '';
      request.pendingComparisonStatus = event.comparisonStatus || '';
      request.pendingAutomatic = event.automatic === true;
      request.pendingSwitchSerial = event.serial;
      setLiveRequests([...activeRequestsRef.current.values()]);
      showNotice(request.paused ? `${event.model} 已排队，恢复任务后接续` : `${event.model} 已排队，当前操作收尾后接续`);
    } else if (event.type === 'executor-changed') {
      if (event.serial >= (request.pendingSwitchSerial || 0)) {
        request.pendingModelMode = '';
        request.pendingModel = '';
        request.pendingArchitecture = '';
        request.pendingTask = '';
        request.pendingCandidateLevel = '';
        request.pendingReason = '';
        request.pendingComparisonStatus = '';
        request.pendingAutomatic = false;
      }
      request.executingModel = event.model;
      request.executingArchitecture = event.architecture;
      request.routingTask = architectureRouting.TASK_NAMES[event.task || event.routingTask] || '';
      request.executingCandidateLevel = event.candidateLevel || '';
      request.executingReason = event.reason || '';
      request.executingComparisonStatus = event.comparisonStatus || '';
      request.executingAutomatic = event.automatic === true;
      setLiveRequests([...activeRequestsRef.current.values()]);
      updateRequestMessages(items => items.map(item => item.id === event.requestId
        ? { ...item, modelMode: event.modelMode, model: event.model, modelServiceId: event.serviceId, modelArchitecture: event.architecture } : item));
      if (event.serial > 0) showNotice(`${event.model} 已接续执行`);
    } else if (event.type === 'executor-switch-expired') {
      request.pendingModelMode = '';
      request.pendingModel = '';
      request.pendingArchitecture = '';
      request.pendingTask = '';
      request.pendingCandidateLevel = '';
      request.pendingReason = '';
      request.pendingComparisonStatus = '';
      request.pendingAutomatic = false;
      setLiveRequests([...activeRequestsRef.current.values()]);
      showNotice(event.message);
    } else if (event.type === 'steering-queued') {
      const entry = request.steeringItems.get(event.steeringId);
      if (entry) entry.ready = true;
      updateRequestMessages(items => updateSteeringStatus(items, event.requestId, event.steeringId, 'queued'));
      showNotice('补充需求已保存，等待提交给当前任务');
    } else if (event.type === 'steering-dispatching') {
      const entry = request.steeringItems.get(event.steeringId);
      if (entry) entry.dispatching = true;
      updateRequestMessages(items => updateSteeringStatus(items, event.requestId, event.steeringId, 'dispatching'));
      setLiveRequests([...activeRequestsRef.current.values()]);
    } else if (event.type === 'steering-accepted') {
      request.steeringItems.delete(event.steeringId);
      updateRequestMessages(items => updateSteeringStatus(items, event.requestId, event.steeringId, 'accepted', event.plan));
    } else if (event.type === 'steering-unknown' || event.type === 'steering-rejected') {
      request.steeringItems.delete(event.steeringId);
      updateRequestMessages(items => updateSteeringStatus(items, event.requestId, event.steeringId,
        event.type === 'steering-unknown' ? 'unknown' : 'rejected'));
    } else if (event.type === 'steering-deferred') {
      const entry = request.steeringItems.get(event.steeringId);
      if (entry) {
        entry.deferred = true;
        entry.dispatching = false;
        setLiveRequests([...activeRequestsRef.current.values()]);
      }
      updateRequestMessages(items => updateSteeringStatus(items, event.requestId, event.steeringId, 'deferred'));
      showNotice(event.budget?.overBudget ? '补充需求仍超出输入预算，已保存为待发送消息' : '补充本轮未发送，已保留');
    } else if (event.type === 'phase') {
      const active = activeRequestsRef.current.get(event.requestId);
      if (active) {
        active.phase = event.phase;
        setLiveRequests([...activeRequestsRef.current.values()]);
      }
      updateRequestMessages((items) => items.map((item) => item.id === event.requestId && item.pending ? applyTranscriptPhase(item, event) : item));
    } else if (event.type === 'approval') {
      updateRequestMessages((items) => items.map((item) => item.id === event.requestId ? { ...item, approval: event.approval } : item));
    } else if (event.type === 'input-question') {
      updateRequestMessages(items => items.map(item => item.id === event.requestId && item.pending ? { ...item, inputQuestion: event.question } : item));
    } else if (event.type === 'file-changed') {
      const snapshot = editorSnapshotRef.current;
      if (snapshot.currentDirectory) window.scodex.listDirectory(snapshot.currentDirectory).then((result) => { if (editorSnapshotRef.current.currentDirectory === result.directory) setFileEntries(result.items); }).catch(() => {});
      const fileKey = codePathKey(event.path), openDoc = codeDocumentRef.current;
      codeHistory.current.delete(fileKey);
      if (openDoc && codePathKey(openDoc.path) === fileKey && openDoc.value === openDoc.saved && !codeSaving.current) {
        const token = ++codeLoad.current;
        window.scodex.readTextFile(event.path).then(file => {
          if (codeLoad.current === token && !codeSaving.current && codeDocumentRef.current === openDoc && file.hash !== openDoc.hash) updateCodeDocument(newCodeDocument(file));
        }).catch(error => showNotice(readableError(error)));
      }
      if (snapshot.tablePath?.toLowerCase() === event.path.toLowerCase() && !snapshot.tableDirty) tableLoaderRef.current?.(event.path, { background: true });
      if (snapshot.imagePath?.toLowerCase() === event.path.toLowerCase() && !snapshot.imageDirty) imageLoaderRef.current?.(event.path, { background: true });
    } else if (terminal && event.outcome === 'complete') {
      queueContinuationRef.current.add(request.conversationId);
      if (request.goalExecution) updateGoalRunForRequest(request, event.goalStatus || 'paused', { summary: event.goalSummary || '' });
      finishRequest(event.requestId);
      if (!request.clarification) setApiState('connected');
      window.scodex.notify('complete').catch(() => {});
    } else if (terminal && event.outcome === 'cancelled') {
      queueContinuationRef.current.delete(request.conversationId);
      restoreQueuedRequest(request);
      updateChat(() => ({ queuePaused: true }), request.conversationId);
      if (request.goalExecution) updateGoalRunForRequest(request, 'paused', { summary: '已停止；已执行结果保留。' });
      finishRequest(event.requestId);
    } else if (terminal && event.outcome === 'error') {
      queueContinuationRef.current.delete(request.conversationId);
      restoreQueuedRequest(request);
      updateChat(() => ({ queuePaused: true }), request.conversationId);
      if (request.goalExecution) updateGoalRunForRequest(request, 'blocked', { summary: event.message });
      finishRequest(event.requestId);
      if (/HTTP 401|HTTP 403/.test(event.message)) setApiState('invalid');
      else if (/HTTP 503/.test(event.message)) setApiState('unavailable');
      else setApiState('error');
      window.scodex.notify('issue').catch(() => {});
    }
  }), [setMessages, finishRequest, restoreQueuedRequest, settleRequestSteering, updateChat, updateGoalRunForRequest, showNotice]);

  useEffect(() => {
    if (!library || !appState || appState.historyError || storageBusy) return;
    let current = true;
    setHistoryStatus('saving');
    const timer = window.setTimeout(() => {
      if (storageBusyRef.current) return;
      window.scodex.saveHistory(historySnapshot())
        .then(() => { if (current) setHistoryStatus('saved'); })
        .catch((error) => { if (current) { setHistoryStatus('error'); showNotice(readableError(error)); } });
    }, anySending ? 450 : 100);
    return () => { current = false; window.clearTimeout(timer); };
  }, [library, chatDraft, appState, anySending, storageBusy, showNotice, historySnapshot]);

  const loadDirectory = useCallback(async (directory = workspaceRoot) => {
    if (!directory) return;
    setLoadingDirectory(true);
    try {
      const result = await window.scodex.listDirectory(directory);
      setCurrentDirectory(result.directory);
      setFileEntries(result.items);
      setWorkspaceRoot(result.root);
    } catch (error) {
      showNotice(readableError(error));
    } finally {
      setLoadingDirectory(false);
    }
  }, [workspaceRoot, showNotice]);

  useEffect(() => {
    if (workspaceRoot) loadDirectory(workspaceRoot);
  }, [workspaceRoot, loadDirectory]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const source = imageSourceRef.current;
    if (!canvas || !source) return;
    const turns = ((imageRotation % 4) + 4) % 4;
    const swapsDimensions = turns % 2 === 1;
    canvas.width = swapsDimensions ? source.naturalHeight : source.naturalWidth;
    canvas.height = swapsDimensions ? source.naturalWidth : source.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.save();
    context.filter = `brightness(${imageBrightness}%)`;
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(turns * Math.PI / 2);
    context.drawImage(source, -source.naturalWidth / 2, -source.naturalHeight / 2);
    context.restore();
    if (imageCaption.trim()) {
      const fontSize = Math.max(18, Math.round(canvas.width / 34));
      context.font = `600 ${fontSize}px "Microsoft YaHei", sans-serif`;
      context.textBaseline = 'bottom';
      context.lineWidth = Math.max(2, fontSize / 9);
      context.strokeStyle = 'rgba(0, 0, 0, 0.7)';
      context.fillStyle = '#ffffff';
      const x = Math.round(canvas.width * 0.04);
      const y = Math.round(canvas.height * 0.94);
      context.strokeText(imageCaption, x, y, canvas.width * 0.92);
      context.fillText(imageCaption, x, y, canvas.width * 0.92);
    }
    setImageDimensions({ width: canvas.width, height: canvas.height });
  }, [imageRotation, imageBrightness, imageCaption, imagePath, imageRevision, activeView]);

  const currentSheet = tableSheets[activeSheetIndex];
  useEffect(() => {
    if (!imagePath || !imageSourceRef.current) return;
    const turns = ((imageRotation % 4) + 4) % 4;
    const width = turns % 2 ? imageSourceRef.current.naturalHeight : imageSourceRef.current.naturalWidth;
    const height = turns % 2 ? imageSourceRef.current.naturalWidth : imageSourceRef.current.naturalHeight;
    setCropValue({ x: 0, y: 0, width, height });
  }, [imagePath, imageRotation, imageRevision]);

  const enabledSkills = useMemo(() => skills.filter((skill) => canUseSkill(preferences, skill)), [skills, preferences]);
  const filteredSkills = useMemo(() => enabledSkills.filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(skillSearch.toLowerCase())), [enabledSkills, skillSearch]);

  const savePreferences = useCallback((update) => {
    const operation = preferenceSaveQueue.current.then(async () => {
      try {
        const { preferences: saved, warning } = await window.scodex.savePreferencesWithStatus(update);
        setPreferences(saved);
        setAppState(current => current ? { ...current, preferences: saved, settingsIssue: '' } : current);
        setActiveSkill((current) => saved.contextAccess !== 'chat-only' && canUseSkill(saved, current) ? current : null);
        if (update.contextAccess === 'chat-only') setFileContext(null);
        let modelWarning = '';
        if (Object.hasOwn(update, 'preferLocalModel')) {
          try {
            const state = await window.scodex.getAppState();
            setAppState(current => ({ ...current, connection: state.connection, cloudConnection: state.cloudConnection,
              localModelActive: state.localModelActive, localModelAvailable: state.localModelAvailable, model: state.model,
              endpoint: state.connection.baseUrl, profile: state.connection.name, hasCredential: state.hasCredential }));
            setApiState(state.hasCredential ? 'configured' : 'missing');
          } catch { modelWarning = '设置已保存，模型状态尚未刷新。请重新打开工作台确认。'; }
        }
        if (warning || modelWarning) showNotice([warning, modelWarning].filter(Boolean).join(' '));
        return saved;
      } catch (error) { showNotice(readableError(error)); return null; }
    });
    preferenceSaveQueue.current = operation.then(() => {});
    return operation;
  }, [showNotice]);

  useEffect(() => {
    const viewport = window.matchMedia('(max-width: 850px)');
    const onChange = () => {
      setNarrowWorkbench(viewport.matches);
      if (viewport.matches && activeView === 'recent' && browserOpen) {
        savePreferences({ browserPanelOpen: false, browserPanelExpanded: false });
      }
    };
    viewport.addEventListener('change', onChange);
    setNarrowWorkbench(viewport.matches);
    return () => viewport.removeEventListener('change', onChange);
  }, [activeView, browserOpen, savePreferences]);

  const saveIntegrationConfig = (update, { referenceRoot, withStatus = false } = {}) => {
    const operation = preferenceSaveQueue.current.then(async () => {
      try {
        const saved = await window.scodex.saveIntegrationConfig(update, referenceRoot);
        setPreferences(saved.preferences);
        setAppState(current => current ? { ...current, integrationConfig: saved.integrationConfig, preferences: saved.preferences, settingsIssue: saved.settingsIssue } : current);
        if (saved.warning && !withStatus) showNotice(saved.warning);
        return withStatus ? saved : saved.integrationConfig;
      } catch (error) {
        if (withStatus) throw error;
        showNotice(readableError(error));
        return null;
      }
    });
    preferenceSaveQueue.current = operation.catch(() => {});
    return operation;
  };

  const setCodexPluginEnabled = async (id, enabled) => {
    try {
      const updatedPlugins = await window.scodex.setCodexPluginEnabled(id, enabled);
      setInventory((current) => current ? { ...current, plugins: updatedPlugins } : current);
      setPlugins(updatedPlugins);
      return true;
    } catch (error) { showNotice(readableError(error)); return false; }
  };

  useEffect(() => window.scodex.onModelCapabilities(records => setAppState(current => current ? { ...current, connection: { ...current.connection, reasoningCapabilities: records } } : current)), []);

  const modelConnectionSaved = (connection) => {
    if (!appState?.localModelActive) {
      const unsent = chatDraftRef.current;
      const buffer = composerSnapshotRef.current?.value;
      const started = unsent?.draft?.trim() || buffer?.attachments?.length || buffer?.imageAttachments?.length
        || buffer?.folderAttachments?.length || buffer?.fileContext;
      if (unsent && started && !unsent.model && connection.directory?.defaultMode !== appState?.connection?.directory?.defaultMode) {
        const prior = resolveChatModel(appState, unsent);
        if (!prior.error) updateChat(() => ({ modelMode: prior.mode, model: prior.model }), unsent.id);
      }
      setAppState(current => ({ ...current, connection, cloudConnection: connection, model: connection.model,
        endpoint: connection.baseUrl, profile: connection.name, hasCredential: connection.hasCredential }));
      setApiState(connection.hasCredential ? 'configured' : 'missing');
      return;
    }
    window.scodex.getAppState().then(state => {
      setAppState(current => ({ ...current, connection: state.connection, cloudConnection: state.cloudConnection,
        localModelActive: state.localModelActive, localModelAvailable: state.localModelAvailable, model: state.model,
        endpoint: state.connection.baseUrl, profile: state.connection.name, hasCredential: state.hasCredential }));
      setApiState(state.hasCredential ? 'configured' : 'missing');
    }).catch(error => showNotice(readableError(error)));
  };

  const openModels = (intent = {}) => setModelDialog({ ...intent, conversationId: activeComposerId() });
  const closeModels = () => setModelDialog(null);
  const modelDialogOrigin = useRef(null);
  useLayoutEffect(() => {
    // A frame scheduled by an async save can run while the modal still blocks the composer.
    const origin = modelDialogOrigin.current;
    modelDialogOrigin.current = modelDialog?.conversationId;
    if (!modelDialog && origin && origin === currentChat?.id) {
      composerInputRef.current?.focus({ preventScroll: true });
    }
  }, [modelDialog, currentChat?.id]);
  const repairConnection = ({ modelMode: mode, model, error, modelServiceId, turnExecution }) => {
    const route = turnExecution?.route;
    mode = route?.mode || mode;
    model = route?.model || model;
    if (appState?.localModelActive) { showNotice(error); return; }
    const connection = appState?.cloudConnection || appState?.connection;
    if (!connection) { openModels({ editor: { useInChat: true } }); return; }
    const { directory } = draftFor(connection);
    const serviceId = route?.serviceId || modelServiceId || directory.bindings[mode];
    if (!directory.services.some(item => item.id === serviceId)) {
      showNotice('原服务已移除，请重新选择连接。');
      openModels();
      return;
    }
    openModels({ editor: { serviceId, mode, model, error, showOptions: ['proxy', 'endpoint'].includes(turnExecution?.usage?.failure?.failureStage) || /代理|接口路径|协议/.test(error) } });
  };
  const useConnection = ({ verified, mode, model }, intent) => {
    closeModels();
    if (appState?.localModelActive) { showNotice('云端连接已保存，当前仍使用本地模型。'); return; }
    if (!modelDialog?.conversationId || modelDialog.conversationId !== activeComposerId()) return;
    const updateSelection = intent.useInChat || (intent.mode === mode && mode === modelMode && intent.model === selectedModel && model !== selectedModel);
    if (updateSelection && !selectChatExecution(mode, model, reasoningEffort, 'manual', '', { ...appState, connection: verified })) return;
    showNotice(intent.error ? '连接已修复，原消息未重发。' : '已选择 ' + model + '，下一条消息生效。');
  };

  const supabaseSyncSaved = (sync) => {
    setAppState((current) => current ? { ...current, supabaseSync: sync } : current);
    setAppSyncStatus(null);
    setAppSyncRevision(value => value + 1);
  };

  const historyError = appState?.historyError;
  const synchronizeApp = useCallback(async ({ automatic = false } = {}) => {
    if (storageBusyRef.current || storageOperationRef.current || activeRequestsRef.current.size || submittingDraft.current || !libraryRef.current || historyError) {
      if (automatic) return { status: 'deferred' };
      throw new Error('当前聊天或存储仍在使用中。');
    }
    storageBusyRef.current = true;
    setStorageBusy(true);
    lastAppSync.current = { revision: appSyncRevision, conversations: libraryRef.current.conversations, preferences };
    setAppSyncStatus({ type: 'running', text: '正在同步…' });
    const operation = preferenceSaveQueue.current.then(() => window.scodex.syncSupabase({ library: historySnapshot(), automatic }));
    preferenceSaveQueue.current = operation.then(() => {}, () => {});
    storageOperationRef.current = operation;
    try {
      const result = await operation;
      if (result.status === 'synced') {
        lastAppSync.current = { revision: appSyncRevision, conversations: result.library.conversations, preferences: result.preferences };
        setLibrary(result.library);
        setPreferences(result.preferences);
        setHistoryStatus('saved');
        setAppState(current => ({ ...current, supabaseSync: { ...current.supabaseSync, version: result.version } }));
        const conflicts = result.conflicts ? `，保留 ${result.conflicts} 处冲突以本机为准` : '';
        setAppSyncStatus({ type: 'ok', text: `双向同步完成，版本 ${result.version}${conflicts}。` });
      } else if (result.status === 'conflict') {
        setAppSyncStatus({ type: 'error', text: '远端版本已变化，正在等待下次同步。' });
      } else {
        setAppSyncStatus(null);
      }
      return result;
    } catch (error) {
      setAppSyncStatus({ type: 'error', text: readableError(error) });
      throw error;
    } finally {
      storageOperationRef.current = null;
      storageBusyRef.current = false;
      setStorageBusy(false);
    }
  }, [appSyncRevision, historyError, preferences, setLibrary, historySnapshot]);

  const autoSync = appState?.supabaseSync;
  const autoSyncReady = Boolean(autoSync?.autoSync && autoSync.hasCredential && autoSync.hasSyncSecret && !historyError);
  const syncConversations = library?.conversations;
  useEffect(() => {
    if (!autoSyncReady || !syncConversations || storageBusy || anySending || draftSubmitting) return;
    const last = lastAppSync.current;
    const configSaved = last?.revision !== appSyncRevision;
    const changed = last?.conversations !== syncConversations || last?.preferences !== preferences;
    let cancelled = false;
    let timer;
    const run = async () => {
      try {
        const result = await synchronizeApp({ automatic: true });
        if (!cancelled && result.status === 'deferred') timer = window.setTimeout(run, 3000);
      } catch { /* The settings page reports the error. Retry on the next scheduled sync. */ }
    };
    timer = window.setTimeout(run, configSaved ? 250 : changed ? 3000 : 60000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [autoSyncReady, syncConversations, preferences, prompt, storageBusy, anySending, draftSubmitting, appSyncRevision, synchronizeApp]);

  const configureChatStorage = async (update) => {
    if (storageBusyRef.current || activeRequestsRef.current.size || !libraryRef.current || appState?.historyError) return;
    storageBusyRef.current = true;
    setStorageBusy(true);
    const operation = window.scodex.configureConversationStorage(update, historySnapshot());
    storageOperationRef.current = operation.then((result) => {
      if (!result) return;
      setLibrary(result.library);
      setPreferences(result.preferences);
      setAppState((current) => ({ ...current, library: result.library, preferences: result.preferences, conversationDirectory: result.conversationDirectory }));
      setHistoryStatus('saved');
      showNotice(result.warning || (result.archivedCount ? `已归档 ${result.archivedCount} 个不活跃聊天，可在存储空间恢复` : '聊天存储设置已保存'));
      return result.preferences;
    });
    try { return await storageOperationRef.current; }
    catch (error) { showNotice(readableError(error)); }
    finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };

  const importClaudeChats = async (token) => {
    if (storageBusyRef.current || activeRequestsRef.current.size || !libraryRef.current || appState?.historyError) throw Error('当前聊天或存储仍在使用中。');
    storageBusyRef.current = true; setStorageBusy(true);
    const operation = window.scodex.applyClaudeImport(token, historySnapshot());
    storageOperationRef.current = operation;
    try {
      const result = await operation;
      setLibrary(result.library);
      setPreferences(result.preferences);
      setHistoryStatus('saved');
      return result;
    } finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };

  const exportConversationBackup = async () => {
    if (storageBusyRef.current || activeRequestsRef.current.size || !libraryRef.current || appState?.historyError) throw Error('当前聊天或存储仍在使用中。');
    storageBusyRef.current = true; setStorageBusy(true);
    const operation = window.scodex.exportConversationBackup();
    storageOperationRef.current = operation;
    try { return await operation; }
    finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };

  const previewConversationBackup = async () => {
    if (storageBusyRef.current || activeRequestsRef.current.size || !libraryRef.current || appState?.historyError) throw Error('当前聊天或存储仍在使用中。');
    storageBusyRef.current = true; setStorageBusy(true);
    const operation = window.scodex.previewConversationBackup();
    storageOperationRef.current = operation;
    try { return await operation; }
    finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };

  const importConversationBackup = async (token) => {
    if (storageBusyRef.current || activeRequestsRef.current.size || !libraryRef.current || appState?.historyError) throw Error('当前聊天或存储仍在使用中。');
    storageBusyRef.current = true; setStorageBusy(true);
    const operation = window.scodex.applyConversationBackup(token, historySnapshot());
    storageOperationRef.current = operation;
    try {
      const result = await operation;
      setLibrary(result.library);
      if (result.archiveEntries) setBackupArchive(result.archiveEntries);
      setHistoryStatus('saved');
      return result;
    } finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };

  const syncClaudeChats = async (quiet = false) => {
    if (storageBusyRef.current || activeRequestsRef.current.size || !libraryRef.current || appState?.historyError) {
      if (quiet) return null;
      throw Error('当前聊天或存储仍在使用中。');
    }
    storageBusyRef.current = true; setStorageBusy(true);
    if (!quiet) setClaudeSyncState({ status: 'running', message: '正在同步' });
    const operation = window.scodex.syncClaudeImport(historySnapshot());
    storageOperationRef.current = operation;
    try {
      const result = await operation;
      if (result.added || result.updated) { setLibrary(result.library); setHistoryStatus('saved'); }
      setClaudeSyncState({ status: 'success', message: `新增 ${result.added} 个，更新 ${result.updated} 个聊天`, at: Date.now() });
      return result;
    } catch (error) {
      setClaudeSyncState({ status: 'error', message: readableError(error), at: Date.now() });
      if (!quiet) throw error;
      return null;
    } finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };

  useEffect(() => {
    if (!preferences.claudeAutoSync || !preferences.claudeImportDirectory || appState?.historyError) return undefined;
    const first = window.setTimeout(() => { syncClaudeChats(true); }, 10_000);
    const timer = window.setInterval(() => { syncClaudeChats(true); }, 60_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [preferences.claudeAutoSync, preferences.claudeImportDirectory, appState?.historyError]);

  const saveAgentSettings = async (update, scope = 'shared') => {
    try {
      const saved = await window.scodex.saveAgentSettings(update, scope);
      setAgentSettings(saved.agentSettings);
      setAppState((current) => current ? { ...current, ...saved } : current);
      return saved.agentSettingsScopes[scope].settings;
    } catch (error) {
      showNotice(readableError(error));
      setAppState((current) => current ? { ...current, agentSettingsError: readableError(error) } : current);
      return null;
    }
  };

  const refreshSkills = async ({ notify = true } = {}) => {
    setInventoryBusy(true); setInventoryError('');
    try {
      const [items, pluginItems, capabilityItems] = await Promise.all([window.scodex.listSkills(), window.scodex.listPlugins(), window.scodex.getLocalCapabilities()]);
      setInventory(capabilityItems);
      setSkills(items);
      setActiveSkill(current => current ? items.find(item => item.id === current.id) || null : null);
      setPlugins(pluginItems);
      if (notify) showNotice('本地能力列表已更新');
    }
    catch (error) { setInventoryError(readableError(error)); showNotice(readableError(error)); }
    finally { setInventoryBusy(false); }
  };

  const toggleSkill = async (id, enabled) => {
    const disabledSkillIds = new Set(preferences.disabledSkillIds || []);
    if (enabled) disabledSkillIds.delete(id); else disabledSkillIds.add(id);
    const saved = await savePreferences({ disabledSkillIds: [...disabledSkillIds] });
    if (saved && !enabled && activeSkill?.id === id) setActiveSkill(null);
  };

  const uninstallSkill = async (id) => {
    try {
      const result = await window.scodex.uninstallSkill(id);
      if (result?.uninstalled) { setActiveSkill(null); await refreshSkills({ notify: false }); showNotice('Skill 已卸载并移入可恢复隔离目录'); }
    } catch (error) { showNotice(readableError(error)); }
  };

  const saveScheduledTask = async (input, id) => {
    const next = id ? await window.scodex.updateScheduledTask(id, input) : await window.scodex.createScheduledTask(input);
    setScheduledState(next);
    showNotice(id ? '定时任务已更新' : '定时任务已创建');
    return next;
  };
  const refreshScheduledTasks = async () => {
    setScheduledBackgroundBusy(true);
    try { setScheduledState(await window.scodex.listScheduledTasks({ refresh: true })); }
    catch (error) { showNotice(readableError(error)); }
    finally { setScheduledBackgroundBusy(false); }
  };
  const setScheduledBackgroundEnabled = async (enabled) => {
    setScheduledBackgroundBusy(true);
    try {
      const next = await window.scodex.setScheduledBackground(enabled);
      setScheduledState(next);
      showNotice(next.background?.error || (enabled ? '退出后调度已启用' : '退出后调度已关闭'));
    } catch (error) { showNotice(readableError(error)); }
    finally { setScheduledBackgroundBusy(false); }
  };
  const removeScheduledTask = async (id) => {
    setScheduledState(await window.scodex.removeScheduledTask(id));
    showNotice('定时任务已删除，运行记录已保留');
  };
  const setScheduledTaskEnabled = async (id, enabled) => {
    try {
      setScheduledState(await window.scodex.enableScheduledTask(id, enabled));
      showNotice(enabled ? '定时任务已启用' : '定时任务已暂停');
    } catch (error) { showNotice(readableError(error)); }
  };
  const runScheduledTask = async (id) => {
    try {
      const run = await window.scodex.runScheduledTask(id);
      setScheduledState(await window.scodex.listScheduledTasks());
      showNotice(run.status === 'succeeded' ? '定时任务已完成' : '定时任务执行失败，请查看运行记录');
      return run;
    } catch (error) { showNotice(readableError(error)); }
  };
  const prepareDesktopRun = async (request) => window.scodex.prepareCapabilityRun({
    platform: 'scodex',
    capability: 'session',
    taskId: request.conversationId,
    revision: Number.isSafeInteger(request.revision) && request.revision > 0 ? request.revision : 1,
    idempotencyKey: `desktop:${request.requestId}`,
    input: { conversationId: request.conversationId, requestId: request.requestId, phase: request.phase || 'running' },
  }).then((contract) => {
    const active = activeRequestsRef.current.get(request.requestId);
    if (active) {
      active.runContract = contract;
      recordRunEvent(active, { type: 'run-prepared', at: contract.createdAt });
      setLiveRequests([...activeRequestsRef.current.values()]);
    }
    return contract;
  });

  const resetWorkspaceEditors = () => {
    imageLoadTokenRef.current += 1;
    tableLoadTokenRef.current += 1;
    tableHashRef.current = null;
    codeLoad.current += 1;
    codeHistory.current.clear();
    updateCodeDocument(null);
    setTableSheets([]);
    setTablePath('');
    setTableDirty(false);
    workbookRef.current = null;
    setImagePath('');
    setImageModified(false); setImageRotation(0); setImageBrightness(100); setImageCaption('');
    imageSourceRef.current = null;
    setFileContext(null);
  };
  const applyProjectState = async (state, { keepDraft = false } = {}) => {
    setWorkspaceRoot(state.workspaceRoot);
    setCurrentDirectory(state.workspaceRoot);
    resetWorkspaceEditors();
    if (state.agentSettings) setAgentSettings(state.agentSettings);
    setAppState((current) => ({ ...current, ...state }));
    if (!keepDraft) {
      const buffer = composerSnapshotRef.current?.value;
      const hasMaterials = Boolean(buffer?.attachments.length || buffer?.imageAttachments.length || buffer?.fileContext || buffer?.folderAttachments?.length || buffer?.activeSkill);
      setChatDraft(switchWorkspaceDraft(workspaceDraftsRef.current, chatDraftRef.current, state.activeProjectId, hasMaterials));
    }
    if (!keepDraft) setLibrary((current) => {
      if (!current) return current;
      const previous = current.conversations.find(chat => chat.id === current.activeId && !chat.archivedAt);
      if (previous) lastChatByProject.current.set(previous.projectId || '', previous.id);
      const available = current.conversations.filter(chat => !chat.archivedAt && (chat.projectId || '') === state.activeProjectId);
      const nextChat = available.find(chat => chat.id === lastChatByProject.current.get(state.activeProjectId)) || available[0];
      return { ...current, activeId: nextChat?.id || null };
    });
    try {
      const [items, pluginItems] = await Promise.all([window.scodex.listSkills(), window.scodex.listPlugins()]);
      setSkills(items);
      setPlugins(pluginItems);
    } catch (error) { showNotice(readableError(error)); }
  };
  const selectProject = async (id) => {
    if (submittingDraft.current) return false;
    if ((fileDirty || tableDirty || imageDirty) && !window.confirm('当前文件、表格或图片有未保存修改。切换项目会清空编辑内容，是否继续？')) return;
    try {
      await applyProjectState(await window.scodex.selectProject(id));
      setProjectMenuOpen(false);
      showNotice(id ? '已切换项目' : '已切换到普通对话');
      return true;
    } catch (error) { showNotice(readableError(error)); return false; }
  };
  const switchWorkspace = async (id) => {
    if (attachmentLoading || storageBusyRef.current) return false;
    if (id !== appState?.activeProjectId && !await selectProject(id)) return false;
    navigateView('assistant');
    return true;
  };
  const ensureProjectSelected = async (id) => {
    id ||= '';
    if (submittingDraft.current) throw Error('正在发送新聊天，请稍候。');
    if (id === appState?.activeProjectId) return workspaceRoot;
    if ((fileDirty || tableDirty || imageDirty) && !window.confirm('当前项目有未保存编辑。切换项目会清空编辑内容，是否继续？')) throw Error('已取消项目切换。');
    const state = await window.scodex.selectProject(id);
    await applyProjectState(state);
    setProjectMenuOpen(false);
    return state.workspaceRoot;
  };
  const openManagedWorktree = async (id) => {
    const state = await window.scodex.openWorktreeProject(id);
    await applyProjectState(state); navigateView('assistant'); showNotice('工作树已作为项目打开');
  };
  const chooseDraftProject = (id, available = sortedProjects) => {
    const draft = chatDraftRef.current;
    if (!draft || submittingDraft.current || attachmentReading.current || storageBusyRef.current) return false;
    if (draft.projectId !== id) {
      if (id && !available.some(project => project.id === id && !project.archivedAt)) {
        showNotice('所选项目不可用，请重新选择项目。');
        return false;
      }
      const previous = draftProjectChoices.current;
      previous.set(draft.projectId, draft);
      setChatDraft(previous.get(id) || { ...draft, projectId: id, goal: '', goalRun: undefined });
    }
    return true;
  };
  const openProjectDialog = (draftId = null, trigger = document.activeElement) => {
    projectDialogSource.current = draftId;
    projectDialogFocus.current = trigger;
    setProjectDialogOpen(true);
  };
  const closeProjectDialog = () => {
    projectDialogSource.current = null;
    setProjectDialogOpen(false);
    requestAnimationFrame(() => projectDialogFocus.current?.focus());
  };
  const createProject = async (input) => {
    const draftId = projectDialogSource.current;
    if (!draftId && (fileDirty || tableDirty || imageDirty) && !window.confirm('当前文件、表格或图片有未保存修改。创建项目并切换会清空编辑内容，是否继续？')) return false;
    try {
      const state = await window.scodex.addProject({ ...input, select: !draftId });
      if (draftId) {
        setAppState(current => ({ ...current, projects: state.projects }));
        if (chatDraftRef.current?.id === draftId) chooseDraftProject(state.createdProjectId, state.projects);
      } else await applyProjectState(state);
      closeProjectDialog();
      setProjectMenuOpen(false);
      showNotice(state.existingProject ? '已选择现有项目' : '项目已创建');
      return true;
    } catch (error) { throw Error(readableError(error)); }
  };

  const navigateView = (view) => {
    setCompactRailOpen(false);
    setActiveView(view);
    if (view === 'recent' && tabsHideChat()) {
      savePreferences({ browserPanelOpen: false, browserPanelExpanded: false });
    } else if (preferences.browserPanelExpanded) {
      savePreferences({ browserPanelExpanded: false });
    }
  };
  useEffect(() => {
    if (!library || (activeView === 'assistant' && !currentChat?.id)) return;
    const location = { view: activeView, ...(activeView === 'assistant' ? { chatId: currentChat.id } : {}) };
    if (sameLocation(pendingNavigation.current, location)) { pendingNavigation.current = null; return; }
    pendingNavigation.current = null;
    const next = recordLocation(navigationRef.current, location);
    if (next !== navigationRef.current) { navigationRef.current = next; setNavigation(next); }
  }, [activeView, currentChat?.id, Boolean(library)]);
  const canVisitLocation = (location) => location.view !== 'assistant' || libraryRef.current?.conversations.some((chat) => chat.id === location.chatId && !chat.archivedAt);
  const goHistory = async (direction) => {
    if (attachmentReading.current || storageBusyRef.current || settingsDialogOpen) return;
    const target = findLocation(navigationRef.current, direction, canVisitLocation);
    if (!target) return;
    try {
      const targetChat = target.location.view === 'assistant' ? libraryRef.current?.conversations.find((chat) => chat.id === target.location.chatId) : null;
      if (targetChat) await ensureProjectSelected(targetChat.projectId);
      if (targetChat) setChatDraft(null);
      const next = { ...navigationRef.current, index: target.index };
      navigationRef.current = next; setNavigation(next); pendingNavigation.current = target.location;
      if (targetChat && target.location.chatId !== libraryRef.current.activeId) {
        setLibrary((current) => ({ ...current, activeId: target.location.chatId, conversations: current.conversations.map((chat) => chat.id === target.location.chatId ? { ...chat, unreadResult: false } : chat) }));
      }
      navigateView(target.location.view);
    } catch (error) { showNotice(readableError(error)); }
  };
  useEffect(() => {
    const shortcut = (event) => {
      if (document.querySelector('.task-collaboration-dialog[open]')) return;
      if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (matchesShortcut(event, shortcutBindings.historyBack)) { event.preventDefault(); goHistory(-1); }
      else if (matchesShortcut(event, shortcutBindings.historyForward)) { event.preventDefault(); goHistory(1); }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const fullViewForNewChatTabs = preferences.defaultFullViewForNewChatTabs === true && activeView === 'assistant'
    && currentChat?.messages.length === 0;
  const showContentTabs = () => savePreferences({ browserPanelOpen: true,
    browserPanelExpanded: fullViewForNewChatTabs && (!browserOpen || browserExpanded),
  });
  const captureCurrentWebpage = async () => {
    const browser = await window.scodex.getBrowserState();
    const tab = browser.tabs.find(item => item.id === browser.activeId);
    if ((!browserOpen || browserExpanded) && !await savePreferences({ browserPanelOpen: true, browserPanelExpanded: false })) {
      throw new Error('未能打开网页标签面板。');
    }
    const available = tab?.url && !tab.ai && !tab.loading && !tab.error;
    setActiveView('assistant');
    setPanelRequest({ kind: available ? 'browser-capture' : 'browser-address', browserTabId: available ? tab.id : undefined,
      activateBrowser: true, workspaceRoot, id: window.crypto.randomUUID() });
    if (!available) showNotice('请先加载一个手工网页标签，然后在标签页选项中选择批注截图。');
  };
  const openSupabaseSync = async (options) => {
    if (!browserOpen && !await savePreferences({ browserPanelOpen: true, browserPanelExpanded: false })) {
      throw new Error('无法打开内置浏览器。');
    }
    await window.scodex.browserAction({ type: 'open-supabase-sync', ...options });
    if (window.matchMedia('(max-width: 850px)').matches) navigateView('assistant');
    setPanelRequest({ kind: 'browser', id: window.crypto.randomUUID() });
  };
  const supabaseProjectConnected = (sync) => {
    supabaseSyncSaved(sync);
    setSettingsSection({ id: 'sync' });
    navigateView('settings');
    showNotice('Supabase 项目已连接，自动同步已启用。');
  };
  const toggleBrowser = () => savePreferences({ browserPanelOpen: !browserOpen,
    ...(fullViewForNewChatTabs ? { browserPanelExpanded: !browserOpen } : {}),
  });
  const revealWorkspace = () => window.scodex.revealWorkspace().catch((error) => showNotice(readableError(error)));
  const openTerminal = () => window.scodex.openTerminal()
    .then(() => showNotice(`已在当前工作区打开 ${preferences.terminalShell === 'cmd' ? '命令提示符' : 'PowerShell'}`))
    .catch((error) => showNotice(readableError(error)));

  const openChatDraft = (projectId = sidebarProjectId || '', draft = '', teamTask) => {
    if (attachmentReading.current || storageBusyRef.current || submittingDraft.current || !libraryRef.current) return false;
    setCompactRailOpen(false);
    setChatDraft({ ...newChatRecord(projectId, preferences.defaultMode), draft, reasoningEffort: agentSettings.defaultReasoningEffort,
      ...(teamTask && { teamTask }) });
    setActiveView('assistant');
    if (preferences.defaultFullView) savePreferences({ browserPanelOpen: false, railCollapsed: true });
    requestAnimationFrame(() => composerInputRef.current?.focus());
    return true;
  };
  const newConversation = () => openChatDraft();
  const newProjectlessConversation = () => openChatDraft('');
  const continueTeamTask = async (task, projectName, account) => {
    const teamTask = { projectId: task.projectId, taskId: task.id, account };
    const matchesTask = link => link?.taskId === teamTask.taskId && link.projectId === teamTask.projectId && link.account === account;
    const pending = chatDraftRef.current;
    if (matchesTask(pending?.teamTask)) {
      setActiveView('assistant');
      requestAnimationFrame(() => composerInputRef.current?.focus());
      return;
    }
    const buffer = composerSnapshotRef.current?.value;
    if (pending && (pending.draft?.trim() || buffer?.attachments.length || buffer?.imageAttachments.length || buffer?.fileContext || buffer?.folderAttachments?.length || buffer?.activeSkill)) {
      showNotice('请先处理现有的新聊天草稿，再带入团队任务。');
      return;
    }
    const saved = libraryRef.current?.conversations.find(chat => matchesTask(chat.teamTask));
    if (saved) {
      if (saved.archivedAt) showNotice('此团队聊天已归档，请在全部聊天中取消归档后继续。');
      else await selectConversation(saved.id);
      return;
    }
    const returned = task.history.find(event => event.action === 'returned');
    const draft = [`团队项目：${projectName}\n任务：${task.title}`, task.instructions, returned?.note && `退回意见：${returned.note}`].filter(Boolean).join('\n\n');
    if (!openChatDraft('', draft, teamTask)) showNotice('当前无法打开新聊天，请在操作结束后重试。');
  };

  const selectConversation = async (id, messageId, recentDestination) => {
    if (attachmentReading.current || storageBusyRef.current || submittingDraft.current) return;
    const target = libraryRef.current?.conversations.find((chat) => chat.id === id && !chat.archivedAt);
    if (!target) return false;
    try {
      const root = await ensureProjectSelected(target.projectId);
      if (!libraryRef.current?.conversations.some(chat => chat.id === id && !chat.archivedAt && chat.projectId === target.projectId)) {
        throw Error('对话或所属项目已变化，请重新打开。');
      }
      setCompactRailOpen(false);
      setSearchMessage(messageId ? { chatId: id, messageId } : null);
      setChatDraft(null);
      setLibrary((current) => ({ ...current, activeId: id, conversations: current.conversations.map((chat) => chat.id === id ? { ...chat, unreadResult: false } : chat) }));
      setActiveView('assistant');
      if (recentDestination === 'results') {
        requestTaskResults(id, root);
        await savePreferences({ browserPanelOpen: true, browserPanelExpanded: false });
      } else if (recentDestination === 'chat' && !messageId) {
        await focusMainComposer(true);
      }
      return true;
    } catch (error) { showNotice(readableError(error)); return false; }
  };

  const openRecentConversation = async (id, messageId, destination = 'chat') => {
    if (recentOpeningRef.current) return;
    recentOpeningRef.current = true;
    setRecentOpening(true);
    try {
      if (showArchivedChats && backupArchive.some(chat => chat.id === id)) {
        setSettingsSection({ id: 'archived', chatId: id });
        navigateView('settings');
      } else if (showArchivedChats) await openTargetWindow('chat', id);
      else await selectConversation(id, messageId, destination);
    } catch (error) { showNotice(readableError(error)); }
    finally {
      recentOpeningRef.current = false;
      setRecentOpening(false);
    }
  };

  const manageStoredChats = async (action, ids, { fromRecent = false } = {}) => {
    if (storageBusyRef.current) throw new Error('聊天存储正在更新，请稍候。');
    if (activeRequestsRef.current.size) throw new Error('请先停止所有聊天任务，再管理聊天。');
    if (appState?.historyError) throw new Error(appState.historyError);
    if (!['archive', 'restore', 'delete'].includes(action) || !Array.isArray(ids) || !ids.length) throw new Error('请选择要管理的聊天。');
    const current = libraryRef.current;
    const selectedIds = new Set(ids);
    if (backupArchive.some(chat => selectedIds.has(chat.id))) {
      storageBusyRef.current = true; setStorageBusy(true);
      const operation = window.scodex.manageBackupArchiveChats(action, [...selectedIds], historySnapshot()).then(result => {
        setLibrary(result.library);
        setBackupArchive(result.archiveEntries);
        if (result.warning) showNotice(result.warning);
        return result.warning;
      });
      storageOperationRef.current = operation;
      try { return await operation; }
      finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
    }
    const selected = current?.conversations.filter(chat => selectedIds.has(chat.id));
    if (selected?.length !== selectedIds.size) throw new Error('聊天列表已变化，请刷新后重试。');
    if (fromRecent && (action === 'delete' || selected.some(chat => !canManageRecentTask(chat, action === 'restore')))) {
      throw new Error('所选聊天状态已变化，请重新选择。');
    }
    const archivedAt = action === 'archive' ? new Date().toISOString() : null;
    const conversations = action === 'delete' ? current.conversations.filter(chat => !selectedIds.has(chat.id))
      : current.conversations.map(chat => selectedIds.has(chat.id) ? { ...chat, archivedAt } : chat);
    const active = conversations.find(chat => chat.id === current.activeId && !chat.archivedAt);
    const fallback = conversations.find(chat => !chat.archivedAt && (!fromRecent || !chat.projectId || chat.projectId === appState?.activeProjectId));
    const next = { ...current, conversations, activeId: (active || fallback)?.id || null };
    storageBusyRef.current = true; setStorageBusy(true);
    const operation = window.scodex.saveHistory(historySnapshot(next)).then(() => {
      setLibrary(next);
      if (next.activeId !== current.activeId) { setFileContext(null); setActiveSkill(null); }
    });
    storageOperationRef.current = operation;
    try { await operation; }
    finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };
  const manageRecentChats = async (action, ids) => {
    try {
      await manageStoredChats(action, ids, { fromRecent: true });
      showNotice(action === 'archive' ? `已归档 ${ids.length} 个对话` : `已恢复 ${ids.length} 个对话`);
      return true;
    } catch (error) { showNotice(readableError(error)); return false; }
  };
  const deleteConversation = (id) => manageStoredChats('delete', [id]).catch((error) => showNotice(readableError(error)));

  const closeContextMenu = (restoreFocus = true) => {
    setContextTarget(null);
    if (restoreFocus) actionFocusRef.current?.focus?.();
  };
  const openContextMenu = (event, kind, id, variant) => {
    if (storageBusyRef.current || actionDialog || settingsDialogOpen || attachmentReading.current) return;
    event.preventDefault(); event.stopPropagation();
    const element = event.currentTarget, rect = element.getBoundingClientRect();
    if (variant === 'header' && contextTarget?.variant === variant) { closeContextMenu(); return; }
    actionFocusRef.current = element;
    setProjectMenuOpen(false);
    if (variant === 'header') setSummaryPreviewChat('');
    const atControl = variant === 'header' || event.type === 'keydown' || event.type === 'click';
    setContextTarget({ kind, id, variant, anchor: variant === 'header' ? element : undefined,
      x: atControl ? rect.left : event.clientX,
      y: atControl ? rect.bottom + 4 : event.clientY });
  };
  const contextKeys = (event, kind, id) => {
    if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') openContextMenu(event, kind, id);
  };
  const chatAction = async (type, id, value) => {
    if (storageBusyRef.current || appState?.historyError) throw Error(appState?.historyError || '聊天存储正在更新。');
    const before = libraryRef.current;
    const result = applyConversationAction(before, { type, id, value }, {
      runningIds: [...activeRequestsRef.current.values()].map(r => r.conversationId), projects: appState?.projects || [], activeProjectId: appState?.activeProjectId || '',
    });
    if (result.changed === false) return result;
    storageBusyRef.current = true; setStorageBusy(true);
    const operation = (async () => {
      if (result.created) await window.scodex.inheritSkillPrivacy(id, result.created.id);
      await window.scodex.saveHistory(historySnapshot(result.library,
        result.created && result.library.activeId === result.created.id ? null : chatDraftRef.current));
      setLibrary(current => mergeConversationAction(current, before, result));
      if (before.activeId !== result.library.activeId) { setFileContext(null); setActiveSkill(null); }
      if (result.created) { if (result.library.activeId === result.created.id) setChatDraft(null); navigateView('assistant'); }
      return result;
    })();
    storageOperationRef.current = operation;
    try { return await operation; }
    finally { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); }
  };
  const sidebar = useSidebarInteractions(async (id, projectId) => {
    const result = await chatAction('move', id, projectId);
    if (result.changed === false) return;
    setCollapsedProjects(previous => new Set([...previous].filter(value => value !== projectId)));
    showNotice(projectId ? '聊天已移动到所选项目' : '聊天已移到最近，已解除项目归属');
    requestAnimationFrame(() => document.querySelector(`[data-${projectId ? 'project-chat' : 'chat'}-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
  }, error => showNotice(readableError(error)));
  const previewProjectId = sidebar.preview?.kind === 'project' ? sidebar.preview.id : null;
  const [projectPreviewInfo, setProjectPreviewInfo] = useState(null);
  useEffect(() => {
    setProjectPreviewInfo(null);
    if (!previewProjectId) return;
    let cancelled = false;
    window.scodex.previewProject(previewProjectId).then(info => {
      if (!cancelled) setProjectPreviewInfo({ ...info, id: previewProjectId });
    }).catch(() => {
      if (!cancelled) setProjectPreviewInfo({ id: previewProjectId, error: true });
    });
    return () => { cancelled = true; };
  }, [previewProjectId]);
  const projectAction = async (type, id, value) => {
    if (storageBusyRef.current) throw Error('项目或聊天存储正在更新。');
    const structural = ['archive', 'delete'].includes(type);
    const projectRunning = [...activeRequestsRef.current.values()].some((request) => request.projectId === id);
    if (structural && (projectRunning || fileDirty || tableDirty || imageDirty)) throw Error('请先停止此项目的任务并保存编辑，再归档或删除项目。');
    const oldRoot = workspaceRoot;
    if (structural) { storageBusyRef.current = true; setStorageBusy(true); }
    try {
      const operation = window.scodex.mutateProject(type, id, value, historySnapshot());
      if (structural) storageOperationRef.current = operation;
      const state = await operation;
      if (state.library) setLibrary(state.library);
      if (state.workspaceRoot !== oldRoot || state.activeProjectId !== appState?.activeProjectId) await applyProjectState(state);
      else setAppState(current => ({ ...current, ...state }));
      return state;
    } catch(error) {
      if (structural) { const state=await window.scodex.getAppState(); if(state.workspaceRoot!==oldRoot) await applyProjectState(state); else setAppState(current=>({...current,...state})); }
      throw error;
    } finally { if (structural) { storageOperationRef.current = null; storageBusyRef.current = false; setStorageBusy(false); } }
  };
  const exportChat = async (id, options = {}) => {
    const chat = libraryRef.current?.conversations.find(c => c.id === id);
    if (!chat) throw Error('聊天已不存在。');
    const result = await window.scodex.exportConversation({ ...options, title: chat.title,
      text: conversationText(chat, appState?.projects?.find(p => p.id === chat.projectId), options.format === 'txt') });
    showNotice('聊天已导出：' + result.path);
    return result;
  };
  const attachContextFromMenu = async (action, kind, id) => {
    const { chat, project } = await prepareContextTarget(kind, id);
    if (action === 'attach:conversation') {
      if (!chat) throw Error('请选择一条聊天记录。');
      await window.scodex.assertChatShareable(chat.id);
      const content = conversationText(chat, project);
      attachFileContext({ path: `聊天记录/${chat.title || '未命名聊天'}.md`, kind: 'conversation', content,
        fileContextMeta: { kind: 'conversation', sourceResolved: Boolean(content.trim()), truncated: false } });
      showNotice('聊天记录已附加，发送时才提交给当前模型');
    } else if (action === 'attach:folder') {
      if (!project?.path) throw Error('此聊天没有所属项目文件夹。');
      await addFolderContext({ directory: project.path });
    } else if (action === 'attach:workbench') {
      const sameWorkspace = project?.path && project.path.replace(/[\\/]+$/, '').toLowerCase() === workspaceRoot.replace(/[\\/]+$/, '').toLowerCase();
      const root = project?.path || workspaceRoot;
      const content = [
        'Scodex 工作台状态快照（仅包含状态信息，不包含文件正文或其他对话）：',
        `工作区：${root}`, `当前目录：${sameWorkspace ? currentDirectory || root : root}`,
        `工作模式：${workMode(chat?.mode || preferences.defaultMode).label}`,
        `编辑文件：${sameWorkspace ? activeFile || '无' : '无'}${sameWorkspace && fileDirty ? '（尚未保存）' : ''}`,
        `表格：${sameWorkspace ? tablePath || '无已保存表格' : '无已保存表格'}${sameWorkspace && currentSheet ? `；${currentSheet.name}，${currentSheet.rowCount} 行 × ${currentSheet.columnCount} 列` : ''}`,
        `图片：${sameWorkspace ? imagePath || '无' : '无'}`,
      ].join('\n');
      attachFileContext({ path: 'Scodex 工作台', kind: 'workbench', content,
        fileContextMeta: { kind: 'workbench', sourceResolved: false, truncated: false } });
      showNotice('工作台状态已附加，发送时才提交给当前模型');
    } else if (action === 'attach:choose-folder') {
      const selectedFor = activeComposerId();
      const folder = await window.scodex.chooseFolderAttachment();
      if (folder && selectedFor === activeComposerId()) await receiveChatDrop([{ ...folder, kind: 'folder' }]);
    } else if (action === 'attach:file') {
      await attachSelectedFile(CHAT_ATTACHMENT_FILTERS);
    } else if (action === 'attach:image') {
      await attachSelectedFile(CHAT_IMAGE_FILTERS);
    } else if (action.startsWith('attach-skill:')) {
      const skill = enabledSkills.find((item) => item.id === action.slice('attach-skill:'.length));
      if (!skill || !selectSkill(skill)) throw Error('此技能已停用或当前不可用。');
    } else {
      throw Error('不支持此附件操作。');
    }
    setActiveView('assistant');
  };
  const openTargetWindow = async (kind, id, variant = 'default') => {
    if (storageBusyRef.current || !libraryRef.current) throw Error('工作台尚未就绪。');
    // Persist the identity before the broker resolves a just-created or renamed chat.
    await window.scodex.saveHistory(historySnapshot());
    return window.scodex.openWorkspaceWindow(kind, id, variant);
  };
  const openPaletteChat = (chat, messageId) => {
    if (chat.archivedAt) openTargetWindow('chat', chat.id).catch(error => showNotice(readableError(error)));
    else selectConversation(chat.id, messageId);
  };
  const openMiniFromShortcut = async (projectId) => {
    if (!appState || (appState.activeProjectId || '') !== projectId || storageBusyRef.current || !libraryRef.current) return;
    const state = libraryRef.current;
    const matchesProject = item => !item.archivedAt && (item.projectId || '') === projectId;
    const active = state.conversations.find(item => item.id === state.activeId && matchesProject(item));
    if (active) return openTargetWindow('chat', active.id, 'mini');
    const existing = state.conversations.find(matchesProject);
    if (existing) return openTargetWindow('chat', existing.id, 'mini');
    return openChatDraft(projectId);
  };
  const performContextAction = async (action, target = contextTarget) => {
    if (!target) return;
    const { kind, id } = target;
    const record = kind === 'chat' ? libraryRef.current?.conversations.find(c => c.id === id) : appState?.projects?.find(p => p.id === id);
    if (!record) throw Error('此项目或聊天已不存在。');
    if (action === 'model-dialog') { openModels(); return; }
    if (action === 'bottom-dock') { toggleBottomDock(); return; }
    if (action === 'new-conversation') { newConversation(); return; }
    if (action === 'recent-conversations') { navigateView('recent'); return; }
    if (action === 'collaborate') { setCollaborationSource(id); return; }
    if (action === 'edit-environment') { setSettingsSection({ id: 'environment' }); navigateView('settings'); return; }
    if (action.startsWith('environment:')) {
      const environment = headerEnvironment.record;
      const item = environment?.config.actions.find(entry => entry.id === action.slice('environment:'.length));
      if (item && environment.trusted && (item.scripts[environment.platform] || item.scripts.default)?.trim()) await runToolbarEnvironment(appState.activeProjectId, item);
      return;
    }
    if (action.startsWith('attach:') || action.startsWith('attach-skill:')) { await attachContextFromMenu(action,kind,id); return; }
    if (['rename','delete','export'].includes(action)) {
      setActionDialog({ type: action, kind, id, value: kind === 'chat' ? record.title : record.name,
        description: action === 'rename' ? '为' + (kind === 'chat' ? '聊天' : '项目') + '设置清晰的名称。'
          : action === 'export' ? '导出“' + record.title + '”的正文与操作摘要。' : '永久删除“' + (record.title || record.name) + '”？',
        warning: kind === 'project' ? '将移除此项目登记及其聊天记录，无法撤销。磁盘项目文件夹及其中所有文件保留。' : '此聊天及其消息会从本机聊天库永久删除，无法撤销。' });
    } else if (['pin','unread','archive','restore'].includes(action)) {
      await (kind === 'chat' ? chatAction(action,id) : projectAction(action,id));
      showNotice(action === 'archive' ? '已归档，可从已归档列表恢复' : action === 'restore' ? '已恢复' : action === 'pin' ? (record.pinned ? '已取消置顶' : '已置顶') : '已更新阅读状态');
    } else if (action.startsWith('move:')) { await chatAction('move',id,action.slice(5)); showNotice('聊天已移动到所选项目'); }
    else if (action === 'fork') await chatAction('fork', id, record.projectId || '');
    else if (action.startsWith('copy:')) {
      const part = action.slice(5), text = part === 'title' ? record.title || record.name : part === 'id' ? id : part === 'path' ? record.path
        : conversationText(record,appState?.projects?.find(p=>p.id===record.projectId),part === 'text');
      await navigator.clipboard.writeText(text); showNotice('已复制');
    } else if (action === 'window') await openTargetWindow(kind,id);
    else if (action === 'focus') {
      if (kind === 'project') { await selectProject(id); navigateView('assistant'); }
      else selectConversation(id);
    } else if (action === 'directory') await window.scodex.openProjectPath(id);
    else if (action === 'open-default') await exportChat(id,{ format:'txt', openAfter:true });
    else if (action === 'export-reveal') await exportChat(id,{ format:'md', reveal:true });
    else if (action === 'new-chat') openChatDraft(id);
  };
  const runContextAction = (action) => {
    const target = contextTarget; closeContextMenu();
    performContextAction(action,target).catch(error=>showNotice(readableError(error)));
  };
  const headerEnvironment = useProjectEnvironment(contextTarget?.variant === 'header' ? appState?.activeProjectId : '', environmentRefreshKey);
  const contextEntries = (() => {
    if (!contextTarget) return [];
    const { kind,id } = contextTarget, record = kind === 'chat' ? library?.conversations.find(c=>c.id===id) : appState?.projects?.find(p=>p.id===id);
    if (!record) return [];
    const unavailable = storageBusy || attachmentLoading;
    const running = kind === 'chat' ? liveRequests.some(r=>r.conversationId===id) : liveRequests.some(r=>r.projectId===id);
    const structuralReason = running ? '请先停止任务' : kind === 'project' && (fileDirty||tableDirty||imageDirty) ? '请先保存编辑内容' : '';
    const row = (id,label,icon,extra={})=>({id,label,icon,disabled:unavailable,...extra});
    const sep = id=>({id,separator:true});
    const contextProject = kind === 'project' ? record : (appState?.projects||[]).find(p=>p.id===record.projectId);
    const targetArchived = Boolean(record.archivedAt || contextProject?.archivedAt);
    const attachReason = !canShareContext ? '请先将权限切换为完全访问' : targetArchived ? '请先恢复已归档的项目或聊天' : '';
    const attachDisabled = unavailable || Boolean(attachReason);
    const attachRows = [
      ...(kind === 'chat' ? [row('attach:conversation','聊天记录','chat',{disabled:attachDisabled,reason:attachReason})] : []),
      ...(contextProject?.path ? [row('attach:folder','项目目录清单','folder',{disabled:attachDisabled,reason:attachReason})] : []),
      row('attach:workbench','工作台状态快照','snapshot',{disabled:attachDisabled,reason:attachReason}),
      row('attach:choose-folder','添加文件夹…','folder',{disabled:attachDisabled,reason:attachReason}),
      row('attach:file','选择文件…','file',{disabled:attachDisabled,reason:attachReason}),
      row('attach:image','选择图片…','image',{disabled:attachDisabled,reason:attachReason}),
    ];
    const skillRows = enabledSkills.map(skill=>row('attach-skill:'+skill.id,skillDisplayName(skill),'skill',{disabled:attachDisabled,reason:attachReason}));
    const projectChoices = (prefix,selected) => (appState?.projects||[]).filter(p=>!p.archivedAt).map(p=>row(prefix+p.id,p.name,'project',{checked:p.id===selected}));
    if (contextTarget.variant === 'header') {
      const blocked = unavailable || Boolean(structuralReason);
      const environment = headerEnvironment.record;
      const folders = projectChoices('move:', record.projectId);
      return [
        row('rename', '重命名', 'rename', { shortcut: formatShortcut(shortcutBindings.rename) }),
        row('pin', record.pinned ? '取消置顶聊天' : '置顶聊天', record.pinned ? 'unpin' : 'pin', { shortcut: formatShortcut(shortcutBindings.pin) }),
        row('fork', '分支到新聊天', 'fork'),
        row('copy', '复制', 'copy', { children: [row('copy:title', '复制标题', 'copy'), row('copy:markdown', '复制 Markdown', 'copy'), row('copy:text', '复制纯文本', 'copy'), row('copy:id', '复制聊天标识', 'copy')] }),
        row('window', '在新窗口中打开', 'window'),
        row(record.archivedAt ? 'restore' : 'archive', record.archivedAt ? '取消归档' : '归档', record.archivedAt ? 'restore' : 'archive', { shortcut: formatShortcut(shortcutBindings.archive), disabled: blocked, reason: structuralReason }),
        row('delete', '删除', 'delete', { danger: true, disabled: blocked, reason: structuralReason }),
        sep('project-divider'),
        ...(contextProject ? [{ id: 'project-label', heading: contextProject.name }] : []),
        row('move-to-project', '移到项目', 'move', { disabled: blocked || !folders.length, reason: structuralReason, children: folders }),
        ...(contextProject ? [row('move:', `从“${contextProject.name}”中移除`, 'removeProject', { disabled: blocked, reason: structuralReason })] : []),
        sep('tools-divider'),
        row('chat-tools', '工作台工具', 'tools', { children: [
          row('new-conversation', '新聊天', 'new'), row('model-dialog', '模型与连接', 'tools'),
          ...(preferences.showBottomPanelControl !== false ? [row('bottom-dock', '底部面板', 'bottom')] : []),
          row('collaborate', '任务协作', 'chat'), row('recent-conversations', '最近聊天', 'chat'),
          ...(appState?.activeProjectId ? [sep('environment-divider'), row('edit-environment', '编辑项目环境', 'terminal'),
            ...(headerEnvironment.error ? [{ id: 'environment-error', heading: '无法读取项目环境' }] : []),
            ...(environment?.config.actions || []).map(item => row('environment:' + item.id, item.name, 'terminal', {
              disabled: unavailable || Boolean(environmentRuns[appState.activeProjectId]?.busy) || !environment.trusted || !(item.scripts[environment.platform] || item.scripts.default)?.trim(),
            }))] : []),
        ] }),
      ];
    }
    const entries = [row('rename','重命名','rename',{shortcut:formatShortcut(shortcutBindings.rename)}),row('pin',record.pinned?'取消置顶':'置顶',record.pinned?'unpin':'pin',{shortcut:formatShortcut(shortcutBindings.pin)}),
      row('unread',(kind==='chat'?record.unreadResult:record.unread)?'标记为已读':'标记为未读','unread',{shortcut:formatShortcut(shortcutBindings.unread)})];
    if (kind === 'chat') entries.push(row('project','项目','project',{disabled:unavailable||Boolean(structuralReason),reason:structuralReason,children:[row('move:','未分组','project',{checked:!record.projectId}),...projectChoices('move:',record.projectId)]}),
      sep('s1'),row('fork', '分支到新聊天', 'fork'));
    else entries.push(row('new-chat','新建聊天','new',{disabled:unavailable||Boolean(record.archivedAt)}));
    entries.push(sep('s-attach'),row('attach','附加到当前消息','attach',{disabled:attachDisabled,reason:attachReason,children:attachRows}),
      ...(skillRows.length ? [row('skills','附加技能','skill',{disabled:attachDisabled,reason:attachReason,children:skillRows})] : []),
      sep('s2'),row('copy','复制','copy',{children:kind==='chat'?[row('copy:title','复制标题','copy'),row('copy:markdown','复制 Markdown','copy'),row('copy:text','复制纯文本','copy'),row('copy:id','复制聊天标识','copy')]:[row('copy:title','复制项目名称','copy'),row('copy:path','复制项目路径','copy'),row('copy:id','复制项目标识','copy')]}),
      sep('s3'),row('window','在新窗口中打开','window'),row('open','打开方式','open',{children:kind==='chat'?[row('focus','在主工作台中打开','open',{disabled:unavailable||Boolean(record.archivedAt)}),row('open-default','使用默认应用打开文本副本','open'),row('export','导出为 Markdown / TXT…','open'),row('export-reveal','导出并在文件夹中显示','project')]:[row('focus','在主工作台中打开','open',{disabled:unavailable||Boolean(record.archivedAt)}),row('directory','在资源管理器中打开','project')]}),
      sep('s4'),row(record.archivedAt?'restore':'archive',record.archivedAt?'取消归档':'归档',record.archivedAt?'restore':'archive',{shortcut:formatShortcut(shortcutBindings.archive),disabled:unavailable||Boolean(structuralReason),reason:structuralReason}),
      row('delete','永久删除','delete',{danger:true,disabled:unavailable||Boolean(structuralReason),reason:structuralReason}));
    return entries;
  })();

  const startDraft = (mode, text) => {
    if (prompt.trim() && !window.confirm('用示例替换当前草稿？')) return;
    updateChat(() => ({ mode, draft: text }));
    document.querySelector('textarea[aria-label="输入工作内容"]')?.focus();
  };

  const handleChooseWorkspace = async () => {
    if ((fileDirty || tableDirty || imageDirty) && !window.confirm('当前文件、表格或图片有未保存修改。切换工作区会清空编辑内容，是否继续？')) return;
    try {
      const selected = await window.scodex.chooseWorkspace();
      if (selected) {
        const state = await window.scodex.getAppState();
        await applyProjectState(state);
        showNotice('工作区已切换');
      }
    } catch (error) { showNotice(readableError(error)); }
  };

  const installCodeFile = (file, previous) => {
    const cache = codeHistory.current;
    if (previous?.path) {
      const key = codePathKey(previous.path);
      cache.delete(key);
      if (previous.value === previous.saved && previous.value.length <= 256 * 1024) {
        const state = previous.editor.state.update({ effects: previewSuggestion.of(null) }).state;
        cache.set(key, { ...previous, editor: { state } });
        if (cache.size > 6) cache.delete(cache.keys().next().value);
      }
    }
    const key = codePathKey(file.path), cached = cache.get(key);
    cache.delete(key);
    updateCodeDocument(cached?.hash && cached.hash === file.hash ? cached : newCodeDocument(file));
    setActiveView('files');
  };
  const openCodeFile = async (filePath) => {
    if (codeSaving.current) { showNotice('文件正在保存，请稍候'); return; }
    const previous = codeDocumentRef.current;
    if (previous && previous.saved !== previous.value && !window.confirm('当前文件有未保存修改。放弃修改并打开文件？')) return;
    const token = ++codeLoad.current;
    try {
      const file = await window.scodex.readTextFile(filePath);
      if (token !== codeLoad.current) return;
      if (codeDocumentRef.current !== previous || codeSaving.current) { showNotice('编辑内容有变化，未切换文件'); return; }
      installCodeFile(file, previous);
    } catch (error) { showNotice(readableError(error)); }
  };

  const openWorkspaceFile = async (filePath, { editText = false } = {}) => {
    const extension = filePath.split('.').pop().toLowerCase();
    if (['docx', 'pptx', 'pdf'].includes(extension)) { try { const result = await window.scodex.previewOffice(filePath); setOfficeDocument(result); } catch (error) { showNotice(readableError(error)); } return; }
    if (['xlsx', 'csv', 'tsv'].includes(extension)) { await loadTableFile(filePath); return; }
    if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(extension)) { await loadImageFile(filePath); return; }
    if (extension === 'xlsm') { showNotice('含宏的工作簿请先另存为 XLSX；不会作为文本编辑。'); return; }
    if (editText && codeTextFile(filePath)) { await openCodeFile(filePath); return; }
    await openExternalCodeFile(filePath);
  };
  const openExternalCodeFile = async (filePath) => {
    try {
      const opened = await window.scodex.openExternalFile(filePath);
      showNotice(`已使用${opened?.label || '所选程序'}打开`);
    } catch (error) { showNotice(readableError(error)); }
  };

  const openMessagePath = (path, reference, root = workspaceRoot) => {
    setPanelRequest({ kind: 'files', path, reference, workspaceRoot: root, id: window.crypto.randomUUID() });
    showContentTabs();
  };

  const taskResults = currentChat && !chatDraft && !currentChat.archivedAt && !currentChat.backupImported && composerInWorkspace && workspaceRoot
    ? { conversationId: currentChat.id, messages, revision: taskResultsRevision, onRefresh: refreshTaskResults, onArtifactValidity: markArtifactValidity,
      canAttach: canShareContext, attachmentBusy: storageBusy || attachmentLoading,
      onAttach: (files) => attachTaskResults(files), onFocusComposer: () => focusMainComposer(true),
      onSaveSource: composerProjectId ? (file) => saveProjectSource(file.path, composerProjectId,
        { changeId: file.changeId, conversationId: currentChat.id }) : undefined,
      onBrowse: () => setPanelRequest({ kind: 'files', path: workspaceRoot, reveal: false, scoped: true,
        workspaceRoot, id: window.crypto.randomUUID() }) }
    : null;
  const requestTaskResults = (chatId, root, turnId, path) => {
    setPanelRequest({ kind: 'results', chatId, workspaceRoot: root, turnId, path, id: window.crypto.randomUUID() });
  };
  const openTaskResults = () => {
    if (!taskResults) return;
    requestTaskResults(taskResults.conversationId, workspaceRoot);
    showContentTabs();
  };

  const openFileFromDialog = async () => {
    try {
      const filePath = await window.scodex.chooseFile(CODE_FILTERS);
      if (filePath) await openWorkspaceFile(filePath, { editText: true });
    } catch (error) { showNotice(readableError(error)); }
  };

  const createCodeFile = async () => {
    if (codeSaving.current) { showNotice('文件正在保存，请稍候'); return; }
    const previous = codeDocumentRef.current;
    if (previous && previous.saved !== previous.value && !window.confirm('当前文件有未保存修改，放弃并新建文件？')) return;
    const token = ++codeLoad.current;
    try {
      const file = await window.scodex.createFile('untitled.js');
      if (file) {
        if (token !== codeLoad.current) return;
        if (codeDocumentRef.current === previous && !codeSaving.current) installCodeFile(file, previous);
        else showNotice('文件已创建，保留当前编辑内容');
        await loadDirectory(currentDirectory || workspaceRoot);
      }
    } catch (error) { showNotice(readableError(error)); }
  };

  const saveCodeFile = async () => {
    const draft = codeDocumentRef.current;
    if (!draft || codeSaving.current || (!draft.path && !draft.value)) return;
    codeSaving.current = true;
    setSavingCode(true);
    try {
      const target = draft.path || await window.scodex.chooseSaveFile('untitled.js', CODE_FILTERS);
      if (!target) return;
      if (codeDocumentRef.current?.id !== draft.id) return;
      const saved = await window.scodex.saveTextFile(target, draft.value, draft.hash);
      const latest = codeDocumentRef.current;
      if (latest?.id !== draft.id) return;
      codeHistory.current.delete(codePathKey(saved.path));
      updateCodeDocument({ ...latest, path: saved.path, saved: draft.value, hash: saved.hash });
      await loadDirectory(currentDirectory || workspaceRoot);
      showNotice(latest.value === draft.value ? '文件已保存' : '已保存先前版本，较新的编辑尚未保存');
    } catch (error) { showNotice(readableError(error)); }
    finally { codeSaving.current = false; setSavingCode(false); }
  };

  const toggleCodeSuggestions = (enabled) => {
    if (enabled && (!editorModelRoute.model || !window.confirm(`开启后，输入代码时会将光标附近的有限片段发送给当前模型（${editorModelRoute.model}）。不发送文件路径，也不会自动修改文件。开启自动建议？`))) {
      if (!editorModelRoute.model) showNotice('请先在模型与连接中配置模型');
      return;
    }
    void savePreferences({ editorAutoSuggest: enabled });
  };

  const changeWorkspaceDirectory = async (item) => {
    if (item.directory) {
      await loadDirectory(item.path);
      return;
    }
    const extension = item.name.split('.').pop().toLowerCase();
    if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(extension)) {
      await loadImageFile(item.path);
    } else if (extension === 'xlsm') {
      showNotice('含宏的 XLSM 工作簿暂不支持安全保存；请先另存为 XLSX。');
    } else if (['xlsx', 'csv', 'tsv'].includes(extension)) {
      await loadTableFile(item.path);
    } else {
      await openWorkspaceFile(item.path, { editText: true });
    }
  };

  const getImageDataUrl = (filePath, bytes) => {
    const extension = filePath.split('.').pop().toLowerCase();
    const type = extension === 'jpg' ? 'jpeg' : extension;
    let binary = '';
    const values = new Uint8Array(bytes);
    for (let index = 0; index < values.length; index += 0x8000) {
      binary += String.fromCharCode(...values.subarray(index, index + 0x8000));
    }
    return `data:image/${type};base64,${window.btoa(binary)}`;
  };

  const loadImageFile = async (filePath, { background = false, discard = false } = {}) => {
    const snapshot = editorSnapshotRef.current;
    if (background && (snapshot.imageDirty || snapshot.imagePath?.toLowerCase() !== filePath.toLowerCase())) return;
    if (!background && !discard && snapshot.imageDirty && !window.confirm('图片有未导出修改，放弃并打开图片？')) return;
    const token = ++imageLoadTokenRef.current;
    try {
      const file = await window.scodex.readBinaryFile(filePath);
      const image = new window.Image();
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('无法解码这张图片。')); image.src = getImageDataUrl(file.path, file.content); });
      if (image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('图片尺寸超过4000万像素，暂不编辑。');
      if (token !== imageLoadTokenRef.current || editorSnapshotRef.current.imageStamp !== snapshot.imageStamp) return;
      imageSourceRef.current = image;
      setImageRevision((value) => value + 1); setImagePath(file.path); setImageModified(false);
      setImageRotation(0); setImageBrightness(100); setImageCaption('');
      if (!background) setActiveView('images');
    } catch (error) { showNotice(readableError(error)); }
  };
  imageLoaderRef.current = loadImageFile;
  const useMcpContext = (value) => {
    if (!canShareContext) { showNotice('请先允许项目上下文，再加入MCP资料'); return; }
    const block = '[MCP资料 · ' + value.serverName + ' · ' + value.name + ']\n' + value.notice + (value.truncated ? '\n[本次读取已截断]' : '') + '\n\n' + value.text;
    if ((currentChat?.draft?.length || 0) + block.length + 2 > 64000) { showNotice('当前草稿加上资料超过64000字符，请先缩短草稿或资料'); return; }
    updateChat(chat => ({ draft: [chat.draft, block].filter(Boolean).join('\n\n') }));
    navigateView('assistant');
    showNotice('资料已加入草稿，点击发送后才提交给模型');
  };
  const requestImageHelp = () => {
    if (!canShareContext) { showNotice('请先允许项目访问，再启用AI图片处理'); return; }
    if (imageDirty) { showNotice('请先导出或重置图片修改，再让AI处理'); return; }
    updateChat((chat) => ({ draft: chat.draft || (imagePath ? '请先查看项目图片 ' + imagePath + '，然后按我的要求修改：' : '请查看并处理当前项目的图片：') }));
    navigateView('assistant');
  };

  const openImageFromDialog = async () => {
    try {
      const filePath = await window.scodex.chooseFile(IMAGE_FILTERS);
      if (filePath) await loadImageFile(filePath);
    } catch (error) { showNotice(readableError(error)); }
  };

  const cropImage = () => {
    const canvas = canvasRef.current;
    const { x, y, width, height } = cropValue;
    if (!canvas || ![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1 || x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height) {
      showNotice('裁剪区域超出图片范围。');
      return;
    }
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    source.getContext('2d').drawImage(canvas, x, y, width, height, 0, 0, width, height);
    const stamp = editorSnapshotRef.current.imageStamp;
    const image = new window.Image();
    image.onload = () => {
      if (editorSnapshotRef.current.imageStamp !== stamp) return;
      imageSourceRef.current = image;
      setImageModified(true);
      setImageRevision((value) => value + 1);
      setImageRotation(0);
      setImageBrightness(100);
      setImageCaption('');
      showNotice('裁剪已应用');
    };
    image.src = source.toDataURL('image/png');
  };

  const saveImageAs = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const snapshot = editorSnapshotRef.current;
    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('无法导出图片。');
      const target = await window.scodex.chooseSaveFile(pathBase(imagePath) + '-edited.png', [{ name: 'PNG 图片', extensions: ['png'] }]);
      if (!target) return;
      if (!/\.png$/i.test(target)) throw new Error('导出PNG需要.png扩展名。');
      await window.scodex.saveBinaryFile(target, new Uint8Array(await blob.arrayBuffer()));
      if (editorSnapshotRef.current.imageStamp === snapshot.imageStamp) await loadImageFile(target, { discard: true });
      showNotice('图片已导出为PNG');
    } catch (error) { showNotice(readableError(error)); }
  };

  const openTableFromDialog = async () => {
    try {
      const filePath = await window.scodex.chooseFile(TABLE_FILTERS);
      if (filePath) await loadTableFile(filePath);
    } catch (error) { showNotice(readableError(error)); }
  };

  const normalizeCellValue = (cell) => {
    if (cell.formula) return `=${cell.formula}`;
    if (cell.value && typeof cell.value === 'object') {
      if ('text' in cell.value) return String(cell.value.text ?? '');
      if ('richText' in cell.value) return cell.value.richText.map((part) => part.text).join('');
      if ('hyperlink' in cell.value) return String(cell.value.text || cell.value.hyperlink);
      return '';
    }
    return cell.value == null ? '' : String(cell.value);
  };

  const loadTableFile = async (filePath, { background = false } = {}) => {
    if (tableSavingRef.current) return;
    const snapshot = editorSnapshotRef.current;
    if (background && (snapshot.tableDirty || snapshot.tablePath?.toLowerCase() !== filePath.toLowerCase())) return;
    if (!background && tableDirty && !window.confirm('表格有未保存修改，放弃并打开另一个表格？')) return;
    const token = ++tableLoadTokenRef.current;
    try {
      const file = await window.scodex.readBinaryFile(filePath);
      const kind = filePath.toLowerCase().endsWith('.csv') || filePath.toLowerCase().endsWith('.tsv') ? 'csv' : 'xlsx';
      let sheets, loadedWorkbook = null;
      if (kind === 'csv') {
        const text = new TextDecoder('utf-8').decode(file.content);
        const rows = parseCsv(text, file.path.toLowerCase().endsWith('.tsv') ? '\t' : ',');
        sheets = [{ name: pathBase(filePath), rows, rowCount: rows.length, columnCount: Math.max(1, ...rows.map((row) => row.length)) }];
      } else {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(new Uint8Array(file.content));
        loadedWorkbook = workbook;
        sheets = workbook.worksheets.map((sheet) => {
          const rowCount = Math.max(sheet.rowCount, 1);
          const columnCount = Math.max(sheet.columnCount, 1);
          const rows = [];
          for (let rowIndex = 1; rowIndex <= rowCount; rowIndex += 1) {
            const values = [];
            for (let columnIndex = 1; columnIndex <= columnCount; columnIndex += 1) values.push(normalizeCellValue(sheet.getCell(rowIndex, columnIndex)));
            rows.push(values);
          }
          return { name: sheet.name, rows, rowCount, columnCount };
        });
      }
      const latest = editorSnapshotRef.current;
      if (tableLoadTokenRef.current !== token || latest.tablePath !== snapshot.tablePath || latest.tableSheets !== snapshot.tableSheets || latest.tableDirty !== snapshot.tableDirty) return;
      workbookRef.current = loadedWorkbook;
      tableHashRef.current = file.hash;
      setTablePath(file.path);
      setTableKind(kind);
      setTableSheets(sheets);
      setActiveSheetIndex(0);
      setTableDirty(false);
      if (!background) {
        if (tabsHideChat()) {
          savePreferences({ browserPanelOpen: false, browserPanelExpanded: false });
        } else if (browserExpanded) {
          savePreferences({ browserPanelExpanded: false });
        }
        setActiveView('tables');
      }
    } catch (error) { showNotice(readableError(error)); }
  };

  tableLoaderRef.current = loadTableFile;

  const openTableSummary = async () => {
    if (tableDirty || !tablePath || tableKind !== 'xlsx') return;
    const snapshot = editorSnapshotRef.current;
    try {
      const source = await window.scodex.getSpreadsheetSummarySource(tablePath);
      const latest = editorSnapshotRef.current;
      if (latest.tableDirty || latest.tablePath !== snapshot.tablePath || latest.tableSheets !== snapshot.tableSheets) return;
      if (!source.worksheets.length) throw Error('源工作簿中没有工作表。');
      setTableSummary({ ...source, selectedSheet: currentSheet?.name });
    } catch (error) { showNotice(readableError(error)); }
  };
  const closeTableSummary = () => {
    setTableSummary(null);
    requestAnimationFrame(() => tableSummaryTrigger.current?.focus());
  };

  const requestTableHelp = () => {
    if (!canShareContext) { showNotice('请先允许项目访问，再启用 AI 表格处理'); return; }
    if (tableDirty) { showNotice('请先保存表格，再让 AI 读取和修改'); return; }
    updateChat((chat) => ({ draft: chat.draft || (tablePath ? '请先读取项目表格 ' + tablePath + '，然后按我的要求修改：' : '请在当前项目中新建一个 Excel 表格：') }));
    navigateView('assistant');
  };

  const setCellValue = (rowIndex, columnIndex, value) => {
    if (!currentSheet || tableSavingRef.current) return;
    setTableSheets((sheets) => sheets.map((sheet, sheetIndex) => {
      if (sheetIndex !== activeSheetIndex) return sheet;
      const rows = sheet.rows.map((row) => [...row]);
      while (rows.length <= rowIndex) rows.push(Array(sheet.columnCount).fill(''));
      while (rows[rowIndex].length <= columnIndex) rows[rowIndex].push('');
      rows[rowIndex][columnIndex] = value;
      return { ...sheet, rows, rowCount: Math.max(sheet.rowCount, rows.length), columnCount: Math.max(sheet.columnCount, columnIndex + 1) };
    }));
    if (workbookRef.current && tableKind === 'xlsx') {
      const cell = workbookRef.current.worksheets[activeSheetIndex].getCell(rowIndex + 1, columnIndex + 1);
      if (typeof value === 'string' && value.startsWith('=')) cell.value = { formula: value.slice(1) };
      else if (value === '') cell.value = null;
      else if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) cell.value = Number(value);
      else cell.value = value;
    }
    setTableDirty(true);
  };

  const saveTable = async ({ asCopy = false } = {}) => {
    if (!currentSheet || !tableDirty || tableSavingRef.current) return;
    tableSavingRef.current = true;
    setTableSaving(true);
    const token = ++tableLoadTokenRef.current;
    try {
      const replace = Boolean(tablePath && !asCopy);
      const extension = tableKind === 'xlsx' ? 'xlsx' : /\.tsv$/i.test(tablePath) ? 'tsv' : 'csv';
      const name = tablePath ? pathBase(tablePath) + '-副本' : 'table';
      const target = replace ? tablePath : await window.scodex.chooseSaveFile(name + '.' + extension, tableKind === 'xlsx' ? [{ name: 'Excel 工作簿', extensions: ['xlsx'] }] : [{ name: 'CSV / TSV', extensions: ['csv', 'tsv'] }]);
      if (!target || tableLoadTokenRef.current !== token) return;
      if (tableKind === 'xlsx' ? !/\.xlsx$/i.test(target) : !/\.(csv|tsv)$/i.test(target)) throw new Error('文件扩展名需要与当前表格格式一致。');
      const expectedHash = replace ? tableHashRef.current : null;
      if (replace && !expectedHash) throw new Error('保存基线已失效。请另存为新文件，或重新打开原文件。');
      let saved;
      if (tableKind === 'csv') {
        const delimiter = target.toLowerCase().endsWith('.tsv') ? '\t' : ',';
        saved = await window.scodex.saveTextFile(target, stringifyCsv(currentSheet.rows, delimiter), expectedHash);
      } else {
        const buffer = await workbookRef.current.xlsx.writeBuffer();
        if (tableLoadTokenRef.current !== token) return;
        saved = await window.scodex.saveBinaryFile(target, new Uint8Array(buffer), expectedHash);
      }
      if (tableLoadTokenRef.current !== token) return;
      tableHashRef.current = saved.hash;
      setTablePath(saved.path);
      setTableDirty(false);
      const directory = editorSnapshotRef.current.currentDirectory;
      if (!replace && directory) {
        void window.scodex.listDirectory(directory).then(result => {
          if (editorSnapshotRef.current.currentDirectory === result.directory) setFileEntries(result.items);
        }).catch(() => {});
      }
      showNotice('表格已保存');
    } catch (error) {
      if (tableLoadTokenRef.current === token) showNotice(readableError(error));
    } finally {
      tableSavingRef.current = false;
      setTableSaving(false);
    }
  };

  const addTableRow = () => {
    if (!currentSheet) return;
    const rows = [...currentSheet.rows, Array(currentSheet.columnCount).fill('')];
    setTableSheets((sheets) => sheets.map((sheet, index) => index === activeSheetIndex ? { ...sheet, rows, rowCount: rows.length } : sheet));
    if (workbookRef.current && tableKind === 'xlsx') workbookRef.current.worksheets[activeSheetIndex].addRow(Array(currentSheet.columnCount).fill(''));
    setTableDirty(true);
  };

  const addTableColumn = () => {
    if (!currentSheet) return;
    const rows = currentSheet.rows.map((row) => [...row, '']);
    setTableSheets((sheets) => sheets.map((sheet, index) => index === activeSheetIndex ? { ...sheet, rows, columnCount: sheet.columnCount + 1 } : sheet));
    if (workbookRef.current && tableKind === 'xlsx') workbookRef.current.worksheets[activeSheetIndex].getColumn(currentSheet.columnCount + 1).values = [];
    setTableDirty(true);
  };

  const addTableSheet = () => {
    if (!workbookRef.current) {
      showNotice('CSV 只有一个工作表；可新建 XLSX 工作簿使用多工作表。');
      return;
    }
    const name = `Sheet ${workbookRef.current.worksheets.length + 1}`;
    const sheet = workbookRef.current.addWorksheet(name);
    sheet.addRow(['']);
    const rows = workbookRef.current.worksheets.map((item) => {
      const rowCount = Math.max(item.rowCount, 1);
      const columnCount = Math.max(item.columnCount, 1);
      return { name: item.name, rowCount, columnCount, rows: Array.from({ length: rowCount }, (_, r) => Array.from({ length: columnCount }, (_, c) => normalizeCellValue(item.getCell(r + 1, c + 1)))) };
    });
    setTableSheets(rows);
    setActiveSheetIndex(rows.length - 1);
    setTableDirty(true);
  };

  const selectSkill = (skill, { toggle = true, useDefaultPrompt = false } = {}) => {
    if (!enabledSkills.some((item) => item.id === skill?.id)) { showNotice('此技能已停用，请在插件设置中启用'); return false; }
    if (!canShareContext) { showNotice('当前为仅对话权限，请先通过输入框左下角更改权限'); return false; }
    setActiveSkill((current) => toggle && current?.id === skill.id ? null : skill);
    if (useDefaultPrompt && skill.defaultPrompt) {
      setPrompt(current => current.trim() ? current + '\n' + skill.defaultPrompt : skill.defaultPrompt);
      setActiveView('assistant');
    }
    showNotice(toggle && activeSkill?.id === skill.id ? '已取消本轮技能' : '本轮已选择：' + skillDisplayName(skill));
    return true;
  };

  const attachFilePath = async (requestedPath) => {
    if (!canShareContext) { showNotice('仅对话权限下不能附加本机内容'); return false; }
    const filePath = requestedPath || await window.scodex.chooseFile(CODE_FILTERS);
    if (!filePath) return false;
    if (/\.(png|jpe?g|webp|bmp|gif|ico|pdf|docx?|xlsx?|pptx?|zip|7z|rar|exe|dll)$/i.test(filePath)) throw new Error('此处附加文本或代码文件；图片和表格请使用对应工具，PDF 等二进制文件暂不支持作为文本附件。');
    const file = activeFile === filePath ? { path: activeFile, content: editorValue } : await window.scodex.readTextFile(filePath);
    if (file.content.includes('\u0000')) throw new Error('该文件不是可直接附加的 UTF-8 文本。');
    attachFileContext({ path: file.path, kind: 'file', content: file.content,
      fileContextMeta: { kind: 'file', sourceResolved: Boolean(file.content.trim()), truncated: false } });
    setActiveView('assistant');
    showNotice('文件内容仅在发送时提交给当前模型');
    return true;
  };

  const addFileContext = async () => {
    try {
      await attachFilePath(activeFile);
    } catch (error) { showNotice(readableError(error)); }
  };

  const addTableContext = () => {
    if (!canShareContext) { showNotice('仅对话权限下不能附加表格内容'); return; }
    if (!currentSheet) return;
    const rows = currentSheet.rows.slice(0, 200).map((row) => row.slice(0, 50));
    const truncated = currentSheet.rowCount > 200 || currentSheet.columnCount > 50
      || currentSheet.rows.length > 200 || currentSheet.rows.some(row => row.length > 50);
    const hasTableData = rows.some(row => row.some(value => value !== null && value !== undefined && String(value).trim()));
    const content = `工作表：${currentSheet.name}；原表 ${currentSheet.rowCount} 行 × ${currentSheet.columnCount} 列。\n以下为当前编辑状态的快照（最多 200 行 × 50 列，超出部分未附加）：\n${stringifyCsv(rows)}`;
    attachFileContext({ path: tablePath || '未保存表格.csv', content, kind: 'table', truncated,
      fileContextMeta: { kind: 'table', sourceResolved: hasTableData && !truncated, truncated } });
    setActiveView('assistant');
    setSendMode('office');
    showNotice('表格快照已附加，发送消息时才提交给模型');
  };

  const setDraftContext = (context) => {
    if (!context || !canShareContext) return false;
    const previous = composerSnapshotRef.current?.value.fileContext;
    if (previous && !window.confirm(`替换待发送的「${attachedContextName(previous)}」？`)) return false;
    attachFileContext(context);
    return true;
  };

  const activeComposerId = () => chatDraftRef.current?.id || libraryRef.current?.activeId;
  const withDraftAttachment = async (read, apply) => {
    if (!canShareContext) return false;
    const key = screenshotDraft;
    const generation = attachmentGeneration.current;
    const target = { chatId: key.chatId, isCurrent: () => currentDraftKey.current === key
      && generation === attachmentGeneration.current && activeComposerId() === key.chatId && !storageBusyRef.current };
    if (!target.chatId || !target.isCurrent() || attachmentReading.current || loadingDraftRef.current === key) return false;
    loadingDraftRef.current = key;
    setLoadingDraftKey(key);
    try {
      const result = await read(target);
      return target.isCurrent() && await apply(result, target);
    } finally {
      if (loadingDraftRef.current === key) { loadingDraftRef.current = null; setLoadingDraftKey(null); }
    }
  };

  const addFolderContext = (folder) => receiveChatDrop([{ kind: 'folder', path: folder.directory,
    name: folder.directory.split(/[\\/]/).filter(part => part && !/^[A-Za-z]:$/u.test(part)).at(-1) || '根目录', allowSkill: false }]);

  const addChatContext = (id, query) => setDraftContext(chatContextExcerpt(
    libraryRef.current?.conversations.find(chat => chat.id === id && chat.id !== activeComposerId()), chatSearchPattern(query)));

  const closeComposerCapture = () => {
    setWindowPicker(null);
    setComposerCapture(null);
    requestAnimationFrame(() => composerInputRef.current?.focus({ preventScroll: true }));
  };
  const attachComposerCapture = file => withDraftAttachment(() => file,
    (value, target) => attachChatFiles([value], target, { preservePng: composerCapture?.kind === 'sketch' }));

  const selectComposerCommand = (kind) => {
    if (kind === 'plan') {
      sendMessage('/plan').catch(error => showNotice(readableError(error)));
      return;
    }
    setPrompt('');
    if (kind === 'model' || kind === 'reasoning') {
      const picker = executionPickerRef.current;
      if (!picker) return;
      picker.open = true;
      const depth = kind === 'reasoning' && picker.querySelector('[aria-label="回答深度"]');
      if (depth) {
        depth.closest('details').open = true;
        depth.focus();
      } else picker.querySelector('input[type="search"]')?.focus({ preventScroll: true });
    } else if (kind === 'plugins') {
      navigateView('plugins');
    } else if (kind === 'memory') {
      setSettingsSection({ id: 'learning' });
      navigateView('settings');
    } else setComposerCommandRequest({ conversationId: currentChat?.id, kind });
  };

  const addWorkbenchContext = async () => {
    try {
      await withDraftAttachment(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (currentDraftKey.current !== screenshotDraft) return null;
        return window.scodex.captureWorkbench();
      }, (bytes, target) => bytes && attachChatFiles([new File([bytes], 'Scodex 工作台截图.jpg', { type: 'image/jpeg' })], target));
    } catch (error) { showNotice(readableError(error)); }
  };

  const prepareContextTarget = async (kind, id) => {
    if (!canShareContext) throw Error('当前为仅对话权限，请先更改权限。');
    if (storageBusyRef.current || attachmentLoading || attachmentReading.current) throw Error('请等待当前附件或存储操作完成。');
    const current = libraryRef.current;
    const chat = kind === 'chat' ? current?.conversations.find((item) => item.id === id) : null;
    const project = kind === 'project' ? appState?.projects?.find((item) => item.id === id)
      : appState?.projects?.find((item) => item.id === chat?.projectId);
    if (kind === 'chat' && (!chat || chat.archivedAt)) throw Error('请先恢复已归档或已删除的聊天。');
    if (kind === 'project' && (!project || project.archivedAt)) throw Error('请先恢复已归档或已删除的项目。');
    if (project?.archivedAt) throw Error('请先恢复聊天所属项目。');
    if (chat && [...activeRequestsRef.current.values()].some((request) => request.conversationId === chat.id)) throw Error('请先停止此聊天任务，再附加内容。');

    let selectedProjectId = appState?.activeProjectId;
    if (project && project.id !== appState?.activeProjectId) {
      if ((fileDirty || tableDirty || imageDirty) && !window.confirm('当前项目有未保存编辑。切换项目会清空编辑内容，是否继续？')) throw Error('已取消项目切换。');
      const state = await window.scodex.selectProject(project.id);
      if (state.activeProjectId !== project.id) throw Error('目标项目切换未完成。');
      selectedProjectId = state.activeProjectId;
      await applyProjectState(state);
    }
    if (chat) setChatDraft(null);
    if (chat && libraryRef.current?.activeId !== chat.id) {
      setLibrary((currentLibrary) => currentLibrary ? ({ ...currentLibrary, activeId: chat.id,
        conversations: currentLibrary.conversations.map((item) => item.id === chat.id ? { ...item, unreadResult: false } : item) }) : currentLibrary);
    }
    setActiveView('assistant');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const activeChat = libraryRef.current?.conversations.find((item) => item.id === libraryRef.current.activeId);
    const targetProjectId = chat?.projectId || project?.id || '';
    if (kind === 'chat' && activeChat?.id !== id) throw Error('目标聊天切换未完成。');
    if (project && selectedProjectId !== project.id) throw Error('目标项目切换未完成。');
    return { chat: kind === 'chat' ? chat : activeChat, project: appState?.projects?.find((item) => item.id === targetProjectId) || project || null };
  };

  const attachSelectedFile = async (filters) => {
    const filePath = await window.scodex.chooseFile(filters);
    if (!filePath) return false;
    const selected = await window.scodex.readBinaryFile(filePath);
    const name = filePath.split(/[\\/]/).pop() || 'attachment';
    const file = new File([selected.content], name, { type: chatAttachmentMimeType(name) });
    await attachChatFiles([file]);
    return true;
  };

  const attachWorkspaceFile = (filePath) => withDraftAttachment(() => window.scodex.readBinaryFile(filePath), (selected, target) => {
    const name = selected.path.split(/[\\/]/).pop() || 'attachment';
    return attachChatFiles([new File([selected.content], name, { type: chatAttachmentMimeType(name) })], target);
  });

  const saveProjectSource = async (target, projectId, proof) => {
    await window.scodex.addProjectSource({ target, projectId, proof });
    showNotice('已加入项目资料');
  };
  const attachProjectSource = (entry) => withDraftAttachment(
    () => window.scodex.readProjectSource({ projectId: composerProjectId, id: entry.id }),
    (selected, target) => {
      const name = selected.path.split(/[\\/]/).pop();
      return attachChatFiles([new File([selected.content], name, { type: chatAttachmentMimeType(name) })], target, { requireReadable: true });
    });
  const attachTaskResults = (files) => withDraftAttachment(async (target) => {
    const added = [];
    const issues = [];
    for (const file of files) {
      if (!target.isCurrent()) break;
      let notice = '';
      let attached = false;
      try {
        const selected = await window.scodex.readTaskResultAttachment(file.path, workspaceRoot);
        if (!target.isCurrent()) break;
        const localFile = new File([selected.content], file.name, { type: chatAttachmentMimeType(selected.path) });
        attached = await attachChatFiles([localFile], target, { requireReadable: true, notify: message => { notice = message; } });
      } catch (error) {
        notice = readableError(error);
      }
      if (!target.isCurrent()) break;
      if (attached) added.push(file.key);
      if (notice || !attached) issues.push({ key: file.key, label: file.relative, text: notice || '附件已取消。' });
    }
    return { added, issues };
  }, result => result);

  const changeContextPermission = async (value) => {
    const saved = await savePreferences({ contextAccess: value });
    if (!saved) return false;
    if (saved.contextAccess === 'chat-only') { setFileContext(null); setImageAttachments([]); setActiveSkill(null); }
    showNotice(saved.contextAccess === 'chat-only' ? '已切换为仅对话，不提交本机附件或技能' : '已允许选择本机内容');
    return true;
  };

  const changePermissionMode = async (mode, scopedProject = alternateDraftProject) => {
    const saved = await window.scodex.setPermissionMode(mode, scopedProject ?? undefined);
    if (scopedProject !== null) {
      if (chatDraftRef.current?.projectId === scopedProject) setChatDraftSettings({ ...saved, projectId: scopedProject });
      return;
    }
    setAgentSettings(saved.agentSettings);
    setAppState((current) => current ? { ...current, ...saved } : current);
  };

  const attachChatImages = async (files) => {
    return attachChatFiles(files);
  };

  const attachChatFiles = async (files, draftTarget = null, { notify = showNotice, requireReadable = false, selectionOrders = [], preservePng = false } = {}) => {
    const targetId = activeComposerId();
    const generation = attachmentGeneration.current;
    const validTarget = () => Boolean(targetId && targetId === activeComposerId()
      && targetId === composerSnapshotRef.current?.id && generation === attachmentGeneration.current && (!draftTarget
        || (draftTarget.chatId === targetId && draftTarget.isCurrent())));
    if (!validTarget()) return false;
    if (!canShareContext) { notify('当前为仅对话权限，请先更改权限'); return false; }
    if (storageBusyRef.current) { notify('请等待聊天存储更新完成'); return false; }
    const selected = Array.from(files || [], file => ({ file, kind: isVideoFile(file) ? 'video'
      : ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ? 'image' : 'file' }));
    if (!selected.length) return false;
    const waiting = [...attachmentJobs.current.values(), ...selected];
    const composer = composerSnapshotRef.current.value;
    const otherFiles = waiting.filter(item => item.kind === 'file').map(item => item.file);
    const waitingVideos = waiting.filter(item => item.kind === 'video').length;
    const reservedFrames = item => item.kind === 'video' ? item.frameLimit ?? 1 : item.kind === 'image' ? 1 : 0;
    if (composer.attachments.length + otherFiles.length + waitingVideos > 10) {
      notify('每条消息最多附加 10 个文件（含视频）。');
      return false;
    }
    if (composer.attachments.filter(item => item.kind === 'video').length + waitingVideos > videoFormat.MAX_CHAT_VIDEOS) {
      notify(`每条消息最多附加 ${videoFormat.MAX_CHAT_VIDEOS} 段视频。`);
      return false;
    }
    if (composer.imageAttachments.length + videoFormat.countVideoFrames(composer.attachments)
      + waiting.reduce((sum, item) => sum + reservedFrames(item), 0) > MAX_CHAT_IMAGES) {
      notify(`图片和视频采样帧合计最多 ${MAX_CHAT_IMAGES} 张。`);
      return false;
    }
    if (otherFiles.some((file) => file.size > 8 * 1024 * 1024)) { notify('单个文件不能超过 8 MB。'); return false; }
    const bytes = [...composer.attachments.filter(item => item.kind !== 'video'), ...otherFiles].reduce((sum, item) => sum + item.size, 0);
    if (bytes > 20 * 1024 * 1024) { notify('本条消息的附件总量不能超过 20 MB。'); return false; }
    const results = selected.map(({ file, kind }, index) => {
      const order = selectionOrders[index] ?? attachmentSequence.current++;
      const job = { id: crypto.randomUUID(), name: file.name, file, kind, reading: false, order,
        ...(kind === 'video' ? { controller: new AbortController() } : {}) };
      const completion = new Promise((resolve) => { job.resolve = resolve; });
      attachmentJobs.current.set(job.id, job);
      attachmentParseTail.current = attachmentParseTail.current.then(async () => {
        const queued = () => attachmentJobs.current.get(job.id) === job;
        const active = () => queued() && !storageBusyRef.current && validTarget();
        const startedFile = job.file;
        let added = false;
        try {
          if (!active()) return;
          job.reading = true;
          publishAttachmentJobs();
          let record;
          if (kind === 'image') {
            record = await Promise.race([prepareChatImage(startedFile, { preservePng }), completion]);
          } else if (kind === 'video') {
            const draft = composerSnapshotRef.current.value;
            const reserved = [...attachmentJobs.current.values()].reduce((sum, item) => sum + (item === job ? 0 : reservedFrames(item)), 0);
            job.frameLimit = Math.min(videoFormat.MAX_CHAT_VIDEO_FRAMES,
              MAX_CHAT_IMAGES - draft.imageAttachments.length - videoFormat.countVideoFrames(draft.attachments) - reserved);
            if (job.frameLimit < 1) throw new Error('图片和视频采样帧合计最多 20 张。');
            record = await prepareChatVideo(startedFile, { signal: job.controller.signal, maxFrames: job.frameLimit,
              requestedTimes: videoFormat.requestedVideoTimes(prompt) });
            if (active() && window.scodex.recognizeChatVideoFrames) {
              try {
                const texts = await window.scodex.recognizeChatVideoFrames(record.frames.map(frame => frame.dataUrl));
                record = { ...record, ocrStatus: texts.some(Boolean) ? 'read' : 'empty',
                  frames: record.frames.map((frame, index) => ({ ...frame, ...(texts[index] && { ocr: texts[index] }) })) };
              } catch { record = { ...record, ocrStatus: 'unavailable' }; }
            }
          } else {
            const data = await Promise.race([startedFile.arrayBuffer(), completion]);
            if (!active()) return;
            // Keep IPC parses serial even if the user removes a file already in the worker.
            [record] = await window.scodex.prepareChatAttachments([{ name: job.name, mimeType: startedFile.type, data: new Uint8Array(data) }],
              composerSnapshotRef.current.value.attachments);
          }
          if (!active() || !record) return;
          if (requireReadable && kind === 'file' && !record.parsed) {
            notify(record.parseMessage || '未能提取正文。');
            return;
          }
          attachmentSelectionOrders.current.set(record, job.order);
          const draft = composerSnapshotRef.current.value;
          if (kind === 'image') {
            draft.imageAttachments = [...draft.imageAttachments, record];
            setImageAttachments((current) => [...current, record]);
          } else {
            draft.attachments = [...draft.attachments, record];
            setAttachments((current) => [...current, record]);
            if (kind === 'file' && !record.parsed) notify(`${record.name} 未能提取正文：${record.parseMessage || '请查看附件提示'}`);
            else if (kind === 'file' && record.truncated) notify('正文只提取了部分内容。');
          }
          added = true;
        } catch (error) {
          if (active()) notify(formatChatAttachmentError(error));
        } finally {
          if (queued()) {
            attachmentJobs.current.delete(job.id);
            job.file = null;
            job.resolve(added);
            publishAttachmentJobs();
          }
        }
      });
      return completion;
    });
    publishAttachmentJobs();
    return (await Promise.all(results)).some(Boolean);
  };

  const analyzeChatMedia = async kind => {
    const target = activeComposerId(), scope = composerSnapshotRef.current?.scope;
    const generation = attachmentGeneration.current;
    const startMs = videoFormat.requestedVideoTimes(prompt)[0] ?? 0;
    const result = await window.scodex.chooseChatMediaAnalysis(kind, { startMs });
    if (!result || target !== activeComposerId() || scope !== composerSnapshotRef.current?.scope
      || generation !== attachmentGeneration.current) return;
    if (result.text) {
      await attachChatFiles([new File([result.text], result.name, { type: kind === 'ocr' ? 'text/plain' : 'text/vtt' })]);
    } else {
      showNotice({ 'no-track': '该媒体没有可转写的音轨。', 'no-speech': '指定片段未检测到语音。', 'no-text': '图片中未识别到文字。' }[result.status]);
    }
  };

  const receiveChatDrop = async (items) => {
    if (!canShareContext) { showNotice('当前为仅对话权限，请先更改权限'); return; }
    if (storageBusyRef.current) { showNotice('请等待聊天存储更新完成'); return; }
    const chatId = activeComposerId();
    const snapshot = composerSnapshotRef.current;
    if (!chatId || snapshot?.id !== chatId) { showNotice('请先打开或新建聊天，再添加附件。'); return; }
    const hasFolders = items.some(item => item.kind === 'folder');
    const canAttachFolders = ![...activeRequestsRef.current.values()].some(request => request.conversationId === chatId);
    if (hasFolders && !canAttachFolders) showNotice('当前任务仍在运行，请结束后再添加文件夹附件。');
    const currentFolders = snapshot.value.folderAttachments.filter(item => item.chatId === chatId);
    const seenPaths = new Set(currentFolders.map(item => String(item.path).toLocaleLowerCase()));
    const accepted = [];
    const files = [];
    const selectionOrders = [];
    let folderLimit = false;
    for (const item of items) {
      if (item.kind === 'file') {
        files.push(item.file);
        selectionOrders.push(attachmentSequence.current++);
        continue;
      }
      if (!canAttachFolders) continue;
      let folderPath = item.path;
      try { if (item.file) folderPath = window.scodex.getPathForFile(item.file); } catch {}
      if (!folderPath) {
        showNotice('无法取得拖入文件夹的本机路径，请从文件管理器重新拖入。');
        continue;
      }
      const key = String(folderPath).toLocaleLowerCase();
      if (seenPaths.has(key)) continue;
      if (currentFolders.length + accepted.length >= 10) { folderLimit = true; continue; }
      const record = { id: window.crypto.randomUUID(), chatId, path: folderPath, name: item.name, ...(item.allowSkill === false ? { allowSkill: false } : {}) };
      attachmentSelectionOrders.current.set(record, attachmentSequence.current++);
      seenPaths.add(key);
      accepted.push(record);
    }
    if (accepted.length) {
      snapshot.value.folderAttachments = [...snapshot.value.folderAttachments, ...accepted];
      setFolderAttachments(items => [...items, ...accepted]);
    }
    if (folderLimit) showNotice('每条消息最多添加 10 个文件夹。');
    if (files.length) await attachChatFiles(files, null, { selectionOrders });
  };

  const fileDrag = (event, type) => {
    const hasFiles = Array.from(event.dataTransfer?.types || []).includes('Files');
    if (!hasFiles && !(type === 'leave' && dragDepth.current)) return;
    event.preventDefault(); event.stopPropagation();
    if (type === 'enter') { dragDepth.current++; setFileDragActive(true); }
    if (type === 'over') {
      const running = [...activeRequestsRef.current.values()].some(request => request.conversationId === activeComposerId());
      event.dataTransfer.dropEffect = canShareContext && !storageBusyRef.current && !running ? 'copy' : 'none';
    }
    if (type === 'leave') { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setFileDragActive(false); }
    if (type === 'drop') {
      dragDepth.current = 0; setFileDragActive(false);
      const showDropError = error => showNotice(formatChatAttachmentError(error, 'drop'));
      try {
        const dropped = classifyDroppedItems(event.dataTransfer.items, event.dataTransfer.files);
        void receiveChatDrop(dropped).catch(showDropError);
      } catch (error) { showDropError(error); }
    }
  };

  const withdrawSteering = async (message) => {
    const { requestId, id: steeringId } = message.steering;
    const request = activeRequestsRef.current.get(requestId);
    const entry = request?.steeringItems.get(steeringId);
    if (!entry?.ready || entry.dispatching || entry.withdrawing) return;
    entry.withdrawing = true;
    setLiveRequests([...activeRequestsRef.current.values()]);
    try {
      const removed = entry.locallyQueued || await window.scodex.withdrawSteering({ requestId, conversationId: request.conversationId, steeringId });
      if (!removed) throw Error('补充已离开待发送队列，无法撤回。');
      request.steeringItems.delete(steeringId);
      updateChat(chat => ({ messages: chat.messages.filter(item => item.steering?.id !== steeringId),
        queuedMessages: (chat.queuedMessages || []).filter(item => item.id !== steeringId) }), request.conversationId);
      showNotice('已撤回补充');
    } catch (error) {
      showNotice(readableError(error));
    } finally {
      entry.withdrawing = false;
      if (request.steeringTerminal && request.steeringItems.has(steeringId)) {
        entry.deferred = true;
        settleRequestSteering(request, request.steeringTerminal);
      }
      setLiveRequests([...activeRequestsRef.current.values()]);
    }
  };

  const formatAttachedContext = (context) => context ? `${attachedContextLabel(context)}：${context.path}\n${context.content}` : '';

  const sendMessage = async (message = prompt, retryContent = null, targetId = null, replayAction = null, handoff = null, goalExecution = null, workflow = null, resumeMessageId, submission = {}) => {
    const explicitResume = resumeMessageId !== undefined;
    if (roleConfirmRef.current) {
      if (explicitResume) throw Error('请先处理当前的角色确认，再继续原任务。');
      return;
    }
    let resuming = explicitResume;
    if (!explicitResume && !replayAction && !handoff && !goalExecution && !workflow && String(message || '').trim() === '/compact') {
      showNotice('聊天上下文会自动压缩。');
      return;
    }
    if (workflowBusyRef.current && !workflow) throw Error('正在提交工作流，请稍候。');
    const detached = Boolean(targetId);
    if (!detached && (draftOptimization.isWorking() || loadingDraftRef.current === screenshotDraft)) return;
    if (!detached && (submittingDraft.current || (chatDraft && chatDraft.id !== chatDraftRef.current?.id))) return;
    const newDraft = !detached ? chatDraftRef.current : null;
    const targetChat = newDraft || libraryRef.current?.conversations.find(c=>c.id === (targetId || libraryRef.current.activeId));
    if (!targetChat || targetChat.archivedAt) throw Error('聊天不可用，请先恢复归档。');
    const pendingFolderAttachments = !detached ? folderAttachments.filter(item => item.chatId === targetChat.id) : [];
    const activeRequest = [...activeRequestsRef.current.values()].find((request) => request.conversationId === targetChat.id);
    if (!detached && !retryContent && !replayAction && !handoff && !goalExecution && !workflow && !resuming && String(message || '').trim() === '/plan') {
      if (pendingFolderAttachments.length) throw Error('请先发送或移除文件夹附件，再切换计划模式。');
      if (activeRequest) throw Error('请在当前回复结束后切换计划模式。');
      if (storageBusyRef.current) throw Error('请在聊天记录保存后切换计划模式。');
      updateChat(chat => ({ planMode: !chat.planMode, draft: '', draftOutputKind: undefined }), targetChat.id);
      return;
    }
    if (!targetId && !retryContent && !replayAction && !handoff && !goalExecution && !workflow && !activeRequest && String(message || '').trim() === '/confetti') {
      if (preferences.confettiEffects !== true) { showNotice('请先在常规设置中启用彩纸礼炮。'); return; }
      if (imageAttachments.length || attachments.length || fileContext || pendingFolderAttachments.length) { showNotice('请移除附件后再使用彩纸礼炮。'); return; }
      updateChat(() => ({ draft: '', draftOutputKind: undefined }), targetChat.id);
      previewConfetti();
      return;
    }
    if (resuming && activeRequest) throw Error('当前聊天仍有任务在运行或收尾，暂不能再次续接。');
    if (workflow && activeRequest) throw Error('此聊天仍在运行，待发送内容已保留。');
    if (workflow?.queueItem && targetChat.queuedMessages?.[0]?.id !== workflow.queueItem.id) throw Error('待发送队列已变化。');
    if (activeRequest && !replayAction && !handoff && !goalExecution) {
      if (pendingFolderAttachments.length) throw Error('当前任务仍在运行；请等它结束后再发送文件夹附件。');
      const steeringText = String(message || '').trim();
      const steeringImages = detached ? [] : imageAttachments;
      const steeringAttachments = detached ? [] : attachments;
      const attachedContext = detached ? null : fileContext;
      const steeringContext = attachedContext ? formatAttachedContext(attachedContext) : '';
      const steeringContextMeta = attachedContext?.fileContextMeta;
      if (!(steeringText || steeringImages.length || steeringAttachments.length || steeringContext)) return;
      if (isContinuationCommand(steeringText) && !steeringImages.length && !steeringAttachments.length && !steeringContext) {
        const id = window.crypto.randomUUID(), createdAt = new Date().toISOString();
        if (!detached) revealFollowUpRef.current = { chatId: targetChat.id, id };
        setMessages(items => items.flatMap(item => item.id === activeRequest.requestId
          ? [{ id, role: 'user', createdAt, content: steeringText, resumeCommand: true, resumeWhileRunning: true,
            timelineAnchor: captureTranscriptAnchor(item) }, item] : [item]), targetChat.id);
        updateChat(chat => chat.draft.trim() === steeringText ? { draft: '', draftOutputKind: undefined } : {}, targetChat.id);
        showNotice('当前任务仍在运行');
        return;
      }
      if (attachmentTask.attachmentIntent({ prompt: steeringText, images: steeringImages, attachments: steeringAttachments, fileContext: steeringContext })) {
        throw Error('请等待当前回复结束，或把附件加入待发送队列。');
      }
      if (!canShareContext && (steeringImages.length || steeringAttachments.length || steeringContext)) throw Error('当前为仅对话权限，请先更改权限再附加本机内容。');
      if (storageBusyRef.current || attachmentReading.current) throw Error('正在处理附件或聊天存储，请稍候。');
      if (activeRequest.steeringSubmitting) throw Error('补充消息正在发送，请稍候。');
      if ((targetChat.queuedMessages?.length || 0) + activeRequest.steeringItems.size + Number(Boolean(activeRequest.queueItem)) >= MAX_QUEUED_MESSAGES) {
        throw Error('待发送消息与补充需求共可保留 20 条。');
      }
      const item = createQueuedMessage(steeringText, activeRequest.queueSelection, {
        images: steeringImages, attachments: steeringAttachments, fileContext: steeringContext, fileContextMeta: steeringContextMeta,
        attachmentOrder: attachmentOrdering.chatAttachmentOrder({ images: steeringImages, attachments: steeringAttachments, fileContext: attachedContext }, attachmentSelectionOrders.current),
      });
      if (steeringContext.length > 1_048_576 || steeringContext.includes('\0')) throw Error('附加的文件上下文过长或无效。');
      const entry = { item, ready: false, deferred: false };
      const composerKey = composerSnapshotRef.current?.scope + '\0' + targetChat.id;
      activeRequest.steeringSubmitting = true;
      activeRequest.steeringItems.set(item.id, entry);
      try {
        if (!detached) revealFollowUpRef.current = { chatId: targetChat.id, id: item.id };
        setMessages(items => insertSteeringMessage(items, { requestId: activeRequest.requestId, steeringId: item.id, text: item.text, followUp: item }), targetChat.id);
        await window.scodex.saveHistory(historySnapshot());
        const result = await window.scodex.steerMessage({ requestId: activeRequest.requestId, conversationId: targetChat.id,
          steeringId: item.id, text: item.text, images: steeringImages, attachments: steeringAttachments, fileContext: steeringContext,
          fileContextMeta: steeringContextMeta });
        entry.ready = true;
        entry.locallyQueued = result.queued === false;
        if (entry.locallyQueued) entry.deferred = true;
        setMessages(items => updateSteeringStatus(items, activeRequest.requestId, item.id, entry.locallyQueued ? 'deferred' : 'queued'), targetChat.id);
        if (entry.locallyQueued) showNotice('当前任务已结束，补充已保存为待发送消息');
        if (activeRequest.steeringTerminal) {
          if (activeRequest.steeringTerminal === 'complete') queueContinuationRef.current.add(targetChat.id);
          settleRequestSteering(activeRequest, activeRequest.steeringTerminal);
        }
        updateChat(chat => chat.draft.trim() === steeringText ? { draft: '', draftOutputKind: undefined } : {}, targetChat.id);
        if (!detached) {
          const remainingImages = items => items.filter(image => !steeringImages.includes(image));
          const remainingFiles = items => items.filter(file => !steeringAttachments.includes(file));
          if (libraryRef.current?.activeId === targetChat.id) {
            setImageAttachments(remainingImages);
            setAttachments(remainingFiles);
            setFileContext(current => current === attachedContext ? null : current);
          } else {
            const saved = composerBuffersRef.current.get(composerKey);
            if (saved) composerBuffersRef.current.set(composerKey, { ...saved, imageAttachments: remainingImages(saved.imageAttachments),
              attachments: remainingFiles(saved.attachments), fileContext: saved.fileContext === attachedContext ? null : saved.fileContext });
          }
        }
        return result;
      } catch (error) {
        activeRequest.steeringItems.delete(item.id);
        setMessages(items => updateSteeringStatus(items, activeRequest.requestId, item.id, 'failed'), targetChat.id);
        throw error;
      } finally {
        activeRequest.steeringSubmitting = false;
      }
    }
    if (handoff) {
      const prepared = prepareTaskHandoff(libraryRef.current, appState?.projects || [], [...activeRequestsRef.current.values()].map(r => r.conversationId), handoff);
      if (prepared.target.id !== targetId) throw Error('交接目标不匹配。');
      if (handoff.executionEnabled && !canShareContext) throw Error('当前权限不允许目标使用项目工具。');
      const activeBufferKey = targetId === libraryRef.current.activeId ? composerSnapshotRef.current?.scope + '\0' + targetId : '';
      const buffers = [...composerBuffersRef.current.entries()].filter(([key]) => key.endsWith('\0' + targetId) && key !== activeBufferKey).map(([, value]) => value);
      if (targetId === libraryRef.current.activeId) buffers.push({ imageAttachments, attachments, fileContext, folderAttachments: pendingFolderAttachments });
      if (buffers.some(value => value.imageAttachments?.length || value.attachments?.length || value.fileContext || value.folderAttachments?.length)) throw Error('目标输入栏有待发送附件或文件上下文，请先处理。');
      if (handoff.settings.projectId !== targetChat.projectId) throw Error('目标项目已变化，请重新确认。');
      message = prepared.prompt;
    }
    const replay = replayAction ? prepareTurnReplay(targetChat, replayAction) : null;
    if (replay) retryContent = replay.user;
    const targetMessages = replay?.messages || targetChat.messages || [];
    const text = replay ? replay.user.content : String(message || '').trim();
    const continuation = replay || (!resuming && !detached && (imageAttachments.length || attachments.length || fileContext || pendingFolderAttachments.length)) ? null : continuationSource(text, targetMessages, resumeMessageId);
    if (resuming && !continuation) throw Error('此任务已变化，请从最新的已停止回答接续。');
    if (continuation && needsFolderReattachment(continuation.source, targetMessages)) throw Error(FOLDER_REPLAY_MESSAGE);
    if (continuation && targetChat.planMode && continuation.mode !== 'plan') throw Error('请先退出计划模式，再接续原实施任务。');
    if (continuation && !continuation.permissionHandoff) { resuming = true; resumeMessageId = continuation.interrupted.id; }
    const typedContinuation = resuming && !explicitResume;
    const pendingReply = workflow?.planMessageId ? { messageId: workflow.planMessageId }
      : retryContent?.replyTo || (!replayAction && !handoff && !workflow && !continuation ? targetChat.replyTo : null);
    let replyTo = pendingReply ? resolveReplyReference(targetMessages, pendingReply) : null;
    if (pendingReply && !replyTo) throw Error('回复目标已变化，请重新选择消息。');
    const selectedSource = !detached && !resuming && !handoff && !goalExecution && canShareContext
      && !attachments.length && !imageAttachments.length && !pendingFolderAttachments.length && !fileContext
      && text ? attachmentTask.awaitingAttachmentSource(targetMessages) : null;
    const priorAttachment = selectedSource && (!replyTo || replyTo.messageId === selectedSource.id) ? selectedSource : null;
    const savedFolders = folderFollowUps.current.get(targetChat.id);
    const inheritedFolders = priorAttachment && savedFolders?.sourceId === priorAttachment.id
      && savedFolders.scope === composerSnapshotRef.current?.scope ? savedFolders.folders : [];
    const missingFolderAttachments = Boolean(priorAttachment?.folderAttachments?.length && !inheritedFolders.length);
    if (priorAttachment && !replyTo) replyTo = createReplyReference(priorAttachment);
    const outgoingImages = resuming ? [] : workflow?.queueItem?.images || retryContent?.images || priorAttachment?.images || (detached ? [] : imageAttachments);
    const outgoingAttachments = resuming ? [] : workflow?.queueItem?.attachments || retryContent?.attachments || priorAttachment?.attachments || (detached ? [] : attachments);
    const outgoingFolderAttachments = resuming || detached || retryContent || replayAction || workflow
      ? [] : priorAttachment ? inheritedFolders : pendingFolderAttachments;
    const selection = workflow?.queueItem || targetChat;
    const requestSelection = selection.modelSelection;
    const requestArchitecture = selection.modelArchitecture;
    const { mode: requestModelMode, model: requestModel, error: modelError } = resolveChatModel(appState, selection,
      { preserve: resuming || selection !== targetChat, chat: targetChat });
    const requestedEffort = workflow?.queueItem?.reasoningEffort || (handoff ? (handoff.settings.availableReasoningEfforts.includes(targetChat.reasoningEffort) ? targetChat.reasoningEffort : handoff.settings.defaultReasoningEffort)
      : retryContent?.reasoningEffort && availableReasoningEfforts.includes(retryContent.reasoningEffort)
      ? retryContent.reasoningEffort : availableReasoningEfforts.includes(targetChat.reasoningEffort) ? targetChat.reasoningEffort : (newDraft ? composerSettings : agentSettings).defaultReasoningEffort);
    const requestSupport = connectionCapability(appState?.connection, requestModelMode, requestModel);
    const requestEffort = resolveRequestedEffort(requestedEffort, requestSupport);
    const context = !resuming && !detached && (!newDraft || composerInWorkspace || fileContext?.kind === 'chat') ? fileContext : null;
    const outgoingContextSource = workflow?.queueItem?.fileContext ? workflow.queueItem : retryContent?.fileContext ? retryContent : priorAttachment?.fileContext ? priorAttachment : context;
    const outgoingContext = !resuming ? workflow?.queueItem?.fileContext || retryContent?.fileContext || priorAttachment?.fileContext || formatAttachedContext(context) : '';
    const outgoingContextMeta = outgoingContext ? outgoingContextSource?.fileContextMeta : undefined;
    const outgoingMaterials = { images: outgoingImages, attachments: outgoingAttachments, folderAttachments: outgoingFolderAttachments, fileContext: outgoingContext ? context || outgoingContext : '' };
    const outgoingAttachmentOrder = detached || priorAttachment
      ? attachmentOrdering.chatAttachmentOrder({ ...outgoingMaterials, attachmentOrder: (workflow?.queueItem || retryContent || priorAttachment)?.attachmentOrder })
      : attachmentOrdering.chatAttachmentOrder(outgoingMaterials, attachmentSelectionOrders.current);
    if ((!resuming && !text && !outgoingImages.length && !outgoingAttachments.length && !outgoingContext && !outgoingFolderAttachments.length) || attachmentReading.current || storageBusyRef.current || !targetChat) { if (detached) throw Error('工作台正在处理附件或聊天存储，请稍候。'); return; }
    if ([...activeRequestsRef.current.values()].some((request) => request.conversationId === targetChat.id)) { if (detached) throw Error('此聊天仍在运行。'); return; }
    const clarification = attachmentTask.attachmentIntent({ prompt: text, images: outgoingImages, attachments: outgoingAttachments,
      fileContext: outgoingContext, droppedFolders: outgoingFolderAttachments, missingFolderAttachments,
      resumeMessageId: resuming ? resumeMessageId : undefined, requestKind: handoff ? 'collaboration' : undefined, goalExecution,
      intentPreview: appState?.taskIntentPreviewEnabled === true });
    if (!clarification && missingFolderAttachments) throw Error('历史只保留文件夹名称，请重新添加文件夹后再发送任务。');
    if (!clarification && appState?.localModelActive && videoFormat.hasVideoAttachments(outgoingAttachments)) {
      if (detached || replayAction || workflow) throw Error(videoFormat.LOCAL_VIDEO_UNSUPPORTED);
      showNotice(videoFormat.LOCAL_VIDEO_UNSUPPORTED); return;
    }
    if (!clarification && modelError) {
      if (detached || replayAction || goalExecution) throw Error(modelError);
      repairConnection({ modelMode: requestModelMode, model: requestModel, error: modelError });
      return;
    }
    if (goalExecution && goalStartError) throw Error(goalStartError);
    if (!canShareContext && (outgoingImages.length || outgoingAttachments.length || outgoingContext || outgoingFolderAttachments.length)) { if (detached || replayAction) throw Error('当前为仅对话权限，请先更改权限再重试附件'); showNotice('当前为仅对话权限，请先更改权限再重试附件'); return; }
    const outputDraft = !detached && !retryContent && !workflow && !handoff && !goalExecution && text === targetChat.draft.trim() ? getChatOutput(targetChat.draftOutputKind, text) : null;
    const inlineTextOnly = !appState?.localModelActive && !targetChat.planMode && !resuming && !goalExecution && !handoff && !replay
      && !(canShareContext && targetMessages.some(item => item.role === 'user' && videoFormat.hasVideoAttachments(item.attachments)))
      && (!workflow || workflow.queueItem) && !retryContent?.skillId && !activeSkill && !outgoingImages.length && !outgoingFolderAttachments.length
      && ((!outgoingAttachments.length && !outgoingContext && architectureRouting.isInlineTextRequest(text))
        || architectureRouting.isResolvedAttachmentTextRequest(text, { attachments: outgoingAttachments, fileContext: outgoingContext, fileContextMeta: outgoingContextMeta }));
    const requestedMode = clarification || inlineTextOnly ? 'answer' : workflow?.mode || continuation?.mode
      || (targetChat.planMode ? 'plan' : retryContent?.mode || outputDraft?.mode || inferWorkMode(text));
    const retryIndex = replay || !retryContent ? targetMessages.length : targetMessages.findIndex(item => item.id === retryContent.userId);
    const priorMessages = targetMessages.slice(0, retryIndex);
    const explicitPlanMode = targetChat.planMode === true;
    const planTurn = !continuation && !inlineTextOnly && !clarification ? resolvePlanTurn(text, requestedMode, priorMessages, replyTo,
      { queued: Boolean(workflow?.queueItem), explicitPlanMode }) : null;
    const requestMode = planTurn?.kind === 'confirmed' ? 'code' : planTurn?.kind === 'plan' ? 'plan' : requestedMode;
    if (!replyTo && planTurn?.proposal) replyTo = createReplyReference(planTurn.proposal);
    const availableSkills = newDraft && !composerInWorkspace ? [] : enabledSkills;
    const outputSkills = outputDraft ? availableSkills.filter(skill => outputDraft.skills.test(`${skill.id} ${skill.name}`)) : [];
    const automaticSkill = !resuming && !inlineTextOnly && outputSkills.length === 1 ? outputSkills[0] : null;
    const executionEnabled = !clarification && !inlineTextOnly && canShareContext && (continuation ? true : workflow ? workflow.executionEnabled === true : handoff ? handoff.executionEnabled === true : retryContent?.executionEnabled !== false);
    const turnRolesAllowed = !detached && !workflow && !handoff && (!retryContent || resuming) && !goalExecution && !clarification && !replayAction
      && !appState?.localModelActive && !appState?.taskIntentPreviewEnabled && !targetChat.teamTask;
    const roleOverride = turnRolesAllowed && !resuming ? roleOverrides[targetChat.id] : null;
    const roleProfile = turnRolesAllowed && (resuming ? continuation?.interrupted?.turnExecution?.roleCollaboration?.profile
      : roleOverride || roleSetup.savedRoleProfile(appState.connection, targetChat.projectId));
    let roleConfirmationKey;
    if (roleProfile) {
      const config = appState.connection;
      const route = resuming ? continuation.interrupted.turnExecution.route : null;
      const primary = primaryRoleTarget(config, route?.mode || requestModelMode, route?.model || requestModel);
      const plan = roleSetup.resolveRolePlan(config, primary, roleProfile);
      if (plan.needsConfirmation) {
        const roleFiles = resuming ? continuation.source.attachments : replyTo ? [] : outgoingAttachments;
        const attachments = roleProfile.withAttachments ? roleSetup.roleAttachmentNames(roleFiles) : [];
        const accepted = await new Promise(resolve => {
          roleConfirmRef.current = resolve;
          setRoleConfirmation({ plan, config, primary, attachments });
        });
        if (!accepted || storageBusyRef.current || activeComposerId() !== targetChat.id) return;
        roleConfirmationKey = roleSetup.roleConfirmationKey(plan, primary, config.revision, attachments);
      }
    }
    const quickChoice = !roleProfile && !detached && !workflow && !handoff && !retryContent && !goalExecution && !resuming && !clarification
      ? quickCollaborationByChat[targetChat.id] : null;
    const requestId = resuming ? resumeMessageId : window.crypto.randomUUID();
    const resumeCommandEntry = typedContinuation ? { id: window.crypto.randomUUID(), role: 'user',
      createdAt: new Date().toISOString(), content: text, resumeCommand: true,
      timelineAnchor: captureTranscriptAnchor(continuation.interrupted) } : null;
    const retrySkill = retryContent?.skillId ? enabledSkills.find((item) => item.id === retryContent.skillId) : null;
    const resumedSkill = continuation?.source.skillId ? enabledSkills.find((item) => item.id === continuation.source.skillId) : null;
    const attachedSkill = availableSkills.find((item) => item.id === activeSkill?.id);
    const outgoingSkill = !clarification && canShareContext ? retrySkill || resumedSkill || (outputDraft ? automaticSkill || attachedSkill : (!detached ? attachedSkill : null) || automaticSkill) : null;
    if (!clarification && !newDraft && !retryContent && targetChat.mode !== requestMode) updateChat(() => ({ mode: requestMode }), targetChat.id);
    const repeatSourceInHistory = !(clarification === 'reference' && priorAttachment);
    const userEntry = { id: `${requestId}-user`, role: 'user', createdAt: workflow?.queueItem?.createdAt || new Date().toISOString(), content: text,
      ...(workflow?.queueItem ? { queueItemId: workflow.queueItem.id } : {}), executionEnabled, modelMode: requestModelMode, model: requestModel, modelSelection: requestSelection, modelArchitecture: requestArchitecture, reasoningEffort: requestEffort, ...(replyTo ? { replyTo } : {}), ...(repeatSourceInHistory && outgoingImages.length ? { images: outgoingImages } : {}), ...(repeatSourceInHistory && outgoingAttachments.length ? { attachments: outgoingAttachments } : {}),
      ...(clarification ? { attachmentClarification: clarification } : {}),
      ...(repeatSourceInHistory && outgoingFolderAttachments.length ? { folderAttachments: outgoingFolderAttachments.map(item => ({ name: item.name })) } : {}),
      ...(repeatSourceInHistory && outgoingAttachmentOrder ? { attachmentOrder: outgoingAttachmentOrder } : {}),
      skillName: outgoingSkill?.name || '', skillId: outgoingSkill?.id || '', mode: requestMode, contextName: repeatSourceInHistory ? (context ? attachedContextName(context) : retryContent?.contextName || priorAttachment?.contextName || '') : '', ...(repeatSourceInHistory && outgoingContext ? { fileContext: outgoingContext, ...(outgoingContextMeta ? { fileContextMeta: outgoingContextMeta } : {}) } : {}) };
    const assistantEntry = { ...(resuming ? resumeTranscriptMessage(continuation.interrupted) : { id: requestId, role: 'assistant', content: '', pending: true, startedAt: Date.now() }),
      mode: requestMode, executionEnabled, modelMode: requestModelMode, model: requestModel, modelArchitecture: requestArchitecture,
      modelServiceId: appState?.connection?.directory?.bindings[requestModelMode], runtimeNarrative: true };
    const requestProjectId = targetChat.projectId || '';
    if (targetChat.teamTask && !requestProjectId) throw Error('请先选择此团队任务使用的本地项目。');
    const goalPatch = goalExecution
      ? { goal: goalExecution.objective, goalRun: transitionGoalRun(goalExecution, 'paused', Date.now(), { messageId: requestId }) }
      : {};
    let requestWorkspace = workspaceRoot;
    if (newDraft) {
      if (appState?.historyError) throw Error(appState.historyError);
      if (requestProjectId && !appState?.projects?.some(project => project.id === requestProjectId && !project.archivedAt)) throw Error('所选项目不可用，请重新选择。');
      if (!composerInWorkspace) {
        if (!scopedDraftSettings?.permissionPolicy || scopedDraftSettings.agentSettingsError) throw Error(scopedDraftSettings?.agentSettingsError || '正在核对此聊天的执行权限，请稍候。');
        if ((fileDirty || tableDirty || imageDirty) && !window.confirm('当前项目有未保存编辑。发送将切换工作区，是否继续？')) return;
        submittingDraft.current = newDraft.id;
        setDraftSubmitting(true);
        try {
          const state = await window.scodex.selectProject(requestProjectId);
          await applyProjectState(state, { keepDraft: true });
          requestWorkspace = state.workspaceRoot;
          if (state.agentSettingsError || JSON.stringify(state.permissionPolicy) !== JSON.stringify(scopedDraftSettings.permissionPolicy)) {
            throw Error(state.agentSettingsError || '此聊天的执行权限有变化，请核对后重新发送。');
          }
        } finally {
          submittingDraft.current = null;
          setDraftSubmitting(false);
        }
        if (chatDraftRef.current?.id !== newDraft.id || storageBusyRef.current) return;
      }
      // Publish the first turn and its chat together. Nothing before here enters history.
      const entries = [userEntry, assistantEntry];
      const record = { ...newDraft, ...(!clarification && { modelMode: requestModelMode, model: requestModel }),
        title: firstMessageTitle(entries), mode: clarification ? newDraft.mode : requestMode, createdAt: userEntry.createdAt,
        updatedAt: userEntry.createdAt, draft: '', draftOutputKind: undefined, messages: entries, ...goalPatch };
      const addRecord = current => ({ ...current, composerDraft: undefined, activeId: record.id, conversations: [record, ...current.conversations] });
      if (record.teamTask || appState?.taskIntentRevisionEnabled) {
        submittingDraft.current = newDraft.id;
        setDraftSubmitting(true);
        storageBusyRef.current = true;
        const save = window.scodex.saveHistory(addRecord(libraryRef.current), record.teamTask ? record.id : undefined);
        storageOperationRef.current = save;
        try {
          await save;
          setLibrary(addRecord);
          setChatDraft(null);
        } finally {
          if (storageOperationRef.current === save) storageOperationRef.current = null;
          storageBusyRef.current = false;
          submittingDraft.current = null;
          setDraftSubmitting(false);
        }
      } else {
        setLibrary(addRecord);
        setChatDraft(null);
      }
    } else if (replay) updateChat(chat => ({ messages: [...targetMessages, userEntry, assistantEntry], queuePaused: true,
      ...(chat.replyTo && !targetMessages.some(item => item.id === chat.replyTo.messageId) ? { replyTo: undefined } : {}) }), targetChat.id);
    else if (resuming) setMessages(current => current.flatMap(item => item.id === requestId
      ? resumeCommandEntry ? [resumeCommandEntry, assistantEntry] : [assistantEntry]
      : [item]), targetChat.id);
    else if (workflow?.queueItem) updateChat(chat => {
      const messages = [...chat.messages, userEntry, assistantEntry];
      return { messages, title: chat.title === '新对话' ? firstMessageTitle(messages) : chat.title,
        queuedMessages: chat.queuedMessages.filter(item => item.id !== workflow.queueItem.id) };
    }, targetChat.id);
    else setMessages((current) => retryContent ? [...current.filter((item) => item.id !== retryContent.userId && item.id !== retryContent.assistantId), userEntry, assistantEntry] : [...current, userEntry, assistantEntry], targetChat.id);
    if (!newDraft && (!resuming || !explicitResume && !detached) && !replay && !workflow) updateChat(() => ({ draft: '', draftOutputKind: undefined, replyTo: undefined }), targetChat.id);
    if (!detached && !explicitResume) { setImageAttachments([]); setAttachments([]); setFileContext(null); }
    activeRequestsRef.current.set(requestId, { requestId, conversationId: targetChat.id, projectId: requestProjectId, goalExecution, clarification, dispatchStarted: false,
      priorStreamRunId: resuming ? continuation.interrupted.turnExecutionRunId : undefined, queueItem: workflow?.queueItem || null, queueItemRestored: false, phase: 'preparing', revision: 1, paused: false, steeringItems: new Map(), events: [{ type: 'run-created', at: new Date().toISOString() }], lastEvent: { type: 'run-created', at: new Date().toISOString() },
      queueSelection: { mode: requestMode, modelMode: requestModelMode, model: requestModel, modelSelection: requestSelection,
        modelArchitecture: requestArchitecture, reasoningEffort: requestEffort,
        executionEnabled, scopeProjectId: requestProjectId, workspaceRoot: requestWorkspace } });
    if (goalExecution && !newDraft) updateChat(() => goalPatch, targetChat.id);
    setLiveRequests([...activeRequestsRef.current.values()]);
    const folderComposerScope = composerSnapshotRef.current?.scope;
    if (clarification && repeatSourceInHistory && outgoingFolderAttachments.length) {
      folderFollowUps.current.set(targetChat.id, { sourceId: userEntry.id, scope: requestProjectId + '\0' + preferences.contextAccess, folders: outgoingFolderAttachments });
    } else if (!clarification || repeatSourceInHistory) folderFollowUps.current.delete(targetChat.id);
    const dispatch = async () => { try {
      const history = priorMessages.filter((item) => includesModelHistory(item) && (item.role === 'user' || item.role === 'assistant') && (item.content || item.error || item.cancelled || item.resumable || item.images?.length || item.attachments?.length || item.fileContext || item.operations?.length))
        .map((item) => ({ id: item.id, role: item.role, content: item.content || '', mode: item.mode, executionEnabled: item.executionEnabled, ...(item.replyTo ? { replyTo: item.replyTo } : {}), ...(item.error ? { error: item.error } : {}), ...(item.cancelled ? { cancelled: true } : {}), ...(item.resumable ? { resumable: true } : {}), ...(item.steering ? { steering: item.steering } : {}), ...(canShareContext ? { operations: item.operations, fileChanges: item.fileChanges,
          ...(item.id !== priorAttachment?.id ? { images: item.images, attachments: item.attachments, folderAttachments: item.folderAttachments, attachmentOrder: item.attachmentOrder,
             fileContext: item.fileContext, fileContextMeta: item.fileContextMeta, contextName: item.contextName } : {}) } : {}) }));
      if (!clarification && requestWorkspace === workspaceRoot) await window.scodex.updateDirtyPaths([...(fileDirty && activeFile ? [activeFile] : []), ...(tableDirty && tablePath ? [tablePath] : []), ...(imageDirty && imagePath ? [imagePath] : [])]);
      const request = activeRequestsRef.current.get(requestId);
      if (!request) return;
      request.dispatchStarted = true;
      const completion = window.scodex.sendMessage({
        requestId,
        conversationId: targetChat.id,
        projectId: requestProjectId,
        ...(targetChat.teamTask && { teamTaskChat: true }),
        executionEnabled,
        ...(executionEnabled && !resuming && !replayAction && !handoff && !workflow && !goalExecution && {
          interactionTarget: interactionsForChat(targetChat.id, requestWorkspace).find(item => item.phase === 'ready')?.key,
        }),
        ...(handoff ? { requestKind: 'collaboration' } : replayAction ? { requestKind: 'revision' } : {}),
        mode: requestMode,
        explicitPlanMode,
        goal: goalExecution?.objective || targetChat.goal || '',
        ...(goalExecution ? { goalExecution } : {}),
        ...(quickChoice && { quickCollaboration: quickChoice }),
        ...(roleProfile && { roleProfile, roleConfirmation: roleConfirmationKey }),
        ...(!turnRolesAllowed && { skipSavedRoles: true }),
        requestedReasoningEffort: requestedEffort,
        reasoningEffort: requestEffort,
        ...(Number.isSafeInteger(appState?.connection?.revision) && !appState?.localModelActive && { connectionRevision: appState.connection.revision }),
        modelMode: requestModelMode,
        model: requestModel,
        modelSelection: requestSelection,
        modelArchitecture: requestArchitecture,
        prompt: resuming ? '' : text || (outgoingImages.length ? '请描述这些图片。' : ''),
        ...(missingFolderAttachments && clarification ? { missingFolderAttachments: true } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(resuming ? { resumeMessageId } : {}),
        ...(workflow?.queueItem ? { queuedMessage: true } : {}),
        messages: history,
        contextCheckpoint: priorMessages.findLast(item => item.contextCheckpoint)?.contextCheckpoint,
        contextCycle: priorMessages.findLast(item => item.contextCycle)?.contextCycle,
        ...(!resuming ? { currentHistory: { id: userEntry.id, content: userEntry.content } } : {}),
        skillId: outgoingSkill?.id || '',
        fileContext: outgoingContext,
        fileContextMeta: outgoingContextMeta,
        images: outgoingImages,
        attachments: outgoingAttachments,
        attachmentOrder: outgoingAttachmentOrder,
        droppedFolders: outgoingFolderAttachments.map(item => ({ path: item.path, ...(item.allowSkill === false ? { allowSkill: false } : {}) })),
      });
      if (pendingFolderAttachments.length && outgoingFolderAttachments.length && !detached) {
        const consumed = new Set(outgoingFolderAttachments.map(item => item.id));
        setFolderAttachments(items => items.filter(item => !consumed.has(item.id)));
        const snapshot = composerSnapshotRef.current;
        if (snapshot?.id === targetChat.id && snapshot.scope === folderComposerScope) snapshot.value.folderAttachments = (snapshot.value.folderAttachments || []).filter(item => !consumed.has(item.id));
        const key = folderComposerScope + '\0' + targetChat.id;
        const saved = composerBuffersRef.current.get(key);
        if (saved) composerBuffersRef.current.set(key, { ...saved, folderAttachments: (saved.folderAttachments || []).filter(item => !consumed.has(item.id)) });
      }
      if (quickChoice) setQuickCollaborationByChat(current => {
        if (current[targetChat.id] !== quickChoice) return current;
        const next = { ...current };
        delete next[targetChat.id];
        return next;
      });
      if (roleOverride) setRoleOverrides(current => {
        if (current[targetChat.id] !== roleOverride) return current;
        const { [targetChat.id]: used, ...rest } = current;
        return rest;
      });
      await completion;
    } catch (error) {
      if (activeRequestsRef.current.has(requestId)) {
        queueContinuationRef.current.delete(targetChat.id);
        const request = activeRequestsRef.current.get(requestId);
        settleRequestSteering(request, 'error');
        restoreQueuedRequest(request);
        updateChat(() => ({ queuePaused: true }), targetChat.id);
        finishRequest(requestId);
        if (goalExecution) updateGoalRunForRequest(request, 'blocked', { summary: readableError(error) });
        if (resuming && !request.streamRunId) {
          setMessages(items => items.filter(item => item.id !== resumeCommandEntry?.id)
            .map(item => item.id === requestId ? continuation.interrupted : item), targetChat.id);
          showNotice('原任务续接未启动。' + readableError(error));
        } else {
          setMessages(items => items.map(item => item.id === requestId
            ? settleChatItemTurn(item, { outcome: 'error', message: readableError(error), resumable: resuming }) : item), targetChat.id);
        }
      }
    } };
    if (handoff || workflow) {
      try {
        await window.scodex.saveHistory(historySnapshot());
        if (handoff?.authorize && !await handoff.authorize()) throw Error('来源请求已停止，交接未运行。');
      } catch (error) {
        restoreQueuedRequest(activeRequestsRef.current.get(requestId));
        finishRequest(requestId);
        if (workflow) updateChat(chat => ({
          messages: chat.messages.filter(item => item.id !== requestId && item.id !== userEntry.id),
        }), targetChat.id);
        else setMessages(items => items.map(item => item.id === requestId ? settleChatItemTurn(item, { outcome: 'error', message: readableError(error) }) : item), targetChat.id);
        throw error;
      }
      dispatch();
      return { submitted: true, requestId, conversationId: targetChat.id, ...(handoff ? { note: '交接已保存并提交，运行结果须读取目标任务确认；停止来源不会撤回已提交的交接。' } : {}) };
    }
    const completion = dispatch();
    if (newDraft && preferences.defaultIndependentChat) openTargetWindow('chat', targetChat.id).catch(error => showNotice(readableError(error)));
    if (detached || goalExecution || submission.returnAfterSubmit) return { started: true, requestId, conversationId: targetChat.id };
    await completion;
  };

  const continueMessage = (conversationId, messageId) => sendMessage('', null, conversationId, null, null, null, null, messageId);

  const pauseQueue = (id = currentChat?.id) => {
    queueContinuationRef.current.delete(id);
    updateChat(() => ({ queuePaused: true }), id);
  };
  const enqueueMessage = () => {
    if (workflowBusyRef.current || storageBusyRef.current || attachmentReading.current || loadingDraftRef.current === screenshotDraft || !currentChat || !sending) return;
    if ((currentChat.queuedMessages?.length || 0) + Number(Boolean(currentRequest?.queueItem)) + (currentRequest?.steeringItems.size || 0) >= MAX_QUEUED_MESSAGES) {
      throw Error('待发送消息与补充需求共可保留 20 条。');
    }
    const queuedFolderAttachments = folderAttachments.filter(item => item.chatId === currentChat.id);
    if (queuedFolderAttachments.length) throw Error('文件夹附件不能加入运行中任务的队列，请等待当前任务结束后单独发送。');
    if (!canShareContext && (imageAttachments.length || attachments.length || fileContext || queuedFolderAttachments.length)) throw Error('当前为仅对话权限，请先更改权限再附加本机内容。');
    const queuedContext = formatAttachedContext(fileContext);
    if (queuedContext.length > 1_048_576 || queuedContext.includes('\0')) throw Error('附加的文件上下文过长或无效。');
    const inlineTextOnly = !appState?.localModelActive && !imageAttachments.length && !attachments.length && !queuedContext
      && architectureRouting.isInlineTextRequest(prompt);
    const item = createQueuedMessage(prompt, { mode: currentChat.planMode ? 'plan' : inlineTextOnly ? 'answer' : inferWorkMode(prompt),
      modelMode, model: selectedModel, modelSelection, modelArchitecture, reasoningEffort, executionEnabled: canShareContext,
      scopeProjectId: appState?.activeProjectId, workspaceRoot }, { images: imageAttachments, attachments, fileContext: queuedContext,
      fileContextMeta: fileContext?.fileContextMeta, attachmentOrder: attachmentOrdering.chatAttachmentOrder({ images: imageAttachments, attachments, fileContext }, attachmentSelectionOrders.current) });
    if (!attachmentTask.attachmentIntent({ prompt, images: imageAttachments, attachments, fileContext: queuedContext }) && modelModeError(appState, modelMode)) {
      throw Error(modelModeError(appState, modelMode));
    }
    revealFollowUpRef.current = { chatId: currentChat.id, id: item.id };
    updateChat(chat => ({ queuedMessages: [...(chat.queuedMessages || []), item], queuePaused: chat.queuedMessages?.length ? chat.queuePaused : false, draft: '', draftOutputKind: undefined }));
    setImageAttachments([]);
    setAttachments([]);
    setFileContext(null);
  };
  const queueCurrentDraft = () => {
    if (prompt.trim() === '/compact') { showNotice('聊天上下文会自动压缩。'); return; }
    if (folderAttachments.some(item => item.chatId === currentChat?.id)) { showNotice('文件夹附件不能加入运行中任务的队列，请等待当前任务结束后单独发送。'); return; }
    if (!(prompt.trim() || imageAttachments.length || attachments.length || fileContext)) return;
    try { enqueueMessage(); } catch (error) { showNotice(readableError(error)); }
  };
  const dispatchQueuedMessage = async (id) => {
    if (workflowBusyRef.current) throw Error('正在提交工作流，请稍候。');
    const chat = libraryRef.current?.conversations.find(item => item.id === id);
    const item = chat?.queuedMessages?.[0];
    if (!chat || chat.archivedAt || !item) return;
    if (chat.planMode && item.mode !== 'plan') throw Error('请先退出计划模式，再继续发送队列中的待办消息。');
    if (storageBusyRef.current || historyStatus === 'error' || settingsDialogOpen || modelDialogOpen || messageEditor || actionDialog) throw Error('请先处理存储或当前对话框，再继续队列。');
    if ((item.scopeProjectId || '') !== (appState?.activeProjectId || '') || chat.projectId && chat.projectId !== appState?.activeProjectId
      || item.workspaceRoot.replaceAll('\\', '/').toLowerCase() !== workspaceRoot.replaceAll('\\', '/').toLowerCase()) throw Error('工作项目已变化，请回到消息加入队列时的项目后继续。');
    workflowBusyRef.current = true; setWorkflowBusy(true);
    try {
      updateChat(() => ({ queuePaused: false }), id);
      return await sendMessage(item.text, null, id, null, null, null, { queueItem: item, mode: item.mode, executionEnabled: item.executionEnabled });
    } catch (error) { pauseQueue(id); throw error; }
    finally { workflowBusyRef.current = false; setWorkflowBusy(false); }
  };
  const resumeQueue = async () => {
    if (sending) { updateChat(() => ({ queuePaused: false })); return; }
    return dispatchQueuedMessage(currentChat?.id);
  };
  const implementPlan = async (messageId) => {
    if (workflowBusyRef.current || !canShareContext || composerPermissionError || composerPermissionPolicy?.sandboxMode === 'read-only') {
      throw Error('请确认当前项目有执行权限并等待已有工作流提交完成。');
    }
    const chat = libraryRef.current?.conversations.find(item => item.id === currentChat?.id);
    if (!canImplementPlan(chat, messageId)) throw Error('计划已变化，请重新核对最新计划。');
    if ((chat.projectId || '') !== (appState?.activeProjectId || '')) throw Error('项目已切换，请回到计划所属项目。');
    if (chat.draft || imageAttachments.length || attachments.length || fileContext || folderAttachments.some(item => item.chatId === chat.id)) throw Error('请先处理当前草稿或附件，再执行计划。');
    if (storageBusyRef.current || settingsDialogOpen || modelDialogOpen || messageEditor || actionDialog) throw Error('请先处理当前对话框或存储操作。');
    workflowBusyRef.current = true; setWorkflowBusy(true);
    try {
      pauseQueue(chat.id);
      const result = await sendMessage(IMPLEMENT_PLAN_PROMPT, null, chat.id, null, null, null, { mode: 'code', executionEnabled: true, planMessageId: messageId });
      if (result?.submitted && chat.planMode) updateChat(() => ({ planMode: false }), chat.id);
      return result;
    }
    finally { workflowBusyRef.current = false; setWorkflowBusy(false); }
  };
  useEffect(() => {
    if (workflowBusy || storageBusy || !library) return;
    for (const id of queueContinuationRef.current) {
      if (liveRequests.some(request => request.conversationId === id)) continue;
      queueContinuationRef.current.delete(id);
      const chat = libraryRef.current?.conversations.find(item => item.id === id);
      if (!chat?.queuedMessages?.length || chat.queuePaused || chat.archivedAt) continue;
      dispatchQueuedMessage(id).catch(error => { pauseQueue(id); showNotice(readableError(error)); });
      break;
    }
  }, [library, liveRequests, workflowBusy, storageBusy]);

  collaborationActionRef.current = async ({ action, input, id }, fromModel = false) => {
    if (!libraryRef.current || storageBusyRef.current || appState?.historyError) throw Error('聊天存储尚未就绪。');
    if (fromModel && !canShareContext) throw Error('当前为仅对话权限，跨任务工具访问已停止。');
    const source = libraryRef.current.conversations.find(c => c.id === input.sourceId);
    const project = appState?.projects?.find(p => p.id === source?.projectId);
    if (!source || source.archivedAt || source.projectId && (!project || project.archivedAt)) throw Error('来源任务或项目不可用。');
    const runningIds = [...activeRequestsRef.current.values()].map(r => r.conversationId);
    await window.scodex.assertChatShareable(input.sourceId, input.conversationId);
    if (action === 'list') {
      const library = libraryRef.current;
      const shareable = new Set(await window.scodex.shareableChatIds(library.conversations.map(chat => chat.id)));
      return listTasks({ ...library, conversations: library.conversations.filter(chat => shareable.has(chat.id)) }, appState.projects, runningIds, input);
    }
    if (action === 'read') {
      const value = readTask(libraryRef.current, appState.projects, runningIds, input);
      await window.scodex.assertChatShareable(input.sourceId, input.conversationId);
      return value;
    }
    if (action !== 'send') throw Error('不支持此协作操作。');
    if (settingsDialogOpen || actionDialog || projectDialogOpen || messageEditor || attachmentReading.current) throw Error('请先完成设置、编辑或附件处理后再发送交接。');
    const settings = await window.scodex.getCollaborationSettings(input.conversationId);
    return sendMessage(input.text, null, input.conversationId, null, { ...input, settings, ...(fromModel ? { authorize: () => window.scodex.claimCollaboration(id) } : {}) });
  };
  useEffect(() => window.scodex.onCollaborationRequest(async request => {
    try { const result = await collaborationActionRef.current(request, true); await window.scodex.completeCollaboration({ id: request.id, ok: true, result }); }
    catch (error) { window.scodex.completeCollaboration({ id: request.id, ok: false, error: readableError(error) }).catch(() => {}); }
  }), []);

  const openMessageEditor = (messageId) => {
    try {
      const chat = libraryRef.current.conversations.find(item => item.id === libraryRef.current.activeId);
      const request = { type: 'edit-message', messageId, stamp: turnStamp(chat) };
      const index = assertReplayTarget(chat, request);
      setMessageEditor({ ...request, conversationId: chat.id, source: chat.messages[index] });
    } catch (error) { showNotice(readableError(error)); }
  };
  useEffect(() => { setMessageEditor(null); }, [currentChat?.id, appState?.activeProjectId]);

  const cancelRequest = async (requestId = activeRequestId) => {
    if (!activeRequestsRef.current.has(requestId)) return;
    if (workflowBusyRef.current) { showNotice('正在保存待发送任务，请稍后停止。'); return; }
    const request = activeRequestsRef.current.get(requestId);
    pauseQueue(request.conversationId);
    if (request.dispatchStarted === false) {
      settleRequestSteering(request, 'cancelled');
      restoreQueuedRequest(request);
      if (request.goalExecution) updateGoalRunForRequest(request, 'paused', { summary: '已停止，任务尚未提交。' });
      setMessages(items => items.map(item => item.id === requestId ? settleChatItemTurn(item, { outcome: 'cancelled' }) : item), request.conversationId);
      finishRequest(requestId);
      return;
    }
    await window.scodex.cancelMessage(requestId).catch((error) => showNotice(readableError(error)));
  };

  const goalChat = (conversationId) => {
    const draft = chatDraftRef.current;
    const chat = draft?.id === conversationId ? draft : libraryRef.current?.conversations.find(item => item.id === conversationId);
    if (!chat || chat.archivedAt) throw Error('目标所属对话已不可用。');
    return chat;
  };

  const withGoalAction = async (conversationId, action) => {
    if (!conversationId || goalActionsRef.current.has(conversationId)) return false;
    if (storageBusyRef.current || workflowBusyRef.current) throw Error('正在保存对话，请稍后操作目标。');
    goalActionsRef.current.add(conversationId);
    try { return await action(); }
    finally { goalActionsRef.current.delete(conversationId); }
  };

  const stopGoalExecution = async (conversationId) => {
    const request = [...activeRequestsRef.current.values()].find(item => item.conversationId === conversationId && item.goalExecution);
    if (!request) return;
    const isActive = () => activeRequestsRef.current.get(request.requestId) === request;
    const deadline = Date.now() + 10000;
    let cancelSent = false;
    while (isActive() && Date.now() < deadline) {
      if (request.goalTurnStarted && !cancelSent) {
        cancelSent = true;
        await window.scodex.cancelMessage(request.requestId);
      }
      if (isActive()) await new Promise(resolve => window.setTimeout(resolve, 50));
    }
    if (isActive()) throw Error('目标任务尚未安全停止，请稍后重试。');
  };

  const editGoal = (conversationId) => withGoalAction(conversationId, async () => {
    await stopGoalExecution(conversationId);
    if (currentDraftKey.current !== screenshotDraft) return false;
    const chat = goalChat(conversationId);
    if (!chat.goal) return false;
    setGoalEditRequest({ conversationId, goal: chat.goal });
    return true;
  });

  const changeGoal = (conversationId, goal) => withGoalAction(conversationId, async () => {
    const previousGoal = goalChat(conversationId).goal || '';
    if (goal === previousGoal) return true;
    await stopGoalExecution(conversationId);
    if (storageBusyRef.current || workflowBusyRef.current) throw Error('正在保存对话，请稍后操作目标。');
    if ((goalChat(conversationId).goal || '') !== previousGoal) throw Error('目标已变化，请重新打开后再保存。');
    updateChat(chat => ({
      goal,
      goalRun: goal && chat.goalRun ? transitionGoalRun(chat.goalRun, 'paused', Date.now(), { runId: crypto.randomUUID(), messageId: undefined, summary: '' }) : undefined,
    }), conversationId);
    return true;
  });

  const startGoalExecution = (conversationId, text) => withGoalAction(conversationId, async () => {
    if (currentDraftKey.current !== screenshotDraft) return false;
    const chat = goalChat(conversationId);
    const { objective, error } = validateConversationGoal(text);
    if (goalStartError || error) throw Error(goalStartError || error);
    if ([...activeRequestsRef.current.values()].some(item => item.conversationId === conversationId)) throw Error('此聊天仍在运行。');
    if (attachmentReading.current || loadingDraftRef.current === screenshotDraft || draftOptimization.isWorking() || submittingDraft.current) {
      throw Error('正在处理草稿或附件，请稍后开始目标执行。');
    }
    if (chat.draft?.trim() || fileContext || attachments.length || imageAttachments.length || replyTarget || activeSkill) {
      throw Error('请先发送或清空当前草稿，再开始目标执行。');
    }
    const resume = chat.goal === objective && Boolean(chat.goalRun && chat.goalRun.status !== 'completed');
    const resumeMessageId = resume ? goalResumeMessageId(chat, objective) : undefined;
    if (resume && chat.goalRun.messageId && !resumeMessageId) throw Error('原目标运行记录已变化。请核对已有结果，或编辑目标后重新开始。');
    const goalExecution = { ...(resume ? chat.goalRun : {}), runId: (resume && chat.goalRun.runId) || crypto.randomUUID(), objective };
    const goalPrompt = (resume ? '继续此目标：' : '开始此目标：') + objective + '\n先核对已有结果，保留已完成的修改，完成或受阻时提供证据。';
    const result = await sendMessage(goalPrompt, null, chatDraftRef.current?.id === conversationId ? null : conversationId,
      null, null, goalExecution, null, resumeMessageId);
    return result?.started === true;
  });

  const pauseRequest = async (requestId = activeRequestId) => {
    if (!activeRequestsRef.current.has(requestId)) return;
    await window.scodex.pauseMessage(requestId).catch((error) => showNotice(readableError(error)));
  };

  const resumeRequest = async (requestId = activeRequestId) => {
    if (!activeRequestsRef.current.has(requestId)) return;
    await window.scodex.resumeMessage(requestId).catch((error) => showNotice(readableError(error)));
  };

  useEffect(() => {
    const off = window.scodex.onWorkspaceWindowSubscriptions(setWindowSubscriptions);
    window.scodex.getWorkspaceWindowSubscriptions().then(setWindowSubscriptions).catch(error=>showNotice(readableError(error)));
    const offAction = window.scodex.onWorkspaceWindowAction(async request => {
      try { const value = await windowActionRef.current(request); await window.scodex.completeWorkspaceWindowAction({ requestId:request.requestId, value }); }
      catch(error) { await window.scodex.completeWorkspaceWindowAction({ requestId:request.requestId, error:readableError(error) }).catch(()=>{}); }
    });
    return () => { off(); offAction(); };
  }, [showNotice]);
  useEffect(() => {
    if (!library || !appState || !windowSubscriptions.length) return;
    const snapshots = windowSubscriptions.map(subscription => {
      const record = subscription.kind === 'chat' ? library.conversations.find(c=>c.id===subscription.id) : appState.projects?.find(p=>p.id===subscription.id);
      const project = subscription.kind === 'project' ? record : appState.projects?.find(p=>p.id===record?.projectId);
      return { windowId:subscription.windowId, snapshot:{ kind:subscription.kind,id:subscription.id,available:Boolean(record), title:record?.title||record?.name||'已删除',
        project:project?{id:project.id,name:project.name,path:project.path,archivedAt:project.archivedAt}:null,
        ...(subscription.kind==='chat'?{chat:record||null}:{chats:library.conversations.filter(c=>c.projectId===subscription.id).map(c=>({id:c.id,title:c.title,archivedAt:c.archivedAt,unreadResult:c.unreadResult,running:liveRequests.some(r=>r.conversationId===c.id)}))}),
        model:appState.model, workspaceRoot: !record?.projectId && !appState.activeProjectId ? workspaceRoot : undefined,
        deliveryRevision: taskResultsRevision, windowBackdropSupported: appState.windowBackdropSupported, preferences:{...appearancePreferences(preferences),fontSize:Math.max(16,preferences.fontSize||16),themeMode:resolvedTheme,plainTextEditor:preferences.plainTextEditor !== false,sendShortcut:preferences.sendShortcut}, canExecute:canShareContext } };
    });
    window.scodex.publishWorkspaceWindows(snapshots).catch(error=>showNotice(readableError(error)));
  }, [library, appState, windowSubscriptions, liveRequests, preferences, resolvedTheme, canShareContext, workspaceRoot, taskResultsRevision, showNotice]);
  windowActionRef.current = async ({kind,id,action}) => {
    if (storageBusyRef.current || settingsDialogOpen || actionDialog || projectDialogOpen) throw Error('主工作台正在处理设置或存储，请稍候。');
    const chat = kind==='chat' ? libraryRef.current?.conversations.find(c=>c.id===id) : null;
    const project = appState?.projects?.find(p=>p.id===(kind==='project'?id:chat?.projectId));
    if (kind==='chat'&&!chat || kind==='project'&&!project) throw Error('项目或聊天已不存在。');
    if (['send','continue','draft','new-chat','edit-message','retry-message','fork','reply'].includes(action.type) && (chat?.archivedAt||project?.archivedAt)) throw Error('请先恢复已归档的项目或聊天。');
    const switchProject = async () => {
      if (!project || project.id===appState.activeProjectId) return;
      if ((fileDirty||tableDirty||imageDirty) && !window.confirm('有未保存编辑。切换到此项目会清空编辑内容，是否继续？')) throw Error('已取消项目切换。');
      await applyProjectState(await window.scodex.selectProject(project.id));
    };
    if (action.type==='send') return sendMessage(action.text,null,id);
    if (action.type==='continue') return continueMessage(id, action.messageId);
    if (action.type==='reply') {
      const target = action.messageId ? chat.messages.find(message => message.id === action.messageId && !message.pending) : null;
      if (action.messageId && !target) throw Error('回复目标已变化。');
      updateChat(() => ({ replyTo: target ? createReplyReference(target) : undefined }), id); return true;
    }
    if (action.type==='edit-message' || action.type==='retry-message') return sendMessage('', null, id, action);
    if (action.type==='fork') return forkAssistantMessage(id, action.messageId, true);
    if (action.type==='change-details' || action.type==='change-undo') {
      if (!chat.messages.some(message => message.fileChanges?.id === action.changeId)) throw Error('文件修改记录已变化。');
      if (action.type==='change-details') return window.scodex.taskChangeDetails(action.changeId,id,{summaryOnly:action.summaryOnly===true});
      const result = await window.scodex.undoTaskChanges(action.changeId,id);
      refreshTaskResults();
      return result;
    }
    if (action.type==='draft') { updateChat(()=>({draft:action.text}),id); return true; }
    if (action.type==='stop') {
      const request=[...activeRequestsRef.current.values()].find(r=>r.conversationId===id);
      if (!request) throw Error('此任务已结束。');
      return window.scodex.cancelMessage(request.requestId);
    }
    if (action.type==='approval') {
      const message=chat?.messages.find(m=>m.approval?.id===action.approvalId);
      if (!message||!activeRequestsRef.current.has(message.id)) throw Error('此审批已结束或变化。');
      return window.scodex.approveAgentCommand(action.approvalId,action.allowed);
    }
    if (action.type==='answer-question') {
      const message = chat?.messages.find(item => item.id === action.requestId && item.pending);
      if (message?.inputQuestion?.id !== action.questionId || activeRequestsRef.current.get(action.requestId)?.conversationId !== id) throw Error('此提问已结束或不属于当前聊天。');
      return window.scodex.answerQuestion({ requestId: action.requestId, conversationId: id, questionId: action.questionId, answers: action.answers });
    }
    if (action.type === 'delivery-result') {
      const source = chat?.messages.find(message => message.id === action.messageId && !message.pending);
      if (!source?.delivery?.artifacts?.some(file => file.path === action.path)) throw Error('该产物不属于此轮交付。');
      if (!await selectConversation(id)) throw Error('未能打开产物所属聊天，请回到主工作台。');
      const current = await window.scodex.getAppState();
      if ((current.activeProjectId || '') !== (chat.projectId || '')) throw Error('请在此聊天所属项目中查看产物。');
      requestTaskResults(id, current.workspaceRoot, source.id, action.path);
      await showContentTabs();
      return true;
    }
    if (action.type === 'source-reference') {
      const source = chat?.messages.find(message => message.id === action.messageId);
      if (!source || !messageHasSourceReference(source, action.reference)) throw Error('此源码引用已变化或不属于当前聊天。');
      await switchProject();
      const current = await window.scodex.getAppState();
      if ((current.activeProjectId || '') !== (chat.projectId || '')) throw Error('请在此聊天所属项目中查看源码。');
      if (!chat.archivedAt) selectConversation(id); else navigateView('assistant');
      openMessagePath(action.reference.path, action.reference, current.workspaceRoot);
      return true;
    }
    if (action.type==='focus'||action.type==='file') {
      await switchProject();
      if (chat&&!chat.archivedAt) selectConversation(id); else navigateView('assistant');
      if(action.type==='file') {
        if(!chat?.messages.some(m=>m.operations?.some(o=>o.path===action.path))) throw Error('此文件不在操作记录中。');
        await openWorkspaceFile(action.path);
      }
      return true;
    }
    if(action.type==='new-chat') return openChatDraft(id);
    throw Error('此窗口操作不受支持。');
  };
  useEffect(() => {
    const shortcut = event => {
      if (document.querySelector('.task-collaboration-dialog[open]')) return;
      if(event.isComposing||storageBusyRef.current||actionDialog||settingsDialogOpen||projectDialogOpen||commandOpen) return;
      const editable = event.target?.closest?.('input,textarea,select,[contenteditable="true"]');
      const action = [
        ['rename', shortcutBindings.rename], ['pin', shortcutBindings.pin],
        ['unread', shortcutBindings.unread], ['archive', shortcutBindings.archive],
      ].find(([, binding]) => matchesShortcut(event, binding) && (!editable || /^(Ctrl|Alt|Shift)\+/.test(binding)))?.[0];
      if(!action)return;event.preventDefault();
      const focused=event.target?.closest?.('[data-project-id],[data-chat-id]');
      const target=contextTarget||(focused?.dataset.projectId?{kind:'project',id:focused.dataset.projectId}:{kind:'chat',id:focused?.dataset.chatId||libraryRef.current?.activeId});
      const record=target.kind==='chat'?libraryRef.current?.conversations.find(c=>c.id===target.id):appState?.projects?.find(p=>p.id===target.id);
      if(!record)return;setContextTarget(null);if(focused)actionFocusRef.current=focused;
      performContextAction(action==='archive'&&record.archivedAt?'restore':action,target).catch(error=>showNotice(readableError(error)));
    };
    window.addEventListener('keydown',shortcut);return()=>window.removeEventListener('keydown',shortcut);
  });

  const retryFailed = (chat, messageId) => {
    return sendMessage('', null, chat.id, { type: 'retry-message', messageId, stamp: turnStamp(chat) })
      .catch(error => showNotice(readableError(error)));
  };

  const applyCodeToEditor = (code, language) => {
    const doc = codeDocumentRef.current || newCodeDocument();
    if (doc.saved !== doc.value && !window.confirm('替换编辑器中的未保存内容？')) return;
    codeLoad.current += 1;
    const open = codeEditorRef.current;
    if (open?.id === doc.id) open.view.dispatch(replaceCode(open.view.state, code));
    else doc.editor.state = doc.editor.state.update(replaceCode(doc.editor.state, code)).state;
    updateCodeDocument({ ...doc, value: editorText(doc.editor.state), language: language || '' });
    setActiveView('files');
    showNotice('代码已放入编辑器，保存后写入本机文件');
  };

  const copyMessage = async (message) => {
    try {
      await navigator.clipboard.writeText(answerForCopy(message));
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId(''), 1200);
    } catch { showNotice('复制失败。'); }
  };

  const forkAssistantMessage = async (chatId, messageId, detached = false) => {
    const current = libraryRef.current;
    if (storageBusyRef.current || historyStatus === 'error' || !current) throw Error('聊天存储不可用，请稍候。');
    const source = current.conversations.find(chat => chat.id === chatId);
    if (!source || source.archivedAt || appState?.projects?.some(project => project.id === source.projectId && project.archivedAt)) throw Error('请先恢复来源聊天。');
    const created = forkChatAtMessage(source, messageId);
    await window.scodex.inheritSkillPrivacy(chatId, created.id);
    if (libraryRef.current !== current) throw Error('聊天列表已变化，请重新分支。');
    const next = { ...current, activeId: detached ? current.activeId : created.id, conversations: [created, ...current.conversations] };
    setLibrary(next);
    if (!detached) setChatDraft(null);
    await window.scodex.saveHistory(historySnapshot(next));
    if (detached) return window.scodex.openWorkspaceWindow('chat', created.id);
    navigateView('assistant');
    return created.id;
  };

  const replyToMessage = (message) => {
    const reference = createReplyReference(message);
    if (!reference) return;
    updateChat(() => ({ replyTo: reference }));
    document.querySelector('textarea[aria-label="输入工作内容"]')?.focus();
  };

  useEffect(() => {
    const navigateByNumber = (shortcut) => {
      const match = /^(Ctrl|Alt)\+([1-9])$/.exec(shortcut);
      if (!match || Object.values(shortcutBindings).includes(shortcut)) return false;
      if (activeView === 'settings' || storageBusyRef.current || commandOpen || actionDialog || contextTarget || collaborationSource
        || messageEditor || officeDocument || modelDialogOpen || projectDialogOpen || settingsDialogOpen
        || document.querySelector('dialog[open], [aria-modal="true"]')) return false;
      const index = Number(match[2]) - 1;
      const chatModifier = preferences.numberShortcutMode === 'chats' ? 'Ctrl' : 'Alt';
      if (match[1] === chatModifier) {
        const projectId = appState?.activeProjectId || '';
        const chat = recentConversations.filter((item) => (item.projectId || '') === projectId)[index];
        if (!chat || attachmentReading.current) return false;
        selectConversation(chat.id).then((selected) => {
          if (selected && browserExpanded) savePreferences({ browserPanelExpanded: false });
        });
        return true;
      }
      if (!browserOpen) return false;
      setPanelRequest({ kind: 'tab-number', id: window.crypto.randomUUID(), index, workspaceRoot });
      return true;
    };
    const runConfigured = (shortcut, inPanel, browserTabId = '') => {
      if (!shortcut || storageBusyRef.current || commandOpen || actionDialog || contextTarget || collaborationSource
        || messageEditor || officeDocument || modelDialogOpen || projectDialogOpen || settingsDialogOpen
        || document.querySelector('dialog[open], [aria-modal="true"]')) return false;
      const command = CONFIGURABLE_MENU_SHORTCUTS.find((item) => shortcutBindings[item.id] === shortcut);
      if (!command || (browserTabId && !command.scope)) return false;
      if (command.action === 'browser-close' && !inPanel) {
        if (bottomDock.open && document.activeElement?.closest('.workbench-bottom-dock')) toggleBottomDock();
        else window.scodex.closeViaTabShortcut().catch((error) => showNotice(readableError(error)));
      } else if (command.scope === 'panel' || command.action === 'browser-address' || (command.action === 'browser-new' && browserOpen)) {
        if (!browserOpen || (command.scope === 'panel' && !inPanel)) return false;
        setPanelRequest({ kind: command.action, id: window.crypto.randomUUID(), workspaceRoot, browserTabId });
      } else if (browserTabId && (command.action === 'tab-next' || command.action === 'tab-previous')) {
        setPanelRequest({ kind: command.action, id: window.crypto.randomUUID(), workspaceRoot, browserTabId });
      } else runMenuAction(command.action, document.activeElement, Boolean(browserTabId));
      return true;
    };
    const onKey = (event) => {
      if (event.defaultPrevented || document.querySelector('.task-collaboration-dialog[open]')) return;
      if (storageBusyRef.current) { if (event.ctrlKey || event.metaKey) event.preventDefault(); return; }
      if (event.isComposing || projectDialogOpen || settingsDialogOpen || actionDialog || contextTarget) return;
      const editable = event.target?.closest?.('input,textarea,select,[contenteditable="true"]');
      const matches = (binding) => matchesShortcut(event, binding) && (!editable || /^(Ctrl|Alt|Shift)\+/.test(binding));
      if (matches(shortcutBindings.commandPalette)) { event.preventDefault(); setCommandOpen((value) => !value); return; }
      if (commandOpen) return;
      if (matches(shortcutBindings.settings)) { event.preventDefault(); setSettingsSection({ id: 'general' }); navigateView('settings'); return; }
      if (matches(shortcutBindings.files)) { event.preventDefault(); navigateView('files'); return; }
      if (matches(shortcutBindings.terminal)) { event.preventDefault(); runToolAction('terminal'); return; }
      if (matches(shortcutBindings.newChat)) { event.preventDefault(); newConversation(); return; }
      if (matches(shortcutBindings.browser)) { event.preventDefault(); toggleBrowser(); return; }
      if (matches(shortcutBindings.save)) {
        event.preventDefault();
        if (activeView === 'files') saveCodeFile();
        if (activeView === 'tables') saveTable();
        return;
      }
      const shortcut = shortcutFromEvent(event);
      if (!event.repeat && ((!editable || supportsEmbeddedShortcut(shortcut))
        && runConfigured(shortcut, Boolean(event.target?.closest?.('.browser-pane'))) || navigateByNumber(shortcut))) event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    const unsubscribe = window.scodex.onBrowserShortcut((request) => {
      if (request.workspaceRoot !== workspaceRoot?.toLowerCase()) return;
      if (request.type === 'number-navigation') navigateByNumber(request.shortcut);
      else if (request.type === 'configured-command') runConfigured(request.shortcut, true, request.tabId);
    });
    return () => { window.removeEventListener('keydown', onKey); unsubscribe(); };
  });

  const showBottomDock = (kind = 'terminal') => {
    setBottomDock(current => ({ open: true, kind, terminal: current.terminal || kind === 'terminal' }));
    if (browserExpanded) savePreferences({ browserPanelExpanded: false });
  };
  const toggleBottomDock = () => {
    if (bottomDock.open) setBottomDock(current => ({ ...current, open: false }));
    else showBottomDock(bottomDock.kind);
  };
  const summaryPinned = preferences.chatSummaryPinned === true;
  const summaryOpen = Boolean(currentChat && (summaryPinned || summaryPreviewChat === currentChat.id) && contextTarget?.variant !== 'header');
  const toggleChatSummary = () => {
    setSummaryPreviewChat('');
    savePreferences({ chatSummaryPinned: !summaryPinned });
  };
  const dismissChatSummary = () => {
    setSummaryPreviewChat('');
    if (summaryPinned) savePreferences({ chatSummaryPinned: false });
  };
  const previewChatSummary = () => {
    if (summaryOpen) dismissChatSummary();
    else if (currentChat) { setContextTarget(null); setSummaryPreviewChat(currentChat.id); }
  };
  const canCreateSummaryOutput = Boolean(currentChat && canShareContext && !sending && !storageBusy && !workflowBusy);
  const summaryOutput = getChatOutput(currentChat?.draftOutputKind, prompt);
  const summaryPage = currentChat?.summaryPageOpen && typeof currentChat.summaryPage === 'string' ? {
    id: `summary-page-${currentChat.id}`, content: currentChat.summaryPage,
    onChange: content => updateChat(() => ({ summaryPage: content }), currentChat.id),
    onClose: () => updateChat(() => ({ summaryPageOpen: false }), currentChat.id),
  } : null;
  const createSummaryOutput = (kind) => {
    if (!canCreateSummaryOutput || storageBusyRef.current || workflowBusyRef.current) return;
    if (kind === 'page') {
      updateChat(chat => ({ summaryPage: chat.summaryPage ?? '', summaryPageOpen: true }), currentChat.id);
      setPanelRequest({ kind: 'summary-page', chatId: currentChat.id, id: window.crypto.randomUUID() });
      savePreferences({ browserPanelOpen: true, browserPanelExpanded: false });
      return;
    }
    const output = getChatOutput(kind);
    if (!output) return;
    updateChat(chat => selectChatOutput(chat, output), currentChat.id);
    const composer = document.querySelector('textarea[aria-label="输入工作内容"]');
    composer?.focus();
    requestAnimationFrame(() => {
      if (document.activeElement === composer) composer.setSelectionRange(composer.value.length, composer.value.length);
    });
  };

  const openTerminalTool = (kind) => {
    if (preferences.terminalPlacement === 'bottom') showBottomDock(kind);
    else {
      setPanelRequest({ kind, id: window.crypto.randomUUID() });
      showContentTabs();
    }
  };
  const runToolbarEnvironment = async (projectId, action) => {
    if (projectId !== appState?.activeProjectId || runningEnvironments.current.has(projectId)) return;
    runningEnvironments.current.add(projectId);
    const initial = { name: action.name, busy: true };
    setEnvironmentRuns(current => ({ ...current, [projectId]: initial }));
    openTerminalTool('environment-output');
    let result;
    try { result = await window.scodex.runEnvironmentAction(projectId, action.id); }
    catch (error) { result = { ok: false, error: readableError(error) }; }
    finally { runningEnvironments.current.delete(projectId); }
    setEnvironmentRuns(current => ({ ...current, [projectId]: { ...initial, ...result, busy: false } }));
  };
  const environmentRun = environmentRuns[appState?.activeProjectId];
  const runToolAction = (id) => {
    if (storageBusyRef.current || settingsDialogOpen) return;
    if (id === 'agent-task') {
      navigateView('assistant');
      if (!canShareContext) showNotice('当前仅对话；如需操作本机，请将权限切换为完全访问');
      document.querySelector('[aria-label=输入工作内容]')?.focus(); return;
    }
    if (id === 'new-chat') { newConversation(); return; }
    if (id === 'reveal-project') { revealWorkspace(); return; }
    if (id.startsWith('setting:')) { setSettingsSection({ id: id.slice(8) }); navigateView('settings'); return; }
    if (id === 'terminal') { openTerminalTool('terminal'); return; }
    if (id === 'browser' || id === 'services') {
      setPanelRequest({ kind: id, id: window.crypto.randomUUID() });
      showContentTabs(); return;
    }
    navigateView(id);
  };
  const tabsHideChat = () => browserOpen && window.matchMedia('(max-width: 850px)').matches;
  useLayoutEffect(() => {
    if (!workbenchFocus) return;
    const panel = workbenchFocus === 'tabs' && document.querySelector('.browser-pane:not([hidden])');
    const target = workbenchFocus === 'chat'
      ? document.querySelector('.main-panel textarea[aria-label="输入工作内容"]')
      : panel?.querySelector('[role="tab"][aria-selected="true"]') || panel?.querySelector('[aria-label="新建标签页"]');
    if (target?.getClientRects().length) target.focus();
    setWorkbenchFocus(null);
  }, [workbenchFocus]);
  const focusMainComposer = async (fromTabs = false) => {
    setActiveView('assistant');
    const hideTabs = fromTabs && tabsHideChat();
    if (hideTabs || preferences.browserPanelExpanded) {
      const saved = await savePreferences({ browserPanelExpanded: false, ...(hideTabs ? { browserPanelOpen: false } : {}) });
      if (!saved) return;
    }
    setWorkbenchFocus('chat');
  };
  const focusContentTabs = async () => {
    if (!browserOpen && !await savePreferences({ browserPanelOpen: true, browserPanelExpanded: false })) return;
    if (activeView === 'settings' && window.matchMedia('(max-width: 850px)').matches) setActiveView('assistant');
    setWorkbenchFocus('tabs');
  };
  const runMenuAction = (action, origin = document.activeElement, fromWeb = false) => {
    const editor = codeEditorRef.current?.view;
    if ((action === 'undo' || action === 'redo') && editor && (editor.hasFocus || editor.contentDOM.contains(origin))) {
      if (!editor.compositionStarted) (action === 'undo' ? undo : redo)(editor);
      return;
    }
    if (['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll', 'zoom-in', 'zoom-out', 'zoom-reset', 'fullscreen', 'close-window'].includes(action)) {
      window.scodex.runWindowCommand(action).catch((error) => showNotice(readableError(error)));
      return;
    }
    if (action === 'new-window') {
      const kind = appState?.activeProjectId ? 'project' : 'chat';
      const id = kind === 'project' ? appState.activeProjectId : library?.activeId;
      openTargetWindow(kind, id).catch((error) => showNotice(readableError(error)));
    }
    else if (action === 'new-chat') newConversation();
    else if (action === 'temporary-chat') {
      setPanelRequest({ kind: 'temporary-chat', id: window.crypto.randomUUID(), workspaceRoot });
      showContentTabs();
    }
    else if (action === 'new-project') openProjectDialog();
    else if (action === 'open-folder') handleChooseWorkspace();
    else if (action === 'quit-app') window.scodex.quitApp().catch((error) => showNotice(readableError(error)));
    else if (action === 'sidebar') compactNavigation ? setCompactRailOpen(value => !value) : savePreferences({ railCollapsed: !railCollapsed });
    else if (action === 'navigation-panel') savePreferences({ showNavigationPanel: !navigationPanelVisible });
    else if (action === 'bottom-panel') toggleBottomDock();
    else if (action === 'pin-chat-summary') toggleChatSummary();
    else if (action === 'editor-status-bar') savePreferences({ showEditorStatusBar: !preferences.showEditorStatusBar });
    else if (action === 'terminal') runToolAction('terminal');
    else if (action === 'side-chat') { setPanelRequest({ kind: 'chat', id: window.crypto.randomUUID() }); showContentTabs(); }
    else if (action === 'mini') openMiniFromShortcut(appState?.activeProjectId || '').catch((error) => showNotice(readableError(error)));
    else if (action === 'browser') toggleBrowser();
    else if (action === 'browser-address') {
      if (activeView === 'settings' && window.matchMedia('(max-width: 1100px)').matches) setActiveView('assistant');
      const focusAddress = () => setPanelRequest({ kind: action, id: window.crypto.randomUUID(), workspaceRoot, activateBrowser: true });
      if (browserOpen) focusAddress();
      else showContentTabs().then(saved => { if (saved) focusAddress(); });
    }
    else if (action === 'switch-chat-tabs') {
      if (fromWeb || origin?.closest?.('.browser-pane') || browserExpanded || (activeView !== 'settings' && tabsHideChat())) focusMainComposer(true);
      else focusContentTabs();
    }
    else if (['browser-new', 'browser-back', 'browser-forward', 'browser-reload'].includes(action)) {
      const type = { 'browser-new': 'new', 'browser-back': 'back', 'browser-forward': 'forward', 'browser-reload': 'reload' }[action];
      window.scodex.browserAction({ type }).catch((error) => showNotice(readableError(error)));
      if (action === 'browser-new') showContentTabs();
      else savePreferences({ browserPanelOpen: true, browserPanelExpanded: false });
    }
    else if (action === 'nav-previous' || action === 'nav-next') {
      const index = NAVIGATION.findIndex((item) => item.id === activeView);
      navigateView(NAVIGATION[(Math.max(0, index) + (action === 'nav-next' ? 1 : NAVIGATION.length - 1)) % NAVIGATION.length].id);
    }
    else if (action === 'tab-previous' || action === 'tab-next') {
      setPanelRequest({ kind: action, id: window.crypto.randomUUID() });
      savePreferences({ browserPanelOpen: true, browserPanelExpanded: false });
    }
    else if (action === 'project-next' || action === 'project-previous') {
      const projects = sortedProjects.filter(item => !item.archivedAt);
      const step = action === 'project-next' ? 1 : -1;
      const index = projects.findIndex(item => item.id === appState?.activeProjectId);
      const next = index < 0 ? projects[step > 0 ? 0 : projects.length - 1] : projects[(index + step + projects.length) % projects.length];
      if (next && next.id !== appState?.activeProjectId && !attachmentReading.current) {
        selectProject(next.id).then((selected) => { if (selected) navigateView('assistant'); });
      }
    }
    else if (action === 'focus-composer') focusMainComposer();
    else if (action === 'import-settings' || action === 'plugin-settings') {
      setSettingsSection({ id: action === 'import-settings' ? 'import' : 'plugins' });
      navigateView('settings');
    }
    else if (action === 'find') setCommandOpen(true);
    else if (action === 'back') goHistory(-1);
    else if (action === 'forward') goHistory(1);
    else if (action === 'tasks') navigateView('tasks');
    else if (action.startsWith('help-')) setWorkbenchHelp({ action });
    else if (['settings', 'shortcuts', 'diagnostics', 'system-status', 'about'].includes(action)) {
      setSettingsSection({ id: { settings: 'general', shortcuts: 'shortcuts', diagnostics: 'agent', 'system-status': 'environment', about: 'about' }[action] });
      navigateView('settings');
    }
  };
  const useSelectedText = async (target) => {
    if (!selectionAction?.text) return;
    try { if (currentChat?.id) await window.scodex.assertChatShareable(currentChat.id); }
    catch (error) { showNotice(readableError(error)); return; }
    const quote = selectionAction.text.split(/\r?\n/).map(line => '> ' + line).join('\n');
    const currentDraft = target === 'main' ? (currentChat?.draft || '').trimEnd() : '';
    const next = [currentDraft, quote].filter(Boolean).join('\n\n');
    if (next.length > 64000) {
      showNotice('选中文字加入后超出草稿长度，请缩短选区或草稿。');
      return;
    }
    setSelectionAction(null);
    window.getSelection()?.removeAllRanges();
    if (target === 'main') {
      setPrompt(next);
      focusMainComposer(true).catch((error) => showNotice(readableError(error)));
    } else {
      setPanelRequest({ kind: 'chat', text: quote, id: window.crypto.randomUUID() });
      showContentTabs();
    }
  };
  useEffect(() => window.scodex.onAppCommand((action) => {
    if (action?.error) { showNotice(action.error); return; }
    if (Array.isArray(action?.computerControlAllowedExecutables)) {
      setPreferences(current => ({ ...current, computerControlAllowedExecutables: action.computerControlAllowedExecutables }));
      return;
    }
    if (typeof action?.miniProjectId === 'string') openMiniFromShortcut(action.miniProjectId).catch(error => showNotice(readableError(error)));
    else if (action === 'settings') { setSettingsSection({ id: 'general' }); navigateView('settings'); }
    else if (typeof action === 'string') runToolAction(action);
  }));

  const workspaceHomeSubmitting = useRef(false);
  const workspaceDraft = chatDraft || (currentChat && !currentChat.messages?.length ? currentChat : null);
  const workspaceHomeScope = JSON.stringify([workspaceRoot, appState?.activeProjectId, preferences.contextAccess]);
  const workspaceHomeScopeRef = useRef(workspaceHomeScope);
  workspaceHomeScopeRef.current = workspaceHomeScope;
  const ensureWorkspaceDraft = () => {
    if (!libraryRef.current || storageBusyRef.current || submittingDraft.current || attachmentReading.current) throw Error('请等待附件或聊天存储处理完成。');
    const draft = chatDraftRef.current;
    if (draft) return draft;
    const selected = libraryRef.current.conversations.find(chat => chat.id === libraryRef.current.activeId && !chat.archivedAt);
    if (selected && !selected.messages?.length) return selected;
    const created = { ...newChatRecord(appState?.activeProjectId || '', preferences.defaultMode), reasoningEffort: agentSettings.defaultReasoningEffort };
    setChatDraft(created);
    return created;
  };
  const workspaceHomeMaterials = workspaceDraft ? [
    ...imageAttachments.map(item => ({ id: 'image-' + item.id, name: item.name || '图片', onRemove: () => setImageAttachments(items => items.filter(value => value !== item)) })),
    ...attachments.map((item, index) => ({ id: 'file-' + (item.id || index), name: item.name || '文件', onRemove: () => setAttachments(items => items.filter(value => value !== item)) })),
    ...folderAttachments.filter(item => item.chatId === workspaceDraft.id).map(item => ({ id: 'folder-' + item.id, name: item.name || '文件夹', onRemove: () => setFolderAttachments(items => items.filter(value => value !== item)) })),
    ...(fileContext ? [{ id: 'context', name: fileContext.name || fileContext.path || '文件上下文', onRemove: () => setFileContext(null) }] : []),
    ...pendingAttachments.map(item => ({ ...item, pending: true, onRemove: () => removePendingAttachment(item.id) })),
  ] : [];
  const workspaceTasks = workspaceHomeTasks(library?.conversations, appState?.projects, appState?.activeProjectId || '', liveRequests);
  const progressChat = currentChat?.messages?.length ? currentChat : library?.conversations.find(chat => chat.id === library.activeId);
  const workspaceHome = {
    scope: workspaceHomeScope, draftId: workspaceDraft?.id || '', draft: workspaceDraft?.draft || '',
    disabled: !library || storageBusy || workflowBusy || attachmentLoading || draftSubmitting,
    canAttach: canShareContext, workspaceRoot,
    projectName: appState?.projects?.find(project => project.id === (workspaceDraft?.projectId ?? appState?.activeProjectId))?.name || '普通对话',
    materials: workspaceHomeMaterials, ...workspaceTasks,
    progress: progressChat && (!progressChat.projectId || progressChat.projectId === appState?.activeProjectId) && !progressChat.archivedAt
      ? workspaceTaskProgress(progressChat, liveRequests.find(request => request.conversationId === progressChat.id)) : null,
    onChange: value => {
      const target = ensureWorkspaceDraft();
      updateChat(() => ({ draft: value, draftOutputKind: undefined }), target.id);
    },
    onFiles: async files => {
      const scope = workspaceHomeScopeRef.current;
      const target = ensureWorkspaceDraft();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (workspaceHomeScopeRef.current !== scope || activeComposerId() !== target.id) return false;
      return attachChatFiles(files, { chatId: target.id, isCurrent: () => workspaceHomeScopeRef.current === scope && activeComposerId() === target.id });
    },
    onSubmit: async id => {
      if (workspaceHomeSubmitting.current || !id || activeComposerId() !== id || attachmentReading.current) return false;
      const target = chatDraftRef.current || libraryRef.current?.conversations.find(chat => chat.id === id);
      if (!target || target.messages?.length || target.archivedAt) return false;
      workspaceHomeSubmitting.current = true;
      try {
        const submitted = await sendMessage(target.draft, null, null, null, null, null, null, undefined, { returnAfterSubmit: true });
        if (!submitted?.started) return false;
        setActiveView('assistant');
        return true;
      } finally { workspaceHomeSubmitting.current = false; }
    },
    onOpenTask: async (id, destination = 'chat') => {
      const unsent = chatDraftRef.current;
      const buffer = composerSnapshotRef.current?.value;
      if (unsent && (unsent.draft?.trim() || buffer?.attachments.length || buffer?.imageAttachments.length || buffer?.fileContext || buffer?.folderAttachments?.length)) {
        if (destination === 'results') return { previewId: id };
        await openTargetWindow('chat', id);
        showNotice('已在独立窗口打开原任务，当前草稿和材料保持不变。');
        return;
      }
      if (!await selectConversation(id, undefined, destination)) throw Error('任务暂时无法打开，请等待当前操作完成。');
    },
    resultPreview: id => {
      const chat = library?.conversations.find(item => item.id === id && !item.archivedAt && !item.backupImported
        && (!item.projectId || item.projectId === appState?.activeProjectId));
      if (!chat || !workspaceRoot) return null;
      return { title: chat.title || '任务成果', conversationId: chat.id, messages: chat.messages,
        workspaceRoot, revision: taskResultsRevision, onRefresh: refreshTaskResults,
        canAttach: canShareContext, attachmentBusy: true,
        onBrowse: () => setPanelRequest({ kind: 'files', path: workspaceRoot, workspaceRoot, id: window.crypto.randomUUID() }) };
    },
    onAllTasks: () => navigateView('recent'), onOpenFile: openWorkspaceFile,
  };

  const currentTitle = activeView === 'settings' ? '设置' : activeView === 'mcp' ? 'MCP 连接' : NAVIGATION.find((item) => item.id === activeView)?.label || '助手';
  const currentProject = appState?.projects?.find((project) => project.id === composerProjectId && !project.archivedAt);
  const currentProjectName = currentProject?.name || '普通对话';
  const goalMessageId = currentChat?.goalRun?.messageId || goalResumeMessageId(currentChat, currentChat?.goal);
  const goalMessage = goalMessageId ? messages.find(message => message.id === goalMessageId) : null;
  const sourcesProject = canShareContext && projectSourcesProjectId && appState?.activeProjectId === projectSourcesProjectId
    ? appState.projects.find(project => project.id === projectSourcesProjectId && !project.archivedAt) : null;
  useEffect(() => { setProjectSourcesProjectId(''); }, [appState?.activeProjectId]);
  const closeProjectSources = () => {
    setProjectSourcesProjectId('');
    if (activeView === 'assistant') requestAnimationFrame(() => composerInputRef.current?.focus({ preventScroll: true }));
  };
  const openCalculator = () => window.scodex.openCalculator().catch(error => showNotice(readableError(error)));
  const managementGuide = activeView === 'recent' && appState && library && !preferences.dismissedWorkflowGuides?.includes('manage')
    ? <WorkflowGuidePrompt section="manage"
        onOpen={() => setWorkbenchHelp({ action: 'help-docs', guideSection: 'manage' })}
        onDismiss={async origin => {
          const skipped = await savePreferences({ dismissWorkflowGuide: 'manage' });
          if (!skipped || (document.activeElement !== origin && document.activeElement !== document.body)) return;
          document.querySelector('.recent-task-filter select')?.focus({ preventScroll: true });
        }} />
    : null;

  const toggleProjectList = (setter, id) => setter(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const sidebarChatRow = (chat, nested = false) => {
    const request = liveRequests.find(item => item.conversationId === chat.id);
    const activeMessage = request && chat.messages.find(message => message.id === request.requestId);
    const lastMessage = chat.messages.at(-1);
    const status = request
      ? request.paused ? '已暂停' : activeMessage?.approval || activeMessage?.inputQuestion ? '等待处理' : '正在运行'
      : chat.running ? '正在运行' : lastMessage?.error && !lastMessage.cancelled ? '执行失败' : '';
    const projectName = appState?.projects?.find(project => project.id === chat.projectId)?.name;
    const description = [projectName, status, chat.unreadResult && '未读'].filter(Boolean).join(' · ');
    const preview = { kind: 'chat', title: chat.title, project: projectName,
      time: Number.isFinite(Date.parse(chat.updatedAt)) ? new Date(chat.updatedAt).toLocaleString('zh-CN') : '', status };
    return <div className={'sidebar-conversation-row' + (sidebar.drag?.id === chat.id ? ' is-dragging' : '')} key={chat.id}
      onPointerEnter={event => sidebar.showPreview(event, preview)} onPointerLeave={sidebar.hidePreview} onClickCapture={sidebar.captureClick}>
      <button type="button" data-chat-id={nested ? undefined : chat.id} data-project-chat-id={nested ? chat.id : undefined}
        className={(nested ? 'reference-project-chat' : 'recent-item') + (chat.id === selectedChatId ? ' active' : '')}
        title={[chat.title, description].filter(Boolean).join('\n')} aria-description={description || undefined} aria-current={chat.id === selectedChatId ? 'true' : undefined}
        onPointerDown={event => sidebar.startDrag(event, chat, !request && !chat.running && !chat.teamTask && !storageBusy && !attachmentLoading)}
        onDragStart={event => event.preventDefault()}
        onFocus={event => sidebar.showPreview(event, preview)} onBlur={sidebar.hidePreview}
        onClick={() => selectConversation(chat.id)} onContextMenu={event => openContextMenu(event, 'chat', chat.id)}
        onKeyDown={event => contextKeys(event, 'chat', chat.id)}>
        <span>{chat.title}</span>
        {chat.pinned && <Pin size={13} aria-label="已置顶" />}
        {status === '正在运行' ? <LoaderCircle size={13} className="spin" aria-label={status} />
          : status === '已暂停' ? <Pause size={13} aria-label={status} />
          : status && <CircleAlert size={13} className={status === '执行失败' ? 'sidebar-chat-error' : 'sidebar-chat-waiting'} aria-label={status} />}
        {chat.unreadResult && <i className="chat-unread-dot" role="img" aria-label="未读" />}
      </button>
      <button type="button" className="sidebar-conversation-quick icon-button" aria-label={(chat.pinned ? '取消置顶 ' : '置顶 ') + chat.title}
        onClick={() => chatAction('pin', chat.id).catch(error => showNotice(readableError(error)))}><Pin size={14} aria-hidden="true" /></button>
      <button type="button" className="sidebar-conversation-quick icon-button" aria-label={'归档 ' + chat.title} disabled={Boolean(request || chat.running)}
        onClick={() => chatAction('archive', chat.id).catch(error => showNotice(readableError(error)))}><Archive size={14} aria-hidden="true" /></button>
      <button type="button" className="sidebar-conversation-more icon-button" aria-label={'会话选项 ' + chat.title}
        aria-haspopup="menu" onClick={event => openContextMenu(event, 'chat', chat.id)}><Ellipsis size={15} aria-hidden="true" /></button>
    </div>;
  };

  return (
    <ComposerEditorSettings.Provider value={{ plain: preferences.plainTextEditor !== false, spellCheck: preferences.chatSpellCheck !== false }}>
    <div inert={storageBusy || Boolean(actionDialog)} data-workbench-view={activeView} className={'app-shell reference-shell has-desktop-menu ' + (railCollapsed ? 'rail-collapsed ' : '') + (!navigationPanelVisible ? 'navigation-panel-hidden ' : '') + (browserOpen ? 'has-browser ' : '') + (browserExpanded ? 'browser-expanded ' : '') + (activeView === 'settings' ? 'settings-open ' : '') + (!preferences.showEditorStatusBar ? 'hide-editor-statusbar' : '')} {...appearance.attributes} style={{
      ...appearance.style,
      '--browser-panel-width': (panelWidth ?? preferences.browserPanelWidth ?? 400) + 'px',
    }}>

      <AppMenuBar onAction={runMenuAction} onOpenChange={setDesktopMenuOpen} shortcuts={shortcutBindings} disabled={storageBusy || Boolean(actionDialog)}
        sidebarExpanded={!railCollapsed} sidebarAvailable={activeView !== 'settings' && !browserExpanded && !(browserOpen && narrowWorkbench)}
        canGoBack={!attachmentLoading && !settingsDialogOpen && Boolean(findLocation(navigation, -1, canVisitLocation))}
        canGoForward={!attachmentLoading && !settingsDialogOpen && Boolean(findLocation(navigation, 1, canVisitLocation))} />
        {workbenchHelp && <WorkbenchHelpDialog key={workbenchHelp.action} {...workbenchHelp} version={appState?.version || "—"} onClose={() => setWorkbenchHelp(null)} />}
        {preferences.confettiEffects === true && confettiBurst > 0 && <WorkbenchConfetti key={confettiBurst} />}
      {compactNavigation && compactRailOpen && <div className="compact-navigation-backdrop" aria-hidden="true" onClick={() => setCompactRailOpen(false)} />}
      <aside ref={compactRailRef} className="rail" id="workbench-sidebar" inert={railCollapsed}
        role={compactNavigation && compactRailOpen ? 'dialog' : undefined} aria-modal={compactNavigation && compactRailOpen || undefined} aria-label="工作台导航">
        <div className="brand-row">
          <WorkspaceSwitcher projects={appState?.projects} activeId={appState?.activeProjectId ?? ''}
            disabled={!library || attachmentLoading || storageBusy} onSelect={switchWorkspace} />
          <button className="icon-button reference-notifications" aria-label="查看任务与未读聊天" title="任务与未读聊天" onClick={() => navigateView('recent')}><Bell size={16}/>{(library?.conversations||[]).some(c=>c.unreadResult)&&<i className="chat-unread-dot"/>}</button>
          <button className="icon-button" aria-label="搜索工具与聊天" title="搜索" onClick={() => setCommandOpen(true)}><Search size={16}/></button>
        </div>
        <button type="button" className="reference-new-chat" aria-label="新聊天" disabled={attachmentLoading||storageBusy||!library||draftSubmitting} onClick={newConversation}><SquarePen size={16}/><span>新聊天</span></button>
        {navigationPanelVisible && <SidebarFeatureNavigation activeView={activeView} onView={navigateView} entries={NAVIGATION} />}
        <div className="rail-section-head project-section-heading"><span>项目</span><button className="icon-button small" aria-label="创建项目" title="创建项目" disabled={draftSubmitting} onClick={() => openProjectDialog()}><Plus size={15} /></button></div>
        <div className="recent-list project-list" aria-label="项目列表">
          {sortedProjects.filter(project => Boolean(project.archivedAt) === showArchivedProjects).map(project => {
            const chats = sidebarRecents.filter(chat => chat.projectId === project.id);
            const open = !collapsedProjects.has(project.id) && !project.archivedAt;
            const showAll = expandedProjectLists.has(project.id);
            const listId = 'sidebar-project-' + project.id;
            return <div className={'sidebar-project' + (sidebar.drag?.target === project.id ? ' is-drop-target' : '')} key={project.id}
              data-sidebar-drop={project.id} data-drop-disabled={Boolean(project.archivedAt)}>
              <div className="sidebar-project-row"
                onPointerEnter={event => sidebar.showPreview(event, { kind: 'project', id: project.id, title: project.name, path: project.path,
                  count: chats.length })} onPointerLeave={sidebar.hidePreview}>
                <button type="button" data-project-id={project.id} className={'recent-item project-item ' + (project.id === sidebarProjectId ? 'active ' : '') + (project.archivedAt ? 'archived' : '')}
                  onClick={() => { if (project.archivedAt) { showNotice('右键点击可恢复已归档项目'); return; } selectProject(project.id); navigateView('assistant'); }}
                  onContextMenu={event => openContextMenu(event, 'project', project.id)} onKeyDown={event => contextKeys(event, 'project', project.id)}
                  title={project.path} aria-description={project.path} aria-current={project.id === sidebarProjectId ? 'true' : undefined}>
                  <FolderOpen size={16} aria-hidden="true" /><span>{project.name}</span>
                  {project.pinned && <Pin size={13} aria-label="已置顶" />}
                  {project.unread && <i className="chat-unread-dot" role="img" aria-label="未读项目" />}
                </button>
                {!project.archivedAt && chats.length > 0 && <button type="button" className="icon-button sidebar-project-toggle"
                  aria-label={(open ? '收起 ' : '展开 ') + project.name + ' 的聊天'} aria-expanded={open} aria-controls={listId}
                  onClick={() => toggleProjectList(setCollapsedProjects, project.id)}><ChevronDown size={14} aria-hidden="true" /></button>}
              </div>
              {!project.archivedAt && chats.length > 0 && <div className="reference-project-chats" id={listId} hidden={!open}>
                {(showAll ? chats : chats.slice(0, 3)).map(chat => sidebarChatRow(chat, true))}
                {chats.length > 3 && <button type="button" className="sidebar-show-chats" aria-expanded={showAll}
                  onClick={() => toggleProjectList(setExpandedProjectLists, project.id)}>{showAll ? '收起更多聊天' : '查看更多聊天'}</button>}
              </div>}
            </div>;
          })}
          {!(appState?.projects||[]).some(p=>Boolean(p.archivedAt)===showArchivedProjects)&&<div className="rail-empty">{showArchivedProjects?'没有已归档项目':'暂无项目'}</div>}
          {(showArchivedProjects || (appState?.projects || []).some(p => Boolean(p.archivedAt))) && <button className="project-archive-toggle" aria-label={showArchivedProjects?'返回项目列表':'查看已归档项目'} onClick={()=>setShowArchivedProjects(v=>!v)}><Archive size={14}/>{showArchivedProjects?'返回项目':'已归档项目'}</button>}
        </div>

        <div data-sidebar-drop="" className={'sidebar-recent-group' + (sidebar.drag?.target === '' ? ' is-drop-target' : '')}>
        <div className="rail-section-head recent-section-heading"><span>最近</span><button className="icon-button small" aria-label="新建对话" title="新建对话" onClick={newProjectlessConversation} disabled={attachmentLoading || storageBusy || !library || draftSubmitting}><Plus size={15} /></button></div>
        <div className="recent-list" aria-label="最近对话">
          {sidebarRecents.map(chat => sidebarChatRow(chat))}
          {!sidebarRecents.length && <div className="rail-empty">暂无最近对话</div>}
        </div>
        </div>
        <div className="rail-spacer" />
        <button type="button" className="rail-settings-entry settings-activity" aria-label="设置" aria-current={activeView === 'settings' ? 'page' : undefined} onClick={() => navigateView('settings')}><Settings size={16} aria-hidden="true"/><span>设置</span></button>
      </aside>
      {sidebar.preview && !sidebar.drag && <div className="sidebar-hover-card" role="tooltip"
        style={{ left: sidebar.preview.left, top: sidebar.preview.top }} onPointerEnter={sidebar.keepPreview} onPointerLeave={sidebar.hidePreview}>
        <strong>{sidebar.preview.title}</strong>
        {sidebar.preview.kind === 'project' ? <>
          <span>{sidebar.preview.count} 个聊天</span>
          <span>{projectPreviewInfo?.id !== sidebar.preview.id ? '正在读取仓库…' : projectPreviewInfo.error ? '仓库信息暂不可用'
            : projectPreviewInfo.repository ? [projectPreviewInfo.repository, projectPreviewInfo.branch].filter(Boolean).join(' · ') : '本地项目'}</span><code>{sidebar.preview.path}</code>
          <button type="button" className="text-tool" onClick={() => {
            setActionDialog({ type: 'rename', kind: 'project', id: sidebar.preview.id, value: sidebar.preview.title, description: '编辑项目名称。' });
            sidebar.hidePreview();
          }}><PencilLine size={14} />编辑项目</button>
        </> : <>
          {sidebar.preview.project && <span>{sidebar.preview.project}</span>}
          {sidebar.preview.time && <time>{sidebar.preview.time}</time>}
          {sidebar.preview.status && <span>{sidebar.preview.status}</span>}
        </>}
      </div>}
      {sidebar.drag && <div className="sidebar-drag-preview" aria-hidden="true" data-invalid={sidebar.drag.invalid}
        style={{ left: Math.max(8, Math.min(sidebar.drag.x + 14, window.innerWidth - 260)), top: Math.min(sidebar.drag.y + 12, window.innerHeight - 52) }}>
        <MessageSquare size={15} /> <span>{sidebar.drag.title}</span>
        {sidebar.drag.invalid && <CircleAlert size={14} />}
      </div>}

      <main className="main-panel">
        {activeView !== 'settings' && <header className={'topbar' + (activeView === 'assistant' ? ' task-topbar' : '')}>
          <div className="breadcrumb">{activeView === 'assistant' ? currentChat && !chatDraft && <button type="button" className="chat-title-trigger"
            aria-label="聊天选项" aria-haspopup="menu" aria-expanded={contextTarget?.variant === 'header'}
            title={currentChat.title || currentProjectName} disabled={storageBusy || attachmentLoading}
            onClick={event => openContextMenu(event, 'chat', currentChat.id, 'header')}
            onKeyDown={event => { if (event.key === 'ArrowDown') openContextMenu(event, 'chat', currentChat.id, 'header'); }}>
            <strong>{messages.length ? currentChat.title : currentProjectName}</strong><ChevronDown size={14} aria-hidden="true" />
          </button> : <><span>工作台</span><ChevronRight size={14} /><strong>{currentTitle}</strong>{activeFile && activeView === 'files' && <><ChevronRight size={14} /><span className="breadcrumb-file">{activeFile.split(/[\\/]/).pop()}</span>{fileDirty && <i className="dirty-dot" />}</>}</>}</div>
          <div className="topbar-actions">
            {!['assistant', 'settings'].includes(activeView) && preferences.showBottomPanelControl !== false && <button type="button" className="icon-button bottom-panel-toggle" aria-label="底部面板" title="底部面板" aria-expanded={bottomDock.open} onClick={toggleBottomDock}><PanelBottom size={17} /></button>}
            {apiState === 'unavailable' && <span className={`top-status ${apiState === 'connected' ? 'is-online' : apiState === 'unavailable' ? 'is-warning' : ''}`}><span className="status-dot" />{appState?.localModelActive && appState.localModelAvailable ? '本地模型' : apiStateLabel(apiState, appState?.hasCredential)}</span>}
            {['error', 'saving'].includes(historyStatus) && <span className={`history-save-state ${historyStatus === 'error' ? 'error' : ''}`} role="status">{historyStatus === 'saved' ? '已保存到本机' : historyStatus === 'error' ? '对话保存异常' : historyStatus === 'saving' ? '正在保存…' : '正在读取…'}</span>}
            {activeView === 'assistant' && currentChat && !chatDraft && <>
              {taskResults && <button type="button" className="icon-button task-results-toggle" aria-label="查看任务结果" title="查看任务结果" aria-controls="browser-tab-content" onClick={openTaskResults}><Files size={15} aria-hidden="true" />结果</button>}
              <ChatSummaryToggle open={summaryOpen} pinned={summaryPinned} onToggle={previewChatSummary} />
            </>}
            <button type="button" className="icon-button browser-toggle" title={browserOpen ? '隐藏标签工作台' : '展开标签工作台'} aria-label={browserOpen ? '隐藏第三工作台' : '打开第三工作台'} aria-pressed={browserOpen} onClick={toggleBrowser}><PanelRight size={activeView === 'assistant' ? 15 : 20} aria-hidden="true" /></button>
          </div>
        </header>}

        {activeView === 'assistant' && (
          <div className={'conversation-layout' + (summaryOpen && !chatDraft ? ' has-summary' : '')}>
          <section className={`assistant-view task-chat-view ${messages.length === 0 ? 'assistant-view-empty' : ''}`} onDragEnter={(event) => fileDrag(event, 'enter')} onDragOver={(event) => fileDrag(event, 'over')} onDragLeave={(event) => fileDrag(event, 'leave')} onDrop={(event) => fileDrag(event, 'drop')}>
            {fileDragActive && <div className="chat-file-drop-overlay" role="status"><strong>{!canShareContext ? '请先更改权限' : storageBusy ? '请等待聊天存储更新完成' : [...activeRequestsRef.current.values()].some(request => request.conversationId === currentChat?.id) ? '请等当前任务结束' : '松开即可添加'}</strong></div>}
            <MessageTimeline ref={messageTimelineRef} conversationId={currentChat?.id} messages={displayMessages} positions={messagePositions.current}>
              {messages.length === 0 && !queuedMessages?.length ? (
                <Dashboard draft={Boolean(chatDraft)} projectName={currentProject?.name} showSuggestions={preferences.homeSuggestions} onSuggestion={(suggestion) => { setPrompt((current) => [current.trimEnd(), suggestion].filter(Boolean).join('\n\n')); requestAnimationFrame(() => composerInputRef.current?.focus()); }} />
              ) : (
                <div className="message-list">
                  {transcriptGroups.map(group => {
                    const render = ({ message, index, inline }) => <MessageBubble
                      key={message.id || index}
                      message={message}
                      dayMarker={messageDays[index]}
                      inlineMessages={inline}
                      renderInlineMessage={inline?.length ? render : undefined}
                      conversationId={currentChat.id}
                      copied={copiedId === message.id}
                      onCopy={() => copyMessage(message)}
                      onFork={isForkableAnswer(message) ? () => forkAssistantMessage(currentChat.id, message.id).catch(error => showNotice(readableError(error))) : undefined}
                      onReply={() => replyToMessage(message)}
                      onRepair={!appState?.localModelActive && repairableError(message) ? () => repairConnection(message) : undefined}
                      modelServiceName={appState?.connection?.directory?.services.find(service => service.id === message.turnExecution?.route?.serviceId)?.name}
                      openTurnUsage={message.turnExecution?.usage?.requests || message.contextUsage?.overBudget && message.contextUsage?.callId
                        ? () => openModels({ diagnosticTurnId: message.turnExecution?.turnId || message.id }) : undefined}
                      onStopAuxiliary={() => window.scodex.cancelMessage(message.id).catch(error => showNotice(readableError(error)))}
                      onRetry={message.id === retryMessageId && message.id !== goalMessageId ? () => retryFailed(currentChat, message.id) : undefined}
                      onContinue={!message.resumeDisabled && !latestTurnNeedsFolder && !message.contextAction && (message.cancelled || message.resumable || resumeMessageId === message.id) && messages.at(-1)?.id === message.id
                        ? () => (message.id === goalMessageId ? startGoalExecution(currentChat.id, currentChat.goal) : continueMessage(currentChat.id, message.id))
                          .catch(error => showNotice(readableError(error))) : undefined}
                      folderReplayNeeded={latestTurnNeedsFolder && messages.at(-1)?.id === message.id && Boolean(message.error || message.cancelled || message.resumable)}
                      steeringEntry={currentRequest?.steeringItems.get(message.steering?.id)}
                      onWithdrawSteering={() => withdrawSteering(message)}
                      onEdit={message.id === editMessageId ? () => openMessageEditor(message.id) : undefined}
                      editRequest={messageEditor?.conversationId === currentChat?.id && messageEditor.messageId === message.id ? messageEditor : null}
                      onEditCancel={() => setMessageEditor(null)}
                      onEditSubmit={action => sendMessage('', null, messageEditor.conversationId, action)}
                      onImplementPlan={implementablePlanId === message.id ? () => implementPlan(message.id).catch(error => showNotice(readableError(error))) : undefined}
                      planDetails={implementablePlanId === message.id && currentChat?.planMode ? describePlan(planProposal, workspaceRoot) : null}
                      canExecute={canShareContext && !composerPermissionError && composerPermissionPolicy?.sandboxMode !== 'read-only'}
                      actionsDisabled={sending || storageBusy || attachmentLoading || workflowBusy}
                      onTaskChangesUndo={refreshTaskResults}
                      deliveryRevision={taskResultsRevision}
                      deliveryWorkspace={composerInWorkspace ? workspaceRoot : null}
                      artifactInvalid={Boolean(unavailableArtifacts.get(message.id)?.size)}
                      onDeliveryFile={taskResults ? path => { requestTaskResults(currentChat.id, workspaceRoot, message.id, path); showContentTabs(); } : undefined}
                      onApplyCode={applyCodeToEditor}
                      onApproval={(id, allowed) => window.scodex.approveAgentCommand(id, allowed)}
                      onOpenFile={openWorkspaceFile}
                      onMessagePath={openMessagePath}
                      onBrowser={() => runToolAction('browser')}
                      onServices={() => runToolAction('services')}
                      onVisualizationState={(messageId, visualizationId, widgetState) => updateVisualizationState(currentChat.id, messageId, visualizationId, widgetState)}
                      onVisualizationFollowUp={(text, chatId) => sendMessage(text, null, chatId)}
                    />;
                    return render(group);
                  })}
                  <ConversationQueue key={currentChat?.id} items={queuedMessages} paused={currentChat?.queuePaused} running={sending}
                    disabled={storageBusy || workflowBusy || attachmentLoading}
                    onChange={(id, action, text) => updateChat(chat => ({ queuedMessages: changeQueuedMessages(chat.queuedMessages, id, action, text) }))}
                    onPause={() => pauseQueue()}
                    onResume={() => resumeQueue().catch(error => showNotice(readableError(error)))} />
                </div>
              )}
            </MessageTimeline>
            <div className={'composer-area' + (chatDraft ? ' has-draft-scope' : '')}>
              <ComposerQuestionDock conversationId={currentChat?.id} messages={messages} drafts={questionDrafts}
                onAnswer={(requestId, questionId, answers) => window.scodex.answerQuestion({ requestId, conversationId: currentChat.id, questionId, answers })} />
              {currentChat?.goal && currentChat?.goalRun && <GoalRunStatusBar
                goal={currentChat.goal}
                goalRun={currentChat.goalRun}
                goalMessage={goalMessage}
                projectName={currentProject?.name || (composerProjectId ? '所属项目不可用' : '此计算机')}
                mode={composerMode}
                startError={goalStartError}
                working={storageBusy || workflowBusy}
                goalRequestActive={Boolean(currentGoalRequest)}
                goalRequestPaused={Boolean(currentGoalRequest?.paused)}
                onPause={() => currentGoalRequest ? pauseRequest(currentGoalRequest.requestId) : false}
                onResume={() => currentGoalRequest?.paused ? resumeRequest(currentGoalRequest.requestId)
                  : startGoalExecution(currentChat.id, currentChat.goal).catch(error => showNotice(readableError(error)))}
                onEdit={() => editGoal(currentChat.id).catch(error => showNotice(readableError(error)))}
                onClear={() => changeGoal(currentChat.id, '').catch(error => showNotice(readableError(error)))} />}
              {currentRequest?.handoffDetail && <p className="composer-handoff-status" role="status" data-state={currentRequest.handoffState}>{currentRequest.handoffDetail}</p>}
              {currentInteractions.map(item => <div key={item.key} className="composer-handoff-status interaction-composer-status" role="status">
                <span>{item.phase === 'ready' ? '下条任务将使用' : item.phase === 'human' ? '等待你归还控制权' : item.phase === 'ai' ? 'AI 正在使用' : '正在切换操作权'}{item.label ? ' · ' + item.label : ''}</span>
                {item.surface === 'browser' && !browserOpen && <button type="button" className="text-tool" onClick={() => runToolAction('browser')}>查看网页</button>}
                {item.surface === 'desktop' && ['ready','ai','human'].includes(item.phase) && <button type="button" className="text-tool"
                  onClick={() => desktopHandoffCommand({ ready: 'clear', ai: 'take', human: 'resume' }[item.phase], { key: item.key }).catch(error => showNotice(readableError(error)))}>
                  {{ ready: '取消共享窗口', ai: '我来接管窗口', human: '归还原窗口' }[item.phase]}</button>}
                {item.surface === 'extension' && ['ready','ai','human'].includes(item.phase) && <button type="button" className="text-tool"
                  onClick={() => extensionHandoffCommand({ ready: 'clear', ai: 'take', human: 'resume' }[item.phase], { key: item.key }).catch(error => showNotice(readableError(error)))}>
                  {{ ready: '取消共享外部标签', ai: '我来接管外部标签', human: '归还外部标签' }[item.phase]}</button>}
              </div>)}
              <DesktopHandoffChooser key={'desktop-' + currentChat?.id} conversationId={currentChat?.id} disabled={sending || storageBusy || workflowBusy}
                enabled={appState?.windowsSecurity?.platform === 'win32' && preferences.contextAccess !== 'chat-only' && Boolean(preferences.computerControlEnabled || preferences.computerControlAllowedExecutables?.length || preferences.computerControlAppIds?.length)}
                onCommand={desktopHandoffCommand} />
              {appState?.windowsSecurity?.platform === 'win32' && preferences.browserAiEnabled && preferences.contextAccess !== 'chat-only' &&
                <BrowserHandoffPairing key={'extension-' + currentChat?.id} conversationId={currentChat?.id} onCommand={extensionHandoffCommand} disabled={sending || storageBusy || workflowBusy} />}
              {composerMode === 'plan' && <div className="composer-plan-status" role="status"><span>计划模式 · 只读 · 审阅执行路径后退出，再决定是否实施</span><button type="button" className="secondary-button" aria-label="退出计划模式" onClick={() => updateChat(() => ({ planMode: false }))}>退出计划模式</button></div>}
              {chatDraft && <ChatDraftScope key={chatDraft.id} projects={sortedProjects} projectId={composerProjectId}
                requireProject={Boolean(chatDraft.teamTask)} disabled={draftSubmitting || storageBusy || attachmentLoading} onProject={chooseDraftProject}
                onCreate={trigger => openProjectDialog(chatDraft.id, trigger)} />}
              <div className="composer-status-row">
                {executorRouteStatus(currentRequest) && <span className="executor-switch-status" role="status">{executorRouteStatus(currentRequest)}</span>}
                <ConversationContext key={currentChat?.id} messages={messages} showUsage={showContextUsage}
                  draftContext={draftEstimate} draftAttachmentCount={draftAttachmentCount}
                  model={currentChat?.model || selectedModel || appState?.connection?.model}
                  serviceId={currentChat?.modelServiceId || appState?.connection?.directory?.bindings?.[modelMode] || appState?.connection?.serviceId} />
              </div>
              <div className="composer-box">
                <input ref={attachmentInputRef} type="file" multiple className="visually-hidden" aria-label="选择聊天附件" disabled={!canShareContext || storageBusy || attachmentLoading} onChange={(event) => { attachChatFiles(event.target.files); event.target.value = ''; }} />
                <input ref={imageInputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="visually-hidden" aria-label="选择聊天图片" disabled={!canShareContext || storageBusy || attachmentLoading} onChange={(event) => { attachChatImages(event.target.files); event.target.value = ''; }} />
                <input ref={videoInputRef} type="file" accept=".mp4,.webm,video/mp4,video/webm" multiple className="visually-hidden" aria-label="选择聊天视频" disabled={!canShareContext || storageBusy || attachmentLoading} onChange={(event) => { attachChatFiles(event.target.files); event.target.value = ''; }} />
                <ComposerAttachments
                  key={currentChat?.id || 'composer'}
                  attachments={attachments}
                  images={imageAttachments}
                  fileContext={fileContext}
                  folderAttachments={folderAttachments.filter(item => item.chatId === currentChat?.id)}
                  pending={pendingAttachments}
                  selectionOrders={attachmentSelectionOrders.current}
                  onRemoveFolder={(item) => setFolderAttachments(items => items.filter(folder => folder !== item))}
                  onRemoveAttachment={(item) => setAttachments(items => items.filter(file => file !== item))}
                  onRemoveImage={(item) => setImageAttachments(items => items.filter(image => image !== item))}
                  onRemoveContext={() => setFileContext(null)}
                  onRemovePending={({ id }) => removePendingAttachment(id)}
                  onFocusComposer={() => composerInputRef.current?.focus({ preventScroll: true })}
                />
                {loadingDraftKey === screenshotDraft && !pendingAttachments.length && <p className="composer-handoff-status" role="status">正在准备附件</p>}
                {activeSkill && <div className="composer-reply composer-skill-target"><BookOpen size={15} aria-hidden="true" /><span><strong>{skillDisplayName(activeSkill)}</strong></span><button type="button" className="icon-button small" aria-label={'移除本轮技能 ' + skillDisplayName(activeSkill)} title="移除本轮技能" onClick={() => setActiveSkill(null)}><X size={14} /></button></div>}
                {replyTarget && <div className="composer-reply" role="status"><Reply size={15} aria-hidden="true" /><span><strong>回复{replyTarget.role === 'user' ? '用户消息' : '助手消息'}</strong><small>{replyTarget.excerpt}</small></span><button type="button" className="icon-button small" aria-label="取消回复" title="取消回复" onClick={() => updateChat(() => ({ replyTo: undefined }))}><X size={14} /></button></div>}
                {summaryOutput && <div className="composer-reply composer-output-target" role="status"><FilePlus2 size={15} aria-hidden="true" /><span><strong>创建{summaryOutput.label}</strong></span><button type="button" className="icon-button small" aria-label="取消创建意图" title="取消创建意图" onClick={() => updateChat(() => ({ draftOutputKind: undefined }))}><X size={14} /></button></div>}
                <div className="composer-draft-field" data-draft-action={draftOptimization.shown ? 'true' : undefined}
                  data-optimizing={draftOptimization.working ? 'true' : undefined} onKeyDown={draftOptimization.onKeyDown}>
                  <ComposerTextarea
                    ref={composerInputRef}
                    value={prompt}
                    skills={composerInWorkspace ? enabledSkills : []}
                    onSkillMention={skill => selectSkill(skill, { toggle: false })}
                    commands={[
                      ['plan', '计划模式'], ['model', '选择模型'], ['reasoning', '回答深度'], ['goal', '持续目标'],
                      ['skill', '选择技能'], ['search', '搜索文件和聊天'], ['plugins', '插件中心'], ['memory', '学习记忆'],
                    ].filter(([id]) => id !== 'plan' || !sending).map(([id, label]) => ({ id, label, run: () => selectComposerCommand(id) }))}
                    onChange={(event) => { draftOptimization.cancel(); setPrompt(event.target.value); }}
                    onPaste={(event) => {
                      const files = clipboardFiles(event.clipboardData);
                      if (!files.length) return;
                      event.preventDefault();
                      attachChatFiles(files);
                    }}
                    onKeyDown={(event) => {
                      if (draftOptimization.isWorking() || event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey) return;
                      const modified = event.ctrlKey || event.metaKey;
                      const enterSends = preferences.sendShortcut === 'enter';
                      const reverseFollowUp = sending && enterSends && modified;
                      if (!(enterSends ? !modified : modified) && !reverseFollowUp) return;
                      event.preventDefault();
                      const queueByDefault = preferences.followUpMode === 'queue';
                      if (sending && queueByDefault !== reverseFollowUp) queueCurrentDraft();
                      else sendMessage().catch(error => showNotice(readableError(error)));
                    }}
                    placeholder={sending ? '补充当前任务…' : '输入消息'}
                    disabled={!currentChat || draftSubmitting}
                    rows={2}
                    aria-label="输入工作内容"
                    aria-describedby={draftBudgetLabel ? draftBudgetId : undefined}
                  />
                  <DraftOptimizationButton optimization={draftOptimization} />
                </div>
                {draftBudgetLabel && <p id={draftBudgetId} className="composer-draft-budget" title="草稿估算仅统计文字。附件内容在发送时处理。">{draftBudgetLabel}</p>}
                <DraftOptimizationPreview optimization={draftOptimization} />
                <div className="composer-toolbar">
                  <div className="composer-tools">
                    <ComposerTools
                      key={composerProjectId + '\0' + (currentChat?.id || '')}
                      workspaceRoot={workspaceRoot}
                      directory={currentDirectory}
                      useWorkspace={composerInWorkspace}
                      projectName={composerInWorkspace ? currentProject?.name : undefined}
                      onCalculator={openCalculator}
                      skills={composerInWorkspace ? enabledSkills : []}
                      conversations={composerInWorkspace ? recentConversations : sidebarRecents.filter(chat => !chat.projectId || chat.projectId === composerProjectId)}
                      activeId={currentChat?.id}
                      activeSkill={activeSkill}
                      mode={composerMode}
                      goal={currentChat?.goal || ''}
                      goalRun={currentChat?.goalRun}
                      goalEditRequest={goalEditRequest}
                      onGoalEditOpened={onGoalEditOpened}
                      goalRequestActive={Boolean(currentGoalRequest)}
                      goalStartError={goalStartError}
                      onGoalStart={goal => startGoalExecution(currentChat?.id, goal)}
                      contextAccess={preferences.contextAccess}
                      permissionPolicy={composerPermissionPolicy}
                      permissionUnavailable={Boolean(composerPermissionError)}
                      running={sending}
                      busy={!currentChat || storageBusy || attachmentLoading || workflowBusy || draftSubmitting}
                      onFile={(filePath) => filePath ? attachWorkspaceFile(filePath) : attachmentInputRef.current?.click()}
                      onImage={() => imageInputRef.current?.click()}
                      onVideo={() => videoInputRef.current?.click()}
                      onMediaAnalysis={window.scodex.chooseChatMediaAnalysis ? analyzeChatMedia : undefined}
                      onFolder={addFolderContext}
                      onWorkbench={composerInWorkspace ? addWorkbenchContext : undefined}
                      onProjectSources={composerInWorkspace && currentProject ? () => setProjectSourcesProjectId(currentProject.id) : undefined}
                      onResearch={composerInWorkspace && currentProject ? () => setResearchPicker(screenshotDraft) : undefined}
                      onAppSnapshot={() => setWindowPicker(screenshotDraft)}
                      onSketch={() => setComposerCapture({ kind: 'sketch', target: screenshotDraft })}
                      commandRequest={composerCommandRequest}
                      onMode={(mode) => updateChat(() => ({ planMode: mode === 'plan' }))}
                      onGoal={goal => changeGoal(currentChat?.id, goal)}
                      onSkill={selectSkill}
                      onChat={addChatContext}
                      onTool={runToolAction}
                      onView={navigateView}
                      onContextPermission={changeContextPermission}
                      onPermission={changePermissionMode}
                    />
                  </div>
                  <div className="composer-submit">
                    <div className="composer-model-controls">
                      <details ref={executionPickerRef} key={currentChat?.id} className="composer-execution-options"
                        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
                        onKeyDown={(event) => {
                          if (event.key !== 'Escape' || !event.currentTarget.open) return;
                          event.preventDefault();
                          event.stopPropagation();
                          event.currentTarget.open = false;
                          event.currentTarget.querySelector('summary')?.focus({ preventScroll: true });
                        }}>
                        <summary aria-label="模型与执行选项" aria-description={[automaticModel && !appState?.localModelActive ? "自动选路" : selectedModel, REASONING_EFFORT_LABELS[reasoningEffort]].filter(Boolean).join("，") || undefined}
                          title={currentRequest?.pendingModelMode ? '模型切换已排队；暂停时在恢复后接续' : '本轮执行'}>
                          <span className="composer-model-preview">{automaticModel && !appState?.localModelActive ? '自动' : modelAlias || selectedModel || '选择模型'}</span>
                          {reasoningEffort && <span className="composer-effort-preview">{REASONING_EFFORT_LABELS[reasoningEffort] || reasoningEffort}</span>}
                          {quickCollaborationByChat[currentChat?.id] && <span className="composer-effort-preview">{quickCollaborationByChat[currentChat.id].kind === 'review' ? '复核' : '对比'}</span>}
                          <ChevronDown size={14} aria-hidden="true" />
                        </summary>
                        <Chooser {...{ appState, currentChat, currentRequest, modelMode, selectedModel, reasoningEffort, automaticModel,
                          modelArchitecture, selectChatExecution, automaticFallbackMode, availableReasoningEfforts, storageBusy }}
                          draft={{ prompt, modelSelection, workMode: currentChat?.planMode ? 'plan' : getChatOutput(currentChat?.draftOutputKind, prompt)?.mode || inferWorkMode(prompt),
                            images: imageAttachments, attachments, fileContext: formatAttachedContext(fileContext), fileContextMeta: fileContext?.fileContextMeta,
                            hasImages: Boolean(imageAttachments.length || draftHasVideo), hasVideo: draftHasVideo,
                            droppedFolders: folderAttachments.filter(item => item.chatId === currentChat?.id),
                            skillId: activeSkill?.id, replyTo: currentChat?.replyTo, messages, execution: canShareContext,
                            readOnly: composerPermissionPolicy?.sandboxMode === 'read-only', permission: composerPermissionPolicy }}
                          quickCollaboration={quickCollaborationByChat[currentChat?.id]}
                          roleOverride={roleOverrides[currentChat?.id]}
                          setRoleOverride={value => currentChat && setRoleOverrides(current => {
                            const { [currentChat.id]: previous, ...rest } = current;
                            return value ? { ...rest, [currentChat.id]: value } : rest;
                          })}
                          setQuickCollaboration={value => currentChat && setQuickCollaborationByChat(current => {
                            if (value) return { ...current, [currentChat.id]: value };
                            const next = { ...current };
                            delete next[currentChat.id];
                            return next;
                          })}
                          labels={REASONING_EFFORT_LABELS} onPicked={() => composerInputRef.current?.focus({ preventScroll: true })}
                          openSettings={add => openModels(add ? { editor: { useInChat: true } } : {})} />
                      </details>
                    </div>
                    <div className="composer-run-actions">
                      {sending ? <>
                        <button type="button" className={"icon-button small" + (currentRequest?.pendingModelMode ? ' executor-switch-pending' : '')} aria-label="让所选模型接续当前任务" title="让所选模型接续当前任务（使用已保存的连接）" disabled={storageBusy || !selectedModel || Boolean(currentRequest?.switchSubmitting)} onClick={switchCurrentExecutor}><ArrowRightLeft size={15} /></button>
                        <button type="button" className="icon-button small pause-button" data-paused={Boolean(currentRequest?.paused)} aria-label={currentRequest?.paused ? '恢复任务' : '暂停任务'} title={currentRequest?.paused ? '恢复任务' : '暂停任务'} disabled={workflowBusy} onClick={() => (currentRequest?.paused ? resumeRequest() : pauseRequest())}>
                          {currentRequest?.paused ? <Play size={15} /> : <Pause size={15} />}
                        </button>
                        {(prompt.trim() || imageAttachments.length || attachments.length || fileContext) && <>
                          <button type="button" className="send-button queue-send-button" aria-label="加入待发送队列" title="加入待发送队列" disabled={storageBusy || workflowBusy || attachmentLoading} onClick={() => { composerInputRef.current?.focus(); queueCurrentDraft(); }}><ListPlus size={17} /></button>
                          <button type="button" className="send-button steering-send-button" aria-label="提交运行中补充" title="补充到当前任务" disabled={storageBusy || workflowBusy || attachmentLoading} onClick={() => { composerInputRef.current?.focus(); sendMessage().catch(error => showNotice(readableError(error))); }}><ArrowUp size={17} /></button>
                        </>}
                        <button type="button" className="send-button stop-button" aria-label="停止生成" title="停止生成" disabled={workflowBusy} onClick={() => { composerInputRef.current?.focus(); cancelRequest(); }}><span className="stop-square" aria-hidden="true" /></button>
                      </> : <button type="button" className="send-button" aria-label="发送消息" title={preferences.sendShortcut === 'enter' ? 'Enter 发送 · Shift Enter 换行' : 'Ctrl Enter 发送'} disabled={draftOptimization.working || storageBusy || workflowBusy || attachmentLoading || draftSubmitting || !(prompt.trim() || imageAttachments.length || attachments.length || fileContext || folderAttachments.some(item => item.chatId === currentChat?.id))} onClick={() => { composerInputRef.current?.focus(); sendMessage().catch(error => showNotice(readableError(error))); }}><ArrowUp size={18} /></button>}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
          {currentChat && !chatDraft && <ChatSummaryPanel key={currentChat.id} conversationId={currentChat.id} messages={messages} open={summaryOpen} onDismiss={dismissChatSummary} onLocate={(id) => messageTimelineRef.current?.locateMessage(id)} canAddSource={canShareContext && !sending && !attachmentLoading && !storageBusy} onAddSource={() => attachmentInputRef.current?.click()} canCreateOutput={canCreateSummaryOutput} onCreateOutput={createSummaryOutput} />}
          </div>
        )}

        {activeView === 'desktop' && <DesktopWorkbenchPanel
          projectName={currentProjectName}
          workspaceRoot={workspaceRoot}
          projects={appState?.projects || []}
          conversations={library?.conversations || []}
          requests={liveRequests}
          scheduledState={scheduledState}
          capabilityContract={capabilityContract}
          skills={skills}
          enabledSkillIds={enabledSkills.map((skill) => skill.id)}
          plugins={plugins}
          inventory={inventory}
          contextAccess={preferences.contextAccess}
          hasCredential={Boolean(appState?.hasCredential)}
          apiState={apiState}
          modelName={appState?.model || ''}
          connectionName={appState?.connection?.name || appState?.profile || ''}
          localModelActive={Boolean(appState?.localModelActive)}
          localModelAvailable={Boolean(appState?.localModelAvailable)}
          onNewChat={newConversation}
          onStartScenario={(promptText) => openChatDraft(sidebarProjectId || '', promptText)}
          onReveal={revealWorkspace}
          onRefreshContract={async () => setCapabilityContract(await window.scodex.getCapabilityContract())}
          onSelectChat={(id) => { selectConversation(id); navigateView('assistant'); }}
          onPause={pauseRequest}
          onResume={resumeRequest}
          onStop={cancelRequest}
          onOpenTasks={() => navigateView('tasks')}
          onOpenTool={runToolAction}
          onOpenView={navigateView}
          onRunScheduledTask={runScheduledTask}
          onPrepareRun={prepareDesktopRun}
        />}

        {activeView === 'recent' && <RecentPanel conversations={showArchivedChats ? [...(library?.conversations || []), ...backupArchive] : (library?.conversations || [])} projects={appState?.projects || []}
          activeProjectId={appState?.activeProjectId || ''} activeId={library?.activeId} busy={attachmentLoading || storageBusy || recentOpening}
          requests={liveRequests} filters={recentFilters} onFilters={update => setRecentFilters(current => ({ ...current, ...update }))}
          guide={managementGuide} archived={showArchivedChats} onToggleArchived={() => setShowArchivedChats(value => !value)}
          onManage={manageRecentChats} historyError={appState?.historyError}
          onContextMenu={(event, id) => backupArchive.some(chat => chat.id === id) ? event.preventDefault() : openContextMenu(event, 'chat', id)} onContextKey={(event, id) => !backupArchive.some(chat => chat.id === id) && contextKeys(event, 'chat', id)}
          onSelect={openRecentConversation} onResult={id => openRecentConversation(id, undefined, 'results')} onNew={newConversation} projectName={currentProjectName}
          scheduledState={scheduledState} onOpenView={navigateView} />}

        {activeView === 'files' && (
          <section className="tool-view file-view">
            <div className="tool-heading"><div><h1>文件与代码</h1><p>{displayPath(workspaceRoot)}</p></div><div className="heading-actions">{appState?.activeProjectId && canShareContext && <button type="button" className="secondary-button" onClick={() => setProjectSourcesProjectId(appState.activeProjectId)}>项目资料</button>}<button className="secondary-button" onClick={openFileFromDialog}><FolderOpen size={16} />打开文件</button><button className="primary-button" onClick={createCodeFile}><FilePlus2 size={16} />新建文件</button></div></div>
            <div className="file-workspace">
              <aside className="file-browser">
                <div className="pane-toolbar"><span>文件</span><div><button className="icon-button small" title="向上一级" aria-label="向上一级" onClick={() => { const parent = currentDirectory.replace(/[\\/][^\\/]+[\\/]?$/, ''); if (parent && parent.length >= workspaceRoot.length) loadDirectory(parent); }}><ArrowUp size={15} /></button><button className="icon-button small" title="刷新" aria-label="刷新" onClick={() => loadDirectory(currentDirectory)}><RotateCw size={15} /></button></div></div>
                <div className="file-list-path">{displayPath(currentDirectory).split('/').slice(-2).join('/')}</div>
                <div className="file-tree" role="tree" aria-label="工作区文件">
                  {loadingDirectory && <div className="file-empty"><LoaderCircle className="spin" size={17} />读取中</div>}
                  {!loadingDirectory && fileEntries.length === 0 && <div className="file-empty">文件夹为空</div>}
                  {!loadingDirectory && fileEntries.map((item) => {
                    const ext = item.name.split('.').pop().toLowerCase();
                    const isActive = activeFile === item.path;
                    return <button key={item.path} className={`file-tree-item ${isActive ? 'selected' : ''}`} role="treeitem" onClick={() => changeWorkspaceDirectory(item)} title={item.name}>
                      {item.directory ? <FolderOpen size={15} /> : fileTypeIcon(ext)}<span>{item.name}</span>{item.directory ? <ChevronRight size={13} className="tree-chevron" /> : <small>{item.size ? formatSize(item.size) : ''}</small>}
                    </button>;
                  })}
                </div>
                <button className="workspace-root-button" onClick={handleChooseWorkspace}><FolderOpen size={14} />切换工作区</button>
              </aside>
              <div className="code-editor-pane">
                <div className="editor-toolbar"><div className="editor-file-label">{codeDocument ? <><FileCode2 size={15} /><span>{activeFile?.split(/[\\/]/).pop() || '未命名代码'}</span>{fileDirty && <i className="dirty-dot" title="未保存" />}</> : <span className="muted">选择或新建一个文本文件</span>}</div><div className="editor-actions">{activeFile && !fileDirty && appState?.activeProjectId && canShareContext && <button type="button" className="secondary-button compact" onClick={() => saveProjectSource(activeFile, appState.activeProjectId).catch(error => showNotice(readableError(error)))}>加入项目资料</button>}{activeFile && <button className="icon-button" title="将文件内容附加到对话" aria-label="将文件内容附加到对话" onClick={addFileContext}><Paperclip size={16} /></button>}<button className="primary-button save-button" onClick={saveCodeFile} disabled={savingCode || (!activeFile && !editorValue)}><Save size={15} />保存</button></div></div>
                {codeDocument ? <CodeEditor key={codeDocument.id} session={codeDocument} theme={editorTheme} route={editorModelRoute}
                  allowed={preferences.contextAccess !== 'chat-only'} auto={preferences.editorAutoSuggest === true} onToggleAuto={toggleCodeSuggestions}
                  onEdit={onCodeEdit} editorRef={codeEditorRef} /> : <div className="editor-placeholder"><FileCode2 size={30} /><p>打开工作区中的代码或文本文件</p><button className="secondary-button" onClick={createCodeFile}><Plus size={15} />新建文件</button></div>}
                <div className="editor-statusbar"><span>{activeFile ? displayPath(activeFile).replace(displayPath(workspaceRoot), '').replace(/^\//, '') : '无活动文件'}</span><span>{codeDocument ? `${codeDocument.editor.state.doc.lines} 行  ·  UTF-8` : '本机文件'}</span></div>
              </div>
            </div>
          </section>
        )}

        {activeView === 'images' && (
          <section className="tool-view image-view">
            <div className="tool-heading"><div><h1>图片</h1><p>{imagePath ? `${imagePath.split(/[\\/]/).pop()}  ·  ${imageDimensions.width} × ${imageDimensions.height}${imageDirty ? ' · 未导出' : ''}` : '编辑图片并导出到本地工作区'}</p></div><div className="heading-actions"><button className="secondary-button" disabled={sending || storageBusy} onClick={requestImageHelp}><Braces size={16} />让 AI 处理图片</button><button className="secondary-button" disabled={!imageDirty} onClick={() => loadImageFile(imagePath, { discard: true })}>重置修改</button><button className="secondary-button" onClick={openImageFromDialog}><ImageIcon size={16} />打开图片</button><button className="primary-button" disabled={!imagePath} onClick={saveImageAs}><ArrowDownToLine size={16} />导出 PNG</button></div></div>
            <div className="image-workspace">
              <aside className="image-controls">
                <div className="control-section"><div className="control-title"><RotateCw size={15} />方向</div><div className="control-row"><button className="secondary-button control-button" disabled={!imagePath} onClick={() => setImageRotation((value) => value - 1)}><RotateCcw size={15} />左转</button><button className="secondary-button control-button" disabled={!imagePath} onClick={() => setImageRotation((value) => value + 1)}><RotateCw size={15} />右转</button></div></div>
                <div className="control-section"><label className="control-title" htmlFor="brightness"><Sun size={15} />亮度 <strong>{imageBrightness}%</strong></label><input id="brightness" type="range" min="40" max="160" step="1" value={imageBrightness} disabled={!imagePath} onChange={(event) => setImageBrightness(Number(event.target.value))} /></div>
                <div className="control-section"><div className="control-title"><Crop size={15} />裁剪范围</div><div className="crop-grid">{[['x', 'X'], ['y', 'Y'], ['width', '宽'], ['height', '高']].map(([field, label]) => <label key={field}><span>{label}</span><input type="number" min="0" max={field === 'x' || field === 'width' ? imageDimensions.width : imageDimensions.height} value={cropValue[field]} disabled={!imagePath} onChange={(event) => setCropValue((value) => ({ ...value, [field]: Number(event.target.value) }))} /></label>)}</div><button className="secondary-button full-button" disabled={!imagePath} onClick={cropImage}><Crop size={15} />应用裁剪</button></div>
                <div className="control-section"><label className="control-title" htmlFor="caption"><Type size={15} />文字叠加</label><input id="caption" className="text-input" placeholder="添加图片文字" value={imageCaption} disabled={!imagePath} onChange={(event) => setImageCaption(event.target.value)} maxLength={80} /></div>
                <div className="image-note"><Paintbrush size={15} /><span>可让AI查看图片并裁剪、旋转、缩放、调整亮度或添加文字，保存前需批准。手工修改请导出或重置；生成式重绘需图像模型。</span></div>
              </aside>
              <div className="canvas-stage">{imagePath ? <canvas ref={canvasRef} className="image-canvas" aria-label="图片编辑画布" /> : <div className="canvas-empty"><div className="empty-icon"><ImageIcon size={27} /></div><strong>打开一张本地图片</strong><button className="secondary-button" onClick={openImageFromDialog}><FolderOpen size={15} />选择图片</button></div>}</div>
            </div>
          </section>
        )}

        {activeView === 'tables' && (
          <section className="tool-view table-view">
            <div className="tool-heading"><div><h1>表格</h1><p>{tablePath ? `${tablePath.split(/[\\/]/).pop()}  ·  ${tableKind.toUpperCase()}` : tableSheets.length ? `未保存工作簿 · ${tableKind.toUpperCase()}` : '编辑 CSV 与 Excel 工作簿'}</p></div><div className="heading-actions"><button className="secondary-button" disabled={sending || storageBusy} onClick={requestTableHelp}><Braces size={16} />让 AI 处理表格</button><button type="button" ref={tableSummaryTrigger} className="secondary-button" onClick={openTableSummary} disabled={!tablePath || tableKind !== 'xlsx' || tableDirty}>分组汇总</button><button className="secondary-button" disabled={tableSaving} onClick={openTableFromDialog}><FileSpreadsheet size={16} />打开表格</button><button className="secondary-button" disabled={tableSaving} onClick={() => createBlankTable('xlsx')}><Plus size={16} />新建 XLSX</button>{currentSheet && <button className="secondary-button attach-table" onClick={addTableContext}><Paperclip size={15} />附加到对话</button>}{tablePath && tableDirty && <button className="secondary-button" disabled={tableSaving} onClick={() => saveTable({ asCopy: true })}>另存为</button>}<button className="primary-button" onClick={() => saveTable()} disabled={!tableDirty || tableSaving}><Save size={15} />{tableSaving ? '保存中…' : '保存'}</button></div></div>
            <p className="table-ai-help">直接在对话中描述要求，AI 按当前权限读取、批量修改并保存。支持常用 XLSX、UTF-8 CSV／TSV；公式需在 Excel 等软件重算，复杂图表等文件会停止覆盖。</p>
            {tableSheets.length ? <>
              <div className="table-toolbar"><div className="sheet-tabs">{tableSheets.map((sheet, index) => <button key={`${sheet.name}-${index}`} className={`sheet-tab ${activeSheetIndex === index ? 'active' : ''}`} onClick={() => setActiveSheetIndex(index)}>{sheet.name}</button>)}{tableKind === 'xlsx' && <button className="icon-button sheet-add" title="添加工作表" aria-label="添加工作表" disabled={tableSaving} onClick={addTableSheet}><Plus size={15} /></button>}</div><div className="table-actions"><button className="secondary-button compact" disabled={tableSaving} onClick={addTableRow}><Plus size={14} />行</button><button className="secondary-button compact" disabled={tableSaving} onClick={addTableColumn}><Plus size={14} />列</button><label className="table-search"><Search size={15} /><input aria-label="查找单元格" value={tableSearch} onChange={(event) => setTableSearch(event.target.value)} placeholder="查找单元格" /></label><span className="table-dimensions">{currentSheet?.rowCount || 0} × {currentSheet?.columnCount || 0}{tableDirty && <i className="dirty-dot" />}</span></div></div>
              <div className="spreadsheet-shell"><div className="spreadsheet-scroll"><table className="spreadsheet"><thead><tr><th className="row-header corner">#</th>{Array.from({ length: currentSheet?.columnCount || 0 }, (_, index) => <th key={index}>{columnLabel(index + 1)}</th>)}</tr></thead><tbody>{Array.from({ length: Math.max(currentSheet?.rowCount || 0, 1) }, (_, rowIndex) => <tr key={rowIndex}><th className="row-header">{rowIndex + 1}</th>{Array.from({ length: currentSheet?.columnCount || 0 }, (_, columnIndex) => {
                const cell = currentSheet?.rows?.[rowIndex]?.[columnIndex] ?? '';
                const matched = tableSearch && String(cell).toLowerCase().includes(tableSearch.toLowerCase());
                return <td key={columnIndex} className={matched ? 'search-match' : ''}><input aria-label={`${columnLabel(columnIndex + 1)}${rowIndex + 1}`} value={cell} readOnly={tableSaving} onChange={(event) => setCellValue(rowIndex, columnIndex, event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></td>;
              })}</tr>)}</tbody></table></div></div>
            </> : <div className="table-empty"><div className="empty-icon"><Table2 size={27} /></div><strong>打开一个表格文件</strong><p>支持编辑 CSV 和常用 XLSX 工作簿。</p><div className="empty-actions"><button className="secondary-button" onClick={openTableFromDialog}><FolderOpen size={15} />选择文件</button><button className="secondary-button" onClick={() => createBlankTable()}><Plus size={15} />新建 CSV</button></div></div>}
          </section>
        )}

        {activeView === 'git' && <GitPanel workspaceRoot={workspaceRoot} blocked={anySending || storageBusy || fileDirty || tableDirty || imageDirty} branchPrefix={preferences.gitBranchPrefix} draftPullRequest={preferences.gitDraftPullRequest} mergeMethod={preferences.gitMergeMethod} forcePushEnabled={preferences.gitForcePush} onOpenFile={openWorkspaceFile} onOpenWorktree={openManagedWorktree} />}
        {activeView === 'tools' && <ToolsPanel inventory={inventory} shortcuts={shortcutBindings} loading={inventoryBusy} error={inventoryError} onRefresh={refreshSkills} onAction={runToolAction} onRevealSource={(id) => window.scodex.revealCapabilitySource(id).catch((error) => showNotice(readableError(error)))} />}
        {activeView === 'tasks' && <ScheduledTasksPanel state={scheduledState} projects={appState?.projects || []} activeProjectId={appState?.activeProjectId || ''} backgroundBusy={scheduledBackgroundBusy} onBackground={setScheduledBackgroundEnabled} onRefresh={refreshScheduledTasks} onCreate={(input) => saveScheduledTask(input)} onUpdate={(id, input) => saveScheduledTask(input, id)} onRemove={removeScheduledTask} onEnable={setScheduledTaskEnabled} onRun={runScheduledTask} />}
        {activeView === 'team' && <TeamPanel onContinue={continueTeamTask} />}
        {['plugins', 'skills', 'mcp'].includes(activeView) && <PluginCenterPanel key={activeView === 'mcp' ? 'mcp' : 'extensions'} section={activeView} skills={skills} plugins={plugins} preferences={preferences} projectId={composerProjectId} currentMode={composerMode} conversations={library?.conversations} selectedSkill={selectedSkill} activeSkill={activeSkill} onSelectSkill={setSelectedSkill} onToggleSkill={toggleSkill} onRefresh={refreshSkills} onInstallSkill={() => window.scodex.installSkill().then((installed) => installed && refreshSkills()).catch((error) => showNotice(readableError(error)))} onRemoveSkill={uninstallSkill} onOpenConfig={() => window.scodex.openPluginConfig().catch((error) => showNotice(readableError(error)))} onUseSkill={selectSkill} onUseMcpContext={useMcpContext} />}
        {activeView === 'settings' && <SettingsPanel onPreviewConfetti={previewConfetti} onAppSync={synchronizeApp} appSyncStatus={appSyncStatus} onImportClaude={importClaudeChats} onSyncClaude={syncClaudeChats} onExportConversationBackup={exportConversationBackup} onPreviewConversationBackup={previewConversationBackup} onImportConversationBackup={importConversationBackup} claudeSyncState={claudeSyncState} onOpenWorktree={openManagedWorktree} onOpenMini={() => openTargetWindow('chat', library?.activeId, 'mini')} onEnvironmentSaved={() => setEnvironmentRefreshKey(value => value + 1)} initialCategory={settingsSection} currentChat={currentChat} onModelConnectionSaved={modelConnectionSaved} onSupabaseSyncSaved={supabaseSyncSaved} onOpenSupabaseSync={openSupabaseSync} onModalChange={setSettingsDialogOpen} library={library} chatBusy={anySending || storageBusy} backupArchive={backupArchive} onManageChats={manageStoredChats} appState={appState} workspaceRoot={workspaceRoot} preferences={preferences} resolvedTheme={resolvedTheme} agentSettings={agentSettings} onPreference={savePreferences} onAgentSetting={saveAgentSettings} onPermissionMode={(mode) => changePermissionMode(mode, null)} onIntegrationUpdate={saveIntegrationConfig} onBrowserCapture={captureCurrentWebpage} onPluginEnabled={setCodexPluginEnabled} onConfigureConversationStorage={configureChatStorage} onOpenCodexConfig={(scope) => window.scodex.openCodexConfig(scope).catch((error) => showNotice(readableError(error)))} onDiagnoseCodex={() => window.scodex.diagnoseCodex()} onOpenCodexDiagnostic={() => window.scodex.openCodexDiagnostic().catch((error) => showNotice(readableError(error)))} onUpdateCodex={() => window.scodex.updateCodex()} onReinstallTools={() => window.scodex.reinstallWorkspaceTools()} onChooseWorkspace={handleChooseWorkspace} onReveal={revealWorkspace} onCopyPath={() => navigator.clipboard.writeText(workspaceRoot).then(() => showNotice('工作区路径已复制')).catch(() => showNotice('复制失败'))} onRefreshSkills={refreshSkills} skills={skills} inventory={inventory} connectionLabel={apiStateLabel(apiState, appState?.hasCredential)} onView={navigateView} />}
        {(bottomDock.open || bottomDock.terminal) && <section className="workbench-bottom-dock" aria-label="底部面板" hidden={!bottomDock.open || activeView === 'settings'}>
          <div className="workbench-bottom-tabs" role="group" aria-label="底部面板标签">
            <button type="button" aria-pressed={bottomDock.kind === 'terminal'} onClick={() => showBottomDock('terminal')}>终端</button>
            <button type="button" aria-pressed={bottomDock.kind === 'environment-output'} onClick={() => showBottomDock('environment-output')}>环境操作</button>
            <button type="button" className="icon-button small" aria-label="隐藏底部面板" title="隐藏底部面板" onClick={toggleBottomDock}><X size={15} /></button>
          </div>
          {bottomDock.terminal && workspaceRoot && <div className="workbench-bottom-content" hidden={bottomDock.kind !== 'terminal'}><TerminalPanel key={workspaceRoot} workspaceRoot={workspaceRoot} active={bottomDock.open && bottomDock.kind === 'terminal' && activeView !== 'settings'} /></div>}
          {bottomDock.kind === 'environment-output' && <div className="workbench-bottom-content"><EnvironmentOutput run={environmentRun} /></div>}
        </section>}
      </main>
      {officeDocument && <DocumentPreview document={officeDocument} onClose={() => setOfficeDocument(null)} />}
      {modelDialogOpen && <ModelConnectionDialog connection={appState?.cloudConnection || appState?.connection} onSaved={modelConnectionSaved} busy={storageBusy} permission={composerPermissionPolicy}
        initialIntent={modelDialog} onUse={useConnection} onClose={closeModels} projectId={currentChat?.projectId ?? appState?.activeProjectId} />}
      {roleConfirmation && <RoleSendConfirmation confirmation={roleConfirmation} onClose={finishRoleConfirmation} />}
      <BrowserPanel onSupabaseConnected={supabaseProjectConnected} requestedTool={panelRequest} summaryPage={summaryPage} taskResults={taskResults} workspaceHome={workspaceHome} environmentRun={environmentRun} panelWidth={panelWidth ?? preferences.browserPanelWidth ?? 400} onWidthChange={setPanelWidth} onWidthCommit={(width) => { setPanelWidth(null); savePreferences({ browserPanelWidth: width }); }} preferences={preferences} conversationId={currentChat?.id} onAiOpen={() => runToolAction('browser')}
        suspended={Boolean(officeDocument) || storageBusy || settingsDialogOpen || modelDialogOpen || commandOpen || projectDialogOpen || Boolean(sourcesProject) || Boolean(collaborationSource)
          || windowPicker === screenshotDraft || researchPicker === screenshotDraft || Boolean(composerCapture)
          || Boolean(library?.conversations.some((chat) => chat.messages.some((message) => message.approval)))}
        desktopMenuOpen={desktopMenuOpen || contextTarget?.variant === 'header'} open={browserOpen} expanded={browserExpanded} workspaceRoot={workspaceRoot} model={appState?.model || ''} reasoningOptions={(browserEfforts.length ? ['', ...browserEfforts] : []).map((effort) => ({ value: effort, label: REASONING_EFFORT_LABELS[effort] || effort }))} defaultReasoningEffort={compatibleEffort(reasoningEffort, browserCapability)} contextAccess={preferences.contextAccess} onContextPermission={changeContextPermission} screenshotDraft={screenshotDraft} onAttachScreenshot={async (file, target) => { const attached = await attachChatFiles([file], target); if (attached && target.isCurrent()) navigateView('assistant'); return attached; }} onOpenFile={openWorkspaceFile} onReveal={revealWorkspace} onToggle={toggleBrowser} onExpand={() => savePreferences({ browserPanelExpanded: !browserExpanded })} onView={navigateView} onTerminal={openTerminal} onError={(error) => showNotice(readableError(error))} />
      {commandOpen && <CommandPalette shortcuts={shortcutBindings} conversations={library?.conversations || []} projects={appState?.projects || []}
        onAction={runToolAction} onSelectChat={openPaletteChat} onClose={() => setCommandOpen(false)} />}
      {collaborationSource && library && <TaskCollaborationDialog library={library} projects={appState?.projects || []} runningIds={liveRequests.map(r => r.conversationId)} sourceId={collaborationSource} canExecute={canShareContext} onClose={() => setCollaborationSource('')}
        onSubmit={input => collaborationActionRef.current({ action: 'send', input: { ...input, sourceId: collaborationSource } })}
        onReference={async target => {
          await window.scodex.assertChatShareable(collaborationSource, target.id);
          const source = libraryRef.current.conversations.find(c => c.id === collaborationSource);
          if (!source || source.archivedAt || storageBusyRef.current) throw Error('来源任务已不可用。');
          const message = target.messages.findLast(m => m.role === 'assistant' && m.content) || target.messages.findLast(m => m.content);
          if (!message) throw Error('没有可引用的文本。');
          const draft = [source.draft, `【引用任务“${target.title}”（${target.id}）】\n${message.content}${message.truncated ? '\n（引用文本已截断）' : ''}`].filter(Boolean).join('\n\n');
          if (draft.length > 64000) throw Error('引用后超出草稿长度，请先缩短草稿。');
          updateChat(() => ({ draft }), source.id); showNotice('已追加到当前任务草稿');
        }}/ >}
      {canShareContext && windowPicker === screenshotDraft && <AppSnapshotDialog onClose={closeComposerCapture} onPreview={preview => {
        if (currentDraftKey.current !== screenshotDraft) return;
        setWindowPicker(null);
        setComposerCapture({ ...preview, kind: 'window', selectionOnly: true, target: screenshotDraft });
      }} />}
      {composerCapture?.target === screenshotDraft && <ComposerImageDialog capture={composerCapture}
        onAttach={attachComposerCapture} onClose={closeComposerCapture} />}
      {canShareContext && currentProject && researchPicker === screenshotDraft && <ProjectResearchDialog project={currentProject} onClose={() => {
        setResearchPicker(null);
        requestAnimationFrame(() => composerInputRef.current?.focus({ preventScroll: true }));
      }} />}
      {sourcesProject && <ProjectSourcesDialog key={sourcesProject.id} project={sourcesProject}
        allowAttach={activeView === 'assistant' && composerInWorkspace && Boolean(currentChat) && !sending}
        onAttach={attachProjectSource} onClose={closeProjectSources} />}
      {projectDialogOpen && <ProjectCreateDialog showPathField={!projectDialogSource.current} onChooseFolder={window.scodex.chooseProjectFolder} onCreate={createProject} onClose={closeProjectDialog} />}
      {activeView === 'tables' && tableSummary?.path === tablePath && <SpreadsheetSummaryDialog
        source={tableSummary} columnLabel={columnLabel} onSave={window.scodex.saveSpreadsheetSummary}
        onOpen={file => { closeTableSummary(); void loadTableFile(file); }} onClose={closeTableSummary} />}
      {notice && <div className="toast" role={notice.tone === 'error' ? 'alert' : 'status'} data-tone={notice.tone}>
        {notice.tone === 'error' ? <CircleAlert size={15} aria-hidden="true" /> : notice.tone === 'success' ? <Check size={15} aria-hidden="true" /> : <Info size={15} aria-hidden="true" />}
        <div>{notice.text}{notice.detail && <details><summary>查看技术详情</summary><code>{notice.detail}</code></details>}</div>
        <button className="icon-button small" aria-label="关闭提示" onClick={() => setNotice(null)}><X size={14} /></button>
      </div>}
      {selectionAction && <div className="selected-text-actions" role="toolbar" aria-label="选中文字操作" style={{ left: selectionAction.x, top: selectionAction.y }} onMouseDown={event => event.preventDefault()}>
        <button type="button" onClick={() => useSelectedText('main')}><MessageSquarePlus size={16} />添加到对话</button>
        <button type="button" onClick={() => useSelectedText('side')}><MessageSquare size={16} />在侧边聊天中提问</button>
      </div>}
    </div>
      {contextTarget && <WorkspaceContextMenu key={contextTarget.kind+contextTarget.id} target={contextTarget} entries={contextEntries} appearance={appearance} onAction={runContextAction} onClose={closeContextMenu}/ >}
      {actionDialog && <WorkspaceActionDialog key={actionDialog.kind+actionDialog.id+actionDialog.type} state={actionDialog} appearance={appearance} onClose={()=>{setActionDialog(null);requestAnimationFrame(()=>actionFocusRef.current?.focus?.());}} onChooseDirectory={()=>window.scodex.chooseExportDirectory()}
        onConfirm={async input=>{ if(actionDialog.type==='export') await exportChat(actionDialog.id,{directory:input.directory.trim(),format:input.format});
          else { await (actionDialog.kind==='chat'?chatAction(actionDialog.type,actionDialog.id,input.value):projectAction(actionDialog.type,actionDialog.id,input.value)); showNotice(actionDialog.type==='delete'?'已永久删除':'名称已更新'); } }}/ >}
      {storageBusy && <div className="storage-operation-overlay" role="status" aria-live="polite"><div><LoaderCircle size={23} className="spin" /><strong>正在更新聊天存储</strong><p>正在保存并核对聊天数据，请稍候…</p></div></div>}
    </ComposerEditorSettings.Provider>
  );

  function createBlankTable(kind = 'csv') {
    if (tableSavingRef.current) return;
    if (tableDirty && !window.confirm('表格有未保存修改，放弃并新建表格？')) return;
    tableLoadTokenRef.current += 1;
    tableHashRef.current = null;
    const rows = [['']];
    workbookRef.current = kind === 'xlsx' ? new ExcelJS.Workbook() : null;
    if (workbookRef.current) workbookRef.current.addWorksheet('Sheet 1');
    setTablePath('');
    setTableKind(kind);
    setTableSheets([{ name: kind === 'xlsx' ? 'Sheet 1' : 'table', rows, rowCount: 1, columnCount: 1 }]);
    setActiveSheetIndex(0);
    setTableDirty(true);
    setActiveView('tables');
  }
}

export default App;

function apiStateLabel(state, hasKey) {
  if (state === 'connected') return '模型已连接';
  if (state === 'unavailable') return '中转站暂不可用';
  if (state === 'invalid') return '密钥认证失败';
  if (state === 'error') return '模型连接异常';
  return hasKey ? '密钥已配置' : '未找到模型密钥';
}

function pathBase(filePath) {
  const name = String(filePath || '').split(/[\\/]/).pop() || 'table';
  return name.replace(/\.[^.]+$/, '');
}

function fileTypeIcon(extension) {
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(extension)) return <ImageIcon size={15} />;
  if (['xlsx', 'xlsm', 'csv', 'tsv'].includes(extension)) return <FileSpreadsheet size={15} />;
  return <FileCode2 size={15} />;
}

function columnLabel(number) {
  let current = number;
  let label = '';
  while (current > 0) {
    current -= 1;
    label = String.fromCharCode(65 + current % 26) + label;
    current = Math.floor(current / 26);
  }
  return label;
}

const attachmentStatusLabels = { empty: '无正文', invalid: '解析失败', encrypted: '需要密码', scanned: '需要 OCR', unsupported: '格式不支持', 'encoding-error': '编码不支持', timeout: '解析超时', 'resource-limit': '超出解析限制', failed: '解析失败' };

function attachmentStatus(file) {
  return file.parsed ? file.truncated ? '正文已截断' : file.parseStatus === 'empty' ? '无正文' : '正文已解析'
    : attachmentStatusLabels[file.parseStatus] || '正文未提取';
}

const videoDetails = item => [
  videoFormat.formatVideoTime(item.durationMs) + ' · ' + item.frames.length + ' 帧',
  { read: '已识别画面文字', empty: '画面未识别到文字', unavailable: '本地 OCR 暂不可用' }[item.ocrStatus],
].filter(Boolean).join(' · ');
const videoTimeline = item => item.frames.map(frame => videoFormat.formatVideoTime(frame.timeMs)
  + (frame.ocr ? ' ' + frame.ocr.slice(0, 110) : '')).join('\n');

function ChatFileCard({ kind, name, detail, description, pending, warning, poster, onRemove }) {
  const preview = kind === 'file';
  const Icon = kind === 'folder' ? FolderOpen : kind === 'image' ? ImageIcon : kind === 'video' ? Video : kind === 'context' ? Paperclip : FileIcon;
  const tooltip = preview || kind === 'video' ? [name, detail, description].filter(Boolean).join(' · ') : description;
  return <div className={`chat-file-card${pending ? ' composer-pending-attachment' : ''}`} data-attachment-kind={kind} title={tooltip}>
    <div className="chat-file-icon">{pending?.reading ? <LoaderCircle size={17} className="spin" aria-hidden="true" />
      : poster ? <img src={poster} alt="" /> : <Icon size={17} aria-hidden="true" />}</div>
    <div className="chat-file-caption">{preview && (warning ? <CircleAlert size={12} aria-hidden="true" /> : <FileIcon size={12} aria-hidden="true" />)}
      <strong title={preview || kind === 'video' ? tooltip : name}>{name}</strong><small className={preview ? 'sr-only' : undefined}>{detail}</small></div>
    <button type="button" aria-label={`移除${kind === 'folder' ? '文件夹附件' : '附件'} ${name}`} onClick={onRemove}><X size={14} aria-hidden="true" /></button>
  </div>;
}

function MessageAttachments({ message }) {
  const entries = attachmentOrdering.orderedChatAttachments(message);
  if (!entries.length) return null;
  return <div className="message-attachment-list" role="group" aria-label="已发送附件">
    {entries.map(({ key, kind, item }, index) => {
      if (kind === 'image') {
        if (entries[index - 1]?.kind === 'image') return null;
        const images = [];
        for (let i = index; entries[i]?.kind === 'image'; i++) images.push(entries[i].item);
        return <MessageImageGallery key={key} images={images} inline />;
      }
      if (kind === 'file' && item.kind === 'video') return <div className="message-attachment-tag" key={key} data-attachment-kind="video"
        title={`${item.name} · ${videoDetails(item)}\n${videoTimeline(item)}`}>
        <Video size={13} aria-hidden="true" /><span className="message-attachment-name">{item.name}</span><span className="video-attachment-count">{item.frames.length} 帧</span>
      </div>;
      const Icon = kind === 'folder' ? FolderOpen : kind === 'context' ? Paperclip : FileIcon;
      const name = kind === 'context' ? message.contextName || '附加的文件上下文' : item.name;
      const description = kind === 'file' ? [name, attachmentStatus(item), item.parseMessage].filter(Boolean).join(' · ') : name;
      return <div className="message-attachment-tag" key={key} data-attachment-kind={kind} title={description}>
        <Icon size={13} aria-hidden="true" /><span className="message-attachment-name">{name}</span>
        {kind === 'file' && (!item.parsed || item.truncated) && <CircleAlert size={14} aria-label={attachmentStatus(item)} role="img" />}
      </div>;
    })}
  </div>;
}

function attachedContextName(context) {
  return context.kind === 'chat' ? context.path : context.path.split(/[\\/]/).filter(Boolean).at(-1) || context.path;
}

function attachedContextLabel(context) {
  return { chat: '聊天片段', folder: '文件夹', table: '表格快照' }[context.kind] || '文件';
}

function ComposerAttachments({ attachments, images, fileContext, folderAttachments, pending, selectionOrders,
  onRemoveAttachment, onRemoveImage, onRemoveContext, onRemoveFolder, onRemovePending, onFocusComposer }) {
  const remove = (action, item) => () => { action(item); onFocusComposer(); };
  const entries = attachmentOrdering.orderedChatAttachments({ attachments, images, fileContext, folderAttachments })
    .map(entry => ({ ...entry, order: selectionOrders.get(entry.item) ?? Number.MAX_SAFE_INTEGER }));
  for (const item of pending) entries.push({ key: item.id, kind: item.kind, item, order: item.order, pending: true });
  if (!entries.length) return null;
  entries.sort((a, b) => a.order - b.order);
  return <div className="composer-attachment-list" role="group" aria-label="待发送附件">
    {entries.map(({ key, kind, item, order, pending: waiting }) => {
      const cardKey = order < Number.MAX_SAFE_INTEGER ? `selection-${order}` : key;
      if (waiting) return <ChatFileCard key={cardKey} kind={kind} name={item.name} pending={item}
        detail={item.reading ? (kind === 'image' ? '正在准备图片' : kind === 'video' ? '正在抽帧' : '正在读取文件') : '等待读取'} onRemove={remove(onRemovePending, item)} />;
      if (kind === 'image') return <div className="chat-image-preview composer-image-preview-list" key={cardKey} role="group" aria-label="待发送图片">
        <img src={item.dataUrl} alt={item.name} /><button type="button" aria-label={`移除图片 ${item.name}`} onClick={remove(onRemoveImage, item)}><X size={13} aria-hidden="true" /></button><span title={item.name}>{item.name}</span>
      </div>;
      if (kind === 'folder') return <ChatFileCard key={cardKey} kind={kind} name={item.name} detail="文件夹"
        description="发送时读取清单及受限 Markdown/TXT 正文，聊天仅保留文件夹名称。" onRemove={remove(onRemoveFolder, item)} />;
      if (kind === 'context') return <ChatFileCard key={cardKey} kind={kind} name={attachedContextName(item)}
        detail={`${attachedContextLabel(item)}${item.truncated ? ' · 已截断' : ''}`} onRemove={remove(onRemoveContext, item)} />;
      if (item.kind === 'video') return <ChatFileCard key={cardKey} kind="video" name={item.name} detail={videoDetails(item)}
        description={videoTimeline(item)} poster={item.frames[0].dataUrl} onRemove={remove(onRemoveAttachment, item)} />;
      return <ChatFileCard key={cardKey} kind={kind} name={item.name} detail={`${formatSize(item.size)} · ${attachmentStatus(item)}`} warning={!item.parsed || item.truncated}
        description={item.parseMessage || (item.truncated ? '正文未完整提取，请重新添加文件。' : undefined)} onRemove={remove(onRemoveAttachment, item)} />;
    })}
    {fileContext?.kind === 'chat' && <details className="composer-context-details"><summary>查看聊天片段</summary>
      <p className="composer-context-excerpt">{fileContext.content}</p>
    </details>}
  </div>;
}

function AnswerActions({ children }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = event => { if (ref.current?.open && !ref.current.contains(event.target)) ref.current.open = false; };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return <details ref={ref} className="answer-extra-actions" onToggle={event => setOpen(event.currentTarget.open)} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key === 'Escape' && event.currentTarget.open) {
      event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus();
    }
  }}>
    <summary className="icon-button small" aria-label="更多回复操作" title="更多回复操作"><Ellipsis size={15} aria-hidden="true" /></summary>
    <div className="answer-actions-reveal" onClick={() => { ref.current.open = false; }}>{children}</div>
  </details>;
}

function UserMessageText({ text, onPath }) {
  if (text.length <= 1500 && text.split('\n', 19).length < 19) {
    return <div className="user-message-content"><MessagePaths text={text} onPath={onPath} /></div>;
  }
  const preview = Array.from(text.slice(0, 480)).slice(0, 240).join('').trimEnd();
  return <details className="user-message-content message-long-text">
    <summary><span className="message-long-preview">{preview}…</span><span className="message-long-expand">展开全文</span><span className="message-long-collapse">收起全文</span></summary>
    <div><MessagePaths text={text} onPath={onPath} /></div>
  </details>;
}

export function MessageBubble({ message, dayMarker, conversationId, copied, onCopy, onFork, onReply, onRetry, onRepair, modelServiceName, openTurnUsage, onStopAuxiliary, onContinue, folderReplayNeeded, onApplyCode, onApproval, onOpenFile, onMessagePath, onBrowser, onServices, onVisualizationState, onVisualizationFollowUp, onEdit, onImplementPlan, planDetails, canExecute = false, editRequest, onEditCancel, onEditSubmit, actionsDisabled, steeringEntry, onWithdrawSteering, onTaskChangesUndo,
  onDeliveryFile, deliveryRevision, deliveryWorkspace, artifactInvalid, inlineMessages, renderInlineMessage }) {
  const [loadedChange, setLoadedChange] = useState(null);
  const changeId = !message.pending && message.delivery && message.fileChanges?.id;
  const changeKey = changeId ? JSON.stringify([changeId, conversationId, deliveryWorkspace, deliveryRevision]) : '';
  useEffect(() => {
    if (!changeKey || !deliveryWorkspace) return;
    let active = true;
    const pending = window.scodex
      ? window.scodex.taskChangeDetails(changeId, conversationId, { summaryOnly: true, workspaceRoot: deliveryWorkspace })
      : window.scodexWindow.action({ type: 'change-details', changeId, summaryOnly: true });
    pending.then(value => { if (active) setLoadedChange({ key: changeKey, value }); },
      () => { if (active) setLoadedChange({ key: changeKey, value: { unavailable: true } }); });
    return () => { active = false; };
  }, [changeKey]);
  const steeringPlanStatus = steeringPlanLabel(message);
  if (message.role === 'user') return <>
    {dayMarker && <div className="message-day-marker"><time dateTime={dayMarker.dateTime}>{dayMarker.label}</time></div>}
    <article data-message-id={message.id} {...(message.resumeCommand ? {'data-resume-command': 'true'} : {})} className={'user-message' + (dayMarker ? ' user-message-day-start' : '') + (message.images?.length ? ' user-message-with-images' : '') + (editRequest ? ' user-message-editing' : '')}>
      {message.steering && <div className="user-message-meta steering-message-status" data-state={message.steering.status}>
        <span role="status">{steeringLabel(message)}</span>
        {steeringPlanStatus && <span className="steering-plan-status" data-plan-state={message.steering.plan.status} role="status"
          title={message.steering.plan.step || message.steering.plan.reason}>{steeringPlanStatus}</span>}
        {message.steering.status === 'queued' && steeringEntry?.ready && !steeringEntry.dispatching && !steeringEntry.deferred && onWithdrawSteering && <button type="button" className="text-tool" aria-label="撤回补充" disabled={steeringEntry.withdrawing} onClick={onWithdrawSteering}>撤回</button>}
      </div>}
      {message.resumeWhileRunning && <div className="user-message-meta" role="status">发送时任务正在运行</div>}
      <MessageAttachments message={message} />
      {message.replyTo && <div className="message-reply-reference"><Reply size={13} aria-hidden="true" /><span>回复{message.replyTo.role === 'user' ? '用户消息' : '助手消息'} · {message.replyTo.excerpt}</span></div>}
      {editRequest ? <InlineMessageEditor request={editRequest} disabled={actionsDisabled} onSubmit={onEditSubmit} onClose={onEditCancel} /> : message.content && <UserMessageText text={message.content} onPath={onMessagePath} />}
      {message.skillName && <div className="user-message-meta"><span className="message-context"><BookOpen size={12} />{message.skillName}</span></div>}
      {!editRequest && <div className="user-message-actions">
        {onReply && <button className="icon-button small user-message-reply" aria-label="回复此消息" title="回复此消息" disabled={actionsDisabled} onClick={onReply}><Reply size={14}/></button>}
        {onEdit && <button className="text-tool user-message-edit" aria-label="编辑此消息" disabled={actionsDisabled} title="编辑消息" onClick={onEdit}><PencilLine size={15}/></button>}
        {Number.isFinite(Date.parse(message.createdAt)) && <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString('zh-CN')}>{formatMessageClock(Date.parse(message.createdAt))}</time>}
        {message.content && <button className="icon-button small user-message-copy" title={copied ? '已复制' : '复制消息'} aria-label="复制消息" onClick={onCopy}>{copied ? <Check size={14}/> : <Copy size={14}/>}</button>}
      </div>}
    </article>
  </>;

  const change = loadedChange?.key === changeKey ? loadedChange.value : message.fileChanges;
  const awaitingReview = message.turnExecution?.roleCollaboration?.requiredReview;
  const auxiliariesRunning = message.turnExecution?.roleCollaboration?.pending || message.turnExecution?.collaboration?.status === 'running';
  const useProcessSummary = hasFinalAnswerBoundary(message) || Boolean(message.delivery && !message.error && !message.cancelled);
  const isSettledAttention = !message.pending && (message.error || message.cancelled || message.resumable);
  const implementPlanButton = onImplementPlan && <button className="text-tool implement-plan" aria-label="按此计划执行" disabled={actionsDisabled || !canExecute}
      title={canExecute ? '确认此方案并按当前权限实施和验证' : '请核对项目执行权限'} onClick={onImplementPlan}>
      <Play size={15} />按此计划执行
    </button>;
  return <article data-message-id={message.id} className="assistant-message"><div className="assistant-message-mark"><Sparkles size={15} /></div><div className="assistant-message-main"><div className="assistant-message-label">{message.model || '助手'}</div>
    <AssistantTranscript message={message} onPath={onMessagePath} onApplyCode={onApplyCode} onApproval={onApproval} onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices}
      inlineMessages={inlineMessages} renderInlineMessage={renderInlineMessage}
      workspaceRoot={deliveryWorkspace} onDeliveryFile={onDeliveryFile} deliveryChange={change} artifactInvalid={artifactInvalid}
      details={(message.turnExecution || !message.pending && message.fileChanges) && <>
        {!message.pending && message.fileChanges && <TaskFileChanges record={message.fileChanges} conversationId={conversationId} disabled={actionsDisabled} onUndo={onTaskChangesUndo} />}
        {message.turnExecution && <TurnExecution record={message.turnExecution} context={message.contextUsage} serviceName={modelServiceName}
          openUsage={openTurnUsage} stopAuxiliary={!message.pending ? onStopAuxiliary : undefined} />}
      </>}
      auxiliaryNotice={!message.pending && (auxiliariesRunning || awaitingReview) && <div className="delivery-auxiliary" role="status">
        <span>{awaitingReview ? '必需复核待验收' : '辅助角色仍在运行'}</span>
        {auxiliariesRunning && onStopAuxiliary && <button className="text-tool" type="button" onClick={onStopAuxiliary}>停止辅助角色</button>}
      </div>}
      renderResult={(operation) => ['visualize_render', 'takeover_visualize_render'].includes(operation.name) && operation.status === 'succeeded' && operation.visualization && <VisualizationFrame visualization={operation.visualization}
        onStateChange={(id, widgetState) => onVisualizationState?.(message.id, id, widgetState)}
        onFollowUp={(text) => onVisualizationFollowUp?.(text, conversationId)} />}
      afterContent={<>
    {message.error && !(message.contextAction && message.operations?.some(item => item.name === 'context_compaction' && item.status === 'failed'))
      && <div className="message-error"><CircleAlert size={16} /><span>{message.error}</span>
        {onContinue && <button type="button" className="repair-connection continue-message" aria-label="接续已停止的任务"
          disabled={actionsDisabled} onClick={onContinue}>继续原任务</button>}
        {onRepair && <button type="button" className="repair-connection" disabled={actionsDisabled} onClick={onRepair}>修复连接</button>}
        {message.contextUsage?.overBudget && openTurnUsage && <button type="button" className="repair-connection context-budget-record"
          disabled={actionsDisabled} onClick={openTurnUsage}>查看预算记录</button>}</div>}
    {message.cancelled && onContinue && <div className="cancelled-label">可以接续此任务。</div>}
    {folderReplayNeeded && <div className="cancelled-label">{FOLDER_REPLAY_MESSAGE}</div>}
    {planDetails && implementPlanButton && <section className="plan-review" aria-label="审阅执行计划">
      <dl>
        <dt>目标目录</dt><dd>{planDetails?.workspaceRoot || '当前工作区'}</dd>
        <dt>资料</dt><dd>{planDetails?.sources.join('、') || '当前对话中已确认的要求'}</dd>
      </dl>
      {implementPlanButton}
    </section>}
    {!message.pending && <div className="message-actions" data-outcome={isSettledAttention ? 'attention' : 'complete'}>
      {!planDetails && implementPlanButton}
      {answerForCopy(message) && <button className="icon-button small" title="复制回答" aria-label="复制回答" onClick={onCopy}>{copied ? <Check size={14} /> : <Copy size={14} />}</button>}
      {(onReply || onFork) && <AnswerActions>
        {onFork && <button className="icon-button small" aria-label="从此回答分支到新聊天" title="从此回答分支到新聊天" disabled={actionsDisabled} onClick={onFork}><GitBranch size={15}/></button>}
        {onReply && <button className="icon-button small" aria-label="回复此消息" title="回复此消息" disabled={actionsDisabled} onClick={onReply}><Reply size={15}/></button>}
      </AnswerActions>}
      {onContinue && (!message.error || message.contextAction && message.operations?.some(item => item.name === 'context_compaction' && item.status === 'failed')) && <button className="text-tool continue-message" aria-label="接续已停止的任务" title="保留原任务和已完成操作，从中断处继续" disabled={actionsDisabled} onClick={onContinue}><Play size={14} />继续</button>}
      {onRetry && <button className="text-tool retry-message" aria-label="重试" title="重新发送此轮的用户消息" disabled={actionsDisabled} onClick={onRetry}><RotateCw size={14} />重试</button>}
      {useProcessSummary && Number.isFinite(Date.parse(message.finishedAt)) && <time dateTime={message.finishedAt} className="answer-time"
        title={new Date(message.finishedAt).toLocaleString('zh-CN')}>{formatMessageClock(Date.parse(message.finishedAt))}</time>}
    </div>}</>} /></div></article>;
}

