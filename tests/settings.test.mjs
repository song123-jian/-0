import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { normalizePreferences, assertContextAccess, gitTaskInstruction, validGitBranchPrefix, FONT_FAMILIES } = require('../electron/preferences.cjs');
const { siteRuleFor, browserPermissionAllowed } = require('../electron/panel-browser.cjs');
const { createConversation, normalizeLibrary } = require('../electron/conversations.cjs');
const { readConversationLibrary, writeConversationLibrary, migrateConversationDirectory, cleanupConversationAlternate } = require('../electron/conversation-storage.cjs');
const { archiveInactiveConversations } = require('../electron/conversation-retention.cjs');
const { storageUsage } = require('../electron/storage.cjs');

async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-settings-unit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
function libraryWithDraft(draft = '中文草稿 🚀') {
  return normalizeLibrary({ conversations: [{ ...createConversation('code'), draft }] });
}

test('settings accept supported appearance and behavior values and reject malformed input', () => {
  const defaults = normalizePreferences();
  assert.equal(defaults.defaultFileOpen, 'vscode');
  assert.equal(defaults.browserPanelOpen, false);
  assert.equal(normalizePreferences({ browserPanelOpen: true }).browserPanelOpen, true);
  assert.equal(defaults.fontFamily, 'system');
  assert.equal(defaults.appearancePreset, 'scodex');
  assert.equal(defaults.appearanceVersion, 2);
  assert.equal(defaults.contentFontFamily, 'inherit');
  assert.equal(defaults.fontVariant, 'default');
  assert.equal(defaults.contentFontVariant, 'default');
  assert.equal(defaults.codeFontVariant, 'default');
  assert.equal(defaults.themeMode, 'system');
  assert.equal(defaults.typographyVersion, 2);
  assert.equal(defaults.fontSize, 16);
  assert.equal(defaults.compressHistory, false);
  assert.equal(defaults.autoArchiveDays, 0);
  assert.equal(defaults.skillsEnabled, true);
  assert.equal(defaults.notifyOnPermissions, true);
  assert.equal(defaults.chatInputFontSize, 16);
  assert.equal(defaults.chatOutputFontSize, 16);
  assert.equal(defaults.codeFontSize, null);
  assert.equal(defaults.reduceMotion, 'system');
  assert.equal(defaults.homeSuggestions, false);
  assert.equal(defaults.defaultIndependentChat, false);
  assert.equal(defaults.claudeImportDirectory, null);
  assert.equal(defaults.claudeAutoSync, false);
  const saved = normalizePreferences({ themeMode: 'dark', themeStyle: 'high-contrast', accentColor: '#abcdef',
    typographyVersion: 2, backgroundColor: '#112233', foregroundColor: '#f1f2f3', fontFamily: 'SimSun', fontSize: 20,
    chatInputFontSize: 12, chatOutputFontSize: 18,
    defaultFileOpen: 'git-bash', terminalShell: 'cmd', sendShortcut: 'enter', closeConfirmation: 'always',
    defaultFullView: true, homeSuggestions: true, defaultIndependentChat: true, showEditorStatusBar: false, skillsEnabled: false, notifyOnPermissions: false, reduceMotion: 'on',
    computerAllowedApps: ['word', 'excel', 'other'], computerControlAppIds: ['edge', 'chrome', 'edge', 'other'], shortcuts: { newChat: '' },
    compressHistory: true, autoArchiveDays: 90, extra: 'discard' });
  assert.equal(saved.accentColor, '#ABCDEF');
  assert.equal(saved.foregroundColor, '#F1F2F3');
  assert.equal(saved.fontFamily, 'SimSun');
  assert.equal(saved.chatInputFontSize, 12);
  assert.equal(saved.chatOutputFontSize, 18);
  assert.equal(saved.defaultFileOpen, 'git-bash');
  assert.equal(saved.terminalShell, 'cmd');
  assert.equal(saved.sendShortcut, 'enter');
  assert.equal(saved.defaultFullView, true);
  assert.equal(saved.homeSuggestions, true);
  assert.equal(saved.defaultIndependentChat, true);
  assert.equal(saved.showEditorStatusBar, false);
  assert.equal(saved.reduceMotion, 'on');
  assert.equal(Object.hasOwn(saved, 'computerAllowedApps'), false);
  assert.deepEqual(saved.computerControlAppIds, ['edge', 'chrome']);
  assert.equal(saved.shortcuts.newChat, '');
  assert.equal(saved.extra, undefined);
  const oldDesktopSettings = normalizePreferences({ computerControlEnabled: 'false', computerAllowedApps: ['word'] });
  assert.equal(oldDesktopSettings.computerControlEnabled, false);
  assert.deepEqual(oldDesktopSettings.computerControlAppIds, []);
  assert.equal(normalizePreferences({ claudeImportDirectory: 'relative/path', claudeAutoSync: true }).claudeImportDirectory, null);
  for (const family of FONT_FAMILIES) assert.equal(normalizePreferences({ fontFamily: family }).fontFamily, family);
  const invalid = normalizePreferences({ typographyVersion: 2, themeMode: 'unknown', accentColor: 'red', backgroundColor: '#123',
    foregroundColor: 'url(x)', fontFamily: 'x; color:red', fontSize: 12, chatInputFontSize: 11, chatOutputFontSize: 21, autoArchiveDays: 31,
    defaultFileOpen: 'execute', terminalShell: 'arbitrary.exe', closeConfirmation: 'never', sendShortcut: 'shift' });
  assert.equal(invalid.accentColor, defaults.accentColor);
  assert.equal(invalid.backgroundColor, null);
  assert.equal(invalid.foregroundColor, null);
  assert.equal(invalid.fontFamily, defaults.fontFamily);
  const typography = normalizePreferences({ fontVariant: 'bold', contentFontFamily: 'Calibri', contentFontVariant: 'italic', codeFontVariant: 'bold-italic',
    themePalettes: { light: { contentFontFamily: 'Georgia', codeFontVariant: 'bold' }, dark: { fontVariant: '__proto__', contentFontFamily: 'var(--ink)', codeFontVariant: 700 } } });
  assert.equal(typography.fontVariant, 'bold');
  assert.equal(typography.contentFontFamily, 'Calibri');
  assert.equal(typography.contentFontVariant, 'italic');
  assert.equal(typography.codeFontVariant, 'bold-italic');
  assert.equal(typography.themePalettes.light.contentFontFamily, 'Georgia');
  assert.equal(typography.themePalettes.light.codeFontVariant, 'bold');
  assert.equal(typography.themePalettes.dark.fontVariant, null);
  assert.equal(typography.themePalettes.dark.contentFontFamily, null);
  assert.equal(typography.themePalettes.dark.codeFontVariant, null);
  assert.equal(invalid.fontSize, 16);
  assert.equal(invalid.chatInputFontSize, 16);
  assert.equal(invalid.chatOutputFontSize, 16);
  assert.equal(invalid.autoArchiveDays, 0);
  assert.equal(invalid.terminalShell, 'powershell');
  assert.equal(invalid.closeConfirmation, 'busy');
  assert.equal(normalizePreferences({ closeConfirmation: 'keyboardOnly' }).closeConfirmation, 'keyboardOnly');
  assert.equal(invalid.defaultFileOpen, 'vscode');
  assert.equal(normalizePreferences({ defaultFileOpen: 'system' }).defaultFileOpen, 'default');
  assert.equal(normalizePreferences({ defaultFileOpen: 'builtin' }).defaultFileOpen, 'vscode');
});

