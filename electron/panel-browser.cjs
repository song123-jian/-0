const { WebContentsView, session: electronSession, safeStorage } = require('electron');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { WORLD_ID, domScript } = require('./browser-dom.cjs');
const { createCdpEventCache, LIMITS: CDP_LIMITS } = require('./browser-cdp-cache.cjs');
const { createCdpScope } = require('./browser-cdp-scope.cjs');
const { createBrowserHandoff } = require('./browser-handoff.cjs');
const { createBrowserActivity } = require('./browser-activity.cjs');
const { createBrowserContacts, autofillOrigin, contactScript } = require('./browser-contacts.cjs');

const { createBrowserLogins, loginScript } = require('./browser-logins.cjs');
const { queryWebsiteTools } = require('./browser-website-tools.cjs');
const { CONFIGURABLE_MENU_SHORTCUTS, shortcutFromEvent, supportsEmbeddedShortcut } = require('./shortcut-commands.mjs');

const MAX_TABS = 10;
const SQL_EDITOR_PATH = /^\/dashboard\/project\/[a-z0-9-]+\/sql\/new\/?$/i;
const SUPABASE_SIGN_IN_PATH = /^\/dashboard\/sign-in(?:-sso)?\/?$/;
const SUPABASE_DASHBOARD = 'https://supabase.com/dashboard';
const SUPABASE_PROJECT_PATH = /^\/dashboard\/project\/([a-z0-9]{20})(?:\/|$)/;
const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]{8,128}$/;

function supabasePage(input) {
  const url = URL.parse(input);
  return url?.origin === 'https://supabase.com' && !url.username && !url.password ? url : null;
}

function supabaseProjectRef(input) {
  const page = supabasePage(input);
  return page ? SUPABASE_PROJECT_PATH.exec(page.pathname)?.[1] || '' : '';
}

// Runs in the isolated world of the Dashboard API Keys page.
function readSupabasePublishableKey(url, keyPattern) {
  return new Promise(resolve => {
    const complete = (key) => {
      clearTimeout(timeout);
      observer.disconnect();
      resolve(key);
    };
    const read = () => {
      if (location.href !== url) { complete(''); return; }
      const candidates = [];
      for (const row of document.querySelectorAll('tr')) {
        const key = [...row.querySelectorAll('td [title^="sb_publishable_"]')]
          .find(node => node.getClientRects().length && new RegExp(keyPattern).test(node.title) && node.textContent.trim() === node.title);
        if (key) candidates.push({ value: key.title, preferred: row.cells[0]?.querySelector('span')?.textContent.trim() === 'default' });
      }
      const preferred = candidates.filter(item => item.preferred);
      if (preferred.length === 1) complete(preferred[0].value);
      else if (candidates.length === 1) complete(candidates[0].value);
    };
    const observer = new MutationObserver(read);
    const timeout = setTimeout(() => complete(''), 6500);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title'] });
    read();
  });
}

function sqlEditorTarget(url) {
  return url && SQL_EDITOR_PATH.test(url.pathname) ? url.origin + url.pathname.replace(/\/$/, '') : '';
}

function trackSqlEditorLogin(tab, target) {
  if (!tab.sqlEditorTarget) return;
  const page = supabasePage(target);
  if (!page) return;
  if (SUPABASE_SIGN_IN_PATH.test(page.pathname)) tab.sqlEditorSignIn = true;
  if (sqlEditorTarget(page) === tab.sqlEditorTarget) tab.sqlEditorSignIn = false;
}

