const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribeChatEvents(listener, legacy = false) {
  const outputs = new Map();
  const handler = (_event, event) => {
    if (!legacy) { listener(event); return; }
    const { requestId, runId, sequence, type, item, itemId, ...data } = event;
    const outputKey = id => `${runId}:${id}`;
    let payload;
    // Project the same events, not a second IPC stream. Existing callers of
    // onChatEvent (including the desktop regression harness) keep their API.
    if (type === 'turn/started') return;
    if (type === 'turn/completed') {
      for (const key of outputs.keys()) if (key.startsWith(runId + ':')) outputs.delete(key);
      const { outcome, ...rest } = data;
      payload = { type: outcome, ...rest };
    } else if (type === 'turn/textRevised') payload = { type: 'replace-content', text: event.text };
    else if (type === 'item/agentMessage/delta') payload = { type: 'delta', text: event.delta };
    else if (type === 'item/started' || type === 'item/completed') {
      if (!item.operation) return;
      if (type === 'item/completed') outputs.delete(outputKey(item.id));
      else if (item.type === 'commandExecution' && typeof item.operation.output === 'string') outputs.set(outputKey(item.id), item.operation.output);
      payload = { type: 'operation', operation: item.operation };
    } else if (type === 'item/commandExecution/outputDelta') {
      const key = outputKey(itemId);
      const output = event.replace ? event.delta : (outputs.get(key) || '') + event.delta;
      outputs.set(key, output);
      payload = { type: 'operation', operation: { id: itemId, status: 'running', output,
        ...(event.truncated !== undefined ? { truncated: event.truncated } : {}) } };
    } else if (type.startsWith('item/') && type.endsWith('/progress')) {
      payload = { type: 'operation', operation: { ...event.patch, id: itemId, status: 'running' } };
    } else { const { runId: _runId, sequence: _sequence, ...original } = event; listener(original); return; }
    listener({ requestId, ...payload });
  };
  ipcRenderer.on('chat:event', handler);
  return () => { ipcRenderer.removeListener('chat:event', handler); outputs.clear(); };
}

