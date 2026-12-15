import assert from 'node:assert/strict';
import test from 'node:test';
import * as presentation from '../src/lib/message-presentation.js';

const operation = (name, id, contentOffset = 0, status = 'succeeded', detail = '') => ({ name, id, contentOffset, status, detail });

test('command summaries preview the command while exit codes and sensitive arguments stay in details', () => {
  const command = operation('run_command', 'cmd', 0, 'running', 'node verify.cjs');
  assert.deepEqual(presentation.operationSummary(command), { caption: '正在运行命令', preview: 'node verify.cjs' });
  assert.deepEqual(presentation.operationSummary({ ...command, status: 'succeeded', exitCode: 0 }), { caption: '运行了命令', preview: 'node verify.cjs' });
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

test('read-only shell commands show concise settled notes and live progress while keeping their original records', () => {
  const detail = "$ErrorActionPreference = 'Stop'\nGet-Content -LiteralPath 'docs/notes.md' -Raw | Select-Object -First 4";
  const content = '检查完毕。';
  const command = { ...operation('run_command', 'read', content.length, 'succeeded', detail), path: 'E:/work', exitCode: 0, output: 'fixture body' };
  const summaries = {
    succeeded: '已读取 notes.md。', failed: '未能读取 notes.md。',
    cancelled: '已停止读取 notes.md。', interrupted: '读取中断 notes.md。',
  };
  for (const status of ['running', 'succeeded', 'failed', 'cancelled', 'interrupted']) {
    const record = { ...command, status };
    const message = { content, pending: status === 'running', phase: 'tool', operations: [record] };
    const entries = presentation.messageDisplayEntries(message);
    assert.equal(presentation.messageTranscript(message).find(row => row.operation).operation, record);
    if (status === 'running') {
      assert.deepEqual(entries.map(row => row.text), [content]);
      assert.equal(presentation.messageProgressLabel(message), '正在读取文件：notes.md');
    } else {
      const note = entries.find(row => row.type === 'file-read-note');
      assert.equal(note.type, 'file-read-note');
      assert.equal(note.text, summaries[status]);
      assert.doesNotMatch(JSON.stringify(note), /E:\/work|docs\/notes\.md|fixture body|Get-Content/);
    }
  }
  assert.equal(command.detail, detail);
  assert.equal(command.output, 'fixture body');
});

test('directory and path inspections show safe names while searches retain only their query', () => {
  const listing = { ...operation('list_directory', 'list'), path: 'C:/private/workspace/docs', detail: 'private listing output' };
  const pathCheck = { ...operation('inspect_path', 'path-check', 0, 'failed'),
    path: 'E:/private/workspace/missing.txt', detail: 'E:/private/workspace/missing.txt was not found', output: 'private diagnostic' };
  const search = operation('run_command', 'search', 0, 'succeeded', "rg -n --fixed-strings 'example phrase' src");
  const rows = presentation.messageDisplayEntries({ operations: [listing, pathCheck, search] });
  const note = rows.find(row => row.type === 'file-read-note');
  assert.equal(note.text, '已查看目录 docs。 未能检查路径 missing.txt。');
  assert.doesNotMatch(JSON.stringify(note), /C:\/private|E:\/private|listing output|private diagnostic/);
  const searchEntry = rows.find(row => row.operation?.id === 'search');
  assert.deepEqual(presentation.operationSummary(searchEntry.operation).preview, 'example phrase');
  assert.doesNotMatch(JSON.stringify(searchEntry), /--fixed-strings|src/);
  const [sensitive] = presentation.messageDisplayEntries({ operations: [operation('run_command', 'redacted', 0, 'succeeded', 'rg sk-fixture-demo-value .')] });
  assert.equal(presentation.operationSummary(sensitive.operation).preview, '敏感搜索词');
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
    assert.deepEqual(rows.filter(row => row.operation?.screenshot).map(row => row.operation.id), ['first', 'last']);
    assert.deepEqual(rows.find(row => row.type === 'file-read-note').images, [screenshot]);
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

test('file inspections become concise ordered notes without splitting unrelated activity groups', () => {
  const operations = [
    { ...operation('read_file', 'a'), path: 'docs\\checkpoint.md' },
    { ...operation('read_files', 'b'), readPaths: ['docs/checkpoint.md', 'docs/HANDOFF.md'] },
    operation('search_text', 'search'), operation('write_file', 'write'),
    { ...operation('read_file', 'failed', 0, 'failed'), path: 'private/missing.txt' },
    { ...operation('list_directory', 'active', 0, 'running'), path: 'private/active' },
    operation('read_file', 'unknown'), operation('read_file', 'legacy', 0, 'succeeded', 'tests/legacy.md · 从第 2 行'),
  ];
  const rows = presentation.messageDisplayEntries({ content: '', operations });
  const readNotes = rows.filter(row => row.type === 'file-read-note');
  const notes = readNotes.map(row => row.text);
  assert.deepEqual(notes, [
    '已读取 checkpoint.md。 已读取 HANDOFF.md。',
    '未能读取 missing.txt。 已读取文件片段，原记录未保存文件名。 已读取 legacy.md。',
  ]);
  assert.deepEqual(readNotes[0].lines.map(line => line.map(part => typeof part === 'string' ? part : part.text).join('')),
    ['已读取 checkpoint.md。', '已读取 HANDOFF.md。']);
  assert.deepEqual(readNotes[0].lines.map(line => line.find(part => typeof part === 'object')),
    [{ text: 'checkpoint.md', path: operations[0].path }, { text: 'HANDOFF.md', path: operations[1].readPaths[1] }]);
  assert.deepEqual(rows.find(row => row.type === 'steps').entries.map(entry => entry.operation.id), ['search', 'write']);
  assert.doesNotMatch(JSON.stringify(notes), /docs\\|private\/|tests\//);
});

test('document and spreadsheet notes stay concise beside browser, skill, and command activity', () => {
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
  const rows = presentation.messageDisplayEntries({ content: '', operations });
  assert.deepEqual(rows.filter(row => row.type === 'file-read-note').map(row => row.text), [
    '已读取 合同.docx。 已读取 阅读记录.txt。 已读取 报价单.xlsx。 已读取网页 example.com/help、example.com/next。 已读取技能资料 流程.md。',
    '已读取 合同.docx。 未能读取 缺失.txt。',
  ]);
  assert.deepEqual(rows.find(row => row.type === 'steps').entries.map(item => item.operation.id), ['cmd', 'search', 'edit']);
  assert.doesNotMatch(JSON.stringify(rows), /example\.com\/help\?token|reference\/流程/);
});

test('independent candidate reads and listings show concise notes and search retains its route', () => {
  const read = { ...operation('independent_read_file', 'independent:primary:read'), path: 'src/a.js', title: '模型1 · 读取文件' };
  const search = { ...operation('independent_search_text', 'independent:advisor:search'), title: '模型2 · 搜索文本' };
  const listing = { ...operation('independent_list_directory', 'list', 4), path: 'private/src' };
  const active = { ...operation('independent_read_file', 'active', 4, 'running'), path: 'private/active.txt' };
  const failed = operation('independent_search_text', 'failed', 4, 'failed');
  const write = operation('independent_write_file', 'write', 4);
  const rows = presentation.messageDisplayEntries({ content: '已核对。', operations: [read, search, listing, active, failed, write] });
  assert.deepEqual(rows.map(row => row.type === 'file-read-note' ? row.text : row.text ?? row.operation?.id ?? [row.type, ...row.entries.map(entry => entry.operation.id)]),
    ['已读取 a.js。', 'independent:advisor:search', '已核对。', '已查看目录 src。', ['steps', 'failed', 'write']]);
  assert.equal(rows[1].operation, search);
});

test('candidate diagnostics keep their original order around concise read notes', () => {
  const operations = [operation('independent_model_adapter', 'adapter'),
    operation('independent_skill_open', 'open'), { ...operation('independent_read_file', 'read'), path: 'src/index.js' },
    operation('independent_skill_search', 'search'), operation('independent_skill_open', 'failed', 0, 'failed'),
    operation('run_command', 'cmd')];
  const rows = presentation.messageDisplayEntries({ content: '', operations });
  assert.deepEqual(rows.map(row => row.text ?? row.operation?.id ?? [row.type, ...row.entries.map(entry => entry.operation.id)]),
    [['steps', 'adapter', 'open'], '已读取 index.js。', ['steps', 'search', 'failed', 'cmd']]);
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
  assert.match(record.detail, /2100.*1200/);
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