test('typography v2 migrates legacy size choices once and retains current user choices and font families', () => {
  const migrated = normalizePreferences({
    fontSize: 20, chatInputFontSize: 12, chatOutputFontSize: 18, codeFontSize: 22,
    fontFamily: 'SimSun', contentFontFamily: 'Georgia', codeFontFamily: 'Consolas', themeMode: 'dark',
  });
  assert.equal(migrated.typographyVersion, 2);
  assert.equal(migrated.fontSize, 16);
  assert.equal(migrated.chatInputFontSize, 16);
  assert.equal(migrated.chatOutputFontSize, 16);
  assert.equal(migrated.codeFontSize, null);
  assert.equal(migrated.fontFamily, 'SimSun');
  assert.equal(migrated.contentFontFamily, 'Georgia');
  assert.equal(migrated.codeFontFamily, 'Consolas');
  assert.equal(migrated.themeMode, 'dark');
  const saved = normalizePreferences({ ...migrated, fontSize: 18, chatInputFontSize: 17, chatOutputFontSize: 19, codeFontSize: 20 });
  assert.equal(saved.fontSize, 18);
  assert.equal(saved.chatInputFontSize, 17);
  assert.equal(saved.chatOutputFontSize, 19);
  assert.equal(saved.codeFontSize, 20);
});

