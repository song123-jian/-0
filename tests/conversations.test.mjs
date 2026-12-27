import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createConversation, normalizeLibrary } = require('../electron/conversations.cjs');

test('an empty, archived-only or explicitly unselected library requires no placeholder chat', () => {
  assert.deepEqual(normalizeLibrary(null), { version: 2, activeId: null, conversations: [] });
  const chat = { ...createConversation(), draft: 'legacy draft' };
  const archived = { ...chat, archivedAt: new Date().toISOString() };
  const archivedOnly = normalizeLibrary({ conversations: [archived] });
  assert.equal(archivedOnly.activeId, null);
  assert.deepEqual(archivedOnly.conversations.map(entry => entry.id), [archived.id]);
  const unselected = normalizeLibrary({ activeId: null, conversations: [chat] });
  assert.equal(unselected.activeId, null);
  assert.equal(unselected.conversations[0].draft, 'legacy draft');
  assert.equal(normalizeLibrary({ conversations: [chat] }).activeId, chat.id);
});
const { modeInstruction, safeHistory } = require('../electron/chat-policy.cjs');
const { modelMessageContent } = require('../electron/chat-images.cjs');

test('legacy messages migrate without losing content and acquire stable IDs after saving', () => {
  const library = normalizeLibrary([{ role: 'user', content: '旧对话 中文' }, { role: 'assistant', content: '答复' }]);
  assert.deepEqual(library.conversations[0].messages.map((item) => item.content), ['旧对话 中文', '答复']);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(library))), library);
});

test('tracked command writes retain only bounded safe relative paths after save and reload', () => {
  const command = { name: 'run_command', status: 'succeeded', exitCode: 0,
    trackedWritePaths: ['notes/中文.txt', 'notes/中文.txt', 'src\\app.js', '../escape', 'a/../escape',
      '/absolute', '\\absolute', 'C:\\secret.txt', 'file:secret', 'bad\npath', '', null, {}] };
  const chat = { ...createConversation(), messages: [{ role: 'assistant', content: '写入结果', operations: [
    { ...command, id: 'safe' }, { ...command, id: 'failed', status: 'failed' },
    { ...command, id: 'nonzero', exitCode: 1 }, { ...command, id: 'read', name: 'read_file' },
    { ...command, id: 'bounded', trackedWritePaths: Array.from({ length: 120 }, (_, i) => `file-${i}.txt`) },
  ] }] };
  const saved = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  const operations = saved.conversations[0].messages[0].operations;
  assert.deepEqual(operations[0].trackedWritePaths, ['notes/中文.txt', 'src\\app.js']);
  assert.ok(operations.slice(1, 4).every(item => item.trackedWritePaths === undefined));
  assert.equal(operations[4].trackedWritePaths.length, 100);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(saved))), saved);
});

test('deferred failure routes retain their task and step identity after save and reload', () => {
  const proposalVersion = 'a'.repeat(64);
  const chat = { ...createConversation(), messages: [{ role: 'assistant', content: '相同失败路线已停止。', operations: [{
    id: 'operation-1', name: 'write_file', status: 'deferred', deferredReason: 'failure-route-stopped',
    taskId: 'task-123', stepId: 'step-7', proposalVersion,
  }] }] };
  const saved = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  const operation = saved.conversations[0].messages[0].operations[0];
  assert.equal(operation.id, 'operation-1');
  assert.equal(operation.deferredReason, 'failure-route-stopped');
  assert.equal(operation.taskId, 'task-123');
  assert.equal(operation.stepId, 'step-7');
  assert.equal(operation.proposalVersion, proposalVersion);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(saved))), saved);
});

