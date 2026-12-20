import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { routeNames } from '../src/lib/model-center.js';

const require = createRequire(import.meta.url);
const { selectTaskTools, groupsForTools } = require('../electron/context-tool-router.cjs');
const routing = require('../electron/architecture-routing.cjs');

const definitions = names => names.map(name => ({ type: 'function', function: { name } }));
const names = value => value.tools.map(item => item.function.name);

test('ordinary online requests keep the core tool directory only', () => {
  const result = selectTaskTools(definitions([
    'read_file', 'write_file', 'run_command', 'update_plan', 'skill_search', 'browser_open', 'desktop_screenshot', 'spreadsheet_read', 'artifact_write', 'subagent_start',
  ]), { taskPrompt: '解释这个问题' });
  assert.deepEqual(names(result), ['read_file', 'write_file', 'run_command', 'update_plan']);
  assert.deepEqual(result.enabledToolGroups, ['core']);
});

test('implementation and explicit desktop requests load matching optional groups', () => {
  const result = selectTaskTools(definitions([
    'read_file', 'write_file', 'run_command', 'update_plan', 'subagent_start', 'desktop_list_windows', 'desktop_click', 'browser_open',
  ]), { taskPrompt: '请修改代码并打开桌面窗口点击按钮', implementationRequested: true, childAvailable: true, desktopRequested: true });
  assert.deepEqual(names(result), ['read_file', 'write_file', 'run_command', 'update_plan', 'subagent_start', 'desktop_list_windows', 'desktop_click']);
  assert.deepEqual(result.enabledToolGroups, ['core', 'desktop', 'child']);
});

test('office, browser, MCP, image and visualization requests route their own tools', () => {
  const result = selectTaskTools(definitions([
    'read_file', 'spreadsheet_read', 'spreadsheet_edit', 'artifact_write', 'browser_open', 'external_browser_tabs', 'mcp_context', 'image_read', 'visualize_render', 'task_list',
  ]), { taskPrompt: '整理表格并读取网页、MCP资料和图片，生成图表', artifactRequested: true, spreadsheetRequested: true,
    connectorRequested: true, imageRequested: true, browserRequested: true, externalBrowserRequested: true, visualizationRequested: true });
  assert.deepEqual(names(result), ['read_file', 'spreadsheet_read', 'spreadsheet_edit', 'artifact_write', 'browser_open', 'external_browser_tabs', 'mcp_context', 'image_read', 'visualize_render']);
  assert.deepEqual(result.enabledToolGroups, ['core', 'mcp', 'browser', 'external-browser', 'spreadsheet', 'image', 'artifact', 'visualization']);
});

test('question and ownership-plan tools remain available when their runtime gates are active', () => {
  const result = selectTaskTools(definitions(['read_file', 'request_user_input', 'register_implementation_plan', 'task_list']), {
    taskPrompt: '实施代码', implementationRequested: true, questionAvailable: true, planAvailable: true, collaborationRequested: true,
  });
  assert.deepEqual(names(result), ['read_file', 'request_user_input', 'register_implementation_plan', 'task_list']);
  assert.deepEqual(result.enabledToolGroups, ['core', 'collaboration', 'question', 'plan']);
});

test('architecture selector labels are shared by settings and chat controls', () => {
  assert.deepEqual(Object.entries(routing.ARCHITECTURE_NAMES), [
    ['current', '默认（不指定用途）'], ['app-server', '通用对话与办公'], ['decoder-only', '代码与工具'], ['encoder-decoder', '翻译与摘要'],
  ]);
  const settings = fs.readFileSync(new URL('../src/components/architecture-routing-settings.jsx', import.meta.url), 'utf8');
  const chat = fs.readFileSync(new URL('../src/workbench.jsx', import.meta.url), 'utf8');
  const chooser = fs.readFileSync(new URL('../src/components/model-center/Chooser.jsx', import.meta.url), 'utf8');
  assert.deepEqual(routeNames, { ...routing.ARCHITECTURE_NAMES, current: '默认' });
  assert.match(settings, /Object\.entries\(routeNames\)\.map/u);
  assert.match(chat, /<Chooser\s/u);
  assert.match(chooser, /Object\.entries\(routeNames\)\.map/u);
  assert.deepEqual([...groupsForTools(definitions(['read_file', 'browser_open', 'subagent_start']))], ['core', 'browser', 'child']);
});
test('every executable request can discover Skills without making unrelated groups visible', () => {
  const result = selectTaskTools(definitions(['read_file', 'skill_search', 'skill_open', 'browser_open']), {
    taskPrompt: '请解释这个问题', skillAvailable: true,
  });
  assert.deepEqual(names(result), ['read_file', 'skill_search', 'skill_open']);
  assert.deepEqual(result.enabledToolGroups, ['core', 'skill']);
});
