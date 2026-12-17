'use strict';

const CORE_TOOLS = new Set([
  'list_directory', 'read_file', 'read_files', 'search_text', 'write_file', 'edit_file',
  'preview_file_moves', 'move_files', 'run_command', 'update_plan',
]);

const GROUP_ORDER = Object.freeze([
  'core', 'skill', 'mcp', 'browser', 'external-browser', 'desktop', 'service',
  'spreadsheet', 'image', 'artifact', 'visualization', 'collaboration', 'child',
  'question', 'plan', 'handoff', 'goal',
]);

function toolGroup(name) {
  if (CORE_TOOLS.has(name)) return 'core';
  if (name === 'request_user_input') return 'question';
  if (name === 'register_implementation_plan') return 'plan';
  if (name === 'request_model_assistance') return 'handoff';
  if (name === 'goal_finish') return 'goal';
  if (name === 'visualize_render') return 'visualization';
  if (name.startsWith('skill_')) return 'skill';
  if (name.startsWith('mcp_')) return 'mcp';
  if (name.startsWith('external_browser_')) return 'external-browser';
  if (name.startsWith('browser_')) return 'browser';
  if (name.startsWith('desktop_')) return 'desktop';
  if (name.startsWith('service_')) return 'service';
  if (name.startsWith('spreadsheet_')) return 'spreadsheet';
  if (name.startsWith('image_')) return 'image';
  if (name.startsWith('artifact_')) return 'artifact';
  if (name.startsWith('task_')) return 'collaboration';
  if (name.startsWith('subagent_')) return 'child';
  return 'other';
}

function groupsForTools(definitions = []) {
  const present = new Set(definitions.map(item => toolGroup(item?.function?.name || '')));
  return new Set(GROUP_ORDER.filter(group => present.has(group)));
}

function matches(prompt, pattern) {
  return pattern.test(String(prompt || ''));
}

function selectTaskTools(definitions = [], {
  taskPrompt = '',
  implementationRequested = false,
  selectedSkill = false,
  skillAvailable = false,
  questionAvailable = false,
  planAvailable = false,
  childAvailable = false,
  desktopRequested = false,
  artifactRequested = false,
  spreadsheetRequested = false,
  skillRequested = false,
  connectorRequested = false,
  imageRequested = false,
  serviceRequested = false,
  browserRequested = false,
  externalBrowserRequested = false,
  visualizationRequested = false,
  collaborationRequested = false,
} = {}) {
  const prompt = String(taskPrompt || '');
  const enabled = new Set(['core']);
  if (questionAvailable) enabled.add('question');
  if (planAvailable) enabled.add('plan');

  if (selectedSkill || skillAvailable || skillRequested || matches(prompt, /技能|skill_|SKILL\.md/iu)) enabled.add('skill');
  if (connectorRequested || matches(prompt, /连接器|服务协作|第三方服务|\bMCP\b|mcp_/iu)) enabled.add('mcp');
  if (artifactRequested || matches(prompt, /文档|演示文稿|幻灯片|报告|成品|artifact_|\b(?:docx|pptx|pdf)\b/iu)) enabled.add('artifact');
  if (spreadsheetRequested || matches(prompt, /表格|单元格|spreadsheet_|\b(?:xlsx|csv|tsv)\b/iu)) enabled.add('spreadsheet');
  if (imageRequested || matches(prompt, /图片|图像|image_|\b(?:png|jpeg|webp)\b/iu)) enabled.add('image');
  if (serviceRequested || matches(prompt, /开发服务|本地预览|预览站点|service_/iu)) enabled.add('service');
  if (browserRequested || matches(prompt, /浏览器|网页|网站|网址|browser_/iu)) enabled.add('browser');
  if (externalBrowserRequested || matches(prompt, /外部浏览器|Chrome|Edge|external_browser_/iu)) enabled.add('external-browser');
  if (desktopRequested || matches(prompt, /@(?:computer\b|电脑)|电脑(?:操控|控制)|(?:操控|控制|使用)(?:这台|本机)?电脑|(?:Windows\s*|桌面|当前|目标|测试|指定|应用|程序)窗口|记事本|计算器|资源管理器/iu)) enabled.add('desktop');
  if (visualizationRequested || matches(prompt, /图表|可视化|visualize_|widget/iu)) enabled.add('visualization');
  if (collaborationRequested || matches(prompt, /跨任务|其他任务|任务协作|task_|任务间/iu)) enabled.add('collaboration');
  if (childAvailable && (implementationRequested || matches(prompt, /子模型|模型\s*2|委派|subagent|独立探索|独立复审/iu))) enabled.add('child');

  const tools = definitions.filter(item => enabled.has(toolGroup(item?.function?.name || '')));
  const enabledToolGroups = GROUP_ORDER.filter(group => enabled.has(group)
    && tools.some(item => toolGroup(item?.function?.name || '') === group));
  return { tools, enabledToolGroups, toolNames: tools.map(item => item.function.name) };
}

module.exports = { CORE_TOOLS, GROUP_ORDER, toolGroup, groupsForTools, selectTaskTools };
