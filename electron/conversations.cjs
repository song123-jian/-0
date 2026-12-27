const crypto = require('node:crypto');
const { REASONING_EFFORTS } = require('./agent-settings.cjs');
const { normalizeChatImages } = require('./chat-images.cjs');
const { normalizeAttachmentRecords, assertChatVideoImageLimit } = require('./chat-attachments.cjs');
const { normalizeChatAttachmentOrder } = require('./chat-attachment-order.cjs');
const { MAX_VISUALIZATIONS_PER_MESSAGE, normalizeVisualizationHtml, normalizeWidgetState } = require('./visualization-contract.cjs');
const { normalizeCheckpoint } = require('./context-compaction.cjs');
const { normalizeContextCycle } = require('./context-cycle.cjs');
const { normalizeContextBreakdown } = require('./context-accounting.cjs');
const { inputBudget } = require('./context-budget.cjs');
const { MODEL_MODES } = require('./model-modes.cjs');
const { normalizeConversationGoal, normalizeGoalRun } = require('./conversation-goals.cjs');
const { cloneHistoricalMessages } = require('./conversation-turns.cjs');
const { isLegacyRecoverableNetworkMessage } = require('./model-network-errors.cjs');
const { ACCOUNT, RESOURCE_ID } = require('../team-service/store.cjs');
const { normalizeFileContextMeta } = require('./file-context.cjs');
const { normalizeTurnExecution } = require('./turn-execution.cjs');
const { normalizeSteeringPlanReceipt } = require('./steering-plan.cjs');
const { normalizeDelivery } = require('./delivery-policy.cjs');
const { recoverRoleExecution } = require('./role-collaboration.cjs');

const MODES = ['answer', 'plan', 'code', 'office'];
const CHAT_OUTPUT_KINDS = ['document', 'presentation', 'spreadsheet', 'site'];
const SUMMARY_PAGE_LIMIT = 128_000;
const OPERATION_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const validMode = (mode) => MODES.includes(mode) ? mode : 'answer';
const { isArchitectureRoute } = require('./architecture-routing.cjs');
const { GROUP_ORDER } = require('./context-tool-router.cjs');

function executionSelection(value) {
  return {
    ...(['auto', 'manual'].includes(value.modelSelection) && { modelSelection: value.modelSelection }),
    ...(isArchitectureRoute(value.modelArchitecture) && { modelArchitecture: value.modelArchitecture }),
  };
}

const validEffort = (effort) => REASONING_EFFORTS.includes(effort) || ['none', 'minimal'].includes(effort);
const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id) ? id : crypto.randomUUID();
const validProjectId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(id) ? id : '';
const validModel = (model) => typeof model === 'string' && model.trim() && model.trim().length <= 200 && !/[\x00-\x20\x7f]/.test(model) ? model.trim() : '';
const MODEL_MODE_IDS = MODEL_MODES.map(mode => mode.id);
const validModelMode = (mode) => MODEL_MODE_IDS.includes(mode) ? mode : 'main';
const normalizeModelSelections = (value) => Object.fromEntries(MODEL_MODE_IDS.filter((mode) => validModel(value?.[mode])).map((mode) => [mode, validModel(value[mode])]));

