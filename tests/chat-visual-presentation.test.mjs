import { groupHeading, readActivity } from '../src/lib/activity-format.js';
import { activityGroupState, activityRowOpen } from '../src/lib/activity-model.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as presentation from '../src/lib/message-presentation.js';

const operation = (name, id, contentOffset = 0, status = 'succeeded', detail = '') => ({ name, id, contentOffset, status, detail });

test('command summaries preview the command while exit codes and sensitive arguments stay in details', () => {
  const command = operation('run_command', 'cmd', 0, 'running', 'node verify.cjs');
  assert.deepEqual(presentation.operationSummary(command), { caption: '正在运行命令', preview: 'node verify.cjs' });
  assert.deepEqual(presentation.operationSummary({ ...command, status: 'succeeded', exitCode: 0 }), { caption: '已运行', preview: 'node verify.cjs' });
  const raw = 'Write-Output sample\nsecond line';
  const failed = { ...command, detail: raw, status: 'failed', exitCode: 2 };
  assert.match(presentation.operationSummary(failed).caption, /失败/);
  assert.equal(presentation.operationSummary(failed).preview, 'Write-Output sample');
  const sensitive = { ...command, detail: 'node verify.cjs --api-key fixture-private-123' };
  assert.equal(presentation.operationSummary(sensitive).preview, 'node verify.cjs');
  const credential = { ...command, detail: 'curl -u example:fixture-private-123 http://localhost', status: 'succeeded', exitCode: 0 };
  assert.doesNotMatch(presentation.operationSummary(credential).preview, /fixture-private-123/);
  const legacy = { ...command, detail: 'fixture-private-123', status: 'succeeded' };
  assert.equal(presentation.operationSummary(legacy).preview, 'PowerShell');
  assert.equal(presentation.operationDetail(failed), raw);
});

test('each Shell request stays one command with its actual input, result and position', () => {
  const content = '检查完毕。';
  const detail = "Get-Content -LiteralPath 'docs/notes.md' -Raw\nGet-ChildItem -Name docs";
  for (const status of ['running', 'succeeded', 'failed', 'cancelled', 'interrupted']) {
    const command = { ...operation('run_command', 'read', content.length, status, detail), path: 'E:/work', exitCode: 0, output: 'fixture body' };
    const rows = presentation.messageDisplayEntries({ content, pending: status === 'running', operations: [command] });
    assert.deepEqual(rows.map(row => row.type), ['text', 'operation']);
    assert.equal(rows[1].operation, command);
    assert.equal(presentation.operationDetail(rows[1].operation), detail);
    assert.doesNotMatch(presentation.operationSummary(command).preview, /fixture body/);
  }
});

test('file, listing and real command stay together in execution order between two paragraphs', () => {
  const content = '先核对。再继续。';
  const operations = [
    { ...operation('list_directory', 'list', 4), path: 'C:/private/workspace/docs' },
    { ...operation('run_command', 'cmd', 4, 'succeeded', "Get-Content -LiteralPath 'HANDOFF.md' -Encoding UTF8"), exitCode: 0 },
    { ...operation('read_file', 'file', 4), path: 'docs/HANDOFF.md' },
    { ...operation('run_command', 'search', 4, 'failed', "rg -n --fixed-strings 'example phrase' src"), exitCode: 1 },
  ];
  const rows = presentation.messageDisplayEntries({ content, operations });
  assert.deepEqual(rows.map(row => row.text ?? row.type), ['先核对。', 'steps', '再继续。']);
  assert.deepEqual(rows[1].entries.map(entry => entry.operation), operations);
  assert.equal(presentation.operationSummary(operations[1]).preview, operations[1].detail);
  assert.equal(presentation.operationSummary(operations[3]).preview, operations[3].detail);
  const sensitive = { ...operations[3], detail: 'rg sk-fixture-demo-value .' };
  assert.doesNotMatch(presentation.operationSummary(sensitive).preview, /sk-fixture/);
});

