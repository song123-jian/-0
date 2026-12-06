const existing = [
  ['commandPalette', '工具命令搜索', 'Ctrl+Shift+P'],
  ['newChat', '新建对话', 'Ctrl+K'],
  ['files', '打开文件面板', 'Ctrl+P'],
  ['terminal', '集成终端', 'Ctrl+J', 'terminal'],
  ['settings', '打开设置', 'Ctrl+,', 'settings'],
  ['historyBack', '工作台后退', 'Alt+ArrowLeft', 'back'],
  ['historyForward', '工作台前进', 'Alt+ArrowRight', 'forward'],
  ['save', '保存当前文件或表格', 'Ctrl+S'],
  ['browser', '显示或隐藏标签工作台', 'Ctrl+Shift+B', 'browser'],
  ['rename', '重命名项目或聊天', 'Ctrl+Alt+R'],
  ['pin', '置顶项目或聊天', 'Ctrl+Alt+P'],
  ['unread', '标记为未读', 'Ctrl+Shift+U'],
  ['archive', '归档项目或聊天', 'Ctrl+Shift+A'],
];

const navigation = [
  ['newChatMenu', '新聊天（备用组合键）', 'Ctrl+N', 'new-chat'],
  ['newWindow', '新窗口', 'Ctrl+Shift+N', 'new-window'],
  ['newProject', '新建项目', '', 'new-project'],
  ['openFolder', '打开文件夹', 'Ctrl+O', 'open-folder'],
  ['sideChat', '打开侧边聊天', 'Ctrl+Alt+S', 'side-chat'],
  ['focusComposer', '聚焦主聊天输入框', 'Alt+L', 'focus-composer', 'web'],
  ['sidebar', '显示或隐藏侧边栏', 'Ctrl+Shift+S', 'sidebar'],
  ['bottomPanel', '显示或隐藏底部面板', '', 'bottom-panel'],
  ['navigationPanel', '显示或隐藏导航面板', 'Ctrl+Shift+E', 'navigation-panel'],
  ['switchChatTabs', '在聊天与标签间切换', 'Ctrl+Alt+B', 'switch-chat-tabs', 'web'],
  ['nextProjectBracket', '下一个侧边栏项目（括号快捷键）', 'Ctrl+Alt+]', 'project-next'],
  ['previousProjectBracket', '上一个侧边栏项目（括号快捷键）', 'Ctrl+Alt+[', 'project-previous'],
  ['nextProject', '下一个侧边栏项目', 'Ctrl+Alt+ArrowRight', 'project-next'],
  ['previousProject', '上一个侧边栏项目', 'Ctrl+Alt+ArrowLeft', 'project-previous'],
  ['tabNextBracket', '下一个标签页（括号快捷键）', 'Ctrl+Shift+]', 'tab-next', 'web'],
  ['tabPreviousBracket', '上一个标签页（括号快捷键）', 'Ctrl+Shift+[', 'tab-previous', 'web'],
  ['tabNext', '下一个标签页', 'Ctrl+Tab', 'tab-next', 'web'],
  ['tabPrevious', '上一个标签页', 'Ctrl+Shift+Tab', 'tab-previous', 'web'],
  ['showShortcuts', '显示键盘快捷键', 'Ctrl+/', 'shortcuts'],
  ['openImport', '从其他 AI 应用导入', '', 'import-settings'],
  ['openMcp', 'MCP 配置', '', 'plugin-settings'],
  ['manageScheduled', '管理已安排任务', '', 'tasks'],
];

const browser = [
  ['browserAddress', '聚焦浏览器地址栏', 'Ctrl+L', 'browser-address', 'web'],
  ['browserNewTab', '新建浏览器标签页', 'Ctrl+T', 'browser-new', 'web'],
  ['browserCloseTab', '关闭标签页', 'Ctrl+W', 'browser-close', 'panel'],
  ['browserBack', '浏览器返回', '', 'browser-back', 'panel'],
  ['browserForward', '浏览器前进', '', 'browser-forward', 'panel'],
  ['browserReload', '重新加载浏览器页面', 'Ctrl+R', 'browser-reload', 'panel'],
  ['browserForceReload', '强制重新加载浏览器页面', 'Ctrl+Shift+R', 'browser-force-reload', 'panel'],
];