test('new replies keep their actual completion time and old or active replies gain no guessed timestamp', () => {
  const finishedAt = '2026-11-27T14:07:02.000Z';
  const saved = normalizeLibrary([
    { id: 'complete', role: 'assistant', content: '结果', finishedAt, elapsedMs: 902 },
    { id: 'old', role: 'assistant', content: '旧记录', createdAt: finishedAt },
    { id: 'invalid', role: 'assistant', content: '', finishedAt: 'invalid' },
    { id: 'active', role: 'assistant', content: '运行中', finishedAt, pending: true },
  ]);
  const [complete, ...others] = saved.conversations[0].messages;
  assert.equal(complete.finishedAt, finishedAt);
  assert.equal(complete.elapsedMs, 902);
  assert.ok(others.every(item => item.finishedAt === undefined));
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(saved))), saved);
});

test('conversation round trip keeps selection, mode, drafts, names and failed or interrupted responses', () => {
  const first = createConversation('code');
  const second = { ...createConversation('office'), title: '报表', draft: '尚未发送', pinned: true,
    messages: [{ id: 'u1', role: 'user', content: '汇总', mode: 'office', contextName: '报表.csv', fileContext: '文件：报表.csv\n真实列',
      fileContextMeta: { kind: 'file', sourceResolved: true, truncated: false } },
      { id: 'a1', role: 'assistant', content: '部分回答', pending: true, error: 'HTTP 503' }] };
  const library = normalizeLibrary({ activeId: second.id, conversations: [first, second] });
  assert.equal(library.activeId, second.id);
  assert.equal(library.conversations[1].draft, '尚未发送');
  assert.equal(library.conversations[1].mode, 'office');
  assert.equal(library.conversations[1].pinned, true);
  assert.equal(library.conversations[1].messages[1].cancelled, true);
  assert.equal(library.conversations[1].messages[1].error, 'HTTP 503');
  assert.equal(library.conversations[1].messages[0].fileContext, '文件：报表.csv\n真实列');
  assert.deepEqual(library.conversations[1].messages[0].fileContextMeta, { kind: 'file', sourceResolved: true, truncated: false });
  assert.doesNotMatch(safeHistory(library.conversations[1].messages)[0].content, /真实列/);
  assert.match(safeHistory(library.conversations[1].messages, { fileContextSourceId: 'u1' })[0].content, /真实列/);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(library))), library);
});

test('legacy file context remains readable without being promoted to a resolved source', () => {
  const library = normalizeLibrary({ conversations: [{ id: 'legacy-context', messages: [{ role: 'user', content: '翻译附件', fileContext: '旧版原文' }] }] });
  const message = library.conversations[0].messages[0];
  assert.equal(message.fileContext, '旧版原文');
  assert.equal(message.fileContextMeta, undefined);
});

test('history truncation also revokes source qualification', () => {
  const fileContextMeta = { kind: 'file', sourceResolved: true, truncated: false };
  const saved = normalizeLibrary({ conversations: [{ id: 'large-context', messages: [{ role: 'user', content: '总结附件',
    fileContext: '原文'.repeat(1024 * 1024 + 1), fileContextMeta }] }] }).conversations[0].messages[0];
  assert.equal(saved.fileContext.length, 2 * 1024 * 1024);
  assert.deepEqual(saved.fileContextMeta, { kind: 'file', sourceResolved: false, truncated: true });
});

test('request context budget survives storage with legacy and invalid records', () => {
  const contextUsage = {
    sentTokens: 1903, capacityTokens: 271488, messageTokens: 802, toolTokens: 1101,
    toolTokensIncludedInMessages: false, reservedOutputTokens: 512, compressedUnits: 3, windowTokens: 272000,
    model: 'context-fixture-model', configuredRoute: 'current', executionRoute: 'app-server', architecture: 'current',
    enabledToolGroups: ['core', 'question'], toolCount: 4,
  };
  const legacy = { sentTokens: 234, capacityTokens: null };
  const input = { conversations: [{ messages: [
    { role: 'assistant', content: 'answer', contextUsage },
    { role: 'assistant', content: 'legacy', contextUsage: legacy },
    { role: 'assistant', content: 'invalid', contextUsage: { sentTokens: -15, capacityTokens: 0, toolTokens: -1,
      toolCount: 0, model: 'invalid model', configuredRoute: '__proto__', enabledToolGroups: ['core', 'core', 'invalid'] } },
    { role: 'user', content: 'prompt', contextUsage },
  ] }] };
  const library = normalizeLibrary(input);
  assert.deepEqual(library.conversations[0].messages.map(message => message.contextUsage), [
    contextUsage, legacy, { sentTokens: 0, capacityTokens: null, toolTokens: null, toolCount: 0, enabledToolGroups: ['core'] }, undefined,
  ]);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(library))), library);
});