test('appearance v2 migrates the legacy built-in default and preserves custom or third-party palettes', () => {
  const migrated = normalizePreferences({ appearancePreset: 'chatgpt', accentColor: '#176C5B', themeMode: 'dark' });
  assert.equal(migrated.appearanceVersion, 2);
  assert.equal(migrated.appearancePreset, 'scodex');
  assert.equal(migrated.accentColor, '#147A70');
  assert.equal(migrated.themeMode, 'dark');

  const custom = normalizePreferences({ appearancePreset: 'chatgpt', accentColor: '#176C5B',
    appearancePresetColors: { accentColor: '#123456', backgroundColor: null, foregroundColor: null, contrast: null } });
  assert.equal(custom.appearancePreset, 'chatgpt');
  assert.equal(custom.appearancePresetColors.accentColor, '#123456');

  const thirdParty = normalizePreferences({ appearancePreset: 'raycast' });
  assert.equal(thirdParty.appearancePreset, 'raycast');

  const independent = normalizePreferences({ appearancePreset: 'chatgpt', separateThemePalettes: true,
    themePalettes: { light: { appearancePreset: 'chatgpt' }, dark: { appearancePreset: 'raycast' } } });
  assert.equal(independent.appearancePreset, 'chatgpt');
  assert.equal(independent.themePalettes.light.appearancePreset, 'chatgpt');
  assert.equal(independent.themePalettes.dark.appearancePreset, 'raycast');
});

test('disabled SKILL and chat-only permissions reject attachments before execution', () => {
  assert.throws(() => assertContextAccess(normalizePreferences({ skillsEnabled: false }), { skill: 'guide' }), /停用/);
  assert.throws(() => assertContextAccess(normalizePreferences({ contextAccess: 'chat-only' }), { fileContext: 'file' }), /仅对话/);
  assert.doesNotThrow(() => assertContextAccess(normalizePreferences({ skillsEnabled: false }), { prompt: '普通问题' }));
});

test('integration preferences validate Git branches, include Chinese Git guidance, and honor disabled skill IDs', () => {
  const defaults = normalizePreferences();
  assert.equal(defaults.gitBranchPrefix, 'scodex/');
  assert.equal(defaults.gitMergeMethod, 'merge');
  assert.equal(defaults.gitForcePush, false);
  assert.equal(defaults.gitDraftPullRequest, true);
  assert.equal(defaults.gitReviewResultMode, 'inline');
  assert.equal(validGitBranchPrefix('scodex/fix-'), true);
  assert.equal(normalizePreferences({ gitBranchPrefix: 'codex/' }).gitBranchPrefix, 'codex/', 'Preserve an existing user prefix');
  assert.equal(validGitBranchPrefix('bad branch/'), false);
  assert.equal(validGitBranchPrefix('broken..name'), false);
  assert.equal(normalizePreferences({ gitBranchPrefix: 'bad branch/' }).gitBranchPrefix, 'scodex/');
  assert.throws(() => assertContextAccess(normalizePreferences({ disabledSkillIds: ['custom:abc:SKILL.md'] }), {
    skill: 'guide', skillId: 'custom:abc:SKILL.md',
  }), /停用/);
  const instruction = gitTaskInstruction(normalizePreferences({ gitCommitInstructions: '中文提交格式', gitPullRequestInstructions: '中文 PR 清单' }), {
    prompt: '请提交改动并创建 pull request',
  });
  assert.match(instruction, /中文提交格式/);
  assert.match(instruction, /中文 PR 清单/);
  assert.match(instruction, /不会因此执行 Git 命令/);
});

test('code review requests carry the display preference without unrelated generation instructions', () => {
  const prefs = normalizePreferences({ gitReviewResultMode: 'separate', gitCommitInstructions: 'COMMIT_ONLY', gitPullRequestInstructions: 'PR_ONLY' });
  for (const prompt of ['请审查本次改动', '这次代码评审请列出问题', 'Please review the current changes']) {
    const instruction = gitTaskInstruction(prefs, { prompt });
    assert.match(instruction, /单独的审查报告/);
    assert.doesNotMatch(instruction, /COMMIT_ONLY|PR_ONLY/);
  }
  assert.equal(gitTaskInstruction(prefs, { prompt: 'Please review this invoice', messages:[{role:'assistant',content:'I can do a code review'}] }), '');
});