const makeCommand = (group, [id, label, binding, action, scope]) => Object.freeze({ id, label, binding, action, scope, group });
export const CONFIGURABLE_MENU_SHORTCUTS = Object.freeze([
  ...navigation.map((item) => makeCommand('聊天和工作台', item)),
  ...browser.map((item) => makeCommand('浏览器', item)),
]);
export const SHORTCUT_COMMANDS = Object.freeze([
  ...existing.map((item) => makeCommand('常用操作', item)), ...CONFIGURABLE_MENU_SHORTCUTS,
]);
export const MENU_SHORTCUTS = SHORTCUT_COMMANDS.filter(({ action }) => action);
export const DEFAULT_SHORTCUTS = Object.freeze(Object.fromEntries(SHORTCUT_COMMANDS.map(({ id, binding }) => [id, binding])));

const FIXED_MENU = new Map([['Ctrl+Q', 'quit-app'], ['Ctrl+0', 'zoom-reset'], ['Ctrl+=', 'zoom-in'], ['Ctrl+-', 'zoom-out'], ['F11', 'fullscreen']]);
export const fixedMenuAction = (shortcut) => FIXED_MENU.get(shortcut);
export const supportsEmbeddedShortcut = (shortcut) => /^(?:Ctrl|Alt)\+|^F(?:[1-9]|1[0-2])$/.test(shortcut);

const MODIFIERS = new Set(['Ctrl', 'Alt', 'Shift']);
const KEY_ALIASES = new Map([
  ['CONTROL', 'Ctrl'], ['CTRL', 'Ctrl'], ['COMMAND', 'Ctrl'], ['CMD', 'Ctrl'], ['META', 'Ctrl'],
  ['ALT', 'Alt'], ['OPTION', 'Alt'], ['SHIFT', 'Shift'], ['ESC', 'Escape'], [' ', 'Space'],
  ['LEFT', 'ArrowLeft'], ['RIGHT', 'ArrowRight'], ['UP', 'ArrowUp'], ['DOWN', 'ArrowDown'],
  ['{', '['], ['}', ']'],
]);

function normalizeKey(value) {
  const text = value === ' ' ? ' ' : String(value || '').trim();
  if (!text) return '';
  const alias = KEY_ALIASES.get(text.toUpperCase());
  if (alias) return alias;
  if (/^F(?:[1-9]|1[0-2])$/i.test(text)) return text.toUpperCase();
  if (/^[A-Za-z0-9]$/.test(text)) return text.toUpperCase();
  if (/^(Arrow(?:Left|Right|Up|Down)|Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Insert|Space|,|\.|\/|;|'|\[|\]|`|-|=)$/.test(text)) return text;
  return '';
}

export function normalizeShortcut(value, fallback = '') {
  const raw = String(value || '').trim().replace(/[＋]/g, '+').replace(/[\s]+/g, '+');
  const parts = raw.split('+').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return fallback;
  const keys = [];
  for (const part of parts) {
    const upper = part.toUpperCase();
    const modifier = KEY_ALIASES.get(upper) || part;
    if (MODIFIERS.has(modifier)) keys.push(modifier);
    else {
      const key = normalizeKey(part);
      if (!key || keys.some((item) => !MODIFIERS.has(item))) return fallback;
      keys.push(key);
    }
  }
  const main = keys.at(-1);
  if (!main || MODIFIERS.has(main)) return fallback;
  const modifiers = [...new Set(keys.slice(0, -1))];
  if (modifiers.length !== keys.length - 1) return fallback;
  return [...['Ctrl', 'Alt', 'Shift'].filter((item) => modifiers.includes(item)), main].join('+');
}

export function normalizeShortcuts(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const explicit = new Map(SHORTCUT_COMMANDS.flatMap(({ id }) => {
    const binding = normalizeShortcut(source[id]);
    return binding || source[id] === '' ? [[id, binding]] : [];
  }));
  const claimed = new Set(explicit.values());
  return Object.fromEntries(SHORTCUT_COMMANDS.map(({ id, binding }) => [id,
    explicit.has(id) ? explicit.get(id) : claimed.has(binding) ? '' : binding]));
}

export function shortcutFromEvent(event) {
  if (!event || event.isComposing || event.key === 'Dead' || event.getModifierState?.('AltGraph')) return '';
  const key = normalizeKey(event.key);
  if (!key || ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return '';
  const modifiers = [];
  if (event.ctrlKey || event.metaKey) modifiers.push('Ctrl');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');
  return normalizeShortcut([...modifiers, key].join('+'));
}

export function matchesShortcut(event, shortcut) {
  const normalized = normalizeShortcut(shortcut);
  return Boolean(normalized) && shortcutFromEvent(event) === normalized;
}

export function formatShortcut(shortcut) {
  return normalizeShortcut(shortcut).replaceAll('ArrowLeft', '←').replaceAll('ArrowRight', '→').replaceAll('ArrowUp', '↑').replaceAll('ArrowDown', '↓');
}