function normalizeOperations(value, contentLength) {
  let visualizationCount = 0;
  const items = (Array.isArray(value) ? value : []).filter((item) => item && typeof item === 'object' && typeof item.name === 'string');
  const screenshots = new Map();
  let screenshotBytes = 0;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (!items[index].name.startsWith('image_') && index < items.length - 4) continue;
    const screenshot = normalizeChatImages([items[index].screenshot])[0];
    if (!screenshot) continue;
    const bytes = Buffer.byteLength(screenshot.dataUrl, 'utf8');
    if (screenshotBytes + bytes > OPERATION_SCREENSHOT_BYTES) continue;
    screenshots.set(index, screenshot);
    screenshotBytes += bytes;
  }
  return items.map((item, index) => {
    const operation = {
      id: validId(item.id), name: item.name.slice(0, 100), title: String(item.title || '').slice(0, 160),
      status: item.status === 'running' ? 'interrupted' : ['succeeded', 'failed', 'cancelled', 'interrupted', 'deferred'].includes(item.status) ? item.status : 'interrupted',
      ...(typeof item.taskId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/u.test(item.taskId) ? { taskId: item.taskId } : {}),
      ...(typeof item.stepId === 'string' && /^step-\d{1,2}$/u.test(item.stepId) ? { stepId: item.stepId } : {}),
      ...(typeof item.proposalVersion === 'string' && /^[a-f0-9]{64}$/u.test(item.proposalVersion) ? { proposalVersion: item.proposalVersion } : {}),
      ...(Number.isInteger(item.contentOffset) && item.contentOffset >= 0 && item.contentOffset <= contentLength ? { contentOffset: item.contentOffset } : {}),
      detail: String(item.detail || ''), path: String(item.path || ''),
      output: String(item.output || ''), diff: String(item.diff || ''),
      startedAt: Number.isFinite(Date.parse(item.startedAt)) ? item.startedAt : '',
      endedAt: Number.isFinite(Date.parse(item.endedAt)) ? item.endedAt : '',
      ...(Number.isInteger(item.exitCode) || item.exitCode === null ? { exitCode: item.exitCode } : {}),
      ...(item.name === 'run_command' && item.status === 'failed' && item.errorCode === 'windows_sandbox_unavailable'
        ? { errorCode: item.errorCode } : {}),
      ...(typeof item.progressTarget === 'string' && !/[\u0000-\u001f\u007f]/u.test(item.progressTarget)
        ? { progressTarget: item.progressTarget.slice(0, 120) } : {}),
      ...(Array.isArray(item.readPaths) ? { readPaths: item.readPaths
        .filter(value => typeof value === 'string' && value.length > 0 && value.length <= 32_767 && !/[\u0000-\u001f\u007f]/u.test(value)).slice(0, 6) } : {}),
      ...(item.incompleteRead === true ? { incompleteRead: true } : {}),
      ...(item.name === 'run_command' && item.status === 'succeeded' && item.exitCode === 0 && Array.isArray(item.trackedWritePaths)
        ? { trackedWritePaths: [...new Set(item.trackedWritePaths.filter(value => typeof value === 'string'
          && value.length > 0 && value.length <= 32_767 && !/[\u0000-\u001f\u007f:]/u.test(value)
          && !/^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(value)))].slice(0, 100) } : {}),
      ...(item.truncated ? { truncated: true } : {}),
      ...(item.replayed === true && { replayed: true }),
      ...(item.status === 'deferred' && ['duplicate', 'loop', 'directory-rules', 'failure-route-stopped'].includes(item.deferredReason) ? { deferredReason: item.deferredReason } : {}),
      ...(item.status === 'succeeded' && typeof item.completedEffectKey === 'string' && /^[a-f0-9]{64}$/.test(item.completedEffectKey)
        ? { completedEffectKey: item.completedEffectKey } : {}),
      ...(item.name === 'skill_verified' && item.status === 'succeeded' && typeof item.skillProof?.id === 'string'
        && /^[^\u0000-\u001f\u007f]{1,1024}$/u.test(item.skillProof.id) && /^[a-f0-9]{64}$/.test(item.skillProof.version)
        && Number.isSafeInteger(item.skillProof.assertions) && item.skillProof.assertions > 0
        ? { skillProof: { id: item.skillProof.id, version: item.skillProof.version, assertions: item.skillProof.assertions } } : {}),
      ...(screenshots.has(index) ? { screenshot: screenshots.get(index) } : {}),
      ...(item.name === 'update_plan' && Number.isSafeInteger(item.planRevision) && item.planRevision > 0 ? { planRevision: item.planRevision } : {}),
      ...(Array.isArray(item.plan) ? { plan: item.plan.filter((step) => step && typeof step.text === 'string' && ['pending', 'in_progress', 'completed'].includes(step.status)).map((step) => ({ text: step.text, status: step.status })) } : {}),
    };
    const value = item.visualization;
    const chartOperation = item.name === 'visualize_render' || item.name === 'takeover_visualize_render';
    const html = chartOperation && visualizationCount < MAX_VISUALIZATIONS_PER_MESSAGE ? normalizeVisualizationHtml(value?.html) : null;
    const widgetState = value?.widgetState === undefined ? null : normalizeWidgetState(value.widgetState);
    if (html && widgetState !== undefined) {
      visualizationCount += 1;
      operation.visualization = { id: validId(value.id) === value.id ? value.id : operation.id,
        title: String(value.title || item.detail || '交互图表').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || '交互图表', html, widgetState };
    }
    return operation;
  });
}