test('project assignment survives normalization and keeps recent conversations scoped', () => {
  const library = normalizeLibrary({ conversations: [{ ...createConversation('answer'), projectId: 'project-second' }] });
  assert.equal(library.conversations[0].projectId, 'project-second');
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(library))), library);
  assert.equal(normalizeLibrary({ conversations: [{ ...createConversation(), projectId: '../outside' }] }).conversations[0].projectId, undefined);
});

test('conversation model and reasoning selections survive reload while invalid model IDs are discarded', () => {
  const chat = { ...createConversation('answer', undefined, 'max'), model: 'provider/model-v2' };
  const library = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  assert.equal(library.conversations[0].model, 'provider/model-v2');
  assert.equal(library.conversations[0].reasoningEffort, 'max');
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(library))), library);
  assert.equal(normalizeLibrary({ conversations: [{ ...chat, model: 'bad model' }] }).conversations[0].model, undefined);
});

test('selected skill identity survives history reload without accepting control characters', () => {
  const chat = { ...createConversation(), messages: [{ id: 'skill-user', role: 'user', content: 'use skill', skillId: 'local/skill-id', skillName: 'Example' }] };
  const saved = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  assert.equal(saved.conversations[0].messages[0].skillId, 'local/skill-id');
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(saved))), saved);
  const invalid = normalizeLibrary([{ id: 'bad-skill', role: 'user', content: 'x', skillId: 'bad\u0000id' }]);
  assert.equal('skillId' in invalid.conversations[0].messages[0], false);
});

test('model modes and per-role model choices survive chat, message and legacy archive persistence', () => {
  const chat = { ...createConversation(), modelMode: 'advisor', model: 'a2', modelSelections: { main: 'm2', subagent: 'c2', advisor: 'a2' },
    messages: [{ id: 'mode-user', role: 'user', content: '问题', modelMode: 'subagent', model: 'c2' }],
    revisions: [{ id: 'old-version', messages: [{ id: 'old-user', role: 'user', content: '旧问题', modelMode: 'advisor', model: 'a2' }] }] };
  const saved = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  const reopened = normalizeLibrary(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(reopened, saved);
  assert.equal(reopened.conversations[0].modelMode, 'advisor');
  assert.deepEqual(reopened.conversations[0].modelSelections, chat.modelSelections);
  assert.equal(reopened.conversations[0].messages[0].modelMode, 'subagent');
  assert.equal(reopened.conversations[1].parentId, chat.id);
  assert.ok(reopened.conversations[1].archivedAt);
  assert.equal(reopened.conversations[1].messages[0].modelMode, 'advisor');
});

test('old chats default to mode one and invalid role selections are sanitized', () => {
  const saved = normalizeLibrary({ conversations: [{ id: 'old-chat', modelMode: 'unknown', modelSelections: { main: 'm1', subagent: 'bad model', advisor: 12, extra: 'ignored' },
    messages: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'reply', modelMode: 'unknown' }] }] }).conversations[0];
  assert.equal(saved.modelMode, 'main');
  assert.deepEqual(saved.modelSelections, { main: 'm1' });
  assert.deepEqual(saved.messages.map((message) => message.modelMode), ['main', 'main']);
});

