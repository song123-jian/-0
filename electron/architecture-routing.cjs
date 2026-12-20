'use strict';

const { MODEL_MODES, modeField, credentialField, modeRouteEnabled, effectiveModelMode, usesRoleDelegation,
  implementationModeForRequest, independentWorkEnabled } = require('./model-modes.cjs');
const { hasQualifiedFileContextText, hasQualifiedAttachmentText } = require('./file-context.cjs');

const ARCHITECTURE_NAMES = Object.freeze({
  current: '默认（不指定用途）',
  'app-server': '通用对话与办公',
  'decoder-only': '代码与工具',
  'encoder-decoder': '翻译与摘要',
});
const ARCHITECTURE_OPTIONS = Object.freeze(Object.entries(ARCHITECTURE_NAMES).map(([value, label]) => ({ value, label })));
const ROUTE_CANDIDATE_NAMES = Object.freeze({
  preferred: '任务优先候选',
  fallback: '通用回退候选',
  default: '默认候选',
  preserved: '保留当前模型',
  manual: '手动指定',
  handoff: '运行中接力',
});
const ROUTE_REASON_NAMES = Object.freeze({
  'task-preferred': '任务优先路线',
  'app-server-fallback': '专用路线不可用，回退通用路线',
  'default-route': '使用默认路线',
  'vision-verified': '使用已验证图片识别的模型',
  'no-candidate': '没有可用候选，保留当前模型',
  manual: '手动指定，保持当前模型和连接',
  configured: '按模型配置',
  'runtime-handoff': '运行中自动接力',
});
const COMPARISON_STATUS_NAMES = Object.freeze({
  measured: '已参考同类任务对比',
  'not-measured': '未取得同类任务对比',
  'not-applicable': '该选择不使用任务对比',
  unavailable: '没有可用候选',
  manual: '手动指定',
});

function normalizeArchitectureSettings(input, config) {
  const modelArchitectures = {};
  for (const { id } of MODEL_MODES) {
    const entry = input.modelArchitectures?.[id];
    if (entry && ['app-server', 'decoder-only', 'encoder-decoder'].includes(entry.type)
      && entry.model && entry.model === config[modeField(id, 'model')]
      && entry.baseUrl && entry.baseUrl === config[modeField(id, 'baseUrl')]) {
      modelArchitectures[id] = { type: entry.type, model: entry.model, baseUrl: entry.baseUrl };
    }
  }
  return { architectureRoutingEnabled: input.architectureRoutingEnabled === true, modelArchitectures };
}

function architectureProfiles(config, { requireCredential = true } = {}) {
  return MODEL_MODES.filter(({ id }) => modeRouteEnabled(config, id) && config[modeField(id, 'model')]
    && config[modeField(id, 'baseUrl')]
    && (!requireCredential || config[credentialField(id)] === true)).map(({ id }) => ({
    mode: id,
    model: config[modeField(id, 'model')],
    type: normalizeArchitectureSettings({ modelArchitectures: { [id]: config.modelArchitectures?.[id] } }, config).modelArchitectures[id]?.type || 'current',
  }));
}

const TASK_NAMES = Object.freeze({ code: '代码与工具', text: '翻译与摘要', office: '办公与数据', general: '通用对话' });
const generalRoutes = ['app-server', 'current'];
const taskRoutes = {
  code: ['decoder-only', ...generalRoutes],
  text: ['encoder-decoder', ...generalRoutes],
  office: generalRoutes,
  general: generalRoutes,
};

// Preserve the existing bundled-runtime classifier. The rules below are for online chat only.
function architectureTask({ prompt, mode, technical, attached, pinned } = {}) {
  if (technical || mode === 'code') return 'code';
  if (attached || pinned || mode !== 'answer') return 'general';
  const command = String(prompt || '').trim().match(/^([^\n:：]{1,120})(?:[:：]|\r?\n)\s*(\S)/u)?.[1]?.trim();
  if (!command) return 'general';
  const chinese = /^(?:(?:请|帮我|只|仅|把|将)\s*)*(?:翻译|概括|摘要|总结)\s*(?:以下|下列|下面(?:的)?|这段|上述)?\s*(?:文字|文本|内容|段落|句子)?(?:\s*(?:为|成)\s*[\p{L} ]{1,18})?$/u;
  const english = /^(?:please\s+)?(?:translate|summari[sz]e)(?:\s+(?:this|the following))?(?:\s+(?:text|paragraph|sentence))?(?:\s+(?:to|into)\s+[a-z]{2,18})?$/iu;
  return chinese.test(command) || english.test(command) ? 'text' : 'general';
}