function normalizeElapsed(message) {
  const value = message.pending && Number.isFinite(message.startedAt) ? Math.max(0, Number(message.elapsedBeforeResume) || 0) + Math.max(0, Date.now() - message.startedAt) : message.elapsedMs;
  return Number.isFinite(value) && value >= 0 ? Math.min(604800000, Math.floor(value)) : null;
}

function normalizeReplyReference(value) {
  if (!value || typeof value.messageId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value.messageId)
    || !['user', 'assistant'].includes(value.role)) return null;
  return { messageId: value.messageId, role: value.role,
    excerpt: String(value.excerpt || '').replace(/\s+/g, ' ').trim().slice(0, 180) };
}

function normalizeReasoningSummaries(value) {
  if (!Array.isArray(value)) return null;
  const ids = new Set();
  const reasoningSummaries = [];
  for (const summary of value.slice(-64)) {
    if (summary?.status !== 'completed' || !/^[a-f0-9-]{36}$/i.test(summary.id || '') || ids.has(summary.id)
      || typeof summary.text !== 'string' || !summary.text.trim()) continue;
    ids.add(summary.id);
    reasoningSummaries.push({ id: summary.id, text: summary.text.replaceAll('\0', '').slice(0, 16000), status: 'completed' });
  }
  return reasoningSummaries.length ? { reasoningSummaries } : null;
}

function normalizeContextUsage(usage) {
  if (!Number.isFinite(usage?.sentTokens)) return null;
  const tokens = value => Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
  const capacity = tokens(usage.capacityTokens);
  const budget = inputBudget(Math.max(0, Math.floor(usage.sentTokens)), capacity === 0 && !usage.overBudget ? null : capacity);
  const contextUsage = { sentTokens: budget.sentTokens, capacityTokens: budget.capacityTokens };
  for (const field of ['messageTokens', 'toolTokens', 'reservedOutputTokens', 'compressedUnits', 'windowTokens', 'toolCount']) {
    if (Object.hasOwn(usage, field)) contextUsage[field] = tokens(usage[field]);
  }
  for (const field of ['autoCompactTokens', 'reportedInputTokens']) {
    if (Number.isSafeInteger(usage[field]) && usage[field] >= 0) contextUsage[field] = usage[field];
  }
  if (['total', 'body_after_prefix'].includes(usage.autoCompactScope)) contextUsage.autoCompactScope = usage.autoCompactScope;
  if (budget.overByTokens > 0) contextUsage.overByTokens = budget.overByTokens;
  if (budget.overBudget || usage.overBudget === true) contextUsage.overBudget = true;
  if (typeof usage.callId === 'string' && /^[a-f0-9-]{36}$/i.test(usage.callId)) contextUsage.callId = usage.callId;
  if (typeof usage.toolTokensIncludedInMessages === 'boolean') contextUsage.toolTokensIncludedInMessages = usage.toolTokensIncludedInMessages;
  const breakdown = normalizeContextBreakdown(usage.breakdown, contextUsage.sentTokens);
  if (breakdown) contextUsage.breakdown = breakdown;
  if (typeof usage.observedAt === 'string' && Number.isFinite(Date.parse(usage.observedAt))) contextUsage.observedAt = new Date(usage.observedAt).toISOString();
  if (typeof usage.serviceId === 'string' && /^(legacy-|svc-)[a-z0-9-]{1,64}$/.test(usage.serviceId)) contextUsage.serviceId = usage.serviceId;
  const model = validModel(usage.model);
  if (model) contextUsage.model = model;
  if (isArchitectureRoute(usage.configuredRoute)) contextUsage.configuredRoute = usage.configuredRoute;
  if (isArchitectureRoute(usage.executionRoute) || usage.executionRoute === 'standalone') contextUsage.executionRoute = usage.executionRoute;
  if (isArchitectureRoute(usage.architecture)) contextUsage.architecture = usage.architecture;
  if (Array.isArray(usage.enabledToolGroups)) {
    contextUsage.enabledToolGroups = GROUP_ORDER.filter(group => usage.enabledToolGroups.includes(group));
  }
  return contextUsage;
}

