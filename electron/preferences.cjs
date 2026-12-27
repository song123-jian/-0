const { validMode } = require('./conversations.cjs');
const path = require('node:path');
const { normalizePersonalRulesFile } = require('./instruction-context.cjs');
const { normalizeFileOpenMode } = require('./file-open.cjs');
const { DEFAULT_SHORTCUTS, normalizeShortcuts } = require('./shortcut-commands.mjs');
const { DEFAULT_MINI_SHORTCUT, normalizeMiniShortcut } = require('./mini-shortcut.mjs');

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const { defaults: APPEARANCE_DEFAULTS, codeSizes, fontVariants, uiFontSizeRange } = require('./appearance-defaults.json');
const codeThemes = require('./code-themes.json');
const { knownPreset, NEUTRAL_ACCENT, windowBackdropChoices } = require('./appearance-theme.mjs');
const { normalizeFontChoice } = require('./font-choice.mjs');
const FONT_FAMILIES = require('./font-families.json').map(([value]) => value);
const TYPOGRAPHY_VERSION = 2;
const APPEARANCE_VERSION = 2;
const LEGACY_DEFAULT_ACCENT = '#176C5B';
const appearancePreset = value => value === 'scodex' || knownPreset(value) ? value : null;
const windowBackdrop = value => windowBackdropChoices.includes(value) ? value : null;
const codeTheme = value => typeof value === 'string' && (value === 'default' || Object.hasOwn(codeThemes, value)) ? value : null;
const fontVariant = value => typeof value === 'string' && Object.hasOwn(fontVariants, value) ? value : null;
const color = value => typeof value === 'string' && HEX_COLOR.test(value) ? value.toUpperCase() : null;
const accent = value => value === NEUTRAL_ACCENT ? value : color(value);
const contrast = value => Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;

function savedAppearancePreset(value) {
  return appearancePreset(value.appearancePreset) ?? (
    color(value.backgroundColor) || color(value.foregroundColor) || accent(value.accentColor)
      || contrast(value.contrast) !== null ? 'scodex' : null
  );
}

function normalizePresetColors(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const colors = {
    accentColor: accent(value.accentColor),
    backgroundColor: color(value.backgroundColor),
    foregroundColor: color(value.foregroundColor),
    contrast: contrast(value.contrast),
  };
  return Object.values(colors).some(item => item !== null) ? colors : null;
}

function normalizePresetFonts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fonts = {
    fontFamily: normalizeFontChoice('fontFamily', value.fontFamily),
    contentFontFamily: normalizeFontChoice('contentFontFamily', value.contentFontFamily),
    codeFontFamily: normalizeFontChoice('codeFontFamily', value.codeFontFamily),
  };
  return Object.values(fonts).some(item => item !== null) ? fonts : null;
}

function mergePresetOverride(current, update, key) {
  if (!Object.hasOwn(update ?? {}, key)) return current?.[key];
  const patch = update[key];
  return patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...current?.[key], ...patch } : null;
}

function normalizeThemePalettes(value) {
  return Object.fromEntries(['light', 'dark'].map(mode => {
    const input = value?.[mode] || {};
    return [mode, {
      appearancePreset: savedAppearancePreset(input),
      appearancePresetColors: normalizePresetColors(input.appearancePresetColors),
      appearancePresetFonts: normalizePresetFonts(input.appearancePresetFonts),
      windowBackdrop: windowBackdrop(input.windowBackdrop),
      accentColor: accent(input.accentColor),
      backgroundColor: color(input.backgroundColor),
      foregroundColor: color(input.foregroundColor),
      contrast: contrast(input.contrast),
      translucentSidebar: typeof input.translucentSidebar === 'boolean' ? input.translucentSidebar : null,
      fontFamily: normalizeFontChoice('fontFamily', input.fontFamily),
      fontVariant: fontVariant(input.fontVariant),
      contentFontFamily: normalizeFontChoice('contentFontFamily', input.contentFontFamily),
      contentFontVariant: fontVariant(input.contentFontVariant),
      codeTheme: codeTheme(input.codeTheme),
      codeFontFamily: normalizeFontChoice('codeFontFamily', input.codeFontFamily),
      codeFontVariant: fontVariant(input.codeFontVariant),
    }];
  }));
}