const inlineParts = value => value.match(/^([^\n\r:：]{1,160})(?:[:：]|\r?\n)\s*(\S[\s\S]*)$/u);
const zhSource = String.raw`(?:(?:以下|下列|下面(?:的)?|上述|已解析的|附件中的|文件中的|文档中的)\s*)?(?:(?:这|一)(?:段|句|篇|份)\s*)?(?:(?:英文|英语|中文)\s*)?(?:(?:文件|附件|文档)中的(?:会议(?:记录|纪要)|纪要|原文|文字|文本|内容)|原文|文字|文本|内容|材料|段落|句子|话|文章|文件|附件|文档|会议(?:记录|纪要)|纪要)?`;
const zhAction = '(?:翻译|概括|摘要|总结)';
const zhResult = String.raw`(?:简体中文|繁体中文|中文|汉语|英语|英文|日语|日文|法语|法文|德语|德文|韩语|韩文|俄语|西班牙语|葡萄牙语|阿拉伯语|摘要|要点|[一二三四五六七八九十百\d]+(?:条|点|句|字)(?:以内|要点|摘要)?)`;
const zhTextCommand = new RegExp(String.raw`^(?:(?:请|麻烦|帮我|只|仅)\s*)*(?:${zhAction}\s*${zhSource}|(?:把|将)\s*${zhSource}\s*${zhAction})(?:\s*(?:为|成|用)\s*${zhResult})?$`, 'u');
const enTextCommand = /^(?:please\s+)?(?:translate|summari[sz]e)(?:\s+(?:this|the following))?(?:\s+(?:source|text|paragraph|sentence|article|passage|file|document|attachment|meeting notes|notes|transcript))?(?:\s+(?:to|into)\s+(?:simplified chinese|traditional chinese|chinese|english|french|german|spanish|japanese|korean|portuguese|russian|arabic))?$/iu;
const officeRequest = /^(?:(?:请|麻烦|帮我)\s*)*(?:生成|制作|创建|编辑|整理|导出|汇总|统计|分析|核对)\s*[^\n。.!！?？]{0,24}(?:工作簿|表格|幻灯片|演示文稿|报告|文档|数据|\b(?:Excel|Word|PowerPoint|PPTX?|XLSX|DOCX|CSV)\b)|^(?:please\s+)?(?:create|generate|edit|prepare|analy[sz]e|summari[sz]e)\s+[^\n.!?]{0,40}\b(?:spreadsheet|workbook|Excel|PowerPoint|PPTX?|Word document|slides|CSV|dataset)\b/iu;
const codeDeliverable = /^(?:(?:请|麻烦|帮我)\s*)*(?:编写|生成|创建|修改|修复|实现|运行|执行|重构|提交|交付)\s*[^\n。.!！?？]{0,24}(?:代码|脚本|程序|函数|命令|接口|补丁)|^(?:please\s+)?(?:write|generate|create|run|fix|edit|implement|refactor|submit|deliver)\s+[^\n.!?]{0,32}\b(?:code|script|program|function|command|api|patch)\b/iu;
const commandRequest = /^(?:(?:请|麻烦|帮我)\s*)*(?:运行|执行|调用|检查|测试)\s*[^\n。.!！?？]{0,30}(?:命令|脚本|程序|终端|日志)|^(?:please\s+)?(?:run|execute|invoke|check|test)\s+[^\n.!?]{0,36}\b(?:command|script|program|shell|terminal|logs?)\b/iu;
const textWriteRequest = /(?:翻译|译文|译稿|概括|摘要|要点|总结|translate|summari[sz]e)[\s\S]{0,80}(?:保存|写入|导出|落盘|另存|创建|更新|覆盖|save|write|export|persist|overwrite)[\s\S]{0,24}(?:文件|文档|路径|file|document|path)(?![A-Za-z])/iu;
const operationalSuffix = /(?:^|\r?\n)\s*(?:(?:并|然后|再|同时)\s*)?(?:请\s*)?(?:保存|写入|导出|落盘|另存|创建|修改|更新|覆盖|删除|运行|执行|调用|打开|save|write|export|persist|overwrite|delete|run|execute|invoke|open)\b[\s\S]{0,40}(?:文件|文档|路径|命令|脚本|file|document|path|command|script)\b/iu;