function normalizeMessage(message) {
  if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') return null;
  const images = normalizeChatImages(message.images);
  const elapsed = normalizeElapsed(message);
  const contextUsage = message.role === 'assistant' ? normalizeContextUsage(message.contextUsage) : null;
  const turnExecution = message.role === 'assistant' ? normalizeTurnExecution(message.turnExecution, message.id) : null;
  let attachments = [];
  try {
    const records = normalizeAttachmentRecords(message.attachments);
    assertChatVideoImageLimit(images, records);
    attachments = records;
  } catch { /* Keep the message if an old attachment is invalid. */ }
  const folderAttachments = message.role === 'user' && Array.isArray(message.folderAttachments)
    ? message.folderAttachments.slice(0, 10).map(item => ({ name: typeof item?.name === 'string'
      ? item.name.replace(/[\x00-\x1f\x7f]/gu, '').trim().slice(0, 160) : '' })).filter(item => item.name && !/[\\/:]/u.test(item.name)) : [];
  const rawFileContext = message.role === 'user' && typeof message.fileContext === 'string' && !message.fileContext.includes('\0')
    ? message.fileContext : '';
  const fileContext = rawFileContext.slice(0, 2 * 1024 * 1024);
  const contextName = String(message.contextName || '').slice(0, 200);
  const attachmentOrder = message.role === 'user' && normalizeChatAttachmentOrder(message, { images, attachments, folderAttachments, fileContext, contextName });
  const normalizedFileContextMeta = normalizeFileContextMeta(message.fileContextMeta, fileContext);
  const fileContextMeta = normalizedFileContextMeta && rawFileContext.length > fileContext.length
    ? { ...normalizedFileContextMeta, sourceResolved: false, truncated: true } : normalizedFileContextMeta;
  const storedPlan = message.steering?.status === 'accepted' ? normalizeSteeringPlanReceipt(message.steering.plan) : null;
  const steeringStatus = message.steering?.status;
  const steeringRoot = message.steering?.workspaceRoot;
  const recoverableSteering = ['queued', 'deferred'].includes(steeringStatus)
    && typeof steeringRoot === 'string' && steeringRoot.length > 0 && steeringRoot.length <= 32768 && !steeringRoot.includes('\0');
  const anchor = message.timelineAnchor;
  const timelineAnchor = message.role === 'user' && (message.steering || message.resumeCommand === true)
    && typeof anchor?.requestId === 'string' && /^[a-z0-9_-]{1,100}$/i.test(anchor.requestId)
    && Number.isSafeInteger(anchor.contentOffset) && anchor.contentOffset >= 0
    && Number.isSafeInteger(anchor.operationCount) && anchor.operationCount >= 0
    ? { requestId: anchor.requestId, contentOffset: anchor.contentOffset, operationCount: anchor.operationCount } : null;
  return {
    id: validId(message.id), role: message.role, content: message.content,
    ...(message.role === 'user' && message.resumeCommand === true ? { resumeCommand: true } : {}),
    ...(timelineAnchor && { timelineAnchor }),
    ...(message.role === 'user' && message.resumeCommand === true && message.resumeWhileRunning === true && { resumeWhileRunning: true }),
    ...(message.role === 'user' && ['attached', 'reference'].includes(message.attachmentClarification) ? { attachmentClarification: message.attachmentClarification } : {}),
    ...(message.role === 'user' && typeof message.queueItemId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(message.queueItemId) ? { queueItemId: message.queueItemId } : {}),
    ...(message.role === 'assistant' && message.runtimeNarrative === true ? { runtimeNarrative: true } : {}),
    ...(typeof message.createdAt === 'string' && Number.isFinite(Date.parse(message.createdAt)) ? { createdAt: new Date(message.createdAt).toISOString() } : {}),
    ...(message.role === 'assistant' && !message.pending && typeof message.finishedAt === 'string' && Number.isFinite(Date.parse(message.finishedAt))
      ? { finishedAt: new Date(message.finishedAt).toISOString() } : {}),
    ...(message.contextAction === true ? { contextAction: true } : {}),
    ...(message.role === 'assistant' && normalizeContextCycle(message.contextCycle) && { contextCycle: normalizeContextCycle(message.contextCycle) }),
    ...(message.role === 'assistant' && normalizeCheckpoint(message.contextCheckpoint) ? { contextCheckpoint: normalizeCheckpoint(message.contextCheckpoint) } : {}),
    ...(message.role === 'assistant' && message.resumeDisabled === true ? { resumeDisabled: true } : {}),
    ...(contextUsage && { contextUsage }),
    ...(turnExecution && { turnExecution }),
    ...(message.role === 'assistant' && normalizeDelivery(message.delivery) && { delivery: normalizeDelivery(message.delivery) }),
    ...(message.role === 'assistant' && Array.isArray(message.memoryReferenceIds) && {
      memoryReferenceIds: [...new Set(message.memoryReferenceIds.filter(id => typeof id === 'string' && /^[a-z0-9_-]{1,80}$/i.test(id)))].slice(0, 100),
    }),
    ...(message.role === 'user' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(message.steering?.id || '') && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(message.steering?.requestId || '') ? { steering: {
      id: message.steering.id, requestId: message.steering.requestId,
      status: ['accepted', 'expired', 'failed', 'rejected', 'unknown'].includes(steeringStatus) ? steeringStatus
        : ['dispatching', 'submitting'].includes(steeringStatus) ? 'unknown'
        : recoverableSteering ? steeringStatus : 'expired',
      ...(storedPlan && { plan: storedPlan.status === 'pending' ? { ...storedPlan, status: 'unconfirmed' } : storedPlan }),
      ...(recoverableSteering ? { workspaceRoot: steeringRoot, scopeProjectId: validProjectId(message.steering.scopeProjectId) } : {}),
    } } : {}),
    ...(message.role === 'assistant' && Number.isInteger(message.finalContentOffset) && message.finalContentOffset >= 0 && message.finalContentOffset <= message.content.length ? { finalContentOffset: message.finalContentOffset } : {}),
    ...(typeof message.executionEnabled === 'boolean' ? { executionEnabled: message.executionEnabled } : {}),
    ...(message.role === 'assistant' && normalizeReasoningSummaries(message.reasoningSummaries)),
    ...(message.role === 'assistant' && Array.isArray(message.operations) && message.operations.length ? { operations: normalizeOperations(message.operations, message.content.length) } : {}),
    ...(message.role === 'assistant' && /^[0-9a-f-]{36}$/i.test(message.fileChanges?.id || '') ? { fileChanges: { id: message.fileChanges.id } } : {}),
    mode: validMode(message.mode), skillName: String(message.skillName || '').slice(0, 160),
    ...(['auto', 'manual'].includes(message.modelSelection) && { modelSelection: message.modelSelection }),
    ...(typeof message.skillId === 'string' && message.skillId.length <= 1024 && !/[\x00-\x1f\x7f]/.test(message.skillId) ? { skillId: message.skillId } : {}),
    contextName,
    ...(fileContext ? { fileContext } : {}),
    ...(fileContext && fileContextMeta ? { fileContextMeta } : {}),
    ...(message.role === 'user' && normalizeReplyReference(message.replyTo) ? { replyTo: normalizeReplyReference(message.replyTo) } : {}),
    ...(images.length ? { images } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(folderAttachments.length ? { folderAttachments } : {}),
    ...(attachmentOrder ? { attachmentOrder } : {}),
    modelMode: validModelMode(message.modelMode),
    ...(message.role === 'assistant' && message.error && typeof message.modelServiceId === 'string'
      && /^(legacy-(main|subagent|advisor|mode[456])|svc-[a-z0-9-]{1,64})$/.test(message.modelServiceId)
      && { modelServiceId: message.modelServiceId }),
    ...executionSelection(message),
    ...(validModel(message.model) ? { model: validModel(message.model) } : {}),
    ...(validEffort(message.reasoningEffort) ? { reasoningEffort: message.reasoningEffort } : {}),
    ...(message.error ? { error: String(message.error) } : {}),
    ...(message.cancelled || message.pending ? { cancelled: true } : {}),
    ...(message.role === 'assistant' && message.resumeDisabled !== true && (message.resumable === true
      || (!message.contextAction && isLegacyRecoverableNetworkMessage(message.error))) ? { resumable: true } : {}),
    ...(message.role === 'assistant' && elapsed !== null ? { elapsedMs: elapsed } : {}),
    ...(Number.isFinite(message.stoppedAfter) ? { stoppedAfter: Math.max(0, Math.min(3600, Math.floor(message.stoppedAfter))) } : {}),
  };
}

function createConversation(mode = 'answer', now = new Date().toISOString(), reasoningEffort) {
  return {
    id: crypto.randomUUID(), title: '新对话', createdAt: now, updatedAt: now,
    mode: validMode(mode), modelMode: 'main', draft: '', goal: '', pinned: false, archivedAt: null, messages: [],
    ...(validEffort(reasoningEffort) ? { reasoningEffort } : {}),
  };
}

function normalizeQueuedMessages(value, now) {
  const seen = new Set();
  const queued = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(item.id) || seen.has(item.id)
      || typeof item.text !== 'string' || item.text.length > 64000 || item.text.includes('\0') || !validModel(item.model)) continue;
    const images = normalizeChatImages(item.images);
    let attachments;
    try {
      attachments = normalizeAttachmentRecords(item.attachments);
      assertChatVideoImageLimit(images, attachments);
    } catch { continue; }
    const fileContext = typeof item.fileContext === 'string' && item.fileContext.length <= 1_048_576 && !item.fileContext.includes('\0') ? item.fileContext.trim() : '';
    const fileContextMeta = normalizeFileContextMeta(item.fileContextMeta, fileContext);
    const attachmentOrder = normalizeChatAttachmentOrder(item, { images, attachments, fileContext });
    if (!(item.text.trim() || images.length || attachments.length || fileContext)) continue;
    seen.add(item.id);
    queued.push({ id: item.id, text: item.text.trim(), mode: validMode(item.mode),
      modelMode: validModelMode(item.modelMode), model: validModel(item.model), executionEnabled: item.executionEnabled === true,
      ...executionSelection(item),
      scopeProjectId: validProjectId(item.scopeProjectId), workspaceRoot: typeof item.workspaceRoot === 'string' && item.workspaceRoot.length <= 32768 && !item.workspaceRoot.includes('\0') ? item.workspaceRoot : '',
      createdAt: Number.isFinite(Date.parse(item.createdAt)) ? item.createdAt : now,
      ...(validEffort(item.reasoningEffort) ? { reasoningEffort: item.reasoningEffort } : {}),
      ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}), ...(fileContext ? { fileContext } : {}),
      ...(fileContext && fileContextMeta ? { fileContextMeta } : {}), ...(attachmentOrder ? { attachmentOrder } : {}) });
    if (queued.length === 20) break;
  }
  return queued;
}