test('scripts with effects or ambiguous syntax retain their command and diagnostic output', () => {
  const commands = [
    "Get-Content 'notes.md' | Set-Content 'copy.md'",
    "Get-ChildItem .; npm test",
    "Get-ChildItem . | ForEach-Object { Remove-Item $_ }",
    "Get-Content \"$(node script.cjs)\"",
    "rg --pre 'node pre.cjs' needle .",
    "Get-Content notes.md > snapshot.txt",
    "git status",
    "python -c 'print(123)'",
  ];
  for (const detail of commands) {
    const item = { ...operation('run_command', 'real', 0, 'failed', detail), output: 'observed diagnostic', exitCode: 7 };
    const [row] = presentation.messageDisplayEntries({ operations: [item] });
    assert.equal(row.operation, item, detail);
  }
});

test('search summaries show the query without substituting the search path or diagnostic output', () => {
  const query = 'Scodex 任务记录';
  const web = { ...operation('browser_search', 'web', 0, 'failed', query),
    path: 'https://www.bing.com/search?q=example', output: '网络规则拒绝了本次搜索' };
  assert.deepEqual(presentation.operationSummary(web), { caption: '搜索网页 · 失败', preview: query });
  assert.equal(presentation.operationSummary({ ...web, detail: '' }).preview, '');
  const local = { ...operation('search_text', 'local', 0, 'succeeded', query), path: 'src' };
  assert.deepEqual(presentation.operationSummary(local), { caption: '搜索了内容', preview: query });
  assert.equal(presentation.operationSummary({ ...local, name: 'independent_search_text',
    title: '模型2 · 搜索文本', detail: query + '\nnext line' }).preview, query);
});

test('historical preparation before the opening text remains before it without reordering failures or tools', () => {
  const content = '先说明\n\n后续\n\n结论';
  const operations = [operation('skill_use', 'skill'), operation('识别项目源码', 'source'),
    operation('run_command', 'cmd', 5), operation('model_adapter', 'route', 9),
    operation('model_adapter', 'failed', 9, 'failed'), operation('skill_use', 'late', 9)];
  const display = presentation.messageDisplayEntries({ content, operations });
  assert.deepEqual(display.map(entry => entry.text ?? entry.operation?.id ?? entry.entries.map(item => item.operation.id)),
    [['skill', 'source'], '先说明', 'cmd', '后续', ['route', 'failed', 'late'], '结论']);
  assert.equal(display[0].entries[1].operation, operations[1]);
  assert.deepEqual(presentation.messageDisplayEntries({ content, operations, runtimeNarrative: true }), display);
});

test('delivered tool images remain outside operation disclosures before, between and after commentary', () => {
  for (const runtimeNarrative of [false, true]) {
    const content = '开始核对\n\n图片已回读';
    const screenshot = { name: 'evidence.png', dataUrl: 'data:image/png;base64,AAAA' };
    const operations = [
      { ...operation('desktop_screenshot', 'first', 0), screenshot },
      operation('run_command', 'verify', content.indexOf('图片已回读')),
      { ...operation('image_read', 'middle', content.indexOf('图片已回读')), screenshot },
      { ...operation('image_edit', 'last', content.length), screenshot },
    ];
    const rows = presentation.messageDisplayEntries({ content, operations, runtimeNarrative });
    assert.deepEqual(rows.filter(row => row.operation?.screenshot).map(row => row.operation.id), ['first', 'middle', 'last']);
    assert.deepEqual(rows.find(row => row.operation?.id === 'middle').operation.screenshot, screenshot);
    const nested = entry => entry.entries?.some(child => child.operation?.screenshot || nested(child));
    assert.equal(rows.some(nested), false);
    assert.deepEqual(rows.filter(row => row.type === 'text').map(row => row.text), ['开始核对', '图片已回读']);
  }
});