const normalizedTextInstruction = value => String(value || '').trim().replace(/[。.!！?？]+$/u, '');
const parsedSourceTextCommand = /^(?:(?:请|麻烦|帮我|只|仅) *)*(?:翻译|概括|摘要|总结)(?:已解析(?:的)?|附件中|文件中|文档中|(?:文件|附件|文档)中)/u;
const isTextInstruction = value => {
  const text = normalizedTextInstruction(value);
  return zhTextCommand.test(text) || parsedSourceTextCommand.test(text) || enTextCommand.test(text)
    || /^(?:(?:请|麻烦|帮我|只|仅)\s*)*(?:翻译|概括|摘要|总结)\b/u.test(text)
    || /^(?:(?:please)\s+)?(?:translate|summari[sz]e)\b/iu.test(text);
};

function isInlineTextRequest(prompt) {
  const parts = inlineParts(String(prompt || '').trim());
  if (!parts || !isTextInstruction(parts[1])) return false;
  const source = parts[2];
  if (operationalSuffix.test(source)) return false;
  // A standalone instruction following a fenced source is not source text.
  return !/^```[^\r\n]*\r?\n[\s\S]*?\r?\n```[^\S\r\n]*\r?\n\s*\S/u.test(source);
}

// Keep the text route limited to requests whose entire source is already supplied.
function isResolvedAttachmentTextRequest(prompt, { attachments = [], fileContext = '', fileContextMeta, images, droppedFolders, skillId } = {}) {
  if (images?.length || droppedFolders?.length || skillId || (!attachments.length && !fileContext)
    || attachments.some(item => !hasQualifiedAttachmentText([item]))
    || (fileContext && !hasQualifiedFileContextText(fileContext, fileContextMeta))) return false;
  const text = normalizedTextInstruction(prompt);
  return zhTextCommand.test(text) || enTextCommand.test(text)
    || /^(?:(?:请|麻烦|帮我)\s*)*(?:只|仅)(?:根据|使用)(?:已附加的|已解析的)?(?:附件|文件|文档)(?:的)?正文[，,\s]*(?:翻译|总结|概括|提取要点)(?:为简体中文|为中文|为英文|为摘要)?$/u.test(text)
    || /^(?:(?:请|麻烦|帮我)\s*)*(?:只读)?核对(?:已附加的|已解析的)?(?:附件|Markdown|文件|文档)(?:的)?正文[，,\s]*(?:并)?(?:返回|报告|告诉我)(?:其中的)?校验(?:字符|码|文字)$/u.test(text);
}

function onlineArchitectureTask({ prompt, mode, technical, attached, pinned, inlineText, sourceResolved } = {}) {
  if (mode === 'plan') return 'general';
  const value = String(prompt || '').trim();
  const instruction = inlineParts(value)?.[1]?.trim() || value;
  if (textWriteRequest.test(value) || codeDeliverable.test(instruction) || commandRequest.test(instruction)) return 'code';
  if (!pinned && officeRequest.test(instruction)) return 'office';
  const inline = inlineText ?? isInlineTextRequest(prompt);
  const qualifiedSource = sourceResolved === true || (!attached && inline);
  if (!pinned && isTextInstruction(instruction) && qualifiedSource) return 'text';
  if (technical || mode === 'code') return 'code';
  return mode === 'office' ? 'office' : 'general';
}

const measured = (entry, task) => task === 'code'
  ? entry?.resume === 'passed' && entry?.code?.total > 0 && entry.code.passed === entry.code.total && entry.tools?.succeeded > 0
  : entry?.[task]?.passed === true;

const ms = value => Number.isFinite(value) && value >= 0 ? value : Infinity;
const toolRate = entry => entry?.tools?.attempted > 0 ? entry.tools.succeeded / entry.tools.attempted : 0;
function comparisonOrder(a, b, task) {
  const metricA = a.result?.[task], metricB = b.result?.[task];
  return (task === 'code' ? toolRate(b.result) - toolRate(a.result) : 0)
    || Number(Boolean(metricB?.passed)) - Number(Boolean(metricA?.passed))
    || Number(metricB.delivery === 'stream') - Number(metricA.delivery === 'stream')
    || ms(metricA.firstTextMs) - ms(metricB.firstTextMs)
    || ms(metricA.durationMs) - ms(metricB.durationMs);
}