test('image-only user messages produce a model prompt and cancelled output keeps its elapsed time', () => {
  const dataUrl = `data:image/jpeg;base64,${Buffer.from('image-bytes').toString('base64')}`;
  const user = { role: 'user', content: '', images: [{ name: 'photo.jpg', dataUrl }] };
  const promptParts = modelMessageContent(user.content, user.images);
  assert.equal(promptParts.length, 2);
  assert.equal(promptParts[0].type, 'text');
  assert.ok(typeof promptParts[0].text === 'string' && promptParts[0].text.length > 0);
  assert.deepEqual(promptParts[1], { type: 'image_url', image_url: { url: dataUrl } });
  const historyContent = safeHistory([user])[0].content;
  assert.equal(historyContent.length, 2);
  assert.match(historyContent[0].text, /photo\.jpg/);
  assert.match(historyContent[0].text, /"kind":"image"/);
  assert.deepEqual(historyContent[1], promptParts[1]);
  const library = normalizeLibrary({ conversations: [{ messages: [{ role: 'assistant', content: '', cancelled: true, stoppedAfter: 0 }] }] });
  assert.equal(library.conversations[0].messages[0].stoppedAfter, 0);
  assert.equal(normalizeLibrary({ conversations: [{ messages: [{ role: 'assistant', content: '', stoppedAfter: 99999 }] }] }).conversations[0].messages[0].stoppedAfter, 3600);
});

test('image attachments are bounded, normalized and retained for message history', () => {
  const dataUrl = `data:image/jpeg;base64,${Buffer.from('image-bytes').toString('base64')}`;
  const library = normalizeLibrary({ conversations: [{ messages: [{ role: 'user', content: '看图', images: [{ name: '../photo.png', dataUrl }, { name: 'bad.svg', dataUrl: 'data:image/svg+xml;base64,AA==' }] }] }] });
  assert.deepEqual(library.conversations[0].messages[0].images, [{ name: '.._photo.png', mimeType: 'image/jpeg', dataUrl }]);
  const history = safeHistory([{ role: 'user', content: '看图', images: [{ name: 'photo.jpg', dataUrl }] }]);
  const contentParts = history[0].content;
  assert.equal(contentParts.length, 2);
  assert.equal(contentParts[0].type, 'text');
  assert.ok(contentParts[0].text.startsWith('看图'));
  assert.deepEqual(contentParts[1], { type: 'image_url', image_url: { url: dataUrl } });
});

test('successful image-operation previews survive conversation save and reload', () => {
  const dataUrl = `data:image/png;base64,${Buffer.from('preview').toString('base64')}`;
  const library = normalizeLibrary({ conversations: [{ messages: [{ role: 'assistant', content: '图片结果已读取。', operations: [
    { id: 'image-read', name: 'image_read', status: 'succeeded', screenshot: { name: 'result.png', dataUrl } },
  ] }] }] });
  const restored = normalizeLibrary(JSON.parse(JSON.stringify(library)));
  assert.deepEqual(restored.conversations[0].messages[0].operations[0].screenshot, { name: 'result.png', mimeType: 'image/png', dataUrl });
});

