import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { listHooks, discoverLocalHooks } = require('../electron/hook-catalog.cjs');

test('hook catalog reads user JSON and project TOML without executing handlers', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-hooks-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const user = path.join(root, 'user'), project = path.join(root, 'project');
  await fs.mkdir(user); await fs.mkdir(path.join(project, '.codex'), { recursive: true });
  await fs.writeFile(path.join(user, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user' }] }] } }));
  await fs.writeFile(path.join(project, '.codex', 'config.toml'), '[[hooks.PreToolUse]]\nmatcher = "Bash"\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = "echo project"\n');
  const result = await listHooks(user, project);
  assert.equal(result.entries.length, 2);
  assert.deepEqual(result.entries.map(entry => entry.event), ['Stop', 'PreToolUse']);
  assert.equal(result.entries[1].matcher, 'Bash');
  assert.deepEqual(result.warnings, []);
});

async function pluginFixtures(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'scodex-hook-plugins-'));
  t.after(async () => {
    assert.equal(await fs.realpath(root), root);
    assert.equal(path.dirname(root), temp);
    await fs.rm(root, { recursive: true });
  });
  const json = async (file, value) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(value));
  };
  const plugin = (name, extra = {}) => ({ id: name, name, path: path.join(root, name), status: 'installed', ...extra });
  return { root, plugin, json };
}

const hookDocument = (marker, variants = {}) => ({ hooks: { Stop: [{ matcher: 'Bash', hooks: [{ type: 'command', command: marker, ...variants }] }] } });

test('session start grants trust only to usable local commands and respects matchers and disabled state', async t => {
  const { root, json } = await pluginFixtures(t);
  const file = path.join(root, 'hooks.json');
  const group = (matcher, extra) => ({ matcher, hooks: [{ type: 'command', command: matcher || 'no matcher', ...extra }] });
  await json(file, { hooks: { SessionStart: [group(''), group('^resume$'), group('start'), group('compact'), group('['),
    group('startup|resume'), group('*', { async: true }), group('*')], state: { [`file:${file}:session_start:7:0`]: { enabled: false } } } });
  const { entries, handlers, warnings } = await discoverLocalHooks(root, null);
  assert.equal(entries.length, 8);
  assert.deepEqual(warnings, []);
  assert.deepEqual([...handlers.values()].map(hook => [hook.command, hook.startSources]), [
    ['no matcher', ['startup', 'resume']], ['^resume$', ['resume']], ['startup|resume', ['startup', 'resume']],
  ]);
});

test('hook catalog reads default, legacy and Agent Plugins declarations for enabled packages', async t => {
  const { plugin, json } = await pluginFixtures(t);
  const [fallback, legacy, agent, disabled, managed, removed] = [plugin('fallback'), plugin('legacy'), plugin('agent'),
    plugin('disabled', { codexEnabled: false }), plugin('managed', { enabled: false }), plugin('removed', { status: 'available' })];
  for (const item of [fallback, disabled, managed, removed]) await json(path.join(item.path, 'hooks', 'hooks.json'), hookDocument(item.name));
  await json(path.join(legacy.path, '.claude-plugin', 'plugin.json'), { hooks: ['.\\settings\\hooks.json', './settings/hooks.json'] });
  await json(path.join(legacy.path, 'settings', 'hooks.json'), hookDocument('legacy'));
  await json(path.join(agent.path, 'plugin.json'), { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    extensions: { 'com.openai': { hooks: hookDocument('agent', { commandWindows: 'agent-windows', timeout: 5 }) } } });
  const { entries, warnings } = await listHooks(null, null, [fallback, fallback, legacy, agent, disabled, managed, removed]);
  assert.deepEqual(entries.map(({ pluginName, scope, command }) => [pluginName, scope, command]), [
    ['fallback', '插件', 'fallback'], ['legacy', '插件', 'legacy'], ['agent', '插件', process.platform === 'win32' ? 'agent-windows' : 'agent'],
  ]);
  assert.equal(entries[2].timeout, 5);
  assert.equal(entries[2].source, path.join(agent.path, 'plugin.json'));
  assert.equal(new Set(entries.map(hook => hook.id)).size, entries.length);
  assert.deepEqual(warnings, []);
});

test('hook catalog isolates unreadable plugin files and ignores paths outside the package', async t => {
  const { root, plugin, json } = await pluginFixtures(t);
  const invalid = plugin('invalid'), valid = plugin('valid');
  const outside = path.join(root, 'outside');
  await json(path.join(outside, 'hooks.json'), hookDocument('unrelated fixture'));
  await json(path.join(invalid.path, '.codex-plugin', 'plugin.json'), { hooks: ['../outside/hooks.json', 'linked/hooks.json', 'too-big.json', 'broken.json', 'valid.json'] });
  await fs.symlink(outside, path.join(invalid.path, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await json(path.join(invalid.path, 'too-big.json'), hookDocument('x'.repeat(256_000)));
  await fs.writeFile(path.join(invalid.path, 'broken.json'), '{');
  await json(path.join(invalid.path, 'valid.json'), hookDocument('continued in package'));
  await json(path.join(valid.path, 'hooks', 'hooks.json'), hookDocument('continued in other package'));
  const { entries, warnings } = await listHooks(null, null, [invalid, valid]);
  assert.deepEqual(entries.map(({ command }) => command), ['continued in package', 'continued in other package']);
  assert.equal(warnings.length, 4);
  assert.ok(warnings.every(text => text.includes('invalid') && !text.includes(root)));
});

test('Windows system defaults and explicit requirements are cataloged independently of project and plugin sources', async t => {
  const { root, plugin, json } = await pluginFixtures(t);
  const directory = path.join(root, 'OpenAI', 'Codex');
  const requirementsPath = path.join(root, '要求 文件.toml');
  const hooksFile = path.join(directory, 'hooks.json');
  const ordinary = plugin('ordinary');
  const project = path.join(root, 'project');
  const command = marker => `[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "${marker}"\n`;
  await json(hooksFile, hookDocument('default JSON'));
  await fs.writeFile(path.join(directory, 'config.toml'), command('default TOML'));
  await fs.writeFile(path.join(directory, 'requirements.toml'), command('not selected'));
  await fs.writeFile(requirementsPath, command('selected policy'));
  await json(path.join(project, '.codex', 'hooks.json'), hookDocument('project'));
  await json(path.join(ordinary.path, 'hooks', 'hooks.json'), hookDocument('plugin'));
  const listing = await listHooks(null, project, [ordinary], { directory, requirementsPath });
  assert.deepEqual(listing.entries.map(({ scope, command }) => [scope, command]), [
    ['系统默认', 'default JSON'], ['系统默认', 'default TOML'], ['系统托管', 'selected policy'], ['项目', 'project'], ['插件', 'plugin'],
  ]);
  assert.equal(listing.entries[2].source, requirementsPath);
  assert.deepEqual(listing.warnings, []);
  await fs.writeFile(hooksFile, '{');
  const malformed = await listHooks(null, project, [], { directory, requirementsPath });
  assert.deepEqual(malformed.warnings, ['系统默认 hooks.json 无法读取或格式无效。']);
  assert.deepEqual(malformed.entries.map(hook => hook.command), ['default TOML', 'selected policy', 'project']);
});