function shouldMigrateDefaultAppearance(value, selectedPreset) {
  if (selectedPreset !== 'chatgpt') return false;
  if (normalizePresetColors(value.appearancePresetColors)) return false;
  if (color(value.backgroundColor) || color(value.foregroundColor)) return false;
  if (value.accentColor !== undefined && value.accentColor !== null
    && value.accentColor !== LEGACY_DEFAULT_ACCENT) return false;
  return !['light', 'dark'].some(mode => {
    const palette = value.themePalettes?.[mode];
    return palette && (palette.appearancePreset != null
      || normalizePresetColors(palette.appearancePresetColors)
      || ['accentColor', 'backgroundColor', 'foregroundColor', 'contrast'].some(key => palette[key] != null));
  });
}
const DESKTOP_APP_IDS = ['chrome', 'edge', 'excel', 'word'];

function boundedStrings(value, maxItems, maxLength) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item) => typeof item === 'string' && item.trim() && item.length <= maxLength).map((item) => item.trim()))].slice(0, maxItems);
}

function absoluteDirectories(value) {
  return boundedStrings(value, 20, 1024).filter((item) => path.isAbsolute(item));
}

function normalizeSiteRules(value) {
  if (!Array.isArray(value)) return [];
  const rules = [];
  const seen = new Set();
  for (const item of value.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    let url;
    try { url = new URL(/^[a-z][a-z\d+.-]*:/i.test(String(item.host || '')) ? String(item.host) : `https://${String(item.host || '')}`); }
    catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) continue;
    const host = url.hostname.toLowerCase();
    if (seen.has(host)) continue;
    seen.add(host);
    rules.push({ host, browse: item.browse === 'block' ? 'block' : 'allow', download: item.download === 'block' ? 'block' : 'allow',
      cdp: item.cdp === 'block' ? 'block' : 'allow', upload: item.upload === 'block' ? 'block' : 'allow',
      websiteTools: ['allow', 'block'].includes(item.websiteTools) ? item.websiteTools : 'inherit',
      camera: Boolean(item.camera), microphone: Boolean(item.microphone) });
  }
  return rules;
}