test('interactive charts and bounded widget state survive save and reopen', () => {
  const chart = { id: 'chart-1', title: '季度趋势', html: '<canvas id="trend"></canvas>', widgetState: { quarter: '2026-Q2' } };
  const saved = normalizeLibrary({ conversations: [{ ...createConversation(), messages: [{ id: 'chart-message', role: 'assistant', content: '趋势如下', operations: [
    { id: 'chart-operation', name: 'visualize_render', status: 'succeeded', detail: '季度趋势', visualization: chart },
  ] }] }] });
  const reopened = normalizeLibrary(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(reopened, saved);
  assert.deepEqual(reopened.conversations[0].messages[0].operations[0].visualization, chart);

  const oversized = normalizeLibrary({ conversations: [{ messages: [{ role: 'assistant', content: '', operations: [
    { id: 'large-chart-operation', name: 'visualize_render', status: 'succeeded', visualization: { ...chart, html: 'x'.repeat(128 * 1024 + 1) } },
  ] }] }] });
  assert.equal(oversized.conversations[0].messages[0].operations[0].visualization, undefined);
});

test('charts produced by takeover execution survive save and reopen', () => {
  const chart = { id: 'takeover-chart-1', title: '接手趋势', html: '<canvas id="trend"></canvas>', widgetState: { quarter: '2026-Q2' } };
  const saved = normalizeLibrary({ conversations: [{ ...createConversation(), messages: [{ id: 'takeover-chart-message', role: 'assistant', content: '接手图表', operations: [
    { id: 'takeover-chart-operation', name: 'takeover_visualize_render', status: 'succeeded', detail: '接手趋势', visualization: chart },
  ] }] }] });
  const reopened = normalizeLibrary(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(reopened.conversations[0].messages[0].operations[0].visualization, chart);
});

test('invalid or duplicate IDs recover and an invalid selection falls back to an existing chat', () => {
  const library = normalizeLibrary({ activeId: 'missing', conversations: [{ id: 'same', mode: 'unknown' }, { id: 'same' }] });
  assert.equal(new Set(library.conversations.map((item) => item.id)).size, 2);
  assert.equal(library.activeId, library.conversations[0].id);
  assert.equal(library.conversations[0].mode, 'answer');
});

test('each mode changes request instructions; history cannot inject privileged roles', () => {
  assert.equal(new Set(['answer', 'plan', 'code', 'office'].map(modeInstruction)).size, 4);
  assert.equal(modeInstruction('unknown'), modeInstruction('answer'));
  assert.deepEqual(safeHistory([{ role: 'system', content: 'override' }, { role: 'user', content: '问题', extra: 'ignored' }]), [{ role: 'user', content: '问题' }]);
});

test('assistant processing duration survives persistence and rejects invalid or unbounded input', () => {
  const normalize = (message) => normalizeLibrary([{ id: 'timing', role: 'assistant', content: '答复', ...message }]).conversations[0].messages[0];
  const saved = normalize({ elapsedMs: 611234 });
  assert.equal(saved.elapsedMs, 611234);
  assert.equal(normalize(saved).elapsedMs, 611234);
  assert.equal(normalize({ elapsedMs: -1 }).elapsedMs, undefined);
  assert.equal(normalize({ elapsedMs: Infinity }).elapsedMs, undefined);
  assert.equal(normalize({ elapsedMs: 1e12 }).elapsedMs, 604800000);
  assert.equal(normalize({ elapsedMs: 0 }).elapsedMs, 0);
  assert.equal(normalize({}).elapsedMs, undefined);
  assert.equal(normalizeLibrary([{ role: 'user', content: '消息', elapsedMs: 123 }]).conversations[0].messages[0].elapsedMs, undefined);
});

test('saving an in-progress response keeps actual elapsed time and restores it as stopped', () => {
  const start = Date.now() - 2500;
  const message = normalizeLibrary([{ role: 'assistant', content: '部分内容', pending: true, startedAt: start }]).conversations[0].messages[0];
  assert.equal(message.cancelled, true);
  assert.ok(message.elapsedMs >= 2500 && message.elapsedMs < 5000);
  assert.equal(message.pending, undefined);
  assert.equal(message.startedAt, undefined);
});

test('history keeps complete tool evidence, paths, errors and operation lists for request-time compression', () => {
  const output = 'BEGIN ' + 'x'.repeat(30000) + ' END E:\\repo\\src\\large-file.cjs Error: access denied';
  const operations = Array.from({ length: 70 }, (_, index) => ({
    id: 'op-' + index, name: 'read_file', status: 'succeeded', detail: 'detail-' + index,
    path: 'E:\\repo\\src\\file-' + index + '.cjs', output,
  }));
  const message = normalizeLibrary([{ role: 'assistant', content: 'result', error: 'Error: ' + 'e'.repeat(1000), operations }])
    .conversations[0].messages[0];

  assert.equal(message.error.length, 1007);
  assert.equal(message.operations.length, 70);
  assert.equal(message.operations[69].output, output);
  assert.equal(message.operations[0].path, 'E:\\repo\\src\\file-0.cjs');
  const history = safeHistory([{ ...message, role: 'assistant' }]);
  assert.match(history[0].content, /Error: access denied/);
  assert.ok(history[0].content.includes(output));
  assert.ok(history[0].content.includes(message.error));
});


test('blocked goal closure retains resumability without inventing an error across reloads', () => {
  const chat = { ...createConversation(), goal: 'resume without replay', goalRun: { status: 'blocked', rounds: 2, summary: 'waiting for input' },
    messages: [{ id: 'blocked-answer', role: 'assistant', content: 'Waiting for input.\nEvidence: command ran once.', resumable: true }] };
  const saved = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  const message = saved.conversations[0].messages[0];
  assert.equal(message.resumable, true);
  assert.equal(message.error, undefined);
  assert.equal(message.content, chat.messages[0].content);
  assert.equal(message.id, chat.messages[0].id);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(saved))), saved);
});