test('browser site rules gate navigation and device permissions per requesting host', () => {
  const preferences = normalizePreferences({ browserSiteRules: [
    { host: 'allowed.example', browse: 'allow', download: 'allow', cdp: 'block', camera: true, microphone: false },
    { host: 'blocked.example', browse: 'block', download: 'block', camera: true, microphone: true },
  ] });
  assert.equal(siteRuleFor(preferences, 'https://allowed.example/page').host, 'allowed.example');
  assert.equal(siteRuleFor(preferences, 'https://sub.allowed.example/page'), null);
  assert.equal(siteRuleFor(preferences, 'https://allowed.example/page').cdp, 'block');
  assert.equal(siteRuleFor(preferences, 'https://blocked.example/page').cdp, 'allow');
  assert.equal(browserPermissionAllowed(preferences, 'camera', { requestingUrl: 'https://allowed.example/' }), true);
  assert.equal(browserPermissionAllowed(preferences, 'microphone', { requestingUrl: 'https://allowed.example/' }), false);
  assert.equal(browserPermissionAllowed(preferences, 'camera', { requestingUrl: 'https://blocked.example/' }), false);
  assert.equal(browserPermissionAllowed(preferences, 'media', { requestingUrl: 'https://allowed.example/', mediaTypes: ['video'] }), true);
  assert.equal(browserPermissionAllowed(preferences, 'media', { requestingUrl: 'https://allowed.example/', mediaTypes: ['video', 'audio'] }), false);
});

test('JSON and gzip conversions preserve Unicode and remove the alternate only after approval', async (t) => {
  const root = await temporary(t);
  const library = libraryWithDraft();
  await writeConversationLibrary(root, library);
  const original = await fs.readFile(path.join(root, 'conversations.json'));
  await writeConversationLibrary(root, library, { compressed: true });
  assert.deepEqual(await fs.readFile(path.join(root, 'conversations.json')), original);
  assert.deepEqual(await readConversationLibrary(root, { compressed: true }), library);
  assert.equal(await cleanupConversationAlternate(root, true), '');
  await assert.rejects(fs.access(path.join(root, 'conversations.json')), { code: 'ENOENT' });
  assert.deepEqual(await readConversationLibrary(root), library, 'Old preference can fall back to gzip');
  await writeConversationLibrary(root, library, { removeAlternate: true });
  await assert.rejects(fs.access(path.join(root, 'conversations.json.gz')), { code: 'ENOENT' });
  assert.deepEqual(await readConversationLibrary(root), library);
});

test('directory migration merges target chats, keeps latest source IDs and preserves source files', async (t) => {
  const root = await temporary(t); const source = path.join(root, 'source'); const target = path.join(root, 'target');
  await fs.mkdir(source); await fs.mkdir(target);
  const library = libraryWithDraft('源草稿');
  const chat = library.conversations[0];
  const targetLibrary = normalizeLibrary({ conversations: [{ ...chat, draft: '目标旧草稿' }, { ...createConversation(), draft: '目标独有' }] });
  await writeConversationLibrary(source, library);
  await writeConversationLibrary(target, targetLibrary);
  const originalSource = await fs.readFile(path.join(source, 'conversations.json'));
  const originalTarget = await fs.readFile(path.join(target, 'conversations.json'));
  const result = await migrateConversationDirectory(target, library, { compressed: true });
  assert.equal(result.library.conversations.length, 2);
  assert.equal(result.library.activeId, library.activeId);
  assert.equal(result.library.conversations.find((item) => item.id === chat.id).draft, '源草稿');
  assert.equal(result.library.conversations.some((item) => item.draft === '目标独有'), true);
  assert.deepEqual(await fs.readFile(path.join(source, 'conversations.json')), originalSource);
  assert.deepEqual(await fs.readFile(path.join(target, 'conversations.json')), originalTarget, 'Do not remove the previous format before settings commit');
  const empty = path.join(root, 'empty'); await fs.mkdir(empty);
  assert.equal((await migrateConversationDirectory(empty, library)).library.conversations.length, 1);
});