function normalizePreferences(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) value = {};
  const typographyVersion = Number.isInteger(value.typographyVersion) && value.typographyVersion > 0 ? value.typographyVersion : 0;
  const migrateTypography = typographyVersion < TYPOGRAPHY_VERSION;
  const appearanceVersion = Number.isInteger(value.appearanceVersion) && value.appearanceVersion > 0 ? value.appearanceVersion : 0;
  const selectedPreset = savedAppearancePreset(value);
  const migrateDefaultAppearance = appearanceVersion < APPEARANCE_VERSION && shouldMigrateDefaultAppearance(value, selectedPreset);
  const notifyOnComplete = value.notifyOnComplete === undefined ? true : Boolean(value.notifyOnComplete);
  const dismissedWorkflowGuides = Array.isArray(value.dismissedWorkflowGuides) ? value.dismissedWorkflowGuides : [];
  return {
    defaultMode: validMode(value.defaultMode),
    railCollapsed: Boolean(value.railCollapsed),
    showNavigationPanel: value.showNavigationPanel !== false,
    chatSummaryPinned: value.chatSummaryPinned === true,
    browserPanelOpen: value.browserPanelOpen === undefined ? false : Boolean(value.browserPanelOpen),
    browserPanelExpanded: Boolean(value.browserPanelExpanded),
    referenceLayoutVersion: 1,
    typographyVersion: Math.max(TYPOGRAPHY_VERSION, typographyVersion),
    appearanceVersion: Math.max(APPEARANCE_VERSION, appearanceVersion),
    fontSize: migrateTypography ? APPEARANCE_DEFAULTS.fontSize : Number.isInteger(value.fontSize) && value.fontSize >= uiFontSizeRange.min && value.fontSize <= uiFontSizeRange.max
      && (value.referenceLayoutVersion === 1 || [18, 20].includes(value.fontSize))
      ? value.fontSize : APPEARANCE_DEFAULTS.fontSize,
    chatInputFontSize: migrateTypography ? APPEARANCE_DEFAULTS.chatInputFontSize : Number.isInteger(value.chatInputFontSize) && value.chatInputFontSize >= 12 && value.chatInputFontSize <= 20 ? value.chatInputFontSize : APPEARANCE_DEFAULTS.chatInputFontSize,
    chatOutputFontSize: migrateTypography ? APPEARANCE_DEFAULTS.chatOutputFontSize : Number.isInteger(value.chatOutputFontSize) && value.chatOutputFontSize >= 12 && value.chatOutputFontSize <= 20 ? value.chatOutputFontSize : APPEARANCE_DEFAULTS.chatOutputFontSize,
    contextAccess: value.contextAccess === 'chat-only' ? 'chat-only' : 'manual',
    themeMode: ['system', 'light', 'dark'].includes(value.themeMode) ? value.themeMode : 'system',
    themeStyle: value.themeStyle === 'high-contrast' ? 'high-contrast' : 'standard',
    appearancePreset: migrateDefaultAppearance ? APPEARANCE_DEFAULTS.appearancePreset : selectedPreset ?? APPEARANCE_DEFAULTS.appearancePreset,
    appearancePresetColors: normalizePresetColors(value.appearancePresetColors),
    appearancePresetFonts: normalizePresetFonts(value.appearancePresetFonts),
    windowBackdrop: windowBackdrop(value.windowBackdrop) ?? APPEARANCE_DEFAULTS.windowBackdrop,
    appearanceAdvancedOpen: value.appearanceAdvancedOpen !== false,
    reduceMotion: value.reduceMotion === 'on' || value.reduceMotion === 'off' ? value.reduceMotion : 'system',
    accentColor: migrateDefaultAppearance || (value.accentColor === LEGACY_DEFAULT_ACCENT && appearanceVersion < APPEARANCE_VERSION)
      ? APPEARANCE_DEFAULTS.accentColor : accent(value.accentColor) || APPEARANCE_DEFAULTS.accentColor,
    backgroundColor: color(value.backgroundColor),
    foregroundColor: color(value.foregroundColor),
    separateThemePalettes: value.separateThemePalettes === true,
    themePalettes: normalizeThemePalettes(value.themePalettes),
    fontFamily: normalizeFontChoice('fontFamily', value.fontFamily) ?? APPEARANCE_DEFAULTS.fontFamily,
    fontVariant: fontVariant(value.fontVariant) ?? APPEARANCE_DEFAULTS.fontVariant,
    contentFontFamily: normalizeFontChoice('contentFontFamily', value.contentFontFamily) ?? APPEARANCE_DEFAULTS.contentFontFamily,
    contentFontVariant: fontVariant(value.contentFontVariant) ?? APPEARANCE_DEFAULTS.contentFontVariant,
    codeTheme: codeTheme(value.codeTheme) ?? APPEARANCE_DEFAULTS.codeTheme,
    codeFontFamily: normalizeFontChoice('codeFontFamily', value.codeFontFamily) ?? APPEARANCE_DEFAULTS.codeFontFamily,
    codeFontVariant: fontVariant(value.codeFontVariant) ?? APPEARANCE_DEFAULTS.codeFontVariant,
    codeFontSize: migrateTypography ? APPEARANCE_DEFAULTS.codeFontSize : codeSizes.includes(value.codeFontSize) ? value.codeFontSize : APPEARANCE_DEFAULTS.codeFontSize,
    translucentSidebar: value.translucentSidebar === true,
    contrast: contrast(value.contrast) ?? APPEARANCE_DEFAULTS.contrast,
    diffIndicators: value.diffIndicators === true,
    chatSpellCheck: value.chatSpellCheck !== false,
    diffColors: value.diffColors !== false,
    diffSigns: value.diffSigns !== false,
    pointerCursor: value.pointerCursor !== false,
    defaultFileOpen: normalizeFileOpenMode(value.defaultFileOpen),
    terminalShell: value.terminalShell === 'cmd' ? 'cmd' : 'powershell',
    terminalPlacement: value.terminalPlacement === 'bottom' ? 'bottom' : 'right',
    showBottomPanelControl: value.showBottomPanelControl !== false,
    closeConfirmation: ['always', 'keyboardOnly'].includes(value.closeConfirmation) ? value.closeConfirmation : 'busy',
    trayEnabled: value.trayEnabled === undefined ? true : Boolean(value.trayEnabled),
    closeToTray: value.closeToTray === undefined ? true : Boolean(value.closeToTray),
    minimizeToTray: Boolean(value.minimizeToTray),
    browserPanelWidth: Number.isFinite(value.browserPanelWidth) ? Math.min(660, Math.max(320, Math.round(value.browserPanelWidth))) : 400,
    plainTextEditor: value.plainTextEditor !== false,
    sendShortcut: value.sendShortcut === 'ctrl-enter' ? 'ctrl-enter' : 'enter',
    followUpMode: value.followUpMode === 'queue' ? 'queue' : 'steer',
    showContextWindowUsage: value.showContextWindowUsage === true,
    shortcuts: normalizeShortcuts(value.shortcuts),
    miniShortcut: normalizeMiniShortcut(value.miniShortcut === undefined ? DEFAULT_MINI_SHORTCUT : value.miniShortcut) ?? '',
    numberShortcutMode: value.numberShortcutMode === 'chats' ? 'chats' : 'tabs',
    showEditorStatusBar: value.showEditorStatusBar === undefined ? true : Boolean(value.showEditorStatusBar),
    editorAutoSuggest: value.editorAutoSuggest === true,
    defaultFullView: Boolean(value.defaultFullView),
    defaultFullViewForNewChatTabs: value.defaultFullViewForNewChatTabs === true,
    homeSuggestions: Boolean(value.homeSuggestions),
    dismissedWorkflowGuides: ['create', 'manage', 'conversation'].filter(section => dismissedWorkflowGuides.includes(section)),
    defaultIndependentChat: Boolean(value.defaultIndependentChat),
    skillsEnabled: value.skillsEnabled === undefined ? true : Boolean(value.skillsEnabled),
    pluginsEnabled: value.pluginsEnabled !== false,
    disabledSkillIds: boundedStrings(value.disabledSkillIds, 1000, 512),
    skillDirectories: absoluteDirectories(value.skillDirectories),
    codexPersonalRulesEnabled: value.codexPersonalRulesEnabled === true && Boolean(normalizePersonalRulesFile(value.codexPersonalRulesFile)),
    codexPersonalRulesFile: normalizePersonalRulesFile(value.codexPersonalRulesFile),
    codexReferenceDirectory: typeof value.codexReferenceDirectory === 'string' && value.codexReferenceDirectory.length <= 1024 && path.isAbsolute(value.codexReferenceDirectory) ? value.codexReferenceDirectory : null,
    computerControlEnabled: value.computerControlEnabled === true,
    computerFollowTheme: value.computerFollowTheme !== false,
    computerAccentColor: HEX_COLOR.test(value.computerAccentColor || '') ? value.computerAccentColor.toUpperCase() : '#339CFF',
    computerLocale: value.computerLocale === 'en-US' ? 'en-US' : 'zh-CN',
    computerControlAppIds: [...new Set(boundedStrings(value.computerControlAppIds, DESKTOP_APP_IDS.length, 20).filter((id) => DESKTOP_APP_IDS.includes(id)))],
    computerControlAllowedExecutables: [...new Map(boundedStrings(value.computerControlAllowedExecutables, 64, 4096)
      .filter(executable => /^[a-z]:[\\/]/i.test(executable) && /\.exe$/i.test(executable) && !/[\x00-\x1f]/.test(executable))
      .map(executable => [path.win32.normalize(executable).toLowerCase(), path.win32.normalize(executable)])).values()].slice(0, 32),
    browserAiEnabled: Boolean(value.browserAiEnabled),
    browserCdpEnabled: Boolean(value.browserCdpEnabled),
    browserPreferWebsiteTools: value.browserPreferWebsiteTools === true,
    browserExternalEndpoint: (() => { try { return require('./external-browser-tools.cjs').normalizeEndpoint(value.browserExternalEndpoint); } catch { return ''; } })(),
    browserApprovalMode: ['never_ask', 'always_ask'].includes(value.browserApprovalMode) ? value.browserApprovalMode : 'inherit',
    browserDownloadApprovalMode: value.browserDownloadApprovalMode === 'never_ask' ? 'never_ask' : 'ask',
    browserShowFullUrl: value.browserShowFullUrl === undefined ? true : Boolean(value.browserShowFullUrl),
    browserLinkOpenTarget: value.browserLinkOpenTarget === 'system' ? 'system' : 'builtin',
    browserLocalUrlTarget: value.browserLocalUrlTarget === 'system' ? 'system' : 'builtin',
    browserAskBeforeDownload: value.browserAskBeforeDownload === undefined ? true : Boolean(value.browserAskBeforeDownload),
    browserHistoryAccess: ['ask', 'allow', 'block'].includes(value.browserHistoryAccess) ? value.browserHistoryAccess : 'ask',
    browserScreenshotAction: value.browserScreenshotAction === 'attach' ? 'attach' : 'annotate',
    browserScreenshotRegion: value.browserScreenshotRegion === 'selection' ? 'selection' : 'full',
    browserScreenshotAccess: ['ask', 'allow', 'block'].includes(value.browserScreenshotAccess) ? value.browserScreenshotAccess : 'ask',
    browserDownloadDirectory: typeof value.browserDownloadDirectory === 'string' && path.isAbsolute(value.browserDownloadDirectory.trim())
      ? value.browserDownloadDirectory.trim().slice(0, 1024) : null,
    browserSiteRules: normalizeSiteRules(value.browserSiteRules),
    gitBranchPrefix: validGitBranchPrefix(value.gitBranchPrefix) ? value.gitBranchPrefix.trim() : 'scodex/',
    gitMergeMethod: value.gitMergeMethod === 'squash' ? 'squash' : 'merge',
    gitForcePush: Boolean(value.gitForcePush),
    gitDraftPullRequest: value.gitDraftPullRequest === undefined ? true : Boolean(value.gitDraftPullRequest),
    gitReviewResultMode: value.gitReviewResultMode === 'separate' ? 'separate' : 'inline',
    gitCommitInstructions: typeof value.gitCommitInstructions === 'string' ? value.gitCommitInstructions.slice(0, 8000) : '',
    gitPullRequestInstructions: typeof value.gitPullRequestInstructions === 'string' ? value.gitPullRequestInstructions.slice(0, 8000) : '',
    notifyOnComplete,
    notifyOnCompleteWhenFocused: notifyOnComplete && value.notifyOnCompleteWhenFocused === true,
    notifyOnIssues: value.notifyOnIssues === undefined ? true : Boolean(value.notifyOnIssues),
    notifyOnQuestions: value.notifyOnQuestions !== false,
    notifyOnPermissions: value.notifyOnPermissions === undefined ? true : Boolean(value.notifyOnPermissions),
    notificationSound: value.notificationSound === 'silent' ? 'silent' : 'default',
    confettiEffects: value.confettiEffects === true,
    useLearningMemory: value.useLearningMemory !== false,
    preferLocalModel: value.preferLocalModel === true,
    learnFromChats: value.learnFromChats === true,
    learnFromToolChats: value.learnFromToolChats === true,
    conversationDirectory: typeof value.conversationDirectory === 'string' && value.conversationDirectory.trim().length <= 1024 ? value.conversationDirectory.trim() || null : null,
    compressHistory: Boolean(value.compressHistory),
    autoArchiveDays: [30, 90].includes(value.autoArchiveDays) ? value.autoArchiveDays : 0,
    claudeImportDirectory: typeof value.claudeImportDirectory === 'string' && value.claudeImportDirectory.length <= 1024 && path.isAbsolute(value.claudeImportDirectory) ? path.normalize(value.claudeImportDirectory) : null,
    claudeAutoSync: Boolean(value.claudeAutoSync),
  };
}