function candidateLevel(type, preferred) {
  if (type === preferred[0]) return 'preferred';
  if (type === 'app-server') return 'fallback';
  return 'default';
}

function routeReason(type, preferred) {
  if (type === preferred[0]) return 'task-preferred';
  if (type === 'app-server') return 'app-server-fallback';
  return 'default-route';
}

function eligibleArchitectureProfiles(config, eligible, requiresTools) {
  const entries = config.architectureBenchmark?.entries || [];
  return architectureProfiles(config).filter(profile => eligible(profile) && (!requiresTools || !entries.some(entry =>
    entry.mode === profile.mode && entry.model === profile.model && entry.tools?.attempted > 0 && entry.tools.succeeded === 0)));
}

function selectArchitectureRoute(config, { task, selectedMode, pinned, resumed, eligible = () => true, requiresTools = false } = {}) {
  if (!config?.architectureRoutingEnabled || pinned || resumed || !Object.hasOwn(taskRoutes, task)) return null;
  const preferred = taskRoutes[task];
  // A sample only informs selection for the kind of work it measured.
  const metric = task;
  const entries = config.architectureBenchmark?.entries || [];
  const profiles = eligibleArchitectureProfiles(config, eligible, requiresTools);
  const ranked = profiles.flatMap(profile => {
    if (!preferred.includes(profile.type)) return [];
    const result = metric && entries.find(entry => entry.mode === profile.mode && entry.model === profile.model && entry.type === profile.type && entry[metric]);
    if (result && !measured(result, metric)) return [];
    return [{ profile, result }];
  });
  // Explicit assignments are per task. A single account/model can serve several purposes.
  for (const type of preferred) {
    const assigned = config.directory?.routes?.[type];
    if (assigned) {
      const profile = profiles.find(item => item.mode === assigned);
      if (profile) return { ...profile, type, task, matched: type === preferred[0], measured: false,
        candidateLevel: candidateLevel(type, preferred), reason: routeReason(type, preferred), comparisonStatus: 'not-applicable' };
    }
    if (ranked.some(item => item.profile.type === type)) break;
  }
  const affinity = ({ profile }) => preferred.indexOf(profile.type);
  const selected = ranked.sort((a, b) => affinity(a) - affinity(b)
    || Number(Boolean(b.result)) - Number(Boolean(a.result))
    || (a.result && b.result ? comparisonOrder(a, b, metric) : 0)
    || Number(b.profile.mode === selectedMode) - Number(a.profile.mode === selectedMode))[0];
  if (!selected) return null;
  const matched = selected.profile.type === preferred[0];
  return { ...selected.profile, task, matched, measured: Boolean(selected.result),
    candidateLevel: candidateLevel(selected.profile.type, preferred), reason: routeReason(selected.profile.type, preferred),
    comparisonStatus: selected.result ? 'measured' : metric ? 'not-measured' : 'not-applicable' };
}

function configuredArchitectureRoute(config, mode, model) {
  const entry = config?.modelArchitectures?.[mode];
  if (!entry) return null;
  const route = normalizeArchitectureSettings({ modelArchitectures: { [mode]: entry } }, config).modelArchitectures[mode];
  return route && (!model || model === route.model) ? route : null;
}

function verifiedImageRoute(config, { task, selectedMode, model, eligible = () => true, requiresTools }) {
  const verified = ({ mode, model }) => config.visionModels?.[mode] === model && Boolean(model);
  const selected = model || config[modeField(selectedMode, 'model')];
  if (verified({ mode: selectedMode, model: selected })) return null;
  const canReadImage = profile => verified(profile) && eligible(profile);
  const preference = selectArchitectureRoute({ ...config, architectureRoutingEnabled: true },
    { task, selectedMode, eligible: canReadImage, requiresTools });
  const candidate = preference || eligibleArchitectureProfiles(config, canReadImage, requiresTools)[0];
  return candidate ? { ...candidate, task, candidateLevel: 'preferred', reason: 'vision-verified',
    comparisonStatus: preference?.comparisonStatus || 'not-applicable' } : null;
}