function normalizeAddress(input) {
  const value = String(input || '').trim();
  if (!value || value.length > 4096) throw new Error('请输入有效的网址或搜索内容。');
  let candidate = value;
  if (/^[\w.-]+:\d+(?:[/?#]|$)/i.test(candidate)) candidate = 'https://' + candidate;
  else if (!/^[a-z][a-z\d+.-]*:/i.test(candidate)) {
    candidate = /^(localhost(?::\d+)?|[\w.-]+\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})(?:[:/?#]|$)/i.test(candidate)
      ? 'https://' + candidate
      : 'https://www.bing.com/search?q=' + encodeURIComponent(candidate);
  }
  let url;
  try { url = new URL(candidate); } catch { throw new Error('网址格式不正确，请检查后重试。'); }
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('标签页只支持 HTTP 或 HTTPS 网页。');
  if (url.username || url.password) throw new Error('请使用不含用户名和密码的网址。');
  return url.href;
}

function siteRuleFor(preferences, input) {
  let host;
  try { host = new URL(input).hostname.toLowerCase(); } catch { return null; }
  return (preferences.browserSiteRules || []).find((rule) => rule.host === host) || null;
}

function browserPermissionAllowed(preferences, permission, details, fallbackUrl) {
  const rule = siteRuleFor(preferences, details?.requestingUrl || fallbackUrl);
  if (!rule || rule.browse === 'block') return false;
  if (permission === 'camera') return rule.camera;
  if (permission === 'microphone') return rule.microphone;
  if (permission === 'media') {
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : details?.mediaType ? [details.mediaType] : [];
    return types.length > 0 && types.every((type) => type === 'video' ? rule.camera : type === 'audio' ? rule.microphone : false);
  }
  return false;
}

function installPanelBrowser({ window, ipcMain, getPreferences = () => ({}), shell, app, agentUrlAllowed = () => false, connectSupabaseSync, interactionControl }) {
  const cdpEventCache = createCdpEventCache();
  const tabs = [];
  const activity = createBrowserActivity(app.getPath('userData'));
  const contacts = createBrowserContacts(app.getPath('userData'), safeStorage);
  const logins = createBrowserLogins(app.getPath('userData'), safeStorage);
  const activityError = () => {
    if (!disposed && !window.webContents.isDestroyed()) window.webContents.send('browser:download-error', '浏览器记录未能保存，请检查应用数据目录。');
  };
  const agentSessions = new Map();
  const enforceUploadRules = (details, callback) => {
    const preferences = getPreferences();
    const tab = tabs.find(entry => entry.view?.webContents.id === details.webContentsId);
    const hosts = [details.url, details.initiatorOrigin, details.frame?.url, details.frame?.top?.url, tab?.url];
    const restricted = hosts.some(url => siteRuleFor(preferences, url)?.upload === 'block');
    const contentType = Object.entries(details.requestHeaders || {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1];
    const hasFileBody = details.uploadData?.some(entry => entry.file || entry.blobUUID)
      || /^multipart\/form-data(?:\s*;|\s*$)/i.test(String(contentType || '').trim());
    const cancel = Boolean(restricted && hasFileBody);
    if (cancel && tab) {
      tab.notice = '此网站的文件上传已被浏览器设置禁止。';
      emit();
    }
    callback({ cancel });
  };
  const agentSessionFor = (owner) => {
    if (agentSessions.has(owner)) return agentSessions.get(owner);
    const session = electronSession.fromPartition('scodex-ai-' + crypto.randomUUID());
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    session.on('will-download', (_event, item) => { item.cancel(); const tab = tabs.find((entry) => entry.owner === owner); if (tab) { tab.notice = 'AI 标签页不自动下载文件，请手动处理下载。'; emit(); } });
    session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const match = tabs.find((entry) => entry.view?.webContents.id === details.webContentsId);
      const privateOwner = ['pausing', 'human'].includes(handoff?.current(match)?.phase);
      const blocked = (!privateOwner && !agentUrlAllowed(details.url, owner)) || siteRuleFor(getPreferences(), details.url)?.browse === 'block' ||
        (details.resourceType === 'mainFrame' && handoff?.restrictNavigation(match, details.url));
      if (blocked && details.resourceType === 'mainFrame') { const tab = tabs.find((entry) => entry.view?.webContents.id === details.webContentsId); if (tab) { tab.error = '当前网络或网站规则禁止此页面。'; tab.loading = false; emit(); syncLayout(); } }
      callback({ cancel: blocked });
    });
    session.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, enforceUploadRules);
    agentSessions.set(owner, session); return session;
  };
  let activeId;
  let activeWorkspaceRoot = '';
  let workspaceRevision = 0;
  let contactSelection;
  let loginSelection;
  const selectTab = (id) => {
    if (activeId !== id) loginSelection = null;
    activeId = id;
  };
  let panelBounds = null;
  let attached = null;
  let disposed = false;
  let approvalSuspended = false;
  const downloadSession = electronSession.fromPartition('persist:scodex-tool-browser');
  const pendingDownloads = new Set();
  const confirmDownload = (_event, item) => {
    const preferences = getPreferences();
    const denied = item.getURLChain().some((url) => {
      const rule = siteRuleFor(preferences, url);
      return rule?.download === 'block' || rule?.browse === 'block';
    });
    if (denied) { item.cancel(); return; }
    try {
      const directory = preferences.browserDownloadDirectory || app.getPath('downloads');
      let filename = path.basename(item.getFilename()).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'download';
      if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)) filename = '_' + filename;
      const parsed = path.parse(filename);
      let destination = path.join(directory, filename);
      let index = 1;
      while (fs.existsSync(destination) || pendingDownloads.has(destination.toLowerCase())) {
        destination = path.join(directory, `${parsed.name} (${index++})${parsed.ext}`);
      }
      if (preferences.browserAskBeforeDownload !== false) item.setSaveDialogOptions({ title: '保存网页下载文件', buttonLabel: '保存', defaultPath: destination });
      else {
        if (!fs.statSync(directory).isDirectory()) throw new Error('下载目录不可用');
        pendingDownloads.add(destination.toLowerCase());
        item.once('done', () => pendingDownloads.delete(destination.toLowerCase()));
        item.setSavePath(destination);
      }
      item.once('done', (_doneEvent, state) => {
        if (state !== 'completed') return;
        activity.downloaded({ filename: item.getFilename(), filePath: item.getSavePath(), url: item.getURL(), bytes: item.getReceivedBytes() }).catch(activityError);
      });
    } catch { item.cancel(); window.webContents.send('browser:download-error', '下载目录不可用，请在浏览器设置中重新选择。'); }
  };
  downloadSession.on('will-download', confirmDownload);
  downloadSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(Boolean(contents && browserPermissionAllowed(getPreferences(), permission, details, contents.getURL())));
  });
  downloadSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    Boolean(contents && browserPermissionAllowed(getPreferences(), permission, { ...details, requestingUrl: requestingOrigin }, contents.getURL())));
  downloadSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const tab = tabs.find((entry) => entry.view?.webContents.id === details.webContentsId);
    const shared = handoff?.current(tab);
    const blocked = siteRuleFor(getPreferences(), details.url)?.browse === 'block' ||
      Boolean(shared?.shared && shared.phase === 'ai' && !agentUrlAllowed(details.url, shared.owner)) ||
      Boolean(details.resourceType === 'mainFrame' && handoff?.restrictNavigation(tab, details.url));
    if (blocked && details.resourceType === 'mainFrame') {
      if (tab) { tab.error = '此网站已在浏览器权限中禁止访问。'; tab.loading = false; emit(); syncLayout(); }
    }
    callback({ cancel: blocked });
  });
  downloadSession.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, enforceUploadRules);
  const trusted = (event) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('该页面无法访问本地工作台。');
    }
  };
  const ownerRoot = (owner) => owner ? path.resolve(String(owner).split('\0')[0]).toLowerCase() : '';
  const visible = (tab) => !tab.owner || ownerRoot(tab.owner) === activeWorkspaceRoot;
  const activeTab = () => {
    const current = tabs.find((tab) => tab.id === activeId);
    if (current && visible(current)) return current;
    const next = tabs.find((tab) => !tab.owner) || tabs.find(visible);
    if (next) selectTab(next.id);
    return next;
  };
  const snapshot = () => ({
    activeId: activeTab()?.id,
    maxTabs: MAX_TABS,
    tabs: tabs.filter(visible).map((tab) => { const { view, id, title, url, loading, error, owner, notice, sqlEditorSignIn, supabaseSyncSetup } = tab;
      const status = handoff?.current(tab);
      return ({ id, title, url, loading, error, ai: Boolean(owner), notice: notice || '',
      ...(status && status.phase !== 'closed' && { handoff: { conversationId: status.owner.split('\0').at(-1), phase: status.phase, reason: status.reason, shared: status.shared } }),
      ...(sqlEditorSignIn && { sqlEditorSignIn: true }),
      ...(supabaseSyncSetup && { supabaseSyncSetup: true, supabaseProjectRef: supabaseProjectRef(url) }),
      canGoBack: view ? view.webContents.navigationHistory.canGoBack() : false,
      canGoForward: view ? view.webContents.navigationHistory.canGoForward() : false,
    }); }),
  });
  const emit = () => {
    if (!disposed && !window.webContents.isDestroyed()) window.webContents.send('browser:state', snapshot());
  };
  const handoff = interactionControl && createBrowserHandoff({ control: interactionControl,
    lookup: id => tabs.find(tab => tab.id === id), getActive: activeTab, currentWorkspace: () => activeWorkspaceRoot,
    urlAllowed: (url, owner) => getPreferences().browserAiEnabled && agentUrlAllowed(url, owner) && siteRuleFor(getPreferences(), url)?.browse !== 'block',
    resetTab: tab => { tab.generation++; tab.agentSnapshot = null; tab.websiteCatalog = null; detachCdp(tab); },
    onUpdate: emit,
  });
  const detach = () => {
    if (attached) {
      window.contentView.removeChildView(attached);
      attached = null;
    }
  };
  const syncLayout = () => {
    detach();
    const tab = activeTab();
    if (approvalSuspended || !panelBounds || !tab?.view || tab.error || !tab.url || disposed) return;
    const [width, height] = window.getContentSize();
    const x = Math.max(0, Math.min(width, Math.round(panelBounds.x)));
    const y = Math.max(0, Math.min(height, Math.round(panelBounds.y)));
    const bounds = { x, y, width: Math.max(0, Math.min(width - x, Math.round(panelBounds.width))),
      height: Math.max(0, Math.min(height - y, Math.round(panelBounds.height))) };
    if (bounds.width < 50 || bounds.height < 50) return;
    window.contentView.addChildView(tab.view);
    attached = tab.view;
    tab.view.setBounds(bounds);
  };
  const createTab = (url = '', owner = '', supabaseSyncSetup) => {
    if (tabs.length >= MAX_TABS) throw new Error('最多打开 10 个标签页，请先关闭暂时不用的页面。');
    const tab = { id: crypto.randomUUID(), title: '新标签页', url: '', loading: false, error: '', owner, generation: 0, agentSnapshot: null, view: null, supabaseSyncSetup };
    const previousActiveId = activeId;
    tabs.push(tab);
    if (!owner || visible(tab)) selectTab(tab.id);
    try { if (url) navigate(tab, url, { fromAddress: true }); }
    catch (error) {
      tabs.splice(tabs.indexOf(tab), 1);
      if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.close();
      selectTab(previousActiveId);
      syncLayout(); emit();
      throw error;
    }
    syncLayout();
    emit();
    return tab;
  };
  const navigate = (tab, input, { fromAddress = false } = {}) => {
    const url = normalizeAddress(input);
    const status = handoff?.current(tab);
    if (tab.owner && status?.phase !== 'human' && !agentUrlAllowed(url, tab.owner)) throw new Error('当前网络策略禁止此网址。');
    if (handoff?.restrictNavigation(tab, url)) throw new Error('此标签只授权当前站点。你可以先接管页面。');
    if (siteRuleFor(getPreferences(), url)?.browse === 'block') throw new Error('此网站已在浏览器权限中禁止访问。');
    if (fromAddress && !tab.owner) {
      tab.sqlEditorTarget = sqlEditorTarget(supabasePage(url));
      tab.sqlEditorSignIn = false;
    }
    if (!tab.view) {
      tab.view = new WebContentsView({ webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, ...(tab.owner ? { session: agentSessionFor(tab.owner), disableDialogs: true } : { partition: 'persist:scodex-tool-browser' }),
      } });
      tab.view.setBounds({ x: 0, y: 0, width: 1100, height: 760 });
      const contents = tab.view.webContents;
      contents.on('before-mouse-event', (event) => {
        if (handoff && !tab.syntheticInput && !handoff.movementAllowed(tab)) event.preventDefault();
      });
      contents.on('before-input-event', (event, input) => {
        if (handoff && !tab.syntheticInput && !handoff.movementAllowed(tab)) { event.preventDefault(); return; }
        if (input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing
          || input.modifiers?.includes('altGr')
          || disposed || approvalSuspended || attached !== tab.view || activeTab() !== tab) return;
        const shortcut = shortcutFromEvent({ key: input.key, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, shiftKey: input.shift });
        if (!supportsEmbeddedShortcut(shortcut)) return;
        const bindings = getPreferences().shortcuts || {};
        const command = CONFIGURABLE_MENU_SHORTCUTS.find((item) => item.scope && bindings[item.id] === shortcut);
        if (tab.owner && !['browserAddress', 'browserNewTab', 'browserCloseTab', 'browserReload'].includes(command?.id)) return;
        const number = /^(Ctrl|Alt)\+[1-9]$/.test(shortcut) && !Object.values(bindings).includes(shortcut);
        if (!command && !number) return;
        event.preventDefault();
        if (['browserAddress', 'browserNewTab', 'browserCloseTab', 'focusComposer', 'switchChatTabs'].includes(command?.id)) window.webContents.focus();
        window.webContents.send('browser:shortcut', {
          type: command ? 'configured-command' : 'number-navigation', shortcut, workspaceRoot: activeWorkspaceRoot, tabId: tab.id,
        });
      });
      // Remote pages have no preload bridge or local file access; device access is opt-in per host.
      contents.setWindowOpenHandler(({ url: target }) => {
        if (tab.owner || (handoff && !handoff.movementAllowed(tab))) { tab.notice = '网页请求新窗口，已阻止。请在当前标签导航，或改用已授权的系统浏览器。'; emit(); return { action: 'deny' }; }
        try {
          const url = normalizeAddress(target);
          if (siteRuleFor(getPreferences(), url)?.browse === 'block') throw new Error('此网站已在浏览器权限中禁止访问。');
          const preferences = getPreferences();
          const hostname = new URL(url).hostname;
          const local = hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname);
          const targetSystem = local ? preferences.browserLocalUrlTarget === 'system' : preferences.browserLinkOpenTarget === 'system';
          if (targetSystem && shell) shell.openExternal(url).catch(() => { tab.error = '无法使用系统浏览器打开此链接。'; emit(); });
          else createTab(url);
        } catch (error) { tab.error = error.message; emit(); syncLayout(); }
        return { action: 'deny' };
      });
      const guardNavigation = (event, target) => {
        try {
          const url = normalizeAddress(target);
          if (tab.owner && handoff?.current(tab)?.phase !== 'human' && !agentUrlAllowed(url, tab.owner)) throw new Error('当前网络策略禁止此网址。');
          if (handoff?.restrictNavigation(tab, url)) { event.preventDefault(); tab.notice = '请接管后继续跨站导航。'; emit(); return; }
          if (siteRuleFor(getPreferences(), url)?.browse === 'block') throw new Error('此网站已在浏览器权限中禁止访问。');
        } catch (error) { event.preventDefault(); tab.error = error.message; emit(); syncLayout(); }
      };
      contents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) {
        tab.generation += 1; tab.agentSnapshot = null; tab.websiteCatalog = null;
        if (loginSelection?.tabId === tab.id) loginSelection = null;
        handoff?.invalidate(tab);
      } });
      contents.on('will-navigate', guardNavigation);
      contents.on('will-redirect', guardNavigation);
      contents.on('did-start-loading', () => { tab.loading = true; tab.error = ''; emit(); });
      contents.on('did-stop-loading', () => { tab.loading = false; emit(); });
      contents.on('did-navigate', (_event, target) => {
        tab.url = target; tab.error = '';
        const wasSigningIn = tab.sqlEditorSignIn;
        trackSqlEditorLogin(tab, target);
        if (!tab.owner && !tab.sqlEditorSignIn && !tab.supabaseSyncSetup) {
          activity.visit(wasSigningIn ? tab.sqlEditorTarget : target, tab.title).catch(activityError);
        }
        emit(); syncLayout();
      });
      contents.on('did-navigate-in-page', (_event, target, isMainFrame) => {
        if (isMainFrame) {
          tab.url = target;
          trackSqlEditorLogin(tab, target);
          emit();
        }
      });
      contents.on('page-title-updated', (_event, title) => { tab.title = (title || '网页').slice(0, 160); emit(); });
      contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
        if (code !== -3 && isMainFrame) {
          tab.error = '页面未能加载（' + code + '）：' + description;
          tab.loading = false; emit(); syncLayout();
        }
      });
      contents.on('render-process-gone', () => {
        handoff?.close(tab);
        tab.error = '页面进程已停止，请刷新此标签页。'; tab.loading = false; emit(); syncLayout();
      });
    }
    tab.url = url; tab.error = ''; tab.notice = ''; tab.agentSnapshot = null; tab.title = new URL(url).hostname;
    const loading = tab.view.webContents.loadURL(url).then(() => true).catch((error) => {
      if (disposed || !tabs.includes(tab) || error.code === 'ERR_ABORTED') return false;
      tab.error ||= '无法打开此页面，请检查网址或网络连接。'; tab.loading = false; emit(); syncLayout(); return false;
    });
    syncLayout();
    return loading;
  };
  createTab();
  const currentContactPage = (id, url) => {
    const tab = activeTab();
    const contents = tab?.view?.webContents;
    if (!tab || tab.id !== id || tab.owner || tab.loading || tab.error || !contents || contents.isDestroyed() || contents.getURL() !== url
      || siteRuleFor(getPreferences(), url)?.browse === 'block' || !autofillOrigin(url)) throw new Error('当前网页已变化，或不支持填写联系信息。');
    return tab;
  };
  const recheckContactPage = choice => {
    const tab = currentContactPage(choice.tabId, choice.url);
    if (tab.generation !== choice.generation || workspaceRevision !== choice.workspaceRevision || contactSelection !== choice) {
      throw new Error('项目或网页已变化，请重新选择联系信息。');
    }
    return tab;
  };
  const currentLoginPage = (id, url) => {
    const tab = activeTab();
    const contents = tab?.view?.webContents;
    const origin = autofillOrigin(url);
    if (disposed || approvalSuspended || !origin || !tab || tab.id !== id || tab.owner || tab.loading || tab.error
      || !contents || contents.isDestroyed() || contents.getURL() !== url || siteRuleFor(getPreferences(), url)?.browse === 'block') {
      throw new Error('当前网页已变化，或不支持填写登录信息。');
    }
    return { tab, origin, contents };
  };
  const recheckLoginPage = choice => {
    const current = currentLoginPage(choice.tabId, choice.url);
    if (loginSelection !== choice || Date.now() > choice.expires || choice.workspaceRevision !== workspaceRevision
      || choice.generation !== current.tab.generation) throw new Error('请在当前网页重新选择登录记录。');
    return current;
  };
  const bindSupabaseProject = async (id) => {
    const tab = activeTab();
    const contents = tab?.view?.webContents;
    const setup = tab?.supabaseSyncSetup;
    const ref = supabaseProjectRef(contents?.getURL());
    if (!setup || tab.id !== id || tab.owner || tab.loading || tab.error || !ref || approvalSuspended || disposed) {
      throw new Error('请先在设置打开登录流程，并在 Supabase 中选中项目。');
    }
    if (setup.binding) throw new Error('正在读取 Supabase 项目。');
    const keysUrl = SUPABASE_DASHBOARD + '/project/' + ref + '/settings/api-keys';
    setup.binding = true;
    try {
      if (contents.getURL() !== keysUrl && !await bounded(navigate(tab, keysUrl), contents, undefined, 15000)) {
        throw new Error('项目公钥页面未能加载。');
      }
      const generation = tab.generation;
      const checkPage = () => {
        if (disposed || approvalSuspended || activeTab() !== tab || contents.isDestroyed() || contents.getURL() !== keysUrl
          || tab.generation !== generation || tab.error || siteRuleFor(getPreferences(), keysUrl)?.browse === 'block') {
          throw new Error('请在登录流程中打开所选项目的 API Keys 页面。');
        }
      };
      checkPage();
      const code = '(' + readSupabasePublishableKey.toString() + ')(' + JSON.stringify(keysUrl) + ',' + JSON.stringify(PUBLISHABLE_KEY.source) + ')';
      const key = await bounded(contents.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }]), contents, undefined, 8000);
      checkPage();
      if (typeof key !== 'string' || !PUBLISHABLE_KEY.test(key)) {
        throw new Error('未读到可用的项目公钥。请确认有权查看项目 API Keys，并在页面中确认有一个默认或唯一的 Publishable key。');
      }
      const connected = await connectSupabaseSync({ projectUrl: 'https://' + ref + '.supabase.co', anonKey: key, pairing: setup.pairing });
      tab.supabaseSyncSetup = null;
      emit();
      return connected;
    } finally { setup.binding = false; }
  };
  const handles = {
    'browser:connect-supabase-project': (_event, id) => bindSupabaseProject(id),
    'browser:get-state': () => snapshot(),
    'browser:contacts': () => contacts.list(),
    'browser:contact-read': (_event, id) => contacts.read(id),
    'browser:contact-save': (_event, input) => contacts.save(input),
    'browser:contact-remove': (_event, id) => contacts.remove(id),
    'browser:contact-choices': async (_event, tabId, url) => {
      const tab = currentContactPage(tabId, url);
      const choice = { tabId, url, generation: tab.generation, workspaceRevision, token: crypto.randomUUID() };
      contactSelection = choice;
      const options = await contacts.list();
      recheckContactPage(choice);
      return { ...options, token: choice.token, origin: autofillOrigin(url) };
    },
    'browser:contact-fill': async (_event, token, id) => {
      const choice = contactSelection;
      if (!choice || token !== choice.token) throw new Error('请重新选择联系信息。');
      const { fields } = await contacts.read(id);
      const tab = recheckContactPage(choice);
      contactSelection = null;
      const contents = tab.view.webContents;
      const count = await bounded(contents.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code: contactScript(choice.url, fields) }]), contents, undefined, 10000);
      if (!Number.isSafeInteger(count) || count < 1) throw new Error('未找到可填写的空白联系字段。');
      if (!disposed && tabs.includes(tab) && tab.generation === choice.generation && workspaceRevision === choice.workspaceRevision) {
        tab.notice = '已填写 ' + count + ' 个联系字段。'; emit();
      }
      return count;
    },
    'browser:logins': () => logins.list(),
    'browser:login-save': (_event, input) => logins.save(input),
    'browser:login-remove': (_event, id) => logins.remove(id),
    'browser:login-choices': async (_event, tabId, url) => {
      const { tab, origin } = currentLoginPage(tabId, url);
      const choice = { tabId, url, origin, generation: tab.generation, workspaceRevision, token: crypto.randomUUID(), expires: Date.now() + 120000 };
      loginSelection = choice;
      const options = await logins.list(origin);
      recheckLoginPage(choice);
      return { ...options, token: choice.token, origin };
    },
    'browser:login-cancel': (_event, token) => {
      if (loginSelection?.token === token) loginSelection = null;
    },
    'browser:login-fill': async (_event, token, id) => {
      const choice = loginSelection;
      if (!choice || choice.token !== token) throw new Error('请在当前网页重新选择登录记录。');
      recheckLoginPage(choice);
      const entry = await logins.forPage(id, choice.origin);
      const { tab, contents } = recheckLoginPage(choice);
      loginSelection = null;
      let filled;
      try {
        filled = await bounded(contents.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code: loginScript(choice.url, entry) }]), contents, undefined, 10000);
      } catch { throw new Error('无法在当前网页填写，请重新选择登录记录。'); }
      if (filled !== true) throw new Error('请确认网页有可填写的同站登录表单，且未输入其他账号或密码。');
      if (!disposed && activeTab() === tab && tab.generation === choice.generation && workspaceRevision === choice.workspaceRevision) {
        tab.notice = '已填写登录信息，请核对后自行提交。'; emit();
      }
    },
    'browser:history': () => activity.history(),
    'browser:downloads': () => activity.downloads(),
    'browser:layout': (_event, bounds) => {
      panelBounds = bounds && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(bounds[key])) ? bounds : null;
      syncLayout();
      return true;
    },
    'browser:action': (_event, action) => {
      const tab = tabs.find((item) => item.id === (action?.id || activeId));
      if (typeof action?.type === 'string' && action.type.startsWith('handoff-')) {
        if (!handoff || !getPreferences().browserAiEnabled || !tab || !visible(tab)) throw new Error('请启用 AI 网页操作并选择当前标签。');
        return Promise.resolve(handoff.command(action.type, tab, action.conversationId)).then(() => { emit(); return snapshot(); });
      }
      if (tab && handoff && !handoff.movementAllowed(tab) && ['navigate','back','forward','reload','force-reload','capture'].includes(action?.type))
        throw new Error('请先接管此标签。');
      switch (action?.type) {
        case 'clear-data': {
          detach();
          for (const entry of tabs) { handoff?.close(entry); detachCdp(entry); if (entry.view && !entry.view.webContents.isDestroyed()) entry.view.webContents.close(); }
          tabs.length = 0;
          return resetAgents().then(() => downloadSession.clearStorageData()).then(() => downloadSession.clearCache()).then(() => activity.clear('all')).then(() => {
            createTab();
            syncLayout(); emit();
            return { cleared: true };
          });
        }
        case 'clear-history': return activity.clear('visits').then(() => activity.history());
        case 'clear-download-history': return activity.clear('downloads').then(() => activity.downloads());
        case 'remove-history': return activity.remove('visits', action.id).then(() => activity.history());
        case 'remove-download': return activity.remove('downloads', action.id).then(() => activity.downloads());
        case 'reveal-download': return activity.downloads().then((downloads) => {
          const file = downloads.find((entry) => entry.id === action.id);
          if (!file || !fs.existsSync(file.path)) throw new Error('下载文件已不存在。');
          shell.showItemInFolder(file.path);
          return true;
        });
        case 'capture': {
          if (!tab || tab.owner || !tab.view || !tab.url || tab.loading) throw new Error('请先打开手工网页标签。');
          const capturedUrl = tab.url;
          const capturedGeneration = tab.generation;
          return tab.view.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }).then(image => {
            if (image.isEmpty() || !tabs.includes(tab) || tab.generation !== capturedGeneration || tab.url !== capturedUrl) throw new Error('页面已变化，请重新截图。');
            const dimensions = image.getSize();
            if (dimensions.width > 1600 || dimensions.height > 1200) image = image.resize({ width: Math.max(1, Math.round(dimensions.width * Math.min(1600 / dimensions.width, 1200 / dimensions.height))), quality: 'good' });
            const bytes = image.toPNG();
            if (bytes.length > 8 * 1024 * 1024) throw new Error('网页截图过大，请缩小浏览器面板。');
            return { dataUrl: 'data:image/png;base64,' + bytes.toString('base64'), width: image.getSize().width,
              height: image.getSize().height, title: tab.title, url: capturedUrl };
          });
        }
        case 'new': createTab(action.url ? normalizeAddress(action.url) : ''); break;
        case 'open-supabase-sync': {
          const pairing = action.pairing;
          if (pairing !== undefined && (typeof pairing !== 'string' || pairing.length > 16384)) throw new Error('同步口令格式无效。');
          const url = SUPABASE_DASHBOARD + (action.register === true ? '/sign-up' : '');
          createTab(url, '', { pairing: pairing?.trim() || '', binding: false });
          break;
        }
        case 'select':
          if (!tab) throw new Error('标签页已关闭。');
          selectTab(tab.id); break;
        case 'close':
          if (!tab) break;
          handoff?.close(tab);
          detach();
          const index = tabs.indexOf(tab);
          tabs.splice(index, 1);
          if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.close();
          if (activeId === tab.id) selectTab(tabs[Math.min(index, tabs.length - 1)]?.id);
          if (!tabs.length) createTab();
          break;
        case 'navigate':
          if (!tab) throw new Error('标签页已关闭。');
          navigate(tab, action.url, { fromAddress: true }); break;
        case 'return-supabase-sql':
        case 'dismiss-supabase-sql':
          if (!tab || activeTab() !== tab || tab.owner || !tab.sqlEditorSignIn || approvalSuspended) {
            throw new Error('请在原登录标签页继续操作。');
          }
          if (action.type === 'return-supabase-sql') {
            if (tab.loading) throw new Error('请等当前页面加载完毕后再返回 SQL Editor。');
            navigate(tab, tab.sqlEditorTarget);
          } else {
            tab.sqlEditorTarget = '';
            tab.sqlEditorSignIn = false;
          }
          break;
        case 'back':
          if (tab?.view?.webContents.navigationHistory.canGoBack()) tab.view.webContents.navigationHistory.goBack();
          break;
        case 'forward':
          if (tab?.view?.webContents.navigationHistory.canGoForward()) tab.view.webContents.navigationHistory.goForward();
          break;
        case 'reload':
          if (tab?.url) navigate(tab, tab.url);
          break;
        case 'force-reload':
          if (!tab?.view || !tab.url || tab.owner || tab.loading) break;
          if (siteRuleFor(getPreferences(), tab.url)?.browse === 'block') throw new Error('此网站已在浏览器权限中禁止访问。');
          if (tab.view.webContents.getURL() === tab.url) tab.view.webContents.reloadIgnoringCache();
          break;
        default: throw new Error('未知的标签页操作。');
      }
      syncLayout(); emit();
      return snapshot();
    },
  };
  for (const [channel, handler] of Object.entries(handles)) {
    ipcMain.handle(channel, (event, ...args) => { trusted(event); return handler(event, ...args); });
  }
  window.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) { loginSelection = null; panelBounds = null; detach(); }
  });
  window.on('resize', syncLayout);
  window.on('closed', () => {
    disposed = true;
    resetAgents().catch(() => {});
    downloadSession?.removeListener('will-download', confirmDownload);
    for (const channel of Object.keys(handles)) ipcMain.removeHandler(channel);
      for (const tab of tabs) { handoff?.close(tab); detachCdp(tab); if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.close(); }
  });
  const agentPage = (owner, id) => {
    const tab = tabs.find((item) => item.id === id && (item.owner === owner || handoff?.ownedBy(item, owner)));
    if (!tab?.view || tab.view.webContents.isDestroyed()) throw new Error('AI 标签页已关闭，或不属于当前对话。');
    return tab;
  };
  const pageStamp = (tab) => ({ id: tab.id, generation: tab.generation, url: tab.view.webContents.getURL() });
  const verifyStamp = (owner, stamp) => {
    const tab = agentPage(owner, stamp.id);
    if (tab.generation !== stamp.generation || tab.view.webContents.getURL() !== stamp.url || tab.loading) throw new Error('审批期间页面已变化，请重新读取后再操作。');
    if (!agentUrlAllowed(stamp.url, owner) || siteRuleFor(getPreferences(), stamp.url)?.browse === 'block') throw new Error('当前网络或网站规则禁止此页面。');
    return tab;
  };
  const detachCdp = (tab) => {
    const state = tab?.cdpState;
    const contents = tab?.view?.webContents;
    if (!state) return;
    try {
      if (contents && !contents.isDestroyed()) {
        const debuggerApi = contents.debugger;
        if (state.listener) debuggerApi.removeListener('message', state.listener);
        if (state.attachedByApp && debuggerApi.isAttached()) debuggerApi.detach();
      }
    } catch {}
    cdpEventCache.release(state);
    tab.cdpState = null;
  };
  const cdpStateFor = (tab) => {
    const contents = tab.view.webContents;
    const debuggerApi = contents.debugger;
    let state = tab.cdpState;
    if (!debuggerApi.isAttached()) {
      debuggerApi.attach('1.3');
      if (state?.listener) debuggerApi.removeListener('message', state.listener);
      const previous = state;
      cdpEventCache.release(previous);
      state = cdpEventCache.createState({ nextEventId: previous?.nextEventId || 0, droppedBefore: previous?.droppedBefore || 0, attachedByApp: true });
      tab.cdpState = state;
    }
    if (!state) {
      state = cdpEventCache.createState();
      tab.cdpState = state;
    }
    if (!state.listener) {
      state.scope = createCdpScope({ isActive: () => tab.cdpState === state && !contents.isDestroyed() && Boolean(getPreferences().browserAiEnabled && getPreferences().browserCdpEnabled)
        && siteRuleFor(getPreferences(), contents.getURL())?.cdp !== 'block' });
      state.listener = (_event, method, params, sessionId) => {
        if (state.scope.observe(method, params, sessionId)) cdpEventCache.append(state, method, params, sessionId);
      };
      debuggerApi.on('message', state.listener);
    }
    return { debuggerApi, state };
  };
  const verifyCdpStamp = (owner, stamp) => {
    const tab = agentPage(owner, stamp.id);
    const url = tab.view.webContents.getURL();
    if (tab.generation !== stamp.generation || url !== stamp.url) throw new Error('审批期间页面已变化，请重新读取后再操作。');
    if (!agentUrlAllowed(url, owner) || siteRuleFor(getPreferences(), url)?.browse === 'block') throw new Error('当前网络或网站规则禁止此页面。');
    if (siteRuleFor(getPreferences(), url)?.cdp === 'block') throw new Error('此网站已禁止完整 CDP 访问。');
    return tab;
  };
  const bounded = (promise, contents, signal, milliseconds = 25000) => new Promise((resolve, reject) => {
    const abort = () => { try { if (!contents.isDestroyed()) contents.stop(); } catch {} finish(new Error(signal?.aborted ? '任务已停止。' : '网页操作超时，请检查当前页面。')); };
    const timer = setTimeout(abort, milliseconds);
    const finish = (error, value) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(value); };
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then((value) => finish(null, value), (error) => finish(error));
    if (signal?.aborted) abort();
  });
  const dom = async (tab, operation, args, signal) => {
    signal?.throwIfAborted();
    const shared = Boolean(handoff?.current(tab)?.shared);
    const pending = tab.view.webContents.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code: domScript(operation, { ...args, privateGuard: shared }) }]);
    // In a tracked view, don't announce human control while a dispatched action is still in Chromium.
    const result = await (handoff?.current(tab) ? pending : bounded(pending, tab.view.webContents, signal, 10000));
    signal?.throwIfAborted();
    if (shared && result?.restricted === true) throw Object.assign(new Error('网页需要你接手处理敏感输入。'), { code: 'INTERACTION_PRIVATE_PAGE' });
    if (typeof result?.__scodexBrowserError === 'string') throw new Error(result.__scodexBrowserError);
    return result;
  };
  const closeTab = (tab, { deferHandoff = false } = {}) => {
    detach(); detachCdp(tab); const index = tabs.indexOf(tab); if (index < 0) return;
    if (!deferHandoff) handoff?.close(tab);
    tabs.splice(index, 1);
    if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    if (activeId === tab.id) selectTab(tabs[Math.min(index, tabs.length - 1)]?.id);
    if (!tabs.length) createTab();
    syncLayout(); emit();
  };
  const verifyWebsitePage = (owner, stamp) => {
    const preferences = getPreferences();
    if (ownerRoot(owner) !== activeWorkspaceRoot || !preferences.browserAiEnabled) throw new Error('项目已切换或 AI 浏览器已关闭。');
    const tab = verifyStamp(owner, stamp);
    if (!agentUrlAllowed(stamp.url, owner)) throw new Error('当前项目网络规则禁止此页面。');
    const rule = siteRuleFor(preferences, stamp.url)?.websiteTools;
    if (rule === 'block' || (rule !== 'allow' && !preferences.browserPreferWebsiteTools)) throw new Error('此网站未获网站工具权限。');
    return tab;
  };
  const runWebsiteTools = async (owner, stamp, signal, call) => {
    const assertCurrent = () => verifyWebsitePage(owner, stamp);
    const tab = assertCurrent();
    tab.unrestrictedAutomation = true;
    if (tab.websiteToolsBusy) throw new Error('当前标签正在读取或执行网站工具。');
    tab.websiteToolsBusy = true;
    try {
      const { debuggerApi: transport } = cdpStateFor(tab);
      return await queryWebsiteTools({ transport, assertCurrent, signal, call, closeOnInterrupt: () => { if (tabs.includes(tab)) closeTab(tab); } });
    } finally { tab.websiteToolsBusy = false; }
  };
  const resetAgents = async () => {
    for (const tab of [...tabs]) if (tab.owner) closeTab(tab);
    const sessions = [...agentSessions.values()]; agentSessions.clear();
    await Promise.allSettled(sessions.map((session) => session.clearStorageData().then(() => session.clearCache())));
  };
  const resetAgentsForWorkspace = async (root) => {
    const target = path.resolve(root).toLowerCase();
    for (const tab of tabs) if (ownerRoot(handoff?.current(tab)?.owner) === target) handoff?.close(tab);
    for (const tab of [...tabs]) if (tab.owner && ownerRoot(tab.owner) === target) closeTab(tab);
    const sessions = [...agentSessions.entries()].filter(([owner]) => ownerRoot(owner) === target);
    for (const [owner] of sessions) agentSessions.delete(owner);
    await Promise.allSettled(sessions.map(([, session]) => session.clearStorageData().then(() => session.clearCache())));
  };
  return {
    resetAgents,
    resetAgentsForWorkspace,
    handoffAdapter: (task, selected) => handoff?.adapter(task, selected),
    claimHandoff: (id, task) => handoff?.claim(id, task),
    notifyHandoff: emit,
    setWorkspaceRoot(root) {
      const next = path.resolve(root).toLowerCase();
      if (activeWorkspaceRoot !== next) { workspaceRevision++; contactSelection = null; loginSelection = null; }
      activeWorkspaceRoot = next;
      if (!activeTab()) createTab();
      syncLayout(); emit();
    },
    suspendApproval(value) { approvalSuspended = Boolean(value); if (approvalSuspended) loginSelection = null; syncLayout(); },
    list: (owner) => snapshot().tabs.filter((item) => tabs.some(tab => tab.id === item.id && (tab.owner === owner || handoff?.ownedBy(tab, owner)))),
    history: () => activity.history(),
    describe(owner, id) { const tab = agentPage(owner, id); return { stamp: pageStamp(tab), tab: snapshot().tabs.find((item) => item.id === id) }; },
    verify: verifyStamp,
    async open(owner, url, id, signal) {
      if (!agentUrlAllowed(url, owner)) throw new Error('当前网络策略禁止此网址。');
      const tab = id ? agentPage(owner, id) : createTab('', owner);
      if (visible(tab)) selectTab(tab.id);
      const loaded = await bounded(navigate(tab, url), tab.view.webContents, signal);
      if (!loaded || tab.error) throw new Error(tab.error || '网页加载被中断。');
      if (tab.loading) {
        let stopped; const idle = new Promise((resolve) => { stopped = resolve; tab.view.webContents.once('did-stop-loading', stopped); });
        try { await bounded(idle, tab.view.webContents, signal, 10000); } finally { if (!tab.view.webContents.isDestroyed()) tab.view.webContents.removeListener('did-stop-loading', stopped); }
      }
      verifyStamp(owner, pageStamp(tab)); emit(); syncLayout();
      return this.describe(owner, tab.id).tab;
    },
    async snapshot(owner, stamp, signal) {
      const tab = verifyStamp(owner, stamp); const snapshotId = crypto.randomUUID();
      const result = await dom(tab, 'snapshot', { snapshotId }, signal); verifyStamp(owner, stamp);
      tab.agentSnapshot = { id: snapshotId, generation: tab.generation, url: stamp.url };
      return { tab_id: tab.id, ...result };
    },
    async inspect(owner, stamp, snapshotId, ref, signal) {
      const tab = verifyStamp(owner, stamp);
      if (tab.agentSnapshot?.id !== snapshotId || tab.agentSnapshot.generation !== tab.generation || tab.agentSnapshot.url !== stamp.url) throw new Error('元素快照已失效，请重新读取网页。');
      return dom(tab, 'inspect', { snapshotId, ref }, signal);
    },
    async act(owner, stamp, operation, args, signal) {
      const tab = verifyStamp(owner, stamp);
      if (['click', 'fill', 'focus'].includes(operation) && tab.agentSnapshot?.id !== args.snapshotId) throw new Error('元素快照已失效，请重新读取网页。');
      const result = await dom(tab, operation, args, signal); tab.agentSnapshot = null;
      if (operation === 'focus') {
        if (signal?.aborted) throw new Error('任务已停止。');
        verifyStamp(owner, stamp);
        const contents = tab.view.webContents;
        contents.focus();
        tab.syntheticInput = true;
        try {
          contents.sendInputEvent({ type: 'keyDown', keyCode: args.key });
          contents.sendInputEvent({ type: 'keyUp', keyCode: args.key });
        } finally { tab.syntheticInput = false; }
      }
      return { ...result, tab: this.describe(owner, tab.id).tab, needs_snapshot: true };
    },
    async capture(owner, stamp, signal) {
      const tab = verifyStamp(owner, stamp); const contents = tab.view.webContents;
      signal?.throwIfAborted();
      const pending = contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      let image = await (handoff?.current(tab) ? pending : bounded(pending, contents, signal, 10000));
      signal?.throwIfAborted();
      verifyStamp(owner, stamp);
      if (image.isEmpty()) throw new Error('页面尚未产生可用截图，请打开标签页后重试。');
      const original = image.getSize();
      if (original.width > 1280 || original.height > 900) image = image.resize({ width: Math.max(1, Math.round(original.width * Math.min(1280 / original.width, 900 / original.height))), quality: 'good' });
      let bytes = image.toJPEG(80);
      if (bytes.length > 1800000) { image = image.resize({ width: Math.min(900, image.getSize().width), quality: 'good' }); bytes = image.toJPEG(60); }
      if (bytes.length > 1800000) throw new Error('截图过大，请缩小页面后重试。');
      let preview = image.resize({ width: Math.min(480, image.getSize().width), quality: 'good' }).toJPEG(50);
      const dataUrl = 'data:image/jpeg;base64,' + bytes.toString('base64');
      return { image: { name: 'webpage.jpg', dataUrl }, preview: preview.length <= 96000 ? { name: 'webpage-preview.jpg', dataUrl: 'data:image/jpeg;base64,' + preview.toString('base64') } : null, original, size: image.getSize() };
    },
    close(owner, stamp) { const tab = verifyStamp(owner, stamp); closeTab(tab, { deferHandoff: true }); return { closed: stamp.id }; },
    verifyWebsite: verifyWebsitePage,
    async listWebsiteTools(owner, stamp, signal) {
      const tab = verifyWebsitePage(owner, stamp);
      tab.websiteCatalog = null;
      const result = await runWebsiteTools(owner, stamp, signal);
      verifyWebsitePage(owner, stamp);
      const id = crypto.randomUUID();
      tab.websiteCatalog = { id, generation: stamp.generation, url: stamp.url, ...result };
      return { catalog_id: id, tools: result.tools };
    },
    websiteTool(owner, stamp, catalogId, name) {
      const tab = verifyWebsitePage(owner, stamp);
      const catalog = tab.websiteCatalog;
      const siteTool = catalog?.tools.find(item => item.name === name);
      if (!catalog || catalog.id !== catalogId || catalog.generation !== stamp.generation || catalog.url !== stamp.url || !siteTool)
        throw new Error('网站工具清单已失效，请先重新读取。');
      return { tool: siteTool, signature: catalog.signature };
    },
    async invokeWebsiteTool(owner, stamp, catalogId, name, input, signal) {
      const { signature } = this.websiteTool(owner, stamp, catalogId, name);
      return runWebsiteTools(owner, stamp, signal, { signature, name, input });
    },
    async cdp(owner, stamp, method, params = {}, sessionId, signal) {
      const tab = verifyStamp(owner, stamp);
      if (typeof method !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/.test(method)) throw new Error('CDP 方法格式无效。');
      if (method.startsWith('WebMCP.')) throw new Error('请通过网站工具入口访问 WebMCP。');
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('CDP 参数必须是 JSON 对象。');
      if (signal?.aborted) throw new Error('任务已停止。');
      tab.unrestrictedAutomation = true;
      const { debuggerApi, state } = cdpStateFor(tab);
      const result = await bounded(state.scope.execute(debuggerApi, method, params, sessionId, signal), tab.view.webContents, signal);
      if (signal?.aborted) throw new Error('任务已停止。');
      return { result, tab: this.describe(owner, stamp.id).tab };
    },
    async cdpEvents(owner, stamp, filter = {}, signal) {
      const tab = verifyCdpStamp(owner, stamp);
      if (signal?.aborted) throw new Error('任务已停止。');
      const { state } = cdpStateFor(tab);
      const after = Number.isSafeInteger(filter.after) && filter.after >= 0 ? filter.after : 0;
      const limit = Number.isInteger(filter.limit) ? Math.max(1, Math.min(CDP_LIMITS.pageEvents, filter.limit)) : 100;
      return cdpEventCache.page(state, { after, limit, method: filter.method, tab: this.describe(owner, stamp.id).tab });
    },
    disableAgentCdp() { for (const tab of tabs) if (tab.owner) detachCdp(tab); },
  };
}

module.exports = { installPanelBrowser, normalizeAddress, siteRuleFor, browserPermissionAllowed, MAX_TABS };
