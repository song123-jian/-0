const assert = require('node:assert/strict');

const settings = {
  general: '本机上下文', import: 'Claude Code', appearance: '独立明暗主题', archived: '归档的聊天',
  personalization: 'AGENTS.md', mini: '打开迷你界面', workspace: '第三', learning: '学习记忆',
  storage: '此设备', shortcuts: '数字快捷键', model: '模型', sync: 'Supabase',
  agent: 'Codex 参考配置', skills: '项目专属技能目录', plugins: '插件', computer: '电脑操控外观与文案',
  browser: '批注当前网页截图', hooks: '钩子', git: '分支前缀', environment: '环境', worktrees: '工作树', about: '当前版本',
};
const views = {
  assistant: '.composer-box', desktop: '.desktop-workbench-panel', recent: '.recent-view',
  tasks: '.scheduled-view', team: '.team-panel', plugins: '.extension-center .extension-main',
  skills: '.extension-center .extension-main', tools: '.tools-overview', files: '.file-view .file-tree',
  git: '.git-panel', tables: '.table-view', images: '.image-view',
};
const menus = {
  file: 'new-window new-chat temporary-chat new-project open-folder close-window quit-app',
  edit: 'undo redo cut copy paste delete selectAll settings',
  view: 'sidebar bottom-panel editor-status-bar pin-chat-summary terminal navigation-panel side-chat mini browser switch-chat-tabs browser-submenu find back forward nav-previous nav-next project-previous project-next tab-previous tab-next zoom-in zoom-out zoom-reset fullscreen',
  help: 'help-docs shortcuts help-news diagnostics system-status help-feedback tasks help-trace help-update about',
  browser: 'browser-new browser-address browser-reload browser-back browser-forward',
};
const shortcuts = [
  'commandPalette newChat files terminal settings historyBack historyForward save browser rename pin unread archive',
  'newChatMenu newWindow newProject openFolder sideChat focusComposer sidebar bottomPanel navigationPanel switchChatTabs nextProjectBracket previousProjectBracket nextProject previousProject tabNextBracket tabPreviousBracket tabNext tabPrevious showShortcuts openImport openMcp manageScheduled',
  'browserAddress browserNewTab browserCloseTab browserBack browserForward browserReload browserForceReload',
].join(' ').split(' ');
const more = { command: '.command-palette', browser: '.browser-pane', reveal: '系统资源管理器打开当前工作区' };

const countsAsOutcome = outcome => typeof outcome === 'string' && outcome.trim().length > 0;
function inventory(actual, expected, scope) {
  assert.ok(expected.length, `${scope} 未登记验收结果`);
  assert.equal(new Set(actual).size, actual.length, `${scope} 有重复标识`);
  assert.deepEqual([...actual].sort(), [...expected].sort(), `${scope} 存在未登记或未出现的入口`);
}
const menuChecks = [
  ['file/new-chat', '可编辑的独立草稿与聊天输入框', '需要已加载的本地聊天库'],
  ['file/temporary-chat', '打开临时聊天标签', '需要有可用标签位置'],
  ['file/new-window', '打开当前聊天或项目的独立窗口', '需要选中聊天或项目'],
  ['file/new-project', '打开新建项目对话框', '保持文件系统和资料不变，直到用户提交'],
  ['file/open-folder', '显示目录选择器', '需要真实原生选择器，未自动选择路径'],
  ['file/close-window file/quit-app', '关闭窗口或退出进程', '需要隔离实例，退出由测试框架独立验证'],
  ['edit/undo edit/redo edit/cut edit/copy edit/paste edit/delete edit/selectAll', '当前编辑控件的文本或选区变化', '在当前编辑控件准备可编辑内容和合成剪贴板；本轮不改系统剪贴板'],
  ['edit/settings', '进入常规设置', '工作台加载完成'],
  ['view/sidebar view/navigation-panel', '目标侧栏的显示状态切换', '无模态对话框阻挡'],
  ['view/bottom-panel view/editor-status-bar', '底部面板或编辑器状态栏切换', '编辑器状态栏需要打开文件视图'],
  ['view/pin-chat-summary', '当前聊天摘要区固定状态变化', '需要可用聊天摘要'],
  ['view/terminal', '集成终端提示符或底部终端面板', '需要当前目录及允许的 Windows shell'],
  ['view/side-chat view/mini view/browser view/switch-chat-tabs', '侧边聊天、Mini、浏览器面板或焦点切换', '需要可用聊天与面板，窗口级行为单独验收'],
  ['view/browser-submenu', '显示浏览器菜单项', '视图菜单已打开'],
  ['view/find', '显示当前窗口的查找入口', '需要可查找的页面内容'],
  ['view/back view/forward', '回到工作台访问历史的目标页面', '需要已走过两页的导航历史'],
  ['view/nav-previous view/nav-next', '切换主视图，标题和内容同时更新', '工作台加载完成'],
  ['view/project-previous view/project-next', '切换到另一个已登记项目', '需要至少两个不同项目，当前项目无阻塞'],
  ['view/tab-previous view/tab-next', '目标标签被选中', '需要多个可访问标签'],
  ['view/zoom-in view/zoom-out view/zoom-reset', '实际页面缩放变化', '工作台获得焦点'],
  ['view/fullscreen', '窗口全屏状态变化', '需要实际可操作的桌面窗口'],
  ['help/shortcuts help/diagnostics help/system-status help/about help/tasks', '显示对应的设置或任务页面', '工作台加载完成'],
  ['help/help-docs help/help-news help/help-feedback help/help-trace help/help-update', '打开本机帮助面板并显示对应信息或操作', '后续反馈、更新或外站访问需相应服务与授权'],
  ['browser/browser-new browser/browser-address', '新建网页标签，或使地址栏获焦', '未达到标签上限'],
  ['browser/browser-reload browser/browser-back browser/browser-forward', '网页完成重新载入或返回／前进', '需要回环网页及相应导航历史'],
];
const registeredMenuOutcomes = Object.fromEntries(menuChecks.flatMap(([ids, outcome, prerequisite]) => ids.split(' ').map(id => [id, { outcome, prerequisite }])));
function validateExpected() {
  for (const details of [settings, views, more]) assert.ok(Object.values(details).every(countsAsOutcome));
  inventory(Object.keys(registeredMenuOutcomes), Object.entries(menus).flatMap(([group, ids]) => ids.split(' ').map(id => `${group}/${id}`)), '菜单结果登记');
  for (const { outcome, prerequisite } of Object.values(registeredMenuOutcomes)) assert.ok(countsAsOutcome(outcome) && countsAsOutcome(prerequisite));
}
module.exports = { settings, views, menus, shortcuts, more, registeredMenuOutcomes, inventory, validateExpected };