test('corrupt target and unreadable compressed records are retained and reject migration', async (t) => {
  const root = await temporary(t);
  const damaged = path.join(root, 'conversations.json');
  await fs.writeFile(damaged, '{broken');
  await assert.rejects(migrateConversationDirectory(root, libraryWithDraft()), /原文件已保留/);
  assert.equal(await fs.readFile(damaged, 'utf8'), '{broken');
  await fs.rm(damaged);
  await fs.writeFile(path.join(root, 'conversations.json.gz'), 'not gzip');
  await assert.rejects(readConversationLibrary(root, { compressed: true }), /压缩文件无法读取/);
  assert.equal(await fs.readFile(path.join(root, 'conversations.json.gz'), 'utf8'), 'not gzip');
  await assert.rejects(migrateConversationDirectory(path.join(root, 'missing'), libraryWithDraft()));
});

test('automatic retention preserves active, pinned, empty and boundary-age chats', () => {
  const now = Date.parse('2026-10-23T12:00:00Z');
  const at = (days) => new Date(now - days * 86400000).toISOString();
  const make = (days, fields = {}) => ({ ...createConversation(), draft: '内容', createdAt: at(days), updatedAt: at(days), ...fields });
  const active = make(100); const pinned = make(100, { pinned: true }); const old = make(31);
  const boundary = make(30); const empty = make(100, { draft: '' }); const recent = make(1);
  const library = normalizeLibrary({ activeId: active.id, conversations: [active, pinned, old, boundary, empty, recent] });
  const retained = archiveInactiveConversations(library, 30, now);
  assert.equal(retained.archivedCount, 1);
  assert.equal(retained.library.conversations.find((chat) => chat.id === old.id).archivedAt, new Date(now).toISOString());
  for (const chat of retained.library.conversations.filter((chat) => chat.id !== old.id)) assert.equal(chat.archivedAt, null);
  assert.equal(archiveInactiveConversations(retained.library, 30, now).archivedCount, 0);
  assert.deepEqual(archiveInactiveConversations(library, 0, now).library, library);
  assert.equal(archiveInactiveConversations(library, 90, now).archivedCount, 0);
});

test('external gzip storage counts known chat files only and categories equal physical bytes', async (t) => {
  const root = await temporary(t); const profile = path.join(root, 'profile'); const external = path.join(root, 'external');
  await fs.mkdir(profile); await fs.mkdir(external);
  const library = libraryWithDraft('活动内容'.repeat(100));
  library.conversations.push({ ...createConversation(), archivedAt: new Date().toISOString(), draft: '归档'.repeat(200) });
  await writeConversationLibrary(external, library, { compressed: true });
  await fs.writeFile(path.join(profile, 'settings.json'), '{}');
  await fs.writeFile(path.join(external, 'unrelated.bin'), Buffer.alloc(10000));
  const result = await storageUsage(profile, { conversationDirectory: external });
  const physical = (await fs.stat(path.join(external, 'conversations.json.gz'))).size;
  assert.equal(result.total, physical + 2);
  assert.equal(result.compressedAllocation, true);
  assert.ok(result.sizes.chats > 0 && result.sizes.archived > 0);
  assert.equal(Object.values(result.sizes).reduce((sum, size) => sum + size, 0), result.total);
  const same = await storageUsage(external, { conversationDirectory: external });
  assert.equal(same.total, physical + 10000, 'Known files visited through the main root are not counted twice');
});

test('local context policy rejects a directory or a Skill ID without an attached body when disallowed', () => {
  const id = 'custom:abc:SKILL.md';
  for (const payload of [{ droppedFolders: [{ path: 'C:/example' }] }, { skillId: id }]) {
    assert.throws(() => assertContextAccess(normalizePreferences({ contextAccess: 'chat-only' }), payload), /仅对话/);
  }
  assert.throws(() => assertContextAccess(normalizePreferences({ disabledSkillIds: [id] }), { skillId: id }), /停用/);
});

test('the explicit offline model setting defaults off and requires a boolean', () => {
  assert.equal(normalizePreferences().preferLocalModel, false);
  assert.equal(normalizePreferences({ preferLocalModel: 'true' }).preferLocalModel, false);
  assert.equal(normalizePreferences({ preferLocalModel: true }).preferLocalModel, true);
});