const teamResourceId = new RegExp(`^${RESOURCE_ID}$`);
const teamAccount = new RegExp(`^${ACCOUNT}$`);

function normalizeTeamTask(value) {
  if (typeof value?.projectId !== 'string' || !teamResourceId.test(value.projectId)
    || typeof value.taskId !== 'string' || !teamResourceId.test(value.taskId)
    || typeof value.account !== 'string' || !teamAccount.test(value.account)) return undefined;
  return { projectId: value.projectId, taskId: value.taskId, account: value.account };
}

function normalizeLibrary(value, now = new Date().toISOString()) {
  const legacy = Array.isArray(value);
  const input = legacy && value.length ? [{ ...createConversation('answer', now), title: '导入的历史对话', messages: value }] : value?.conversations;
  const seen = new Set();
  const entries = (Array.isArray(input) ? input : []).filter((entry) => entry && typeof entry === 'object');
  const conversations = entries.map((entry) => {
    let id = validId(entry.id);
    if (seen.has(id)) id = crypto.randomUUID();
    seen.add(id);
    const messages = (Array.isArray(entry.messages) ? entry.messages : []).map(normalizeMessage).filter(Boolean);
    const queuedMessages = normalizeQueuedMessages(entry.queuedMessages, now);
    const teamTask = normalizeTeamTask(entry.teamTask);
    const goalRun = normalizeGoalRun(entry.goalRun, now, true);
    return {
      id, title: String(entry.title || messages.find((item) => item.role === 'user')?.content || '新对话').replace(/[\r\n]+/g, ' ').slice(0, 100),
      createdAt: Number.isFinite(Date.parse(entry.createdAt)) ? entry.createdAt : now,
      updatedAt: Number.isFinite(Date.parse(entry.updatedAt)) ? entry.updatedAt : now,
      mode: validMode(entry.mode), draft: String(entry.draft || ''),
      ...(entry.planMode === true ? { planMode: true } : {}),
      ...(entry.draft && CHAT_OUTPUT_KINDS.includes(entry.draftOutputKind) ? { draftOutputKind: entry.draftOutputKind } : {}),
      ...(typeof entry.summaryPage === 'string' ? { summaryPage: entry.summaryPage.slice(0, SUMMARY_PAGE_LIMIT), summaryPageOpen: entry.summaryPageOpen === true } : {}),
      ...(normalizeReplyReference(entry.replyTo) && messages.some(message => message.id === entry.replyTo.messageId)
        ? { replyTo: normalizeReplyReference(entry.replyTo) } : {}),
      ...(queuedMessages.length ? { queuedMessages, queuePaused: true } : {}),
      ...(entry.executionEnabled === true ? { executionEnabled: true } : {}),
      goal: normalizeConversationGoal(entry.goal),
      ...(goalRun && { goalRun }),
      ...(validEffort(entry.reasoningEffort) ? { reasoningEffort: entry.reasoningEffort } : {}),
      modelMode: validModelMode(entry.modelMode),
      ...executionSelection(entry),
      ...(entry.modelSelections && typeof entry.modelSelections === 'object' ? { modelSelections: normalizeModelSelections(entry.modelSelections) } : {}),
      ...(validModel(entry.model) ? { model: validModel(entry.model) } : {}),
      ...(validProjectId(entry.projectId) ? { projectId: entry.projectId } : {}),
      ...(teamTask && { teamTask }),
      ...(validProjectId(entry.parentId) && entry.parentId !== id ? { parentId: entry.parentId } : {}),
      ...(entry.backupImported === true ? { backupImported: true } : {}),
      pinned: Boolean(entry.pinned), unreadResult: entry.unreadResult === true, messages,
      archivedAt: Number.isFinite(Date.parse(entry.archivedAt)) ? entry.archivedAt : null,
    };
  });
  // Consume legacy alternatives as ordinary archived chats. The active chat's
  // data is untouched, and the stable IDs also handle a partially migrated input.
  entries.forEach((entry, index) => {
    const chat = conversations[index];
    for (const version of Array.isArray(entry.revisions) ? entry.revisions : []) {
      if (!version || !validProjectId(version.id) || version.id === (entry.revisionId || 'initial') || !Array.isArray(version.messages)) continue;
      const messages = version.messages.map(normalizeMessage).filter(Boolean);
      if (!messages.some(message => message.content.trim() || message.error || message.operations?.length
        || message.fileChanges || message.attachments?.length || message.images?.length || message.fileContext)) continue;
      const id = 'legacy-' + crypto.createHash('sha256').update(JSON.stringify([chat.id, version.id])).digest('hex').slice(0, 32);
      if (seen.has(id)) continue;
      seen.add(id);
      const time = Number.isFinite(Date.parse(version.createdAt)) ? version.createdAt : chat.updatedAt;
      const label = String(version.label || '聊天记录').replace(/[\r\n\x00-\x1f]+/g, ' ').trim().slice(0, 39) || '聊天记录';
      conversations.push({ id, title: `${chat.title.slice(0, 58)} · ${label}`, createdAt: time, updatedAt: time,
        mode: chat.mode, draft: '', ...(chat.planMode ? { planMode: true } : {}), goal: '',
        ...(chat.reasoningEffort ? { reasoningEffort: chat.reasoningEffort } : {}), modelMode: chat.modelMode,
        ...(chat.modelSelections ? { modelSelections: chat.modelSelections } : {}), ...(chat.model ? { model: chat.model } : {}),
        ...(chat.projectId ? { projectId: chat.projectId } : {}), parentId: chat.id, pinned: false, unreadResult: false,
        messages: cloneHistoricalMessages(messages, id).map(normalizeMessage), archivedAt: time });
    }
  });
  const activeId = value?.activeId === null || conversations.some(entry => entry.id === value?.activeId && !entry.archivedAt)
    ? value.activeId : conversations.find(entry => !entry.archivedAt)?.id || null;
  const draft = value?.composerDraft;
  const draftText = typeof draft?.text === 'string' ? draft.text : '';
  const draftGoal = normalizeConversationGoal(draft?.goal).trim();
  const composerDraft = draftText.trim() || draftGoal ? {
    text: draftText,
    ...(draftGoal && { goal: draftGoal }),
    projectId: validProjectId(draft.projectId),
    ...(normalizeTeamTask(draft.teamTask) && { teamTask: normalizeTeamTask(draft.teamTask) }),
    mode: validMode(draft.mode),
    ...(validEffort(draft.reasoningEffort) ? { reasoningEffort: draft.reasoningEffort } : {}),
    modelMode: validModelMode(draft.modelMode),
    ...executionSelection(draft),
    ...(validModel(draft.model) ? { model: draft.model } : {}),
    ...(draft.planMode === true ? { planMode: true } : {}),
    ...(CHAT_OUTPUT_KINDS.includes(draft.draftOutputKind) ? { draftOutputKind: draft.draftOutputKind } : {}),
  } : null;
  return { version: 2, activeId, conversations, ...(composerDraft && { composerDraft }) };
}