function resolveTurnRoute(config, input = {}) {
  const { selectedMode, wireMode = selectedMode, model, modelSelection, modelArchitecture, taskInput, local, intentPreview, background,
    hasImages, hasVideo, continuation, attachedTextOnly, inlineText, sourceResolved } = input;
  const options = input.options || {};
  const manual = modelSelection === 'manual';
  const roleMode = Boolean(local || !options.turnRoles && usesRoleDelegation(config));
  const roleLeader = roleMode && (!selectedMode || selectedMode === 'main') && !options.requestKind && !background;
  const existingMode = options.turnRoles || manual ? selectedMode : roleLeader ? 'main' : implementationModeForRequest(config, selectedMode, options);
  const forcedImplementation = Boolean(!options.turnRoles && !manual && !roleLeader && !options.resume && config.implementationMode && existingMode === config.implementationMode
    && (existingMode !== selectedMode || options.confirmedPlan || independentWorkEnabled(config, { ...options, modelMode: selectedMode })));
  const task = local ? architectureTask(taskInput) : attachedTextOnly ? 'text' : onlineArchitectureTask({ ...taskInput, inlineText, sourceResolved });
  const defaultMode = existingMode ?? effectiveModelMode(config, 'main');
  const canSelect = !options.turnRoles && !local && !manual && (modelSelection === 'auto' || config.architectureRoutingEnabled)
    && !intentPreview && !options.requestKind && !options.compactOnly && !background && !forcedImplementation && !continuation;
  const routeOptions = { task, selectedMode, eligible: input.eligible, requiresTools: input.requiresTools };
  const imageRoute = canSelect && hasImages && !hasVideo ? verifiedImageRoute(config, { ...routeOptions,
    selectedMode: defaultMode, model: defaultMode === wireMode ? model : undefined }) : null;
  const automatic = canSelect && !hasImages || Boolean(imageRoute);
  const selectedArchitecture = imageRoute || (automatic ? selectArchitectureRoute({ ...config, architectureRoutingEnabled: true },
    routeOptions) : null);
  const explicitModel = defaultMode === wireMode ? model : undefined;
  const configured = !local && configuredArchitectureRoute(config, defaultMode, explicitModel);
  const manualArchitecture = manual && !forcedImplementation && isArchitectureRoute(modelArchitecture) ? modelArchitecture : '';
  const route = selectedArchitecture || (manualArchitecture && { ...configured, type: manualArchitecture, mode: defaultMode, model: explicitModel, task })
    || (configured && { ...configured, mode: defaultMode, task }) || null;
  const mode = route?.mode ?? defaultMode;
  const requestModel = route?.model ?? (mode === wireMode ? explicitModel : undefined);
  return { task, roleMode, roleLeader, forcedImplementation, selectedArchitecture, automatic, manualArchitecture, configured, route, mode,
    requestModel, model: requestModel ?? config[modeField(mode, 'model')] };
}

function isArchitectureRoute(value) {
  return typeof value === 'string' && Object.hasOwn(ARCHITECTURE_NAMES, value);
}

function routeBinding(connection, { mode, type, task, candidateLevel, reason, comparisonStatus, automatic } = {}) {
  return { mode, type, task, model: connection.model, endpoint: connection.localModel || connection.endpoint,
    apiProtocol: connection.apiProtocol, reasoningEffort: connection.reasoning_effort || '',
    ...(connection.accountBinding && { accountBinding: connection.accountBinding }),
    ...(candidateLevel ? { candidateLevel } : {}), ...(reason ? { reason } : {}),
    ...(comparisonStatus ? { comparisonStatus } : {}), ...(typeof automatic === 'boolean' ? { automatic } : {}) };
}

function sameRoute(binding, connection) {
  const sameModel = binding.model === connection.model && binding.endpoint === (connection.localModel || connection.endpoint);
  const legacyTranslation = binding.apiProtocol === 'local-process' && binding.endpoint === 'opus-mt-en-zh' && connection.apiProtocol === 'chat';
  return sameModel && (!binding.accountBinding || binding.accountBinding === connection.accountBinding)
    && (binding.apiProtocol === connection.apiProtocol || legacyTranslation);
}

module.exports = { ARCHITECTURE_NAMES, ARCHITECTURE_OPTIONS, ROUTE_CANDIDATE_NAMES, ROUTE_REASON_NAMES, COMPARISON_STATUS_NAMES,
  TASK_NAMES, normalizeArchitectureSettings, architectureProfiles, architectureTask, onlineArchitectureTask, isInlineTextRequest, isResolvedAttachmentTextRequest,
  selectArchitectureRoute, configuredArchitectureRoute, resolveTurnRoute, isArchitectureRoute, routeBinding, sameRoute };