test('candidate scoring and synthesis share the mixed step disclosure with user-facing failures', () => {
  const content = '先检查\n\n已经核对';
  const after = content.indexOf('已经核对');
  const registration = operation('register_implementation_plan', 'rejected', after, 'failed', '验收拒绝原因');
  const operations = [operation('skill_use', 'prep'), operation('independent_models', 'team'),
    operation('candidate_scores', 'score'), operation('independent_synthesis', 'merge', 0, 'running'),
    operation('run_command', 'cmd', after), operation('context_compaction', 'compact', after),
    registration, operation('register_implementation_plan', 'retry', after),
    operation('candidate_scores', 'no-score', after, 'failed')];
  const rows = presentation.messageDisplayEntries({ content, operations, pending: true });
  assert.deepEqual(rows.map(row => row.text ?? row.operation?.id ?? [row.type, ...row.entries.map(item => item.operation.id)]),
    [['steps', 'prep', 'team', 'score', 'merge'], '先检查', 'cmd', 'compact', ['steps', 'rejected', 'retry', 'no-score'], '已经核对']);
  assert.deepEqual(presentation.operationSummary(registration), { caption: '登记实施计划 · 失败', preview: '' });
  assert.equal(presentation.operationDetail(registration), '验收拒绝原因');
});

test('an initial warning is never moved behind prose to promote preparation', () => {
  const rows = presentation.messageDisplayEntries({ content: '已保留记录', operations: [
    operation('skill_use', 'prep'), operation('context_compaction', 'compact', 0, 'failed'),
  ] });
  assert.deepEqual(rows.map(row => row.text ?? row.operation?.id ?? row.type), ['prep', 'compact', '已保留记录']);
});