function recoverQueuedSteering(library, isRequestActive = () => false) {
  return { ...library, conversations: library.conversations.map(chat => {
    const pending = new Set(chat.messages.filter(message => ['queued', 'deferred'].includes(message.steering?.status)
      && !isRequestActive(message.steering.requestId)));
    if (!pending.size) return chat;
    const recoverable = [...pending].filter(message => message.steering.workspaceRoot).map(message => ({ ...message,
      id: message.steering.id, text: message.content, scopeProjectId: message.steering.scopeProjectId, workspaceRoot: message.steering.workspaceRoot }));
    const queuedMessages = normalizeQueuedMessages([...(chat.queuedMessages || []), ...recoverable], new Date().toISOString());
    const recovered = new Set(queuedMessages.map(item => item.id));
    const messages = chat.messages.filter(message => !pending.has(message) || !recovered.has(message.steering.id))
      .map(message => pending.has(message) ? { ...message, steering: { ...message.steering, status: 'expired' } } : message);
    return { ...chat, messages, ...(queuedMessages.length ? { queuedMessages, queuePaused: true } : {}) };
  }) };
}

function recoverPendingCollaborations(library, isRequestActive = () => false) {
  const needsRecovery = item => (item.turnExecution?.roleCollaboration?.pending || item.turnExecution?.collaboration?.status === 'running')
    && !isRequestActive(item.id);
  return { ...library, conversations: library.conversations.map(chat => {
    if (!chat.messages.some(needsRecovery)) return chat;
    return { ...chat, messages: chat.messages.map(item => {
      if (!needsRecovery(item)) return item;
      const { roleCollaboration, collaboration } = item.turnExecution;
      return { ...item, turnExecution: { ...item.turnExecution,
        ...(roleCollaboration?.pending && { roleCollaboration: recoverRoleExecution(roleCollaboration) }),
        ...(collaboration?.status === 'running' && { collaboration: { ...collaboration, status: 'interrupted', detail: 'interrupted' } }),
      } };
    }) };
  }) };
}

module.exports = { createConversation, normalizeLibrary, normalizeOperations, recoverQueuedSteering, recoverPendingCollaborations, validMode };