test('errored assistant continuation remains resumable after normalization', () => {
  const saved = normalizeLibrary([{ role: 'assistant', content: 'partial', error: 'interrupted', resumable: true }]);
  assert.equal(saved.conversations[0].messages[0].resumable, true);
});

test('continuation metadata requires an explicit boolean on an assistant message', () => {
  const saved = normalizeLibrary([{ role: 'user', content: 'user', resumable: true },
    ...[false, 'true', undefined].map(resumable => ({ role: 'assistant', content: 'done', resumable }))]);
  for (const message of saved.conversations[0].messages) assert.equal(message.resumable, undefined);
});

test('saved directory attachments retain only names, never a path or directory listing', () => {
  const chat = { version: 2, activeId: 'files', conversations: [{ id: 'files', title: '目录测试', messages: [{ role: 'user', content: '查看资料', folderAttachments: [
    { name: '资料目录', path: 'C:\\root\\资料目录', entries: ['原始清单.txt'] },
    { name: 'C:\\root\\机密目录', entries: ['不保存.txt'] },
  ] }] }] };
  const normalized = normalizeLibrary(chat);
  assert.deepEqual(normalized.conversations[0].messages[0].folderAttachments, [{ name: '资料目录' }]);
  assert.doesNotMatch(JSON.stringify(normalized), /原始清单|不保存|机密目录/);
});


test('mixed attachment positions survive a history round trip without storing folder paths', () => {
  const source = [{ id: 'mixed', role: 'user', content: '', attachments: [{ name: '资料.md', size: 4, parsed: true, text: '资料' }],
    folderAttachments: [{ name: '本轮目录', path: 'private-folder-path' }], attachmentOrder: ['folder:0', 'file:0'] },
    { id: 'legacy', role: 'user', content: '', attachments: [{ name: '资料.md', size: 4, parsed: true, text: '资料' }],
      folderAttachments: [{ name: '本轮目录' }] },
    { id: 'tampered', role: 'user', content: '', folderAttachments: [{ name: '本轮目录' }, { name: 'private/folder' }],
      attachmentOrder: ['folder:1', 'private-folder-path'] }];
  const saved = normalizeLibrary(source);
  const [mixed, legacy, tampered] = saved.conversations[0].messages;
  assert.deepEqual(mixed.attachmentOrder, ['folder:0', 'file:0']);
  assert.deepEqual(mixed.folderAttachments, [{ name: '本轮目录' }]);
  assert.equal(legacy.attachmentOrder, undefined);
  assert.equal(tampered.attachmentOrder, undefined);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(saved))), saved);
  assert.doesNotMatch(JSON.stringify(saved), /private/);
});
