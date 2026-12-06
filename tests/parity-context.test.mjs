import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createLearningMemory } = require('../electron/learning-memory.cjs');
const { createSubagentCoordinator } = require('../electron/subagent-coordinator.cjs');
const encryption = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).map(x => x ^ 91), decryptString: b => Buffer.from(b).map(x => x ^ 91).toString('utf8') };
function fixture(t) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scodex-parity-context-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; }
test('task retrieval finds an old relevant memory beyond the latest hundred and keeps global preferences', async t => {
  const root = fixture(t), memory = createLearningMemory(path.join(root, 'memory.json'), { encryption });
  await memory.add({ kind: 'lesson', text: '报价颜色筛选应使用 price_service 的 SQL 查询字段 color，不只过滤表格。' });
  await memory.add({ kind: 'preference', text: '默认使用简洁中文回答。' });
  for (let i = 0; i < 105; i++) await memory.add({ kind: 'lesson', text: '其他无关设备保养记录编号 ' + i });
  const context = memory.context('修复 price_service 报价颜色筛选 SQL color');
  assert.match(context, /price_service/); assert.match(context, /简洁中文/); assert.doesNotMatch(context, /保养记录/); assert.ok(context.length <= 8200);
  assert.match(memory.context('报价颜色筛选'), /price_service/);
});
test('subtask followup retains context, queued messages are delivered once, and tasks remain owner scoped', async t => {
  const root = fixture(t), received = []; let release;
  const coordinator = createSubagentCoordinator({ workspaceRoot: root, run: async child => {
    received.push(child); if (received.length === 1) { await child.recordContext?.([{ role: 'user', content: child.task }, { role: 'assistant', content: '已读文件' }]); await new Promise(r => release = r); }
    return { text: '完成' };
  } });
  assert.equal(typeof coordinator.followup, 'function'); assert.equal(typeof coordinator.message, 'function');
  const task = await coordinator.start({ task: '读取文件', mode: 'analysis', parentRequestId: 'a' });
  await coordinator.message(task.id, '关注编码', 'a');
  assert.deepEqual(received[0].takeSteering().map(x => x.text), ['关注编码']); assert.deepEqual(received[0].takeSteering(), []);
  release(); await coordinator.wait(task.id, 1000, 'a');
  await assert.rejects(coordinator.followup(task.id, '修改范围', 'b'), /不属于/);
  await coordinator.followup(task.id, '继续核实', 'a'); await coordinator.wait(task.id, 1000, 'a');
  assert.equal(received[1].history[1].content, '已读文件'); assert.equal(coordinator.list('b').length, 0);
});
test('encrypted subtask checkpoint restores interrupted state and requires explicit resume', async t => {
  const root = fixture(t), storageFile = path.join(root, 'children.json'); let runs = 0;
  const options = { workspaceRoot: root, storageFile, encryption, scopeKey: 'chat-a', parentRequestId: 'a' };
  const first = createSubagentCoordinator({ ...options, run: async child => { await child.recordContext([{ role: 'user', content: '敏感项目资料' }]); await new Promise(r => child.signal.addEventListener('abort', r, { once: true })); } });
  assert.equal(typeof first.followup, 'function');
  const task = await first.start({ task: '敏感项目资料', mode: 'analysis', parentRequestId: 'a' });
  const crash = fs.readFileSync(storageFile); assert.ok(!crash.toString().includes('敏感项目资料'));
  await first.cancel(task.id, 'a'); fs.writeFileSync(storageFile, crash);
  const restored = createSubagentCoordinator({ ...options, parentRequestId: 'b', run: async child => { runs++; assert.equal(child.history[0].content, '敏感项目资料'); return { text: '恢复完成' }; } });
  assert.equal(runs, 0); assert.equal(restored.list('b')[0].status, 'interrupted');
  await restored.followup(task.id, '先检查文件当前状态后继续，勿重放操作。', 'b'); await restored.wait(task.id, 1000, 'b'); assert.equal(runs, 1);
  const other = createSubagentCoordinator({ ...options, scopeKey: 'chat-other', run: async () => {} }); assert.equal(other.list('a').length, 0);
});
test('standard plugin MCP imports preview portable servers and exclude host dependent or credential definitions', async t => {
  const root = fixture(t), file = path.join(root, '.mcp.json');
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { portable: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.cjs'] }, native: { command: '${CODEX_APP_MCP_COMMAND}' }, credentials: { command: 'node', env: { API_KEY: 'do-not-copy' }, args: [] } } }));
  const importer = fs.existsSync(path.resolve('electron/plugin-mcp-import.cjs')) ? require('../electron/plugin-mcp-import.cjs') : {};
  assert.equal(typeof importer.previewPluginMcp, 'function');
  const preview = await importer.previewPluginMcp(file);
  assert.equal(preview.servers.filter(s => s.importable).length, 1); assert.equal(preview.configs[0].args[0], path.join(root, 'server.cjs').replaceAll('\\', '/'));
  assert.doesNotMatch(JSON.stringify(preview), /do-not-copy/); assert.ok(preview.servers.find(s => s.name === 'native').reason);
});