function assertContextAccess(preferences, payload) {
  if (preferences.contextAccess === 'chat-only' && (payload?.fileContext || payload?.skill || payload?.skillId || payload?.images?.length || payload?.attachments?.length || payload?.droppedFolders?.length)) {
    throw new Error('当前为仅对话权限，请先更改权限再附加本机内容或技能。');
  }
  if (!preferences.skillsEnabled && (payload?.skill || payload?.skillId)) throw new Error('本地技能已停用，请先在设置中启用。');
  if (payload?.skillId && (preferences.disabledSkillIds || []).includes(payload.skillId)) throw new Error('所选技能已在插件设置中停用，请刷新技能列表后重试。');
}

function validGitBranchPrefix(value) {
  if (typeof value !== 'string' || value.length > 80) return false;
  const prefix = value.trim();
  return !prefix || (!/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(prefix) && !prefix.includes('..') && !prefix.includes('@{')
    && !prefix.startsWith('/') && !prefix.startsWith('-') && !prefix.includes('//') && !prefix.endsWith('.')
    && !prefix.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock')));
}

function gitTaskInstruction(preferences, payload = {}) {
  const taskText = [payload.prompt, payload.goal, ...(Array.isArray(payload.messages) ? payload.messages.filter((item) => item?.role === 'user').map((item) => item.content) : [])]
    .filter((item) => typeof item === 'string').join('\n').toLowerCase();
  const codeReview = /\b(?:code review|review (?:(?:the|this|current|recent) )*(?:code|diff|changes))\b|代码(?:审查|评审)|(?:审查|评审)(?:一下|本次|当前|这次)?(?:代码|改动|差异|变更)/i.test(taskText);
  if (!codeReview && !/(\bgit\b|\bbranch\b|\bcommit\b|\bpush\b|\bpull request\b|\bmerge request\b|\bpr\b|分支|提交|推送|合并请求)/i.test(taskText)) return '';
  const values = [
    `新分支前缀：${preferences.gitBranchPrefix || '（不指定）'}`,
    `Pull Request 合并方式：${preferences.gitMergeMethod === 'squash' ? '压缩合并' : '合并提交'}`,
    `强制推送：${preferences.gitForcePush ? '允许时优先使用 --force-with-lease，避免无条件覆盖远端提交' : '不要强制推送'}`,
    `草稿 Pull Request：${preferences.gitDraftPullRequest ? '默认创建草稿' : '默认创建正式 PR'}`,
    `审查结果：${preferences.gitReviewResultMode === 'separate' ? '在单独的审查报告中呈现' : '尽量贴近对应代码位置呈现'}`,
  ];
  if (/\bcommit\b|提交/i.test(taskText) && preferences.gitCommitInstructions) values.push(`提交指令：${preferences.gitCommitInstructions}`);
  if (/\b(pull request|merge request|pr)\b|合并请求/i.test(taskText) && preferences.gitPullRequestInstructions) values.push(`Pull Request 指令：${preferences.gitPullRequestInstructions}`);
  return `Git 任务偏好（只作为回答指引；Scodex 不会因此执行 Git 命令或创建远端 Pull Request）：\n${values.join('\n')}`;
}

const preferencePatchKeys = new Set([
  'defaultMode', 'railCollapsed', 'showNavigationPanel', 'chatSummaryPinned', 'browserPanelOpen', 'browserPanelExpanded', 'contextAccess', 'appearanceAdvancedOpen',
  ...Object.keys(APPEARANCE_DEFAULTS),
  'defaultFileOpen', 'terminalShell', 'terminalPlacement', 'showBottomPanelControl', 'closeConfirmation', 'trayEnabled', 'closeToTray', 'minimizeToTray', 'browserPanelWidth', 'plainTextEditor', 'sendShortcut', 'followUpMode', 'showContextWindowUsage', 'shortcuts', 'numberShortcutMode', 'showEditorStatusBar', 'editorAutoSuggest',
  'skillsEnabled', 'pluginsEnabled', 'disabledSkillIds', 'skillDirectories', 'codexReferenceDirectory', 'codexPersonalRulesFile', 'codexPersonalRulesEnabled', 'computerControlEnabled', 'computerFollowTheme', 'computerControlAppIds',
  'browserAiEnabled', 'browserExternalEndpoint', 'browserShowFullUrl', 'browserLinkOpenTarget', 'browserLocalUrlTarget', 'browserDownloadDirectory', 'browserSiteRules', 'browserHistoryAccess', 'browserScreenshotAccess', 'browserScreenshotAction', 'browserScreenshotRegion', 'browserPreferWebsiteTools',
  'gitBranchPrefix', 'gitMergeMethod', 'gitForcePush', 'gitDraftPullRequest', 'gitReviewResultMode', 'gitCommitInstructions', 'gitPullRequestInstructions',
  'notifyOnComplete', 'notifyOnCompleteWhenFocused', 'notifyOnIssues', 'notifyOnQuestions', 'notificationSound', 'confettiEffects', 'useLearningMemory', 'preferLocalModel', 'learnFromChats', 'learnFromToolChats', 'defaultFullView', 'defaultFullViewForNewChatTabs', 'homeSuggestions', 'defaultIndependentChat', 'notifyOnPermissions', 'claudeAutoSync',
]);

function applyPreferencePatch(current, update) {
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const paletteKeys = APPEARANCE_DEFAULTS.themePalettes.light;
  if (!isRecord(update) || Object.keys(update).some(key => !preferencePatchKeys.has(key) && !['dismissWorkflowGuide', 'revokeComputerExecutable'].includes(key))) {
    throw Error('包含无法识别的设置项，未更改设置。请重新打开设置后重试。');
  }
  if (Object.hasOwn(update, 'themePalettes') && (!isRecord(update.themePalettes) || Object.entries(update.themePalettes).some(([mode, patch]) =>
    !['light', 'dark'].includes(mode) || !isRecord(patch) || Object.keys(patch).some(key => !Object.hasOwn(paletteKeys, key))))) {
    throw Error('明暗配色格式无效，未更改设置。');
  }
  const base = normalizePreferences(current);
  const mergeOverrides = (saved, patch) => ({
    appearancePresetColors: mergePresetOverride(saved, patch, 'appearancePresetColors'),
    appearancePresetFonts: mergePresetOverride(saved, patch, 'appearancePresetFonts'),
  });
  return normalizePreferences({
    ...base,
    ...Object.fromEntries(Object.entries(update).filter(([key]) => preferencePatchKeys.has(key))),
    ...mergeOverrides(base, update),
    dismissedWorkflowGuides: [...base.dismissedWorkflowGuides, update.dismissWorkflowGuide],
    computerControlAllowedExecutables: base.computerControlAllowedExecutables.filter(executable => executable !== update.revokeComputerExecutable),
    themePalettes: Object.fromEntries(['light', 'dark'].map(mode => {
      const saved = base.themePalettes[mode];
      const patch = update.themePalettes?.[mode];
      return [mode, { ...saved, ...patch, ...mergeOverrides(saved, patch) }];
    })),
  });
}

module.exports = { normalizePreferences, applyPreferencePatch, mergePresetOverride, assertContextAccess, gitTaskInstruction, validGitBranchPrefix, normalizeSiteRules, normalizeShortcuts, DEFAULT_SHORTCUTS, DESKTOP_APP_IDS, FONT_FAMILIES };