contextBridge.exposeInMainWorld('scodex', {
  teamRequest: (action, input) => ipcRenderer.invoke('team:request', action, input),
  claimCollaboration: id => ipcRenderer.invoke('collaboration:claim', id),
  getCollaborationSettings: id => ipcRenderer.invoke('collaboration:settings', id),
  completeCollaboration: value => ipcRenderer.invoke('collaboration:complete', value),
  onCollaborationRequest: listener => { const handler = (_event, value) => listener(value); ipcRenderer.on('collaboration:request', handler); return () => ipcRenderer.removeListener('collaboration:request', handler); },
  prepareChatAttachments: (files, existing) => ipcRenderer.invoke('chat:prepare-attachments', files, existing),
  recognizeChatVideoFrames: images => ipcRenderer.invoke('chat:recognize-video-frames', images),
  chooseChatMediaAnalysis: (kind, capture) => ipcRenderer.invoke('chat:choose-media-analysis', kind, capture),
  getPathForFile: file => webUtils.getPathForFile(file),
  captureWorkbench: () => ipcRenderer.invoke('chat:capture-workbench'),
  listSnapshotWindows: () => ipcRenderer.invoke('chat:list-snapshot-windows'),
  captureAppWindow: id => ipcRenderer.invoke('chat:capture-app-window', id),
  getProjectResearch: projectId => ipcRenderer.invoke('research:get', projectId),
  startProjectResearch: (projectId, plan) => ipcRenderer.invoke('research:start', projectId, plan),
  resumeProjectResearch: (projectId, id) => ipcRenderer.invoke('research:resume', projectId, id),
  stopProjectResearch: (projectId, id) => ipcRenderer.invoke('research:stop', projectId, id),
  testExternalBrowser: () => ipcRenderer.invoke('browser:external-test'),
  getAppState: () => ipcRenderer.invoke('app:get-state'),
  reportWorkbenchReady: () => ipcRenderer.invoke('app:workbench-ready'),
  checkWorkbenchUpdate: () => ipcRenderer.invoke('help:check-update'),
  openWorkbenchHelpLink: link => ipcRenderer.invoke('help:open-link', link),
  getPerformanceTrace: () => ipcRenderer.invoke('help:get-trace'),
  startPerformanceTrace: () => ipcRenderer.invoke('help:start-trace'),
  stopPerformanceTrace: () => ipcRenderer.invoke('help:stop-trace'),
  openPerformanceTraces: () => ipcRenderer.invoke('help:open-traces'),
  listLocalFonts: () => ipcRenderer.invoke('settings:local-fonts'),
  previewClaudeImport: () => ipcRenderer.invoke('chat:import-claude-preview'),
  applyClaudeImport: (token, library) => ipcRenderer.invoke('chat:import-claude-apply', token, library),
  syncClaudeImport: (library) => ipcRenderer.invoke('chat:import-claude-sync', library),
  exportConversationBackup: () => ipcRenderer.invoke('chat:backup-export'),
  previewConversationBackup: () => ipcRenderer.invoke('chat:backup-preview'),
  applyConversationBackup: (token, library) => ipcRenderer.invoke('chat:backup-apply', token, library),
  readBackupArchiveChat: id => ipcRenderer.invoke('chat:backup-archive-read', id),
  searchBackupArchives: text => ipcRenderer.invoke('chat:backup-archive-search', text),
  manageBackupArchiveChats: (action, ids, library) => ipcRenderer.invoke('chat:backup-archive-manage', action, ids, library),
  registerVisualization: input => ipcRenderer.invoke('visualization:register', input),
  releaseVisualization: url => ipcRenderer.invoke('visualization:release', url),
  mutateProject: (action, id, value, library) => ipcRenderer.invoke('projects:mutate', action, id, value, library),
  openProjectPath: id => ipcRenderer.invoke('projects:open-path', id),
  exportConversation: input => ipcRenderer.invoke('chat:export', input),
  chooseExportDirectory: () => ipcRenderer.invoke('chat:choose-export-directory'),
  openWorkspaceWindow: (kind, id, variant) => ipcRenderer.invoke('workspace-window:open', kind, id, variant),
  miniShortcut: (value) => ipcRenderer.invoke('app:mini-shortcut', value),
  getWorkspaceWindowSubscriptions: () => ipcRenderer.invoke('workspace-window:subscriptions-get'),
  publishWorkspaceWindows: values => ipcRenderer.invoke('workspace-window:publish', values),
  completeWorkspaceWindowAction: result => ipcRenderer.invoke('workspace-window:action-complete', result),
  onWorkspaceWindowSubscriptions: listener => { const handler = (_event, value) => listener(value); ipcRenderer.on('workspace-window:subscriptions', handler); return () => ipcRenderer.removeListener('workspace-window:subscriptions', handler); },
  onWorkspaceWindowAction: listener => { const handler = (_event, value) => listener(value); ipcRenderer.on('workspace-window:action-request', handler); return () => ipcRenderer.removeListener('workspace-window:action-request', handler); },
  getDesktopState: () => ipcRenderer.invoke('app:desktop-state'),
  hideToTray: () => ipcRenderer.invoke('app:hide-to-tray'),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  closeViaTabShortcut: () => ipcRenderer.invoke('app:close-via-tab-shortcut'),
  runWindowCommand: (command) => ipcRenderer.invoke('app:window-command', command),
  openStartupSettings: () => ipcRenderer.invoke('app:open-startup-settings'),
  getLoginStartupStatus: () => ipcRenderer.invoke('app:login-startup-status'),
  enableLoginStartup: () => ipcRenderer.invoke('app:enable-login-startup'),
  previewMcpImport: file => ipcRenderer.invoke('mcp:import-preview', file),
  commitMcpImport: input => ipcRenderer.invoke('mcp:import-commit', input),
  getLocalCapabilities: () => ipcRenderer.invoke('capabilities:list'),
  getCapabilityContract: () => ipcRenderer.invoke('capabilities:contract'),
  prepareCapabilityRun: input => ipcRenderer.invoke('capabilities:prepare-run', input),
  normalizeCapabilityChange: input => ipcRenderer.invoke('capabilities:normalize-change', input),
  revealCapabilitySource: (id) => ipcRenderer.invoke('capabilities:reveal', id),
  getIntegrationConfig: () => ipcRenderer.invoke('integration:get'),
  saveIntegrationConfig: (update, referenceRoot) => ipcRenderer.invoke('integration:save', update, referenceRoot),
  setCodexPluginEnabled: (id, enabled) => ipcRenderer.invoke('plugins:config-enable', id, enabled),
  onAppCommand: (listener) => {
    const handler = (_event, action) => listener(action);
    ipcRenderer.on('app:command', handler);
    return () => ipcRenderer.removeListener('app:command', handler);
  },
  getPermissionAudit: () => ipcRenderer.invoke('permissions:get-audit'),
  refreshPermissionSecurity: () => ipcRenderer.invoke('permissions:refresh-security'),
  previewOffice: (path) => ipcRenderer.invoke('office:preview', path),
  saveOffice: (path, hash, spec) => ipcRenderer.invoke('office:save', path, hash, spec),
  exportOfficePdf: (path, hash, destination, spec) => ipcRenderer.invoke('office:export-pdf', path, hash, destination, spec),
  getSpreadsheetSummarySource: path => ipcRenderer.invoke('spreadsheet:summary-source', path),
  saveSpreadsheetSummary: input => ipcRenderer.invoke('spreadsheet:summary-save', input),
  getModelUsage: (turnId) => ipcRenderer.invoke('models:usage', turnId),
  getContextTelemetry: input => ipcRenderer.invoke('models:context-telemetry', input),
  estimateDraftContext: input => ipcRenderer.invoke('models:estimate-draft', input),
  getModelConnection: () => ipcRenderer.invoke('models:get'),
  revealModelServiceKey: input => ipcRenderer.invoke('models:reveal-service-key', input),
  copyModelServiceKey: input => ipcRenderer.invoke('models:copy-service-key', input),
  saveModelConnection: (input) => ipcRenderer.invoke('models:save', input),
  saveRoleProfile: (input) => ipcRenderer.invoke('models:save-role-profile', input),
  fetchModels: (input) => ipcRenderer.invoke('models:list', input),
  testModelConnection: input => ipcRenderer.invoke('models:test', input),
  probeModelNetwork: address => ipcRenderer.invoke('models:probe-network', address),
  benchmarkModelChat: input => ipcRenderer.invoke('models:benchmark', input),
  benchmarkModelChannels: input => ipcRenderer.invoke('models:benchmark-channels', input),
  benchmarkModelArchitecture: input => ipcRenderer.invoke('models:benchmark-architecture', input),
  applyModelComparison: id => ipcRenderer.invoke('models:apply-comparison', id),
  previewModelBudget: input => ipcRenderer.invoke('models:budget', input),
  requestEditorSuggestion: input => ipcRenderer.invoke('editor:suggest', input),
  cancelEditorSuggestion: id => ipcRenderer.invoke('editor:cancel-suggestion', id),
  onModelCapabilities: listener => { const handler = (_event, records) => listener(records); ipcRenderer.on('models:capabilities', handler); return () => ipcRenderer.removeListener('models:capabilities', handler); },
  getSupabaseSync: () => ipcRenderer.invoke('supabase-sync:get'),
  copySupabaseSyncPairing: () => ipcRenderer.invoke('supabase-sync:copy-pairing'),
  disconnectSupabaseSync: () => ipcRenderer.invoke('supabase-sync:disconnect'),
  connectSupabaseProject: (tabId) => ipcRenderer.invoke('browser:connect-supabase-project', tabId),
  syncSupabase: (input) => ipcRenderer.invoke('supabase-sync:sync', input),
  getLearningMemory: () => ipcRenderer.invoke('learning-memory:get'),
  addLearningMemory: (input) => ipcRenderer.invoke('learning-memory:add', input),
  editLearningMemory: (input) => ipcRenderer.invoke('learning-memory:edit', input),
  invalidateSkillLesson: id => ipcRenderer.invoke('learning-memory:invalidate-skill', id),
  removeLearningMemory: (id) => ipcRenderer.invoke('learning-memory:remove', id),
  clearLearningMemory: () => ipcRenderer.invoke('learning-memory:clear'),
  configureLearningMemory: (input) => ipcRenderer.invoke('learning-memory:configure', input),
  syncLearningMemory: () => ipcRenderer.invoke('learning-memory:sync'),
  importCloudLearningMemory: () => ipcRenderer.invoke('learning-memory:import-cloud'),
  getLearningSkillGeneration: projectId => ipcRenderer.invoke('learning-skill-generation:get', projectId),
  configureLearningSkillGeneration: input => ipcRenderer.invoke('learning-skill-generation:configure', input),
  previewLearningSkillClear: projectId => ipcRenderer.invoke('learning-skill-generation:preview-clear', projectId),
  clearLearningSkillSources: input => ipcRenderer.invoke('learning-skill-generation:clear', input),
  restoreLearningSkillSources: input => ipcRenderer.invoke('learning-skill-generation:restore', input),
  generateLearningSkill: input => ipcRenderer.invoke('learning-skill-generation:generate', input),
  onLearningSkillGenerationChanged: listener => { const handler = (_event, value) => listener(value); ipcRenderer.on('learning-skill-generation:changed', handler); return () => ipcRenderer.removeListener('learning-skill-generation:changed', handler); },
  onSkillsChanged: listener => { const handler = (_event, value) => listener(value); ipcRenderer.on('skills:changed', handler); return () => ipcRenderer.removeListener('skills:changed', handler); },
  optimizeDraft: input => ipcRenderer.invoke('composer:optimize', input),
  cancelDraftOptimization: id => ipcRenderer.invoke('composer:cancel-optimization', id),

  getLicenses: () => ipcRenderer.invoke('app:licenses'),
  storageUsage: () => ipcRenderer.invoke('storage:usage'),
  revealData: () => ipcRenderer.invoke('storage:reveal'),
  listAgents: () => ipcRenderer.invoke('agents:list'),
  startAgent: (input) => ipcRenderer.invoke('agents:start', input),
  cancelAgent: (id) => ipcRenderer.invoke('agents:cancel', id),
  removeAgents: (ids) => ipcRenderer.invoke('agents:remove', ids),
  previewProject: id => ipcRenderer.invoke('projects:preview', id),
  gitSnapshot: root => ipcRenderer.invoke('git:snapshot', root),
  gitDiff: (root, input) => ipcRenderer.invoke('git:diff', root, input),
  gitMutate: (root, input) => ipcRenderer.invoke('git:mutate', root, input),
  gitRemote: (root, input) => ipcRenderer.invoke('git:remote', root, input),
  githubStatus: () => ipcRenderer.invoke('github:status'),
  githubConnect: token => ipcRenderer.invoke('github:connect', token),
  githubDisconnect: () => ipcRenderer.invoke('github:disconnect'),
  githubList: (root, input) => ipcRenderer.invoke('github:list', root, input),
  githubDetail: (root, input) => ipcRenderer.invoke('github:detail', root, input),
  githubAction: (root, input) => ipcRenderer.invoke('github:action', root, input),
  githubOpen: (root, input) => ipcRenderer.invoke('github:open', root, input),
  openWorktreeProject: id => ipcRenderer.invoke('worktrees:open-project', id),
  listWorktrees: () => ipcRenderer.invoke('worktrees:list'),
  createWorktree: (useCurrent = false) => ipcRenderer.invoke('worktrees:create', useCurrent),
  setWorktreeRetention: (count) => ipcRenderer.invoke('worktrees:retention', count),
  setWorktreeSettings: (update) => ipcRenderer.invoke('worktrees:settings', update),
  chooseWorktreeRoot: () => ipcRenderer.invoke('worktrees:choose-root'),
  removeWorktree: (id) => ipcRenderer.invoke('worktrees:remove', id),
  cleanupWorktrees: (ids) => ipcRenderer.invoke('worktrees:cleanup', ids),
  restoreWorktreeSnapshot: (id) => ipcRenderer.invoke('worktrees:restore', id),
  removeWorktreeSnapshot: (id) => ipcRenderer.invoke('worktrees:remove-snapshot', id),
  revealWorktree: (id) => ipcRenderer.invoke('worktrees:reveal', id),
  getLocalEnvironment: (projectId) => ipcRenderer.invoke('environment:read', projectId),
  saveLocalEnvironment: (projectId, revision, config) => ipcRenderer.invoke('environment:save', projectId, revision, config),
  runEnvironmentAction: (projectId, actionId) => ipcRenderer.invoke('environment:run-action', projectId, actionId),
  listHooks: (workspaceRoot) => ipcRenderer.invoke('hooks:list', workspaceRoot),
  setHookTrust: (workspaceRoot, input) => ipcRenderer.invoke('hooks:set-trust', workspaceRoot, input),
  savePreferences: async (update) => (await ipcRenderer.invoke('app:preferences', update)).preferences,
  savePreferencesWithStatus: (update) => ipcRenderer.invoke('app:preferences', update),
  readReferenceSettings: (root) => ipcRenderer.invoke('settings:read-reference', root),
  choosePersonalRules: () => ipcRenderer.invoke('rules:choose-file'),
  previewEffectiveRules: input => ipcRenderer.invoke('rules:preview', input),
  readAgentsDocument: () => ipcRenderer.invoke('settings:agents-read'),
  saveAgentsDocument: (input) => ipcRenderer.invoke('settings:agents-save', input),
  openDesktopApp: (id, target) => ipcRenderer.invoke('computer:open-app', id, target),
  chooseSkillDirectory: () => ipcRenderer.invoke('skills:choose-directory'),
  chooseFolderAttachment: () => ipcRenderer.invoke('chat:choose-folder-attachment'),
  projectSkillSources: id => ipcRenderer.invoke('skills:project-sources', id),
  updateProjectSkillSources: input => ipcRenderer.invoke('skills:update-project-sources', input),
  openSkillDirectory: () => ipcRenderer.invoke('skills:open-directory'),
  chooseBrowserDownloadDirectory: () => ipcRenderer.invoke('browser:choose-download-directory'),
  configureConversationStorage: (update, library) => ipcRenderer.invoke('chat:configure-storage', update, library),
  saveAgentSettings: (update, scope = 'shared') => ipcRenderer.invoke('app:agent-settings', update, scope),
  setPermissionMode: (mode, projectId) => ipcRenderer.invoke('app:permission-mode', mode, projectId),
  openCodexConfig: (scope = 'shared') => ipcRenderer.invoke('codex:open-config', scope),
  getCodexConfigurationStatus: (scope = 'shared') => ipcRenderer.invoke('codex:configuration-status', scope),
  diagnoseCodex: () => ipcRenderer.invoke('codex:diagnose'),
  openCodexDiagnostic: () => ipcRenderer.invoke('codex:open-diagnostic'),
  updateCodex: () => ipcRenderer.invoke('codex:update'),
  checkRuntimeEnvironment: () => ipcRenderer.invoke('runtime:environment-check'),
  repairRuntimeEnvironment: () => ipcRenderer.invoke('runtime:environment-repair'),
  getWorkspaceTools: () => ipcRenderer.invoke('codex:tools-status'),
  reinstallWorkspaceTools: () => ipcRenderer.invoke('codex:reinstall-tools'),
  onWorkspaceToolsProgress: (listener) => {
    const handler = (_event, value) => listener(value);
    ipcRenderer.on('codex:tools-progress', handler);
    return () => ipcRenderer.removeListener('codex:tools-progress', handler);
  },
  listDevServices: () => ipcRenderer.invoke('dev-services:list'),
  getDevScripts: () => ipcRenderer.invoke('dev-services:scripts'),
  startDevService: (input, workspaceRoot) => ipcRenderer.invoke('dev-services:start', input, workspaceRoot),
  stopDevService: (id) => ipcRenderer.invoke('dev-services:stop', id),
  getDevServiceLogs: (id) => ipcRenderer.invoke('dev-services:logs', id),
  getDevServicePreview: (id) => ipcRenderer.invoke('dev-services:preview', id),
  onDevServiceState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('dev-services:state', handler);
    return () => ipcRenderer.removeListener('dev-services:state', handler);
  },
  getBrowserState: () => ipcRenderer.invoke('browser:get-state'),
  getInteractionState: () => ipcRenderer.invoke('interaction:get-state'),
  desktopHandoff: input => ipcRenderer.invoke('interaction:desktop', input),
  extensionHandoff: input => ipcRenderer.invoke('interaction:extension', input),
  onInteractionState: listener => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('interaction:state', handler);
    return () => ipcRenderer.removeListener('interaction:state', handler);
  },
  getBrowserContacts: () => ipcRenderer.invoke('browser:contacts'),
  readBrowserContact: (id) => ipcRenderer.invoke('browser:contact-read', id),
  saveBrowserContact: (input) => ipcRenderer.invoke('browser:contact-save', input),
  removeBrowserContact: (id) => ipcRenderer.invoke('browser:contact-remove', id),
  getBrowserContactChoices: (tabId, url) => ipcRenderer.invoke('browser:contact-choices', tabId, url),
  fillBrowserContact: (token, id) => ipcRenderer.invoke('browser:contact-fill', token, id),
  getBrowserLogins: () => ipcRenderer.invoke('browser:logins'),
  saveBrowserLogin: (input) => ipcRenderer.invoke('browser:login-save', input),
  removeBrowserLogin: (id) => ipcRenderer.invoke('browser:login-remove', id),
  getBrowserLoginChoices: (tabId, url) => ipcRenderer.invoke('browser:login-choices', tabId, url),
  cancelBrowserLoginChoice: (token) => ipcRenderer.invoke('browser:login-cancel', token),
  fillBrowserLogin: (token, id) => ipcRenderer.invoke('browser:login-fill', token, id),
  getBrowserHistory: () => ipcRenderer.invoke('browser:history'),
  getBrowserDownloads: () => ipcRenderer.invoke('browser:downloads'),
  onBrowserDownloadError: (listener) => {
    const handler = (_event, message) => listener(message);
    ipcRenderer.on('browser:download-error', handler);
    return () => ipcRenderer.removeListener('browser:download-error', handler);
  },
  browserAction: (action) => ipcRenderer.invoke('browser:action', action),
  getBrowserExtensions: () => ipcRenderer.invoke('browser:extensions'),
  addBrowserExtension: () => ipcRenderer.invoke('browser:extension-add'),
  setBrowserExtensionEnabled: (directory, enabled) => ipcRenderer.invoke('browser:extension-enable', directory, enabled),
  removeBrowserExtension: directory => ipcRenderer.invoke('browser:extension-remove', directory),
  layoutBrowser: (bounds) => ipcRenderer.invoke('browser:layout', bounds),
  onBrowserShortcut: (listener) => {
    const handler = (_event, action) => listener(action);
    ipcRenderer.on('browser:shortcut', handler);
    return () => ipcRenderer.removeListener('browser:shortcut', handler);
  },
  onBrowserState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('browser:state', handler);
    return () => ipcRenderer.removeListener('browser:state', handler);
  },
  completeClose: (snapshot) => ipcRenderer.invoke('app:complete-close', snapshot),
  notify: (type) => ipcRenderer.invoke('app:notify', type),
  onPrepareClose: (listener) => {
    const handler = (_event, final) => listener(final === true);
    ipcRenderer.on('app:prepare-close', handler);
    return () => ipcRenderer.removeListener('app:prepare-close', handler);
  },
  revealWorkspace: () => ipcRenderer.invoke('workspace:reveal'),
  openTerminal: () => ipcRenderer.invoke('workspace:terminal'),
  startTerminalSession: (directory, instanceId) => ipcRenderer.invoke('workspace:terminal-session:start', directory, instanceId),
  writeTerminalCommand: (sessionId, command) => ipcRenderer.invoke('workspace:terminal-session:write', sessionId, command),
  closeTerminalSession: (sessionId) => ipcRenderer.invoke('workspace:terminal-session:close', sessionId),
  onTerminalEvent: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('terminal-session:event', handler);
    return () => ipcRenderer.removeListener('terminal-session:event', handler);
  },
  openExternalFile: (filePath) => ipcRenderer.invoke('workspace:open-external', filePath),
  previewSourceReference: (target, workspaceRoot) => ipcRenderer.invoke('message-files:reference', target, workspaceRoot),
  locateMessagePath: (target, reveal = true, workspaceRoot) => ipcRenderer.invoke('message-files:locate', target, reveal, workspaceRoot),
  listProjectSources: projectId => ipcRenderer.invoke('project-sources:list', projectId),
  addProjectSource: input => ipcRenderer.invoke('project-sources:add', input),
  updateProjectSource: input => ipcRenderer.invoke('project-sources:update', input),
  readProjectSource: input => ipcRenderer.invoke('project-sources:read', input),
  listMessageDirectory: (id, directory) => ipcRenderer.invoke('message-files:list', id, directory),
  previewMessageFile: (id, target) => ipcRenderer.invoke('message-files:preview', id, target),
  readTaskResultAttachment: (target, workspaceRoot) => ipcRenderer.invoke('message-files:read-attachment', target, workspaceRoot),
  revealMessageFile: (id, target) => ipcRenderer.invoke('message-files:reveal', id, target),
  openMessageFile: (id, target) => ipcRenderer.invoke('message-files:open', id, target),
  saveTaskResultCopy: (id, target, workspaceRoot) => ipcRenderer.invoke('message-files:save-copy', id, target, workspaceRoot),
  chooseWorkspace: () => ipcRenderer.invoke('workspace:choose'),
  listDirectory: (directory) => ipcRenderer.invoke('workspace:list', directory),
  searchWorkspace: (query) => ipcRenderer.invoke('workspace:search', query),
  chooseFile: (filters) => ipcRenderer.invoke('workspace:choose-file', filters),
  readTextFile: (filePath) => ipcRenderer.invoke('workspace:read-text', filePath),
  readBinaryFile: (filePath) => ipcRenderer.invoke('workspace:read-binary', filePath),
  saveTextFile: (filePath, value, expectedHash) => ipcRenderer.invoke('workspace:save-text', filePath, value, expectedHash),
  saveBinaryFile: (filePath, value, expectedHash) => ipcRenderer.invoke('workspace:save-binary', filePath, value, expectedHash),
  chooseSaveFile: (suggestedName, filters) => ipcRenderer.invoke('workspace:save-dialog', suggestedName, filters),
  createFile: (suggestedName) => ipcRenderer.invoke('workspace:create-file', suggestedName),
  listSkills: () => ipcRenderer.invoke('skills:list'),
  installSkill: () => ipcRenderer.invoke('skills:install'),
  evaluateSkillMatches: input => ipcRenderer.invoke('skills:evaluate-matches', input),
  updateSkill: skillId => ipcRenderer.invoke('skills:update', { skillId }),
  skillVersionHistory: skillId => ipcRenderer.invoke('skills:history', { skillId }),
  previewSkillRollback: (skillId, historyId) => ipcRenderer.invoke('skills:preview-rollback', { skillId, historyId }),
  applySkillVersion: (skillId, token) => ipcRenderer.invoke('skills:apply-version', { skillId, token }),
  uninstallSkill: skillId => ipcRenderer.invoke('skills:uninstall', skillId),
  removeSkill: skillId => ipcRenderer.invoke('skills:remove', skillId),
  listPlugins: () => ipcRenderer.invoke('plugins:list'),
  listPluginCatalog: () => ipcRenderer.invoke('plugins:catalog'),
  addPluginCatalogSource: input => ipcRenderer.invoke('plugins:catalog-add', input),
  removePluginCatalogSource: id => ipcRenderer.invoke('plugins:catalog-remove', id),
  refreshPluginCatalog: id => ipcRenderer.invoke('plugins:catalog-refresh', id),
  getPluginDetail: input => ipcRenderer.invoke('plugins:catalog-detail', input),
  installCatalogPlugin: input => ipcRenderer.invoke('plugins:catalog-install', input),
  setPluginEnabled: input => ipcRenderer.invoke('plugins:managed-enable', input),
  removeManagedPlugin: input => ipcRenderer.invoke('plugins:managed-remove', input),
  cancelPluginCatalogOperation: () => ipcRenderer.invoke('plugins:catalog-cancel'),
  onPluginCatalogProgress: listener => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('plugins:catalog-progress', handler);
    return () => ipcRenderer.removeListener('plugins:catalog-progress', handler);
  },
  listMcpConnections: () => ipcRenderer.invoke('mcp:list'),
  listMcpContext: (input) => ipcRenderer.invoke('mcp:context-list', input),
  readMcpContext: (input) => ipcRenderer.invoke('mcp:context-read', input),
  cancelMcpContext: (requestId) => ipcRenderer.invoke('mcp:context-cancel', requestId),
  clearMcpAppsData: () => ipcRenderer.invoke('mcp:apps-clear-data'),
  saveMcpConnection: (input) => ipcRenderer.invoke('mcp:save', input),
  connectMcp: (id) => ipcRenderer.invoke('mcp:connect', id),
  authorizeMcp: (id) => ipcRenderer.invoke('mcp:authorize', id),
  cancelMcpAuthorization: (id) => ipcRenderer.invoke('mcp:authorize-cancel', id),
  clearMcpAuthorization: (id) => ipcRenderer.invoke('mcp:authorize-clear', id),
  disconnectMcp: (id) => ipcRenderer.invoke('mcp:disconnect', id),
  removeMcpConnection: (id) => ipcRenderer.invoke('mcp:remove', id),
  onMcpState: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('mcp:state', handler);
    return () => ipcRenderer.removeListener('mcp:state', handler);
  },
  openPluginConfig: () => ipcRenderer.invoke('plugins:open-config'),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  getChatScopeSettings: (id) => ipcRenderer.invoke('projects:draft-settings', id),
  chooseProjectFolder: () => ipcRenderer.invoke('projects:choose-folder'),
  addProject: (input) => ipcRenderer.invoke('projects:add', input),
  selectProject: (id) => ipcRenderer.invoke('projects:select', id),
  listScheduledTasks: (options) => ipcRenderer.invoke('scheduled-tasks:list', options),
  setScheduledBackground: (enabled) => ipcRenderer.invoke('scheduled-tasks:background', enabled),
  chooseScheduledTaskAttachments: () => ipcRenderer.invoke('scheduled-tasks:choose-attachments'),
  createScheduledTask: (input) => ipcRenderer.invoke('scheduled-tasks:create', input),
  updateScheduledTask: (id, input) => ipcRenderer.invoke('scheduled-tasks:update', id, input),
  removeScheduledTask: (id) => ipcRenderer.invoke('scheduled-tasks:remove', id),
  enableScheduledTask: (id, enabled) => ipcRenderer.invoke('scheduled-tasks:enable', id, enabled),
  runScheduledTask: (id) => ipcRenderer.invoke('scheduled-tasks:run', id),
  inheritSkillPrivacy: (source, target) => ipcRenderer.invoke('chat:inherit-skill-privacy', source, target),
  assertChatShareable: (...ids) => ipcRenderer.invoke('chat:assert-shareable', ...ids),
  shareableChatIds: ids => ipcRenderer.invoke('chat:shareable-ids', ids),
  saveHistory: (library, teamDraftId) => ipcRenderer.invoke('chat:save-history', library, teamDraftId),
  updateDirtyPaths: (paths) => ipcRenderer.invoke('workspace:dirty-paths', paths),
  approveAgentCommand: (id, allowed) => ipcRenderer.invoke('agent:approve', id, allowed),
  taskChangeDetails: (id, conversationId, options) => ipcRenderer.invoke('task-changes:details', id, conversationId, { summaryOnly: options?.summaryOnly === true, workspaceRoot: options?.workspaceRoot }),
  undoTaskChanges: (id, conversationId) => ipcRenderer.invoke('task-changes:undo', id, conversationId),
  sendMessage: (payload) => ipcRenderer.invoke('chat:send', payload),
  cancelMessage: (requestId) => ipcRenderer.invoke('chat:cancel', requestId),
  answerQuestion: (input) => ipcRenderer.invoke('chat:answer-question', input),
  pauseMessage: (requestId) => ipcRenderer.invoke('chat:pause', requestId),
  resumeMessage: (requestId) => ipcRenderer.invoke('chat:resume', requestId),
  steerMessage: (payload) => ipcRenderer.invoke('chat:steer', payload),
  withdrawSteering: (payload) => ipcRenderer.invoke('chat:withdraw-steering', payload),
  switchExecutor: (payload) => ipcRenderer.invoke('chat:switch-executor', payload),
  openCalculator: () => ipcRenderer.invoke('tools:calculator'),
  onChatEvent: listener => subscribeChatEvents(listener, true),
  onChatItemEvent: listener => subscribeChatEvents(listener),
});