test('native files keep recorded paths and statuses inside a mixed group', () => {
  const operations = [
    { ...operation('read_file', 'a'), path: 'docs\\checkpoint.md' },
    { ...operation('read_files', 'b'), readPaths: ['docs/checkpoint.md', 'docs/HANDOFF.md'] },
    operation('search_text', 'search'), operation('write_file', 'write'),
    { ...operation('read_file', 'failed', 0, 'failed'), path: 'private/missing.txt' },
    { ...operation('list_directory', 'active', 0, 'running'), path: 'private/active' },
    operation('read_file', 'unknown'), operation('read_file', 'legacy', 0, 'succeeded', 'tests/legacy.md · 从第 2 行'),
  ];
  const [group] = presentation.messageDisplayEntries({ content: '', operations });
  assert.deepEqual(group.entries.map(entry => entry.operation), operations);
  const [first, batch, , , failed, active, unknown, legacy] = operations.map(readActivity);
  assert.deepEqual(first.targets, [{ text: 'checkpoint.md', path: operations[0].path }]);
  assert.deepEqual(batch.targets, [{ text: 'checkpoint.md', path: 'docs/checkpoint.md' }, { text: 'HANDOFF.md', path: 'docs/HANDOFF.md' }]);
  assert.deepEqual(failed.targets, [{ text: 'missing.txt' }]);
  assert.equal(failed.caption, '未能读取');
  assert.equal(active.caption, '正在查看目录');
  assert.deepEqual(unknown.targets, []);
  assert.deepEqual(legacy.targets, [{ text: 'legacy.md' }]);
  assert.doesNotMatch(JSON.stringify([failed, active, legacy]), /private\/|tests\//);
});

test('document and spreadsheet rows stay concise beside browser, skill, and command activity', () => {
  const operations = [
    { ...operation('artifact_read', 'doc'), path: '合同.docx' },
    { ...operation('read_file', 'text'), path: '阅读记录.txt' },
    { ...operation('spreadsheet_read', 'sheet'), path: '报价单.xlsx' },
    { ...operation('browser_snapshot', 'web'), path: 'https://example.com/help?token=hidden' },
    { ...operation('browser_snapshot', 'web-next'), path: 'https://example.com/next' },
    { ...operation('skill_read', 'skill'), path: 'reference/流程.md' },
    operation('run_command', 'cmd'), operation('browser_search', 'search'), operation('edit_file', 'edit'),
    { ...operation('artifact_read', 'verify'), path: '合同.docx' },
    { ...operation('read_file', 'failed', 0, 'failed'), path: '缺失.txt' },
  ];
  const [group] = presentation.messageDisplayEntries({ content: '', operations });
  assert.deepEqual(group.entries.map(entry => entry.operation), operations);
  const reads = operations.map(readActivity).filter(Boolean);
  assert.deepEqual(reads.flatMap(read => read.targets.map(target => target.text)), [
    '合同.docx', '阅读记录.txt', '报价单.xlsx', 'example.com/help', 'example.com/next', '流程.md', '合同.docx', '缺失.txt',
  ]);
  assert.doesNotMatch(JSON.stringify(reads), /token=hidden|reference\/流程/);
  assert.equal(reads.at(-1).targets[0].path, undefined);
});

test('independent candidate reads and listings show concise rows and search retains its route', () => {
  const read = { ...operation('independent_read_file', 'independent:primary:read'), path: 'src/a.js', title: '模型1 · 读取文件' };
  const search = { ...operation('independent_search_text', 'independent:advisor:search'), title: '模型2 · 搜索文本' };
  const listing = { ...operation('independent_list_directory', 'list', 4), path: 'private/src' };
  const active = { ...operation('independent_read_file', 'active', 4, 'running'), path: 'private/active.txt' };
  const failed = operation('independent_search_text', 'failed', 4, 'failed');
  const write = operation('independent_write_file', 'write', 4);
  const rows = presentation.messageDisplayEntries({ content: '已核对。', operations: [read, search, listing, active, failed, write] });
  assert.deepEqual(rows.map(row => row.text ?? row.entries.map(item => item.operation.id)),
    [['independent:primary:read', 'independent:advisor:search'], '已核对。', ['list', 'active', 'failed', 'write']]);
  assert.equal(rows[0].entries[1].operation, search);
  assert.equal(readActivity(read).targets[0].text, 'a.js');
  assert.equal(readActivity(listing).targets[0].text, 'src');
});

test('candidate diagnostics keep their original order around native reads', () => {
  const operations = [operation('independent_model_adapter', 'adapter'),
    operation('independent_skill_open', 'open'), { ...operation('independent_read_file', 'read'), path: 'src/index.js' },
    operation('independent_skill_search', 'search'), operation('independent_skill_open', 'failed', 0, 'failed'),
    operation('run_command', 'cmd')];
  const rows = presentation.messageDisplayEntries({ content: '', operations });
  assert.deepEqual(rows.map(row => row.text ?? row.operation?.id ?? [row.type, ...row.entries.map(entry => entry.operation.id)]),
    [['steps', 'adapter', 'open', 'read', 'search', 'failed', 'cmd']]);
});

test('read groups show actual file and directory counts, with failed reads visible in their summary', () => {
  const entries = [
    ...['README.md', 'package.json', 'src/index.js', 'src/app.js', 'docs/guide.md'].map((path, index) => ({
      operation: { ...operation('read_file', String(index)), path },
    })),
    ...['src', 'docs', 'tests'].map((path, index) => ({
      operation: { ...operation('list_directory', 'dir-' + index), path },
    })),
  ];
  assert.equal(groupHeading(entries).caption, '已读取 5 个文件，已查看 3 个目录');
  const failed = { operation: { ...operation('read_file', 'failed', 0, 'failed'), path: 'missing.md' } };
  assert.equal(groupHeading([failed, ...entries.slice(0, 1)]).caption, '未能读取 1 个文件，已读取 1 个文件');
});

test('groups use natural language and remember manual choices through progress and regrouping', () => {
  const read = { operation: operation('read_file', 'file') };
  const command = { operation: operation('run_command', 'cmd', 0, 'running') };
  const entries = [command, read];
  const choices = new Map();
  assert.equal(groupHeading(entries).caption, '已读取 1 个文件，正在运行命令');
  assert.equal(groupHeading([command, command]).caption, '正在运行命令');
  const state = activityGroupState(entries, true, choices);
  assert.equal(state.open, false);
  assert.equal(activityGroupState(entries, false, choices).open, false);
  assert.equal(activityRowOpen(command.operation, choices), false);
  choices.set('row:cmd', true);
  assert.equal(activityRowOpen(command.operation, choices), true);
  choices.delete('row:cmd');
  choices.set(state.key, false);
  assert.equal(activityGroupState(entries, true, choices).open, false);
  command.operation.status = 'failed';
  assert.equal(groupHeading(entries).issues, '失败');
  choices.set(state.key, true);
  assert.equal(activityGroupState(entries, false, choices).open, true);
  assert.equal(activityGroupState([read, command], false, choices).open, false);
  assert.equal(activityGroupState(entries, false, new Map([['row:cmd', true]])).open, true);
});

test('tool group does not report a Skill-blocked write or deferred command as completed', () => {
  const entries = [
    { operation: operation('write_file', 'write', 0, 'failed') },
    { operation: operation('run_command', 'command', 0, 'deferred') },
    { operation: operation('skill_open', 'open') },
  ];
  const group = groupHeading(entries);
  assert.equal(group.caption, '命令暂未执行，文件修改未成功');
  assert.equal(group.issues, '失败、未执行');
  assert.equal(groupHeading(entries.slice(-1)).caption, '技能活动');
});

test('activity details stay collapsed in every lifecycle state without losing manual choices or live progress', () => {
  for (const status of ['running', 'succeeded', 'failed', 'cancelled', 'interrupted']) {
    const entries = [{ operation: operation('run_command', 'first', 0, status) }, { operation: operation('read_file', 'second') }];
    const choices = new Map();
    const state = activityGroupState(entries, true, choices);
    assert.equal(state.open, false, status);
    assert.equal(state.running, status === 'running', status);
    assert.equal(activityRowOpen(entries[0].operation, choices), false, status);
    choices.set('row:first', true);
    assert.equal(activityRowOpen(entries[0].operation, choices), true, status);
    assert.equal(activityGroupState(entries, true, choices).open, true, status);
    choices.set(state.key, false);
    assert.equal(activityGroupState(entries, true, choices).open, false, 'Explicit group collapse takes priority');
    choices.set('row:first', false);
    assert.equal(activityRowOpen(entries[0].operation, choices), false, status);
  }
});

test('directory and browser groups name their actual subject and failed reads never claim success', () => {
  const rows = (...names) => names.map((name, i) => ({ operation: operation(name, String(i)) }));
  assert.equal(groupHeading(rows('list_directory', 'independent_list_directory')).caption, '已查看 2 个目录');
  assert.equal(groupHeading(rows('browser_read', 'browser_snapshot')).caption, '已读取 2 个网页');
  assert.equal(groupHeading(rows('inspect_path', 'run_command')).caption, '已检查 1 个路径，运行了命令');
  assert.equal(groupHeading(rows('list_directory', 'run_command', 'read_file')).caption, '已查看 1 个目录，已读取 1 个文件，运行了命令');
  const failures = rows('read_file', 'read_files');
  for (const row of failures) row.operation.status = 'failed';
  assert.equal(groupHeading(failures).caption, '未能读取 2 个文件');
});

test('recorded aliases preserve command details and known incomplete file targets without inventing links', () => {
  for (const name of ['takeover_run_command', 'independent_run_command', 'subagent.run_command']) {
    const cmd = { ...operation(name, 'real', 0, 'succeeded', 'Get-Content sample.md'), exitCode: 0 };
    assert.equal(presentation.transcriptToolKind(name), 'command');
    assert.deepEqual(presentation.operationSummary(cmd), { caption: '已运行', preview: cmd.detail });
  }
  const partial = { ...operation('read_files', 'partial'), readPaths: ['one.txt', 'invalid\nname'], incompleteRead: true };
  assert.deepEqual(readActivity(partial).targets, [{ text: 'one.txt', path: 'one.txt' }]);
  assert.equal(groupHeading([{ operation: partial }]).issues, '部分读取未完成');
});

test('a compacted event records the mode and real metrics once at its original position', () => {
  const event = { type: 'context-compacted', mode: 'auto', beforeTokens: 2100, afterTokens: 1200,
    capacityTokens: 4000, checkpoint: { createdAt: '2026-11-22T08:00:00.000Z', summary: 'not part of the activity' } };
  const message = { id: 'turn', content: '准备好', pending: true };
  const first = presentation.applyCompactionEvent(message, event);
  const second = presentation.applyCompactionEvent({ ...first, content: '准备好\n\n继续' }, event);
  assert.equal(first.phase, 'preparing');
  assert.equal(first.contextCheckpoint, event.checkpoint);
  assert.equal(second.operations.length, 1);
  const [record] = second.operations;
  assert.equal(record.contentOffset, 3);
  assert.equal(record.title, '上下文已自动压缩');
  assert.match(record.detail.replace(/[^\d→]/g, ''), /2100→1200/);
  assert.doesNotMatch(record.detail, /not part/);
  assert.equal(presentation.applyCompactionEvent(message, { ...event, mode: 'manual' }).operations[0].title, '上下文已压缩');
  const failed = presentation.applyCompactionEvent({ ...message, phase: 'compacting' }, { type: 'context-compaction-failed', message: '保留原聊天' });
  assert.equal(failed.phase, 'preparing');
  assert.equal(failed.operations[0].status, 'failed');
  assert.equal(failed.operations[0].detail, '保留原聊天');
});

test('a collapsed foreground operation still exposes live progress but approval and streaming text take precedence', () => {
  const running = operation('run_command', 'cmd', 0, 'running');
  const pending = { pending: true, phase: 'tool', operations: [running] };
  assert.equal(presentation.showTranscriptProgress(pending), true);
  assert.equal(presentation.showTranscriptProgress({ ...pending, phase: 'paused' }), true);
  assert.equal(presentation.showTranscriptProgress({ ...pending, approval: { id: 'approve' } }), false);
  assert.equal(presentation.showTranscriptProgress({ ...pending, operations: [] }), true);
  assert.equal(presentation.showTranscriptProgress({ ...pending, phase: 'streaming', content: '已有正文' }), false);
  assert.equal(presentation.showTranscriptProgress({ ...pending, phase: 'compacting' }), true);
  assert.equal(presentation.showTranscriptProgress({ ...pending, pending: false }), false);
});

test('live context compaction counts only its own phase without changing turn duration', () => {
  const pending = { id: 'request', content: '', pending: true, phase: 'preparing', startedAt: 1000 };
  const first = presentation.applyCompactionEvent(pending, { type: 'context-compacting' }, 7000);
  const duplicate = presentation.applyCompactionEvent(first, { type: 'context-compacting' }, 7500);
  assert.equal(presentation.progressElapsedMs(duplicate, 10000), 3000);
  assert.equal(presentation.messageElapsedMs(duplicate, 10000), 9000);
  assert.equal(presentation.progressElapsedMs({ ...duplicate, phase: 'waiting' }, 10000), 9000);
  const failure = presentation.applyCompactionEvent(duplicate, { type: 'context-compaction-failed', message: '保留原始记录' });
  assert.equal(failure.compactionStartedAt, undefined);
  assert.equal(presentation.progressElapsedMs(failure, 11000), 10000);
});
test('chat timeline labels only the first timestamped user message per local day', () => {
  const local = (month, day, hour, minute) => new Date(2026, month - 1, day, hour, minute).toISOString();
  const yesterday = local(11, 21, 18, 33);
  const today = local(11, 22, 0, 4);
  const messages = [
    { role: 'assistant', createdAt: yesterday },
    { role: 'user', createdAt: 'unknown' },
    { role: 'user', createdAt: yesterday },
    { role: 'assistant', createdAt: today },
    { role: 'user', createdAt: today },
    { role: 'user', createdAt: local(11, 22, 0, 12) },
    { role: 'user', createdAt: local(10, 31, 20, 54) },
  ];
  const markers = presentation.messageDayMarkers(messages, new Date(2026, 10, 22, 10));
  assert.deepEqual(markers, [null, null,
    { dateTime: yesterday, label: '昨天 18:33' }, null,
    { dateTime: today, label: '今天 00:04' }, null,
    { dateTime: local(10, 31, 20, 54), label: '10月31日 20:54' },
  ]);
  assert.deepEqual(presentation.messageDayMarkers([], new Date(2026, 10, 22)), []);
});
