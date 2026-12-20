import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { answerForCopy } from '../src/lib/delivery-report.js';
import { formatMessageClock, messageContentParts, messageDisplayEntries, messageProgressLabel, messageProgressState, messageTranscript, operationSummary, rebaseOperationOffsets, recordMessageOperation, settledTiming } from '../src/lib/message-presentation.js';

test('silent model phases and operation summaries name observed activity without misleading status', () => {
  const model = { id: 'candidate', name: 'independent_model', title: '模型2 · 生成候选', status: 'succeeded' };
  const [row] = messageDisplayEntries({ runtimeNarrative: true, content: '', operations: [model] });
  assert.equal(row.operation, model);
  assert.equal(operationSummary(row.operation).caption, '模型2 · 生成候选');
  assert.deepEqual(operationSummary({ name: 'read_file', status: 'succeeded', path: 'src\\entry.cjs' }),
    { caption: '读取了文件', preview: 'entry.cjs' });
  assert.deepEqual(operationSummary({ name: 'run_command', status: 'succeeded', exitCode: 0 }),
    { caption: '已运行', preview: '' });
});

test('message progress distinguishes active, failed, cancelled, and complete states', () => {
  assert.equal(messageProgressState({ pending: true }), 'running');
  assert.equal(messageProgressState({ pending: false, error: '请求失败' }), 'failed');
  assert.equal(messageProgressState({ pending: false, cancelled: true }), 'cancelled');
  assert.equal(messageProgressState({ pending: false }), 'complete');
});

test('command summaries keep a concise target through running, success and failure without copying arguments', () => {
  const operation = { id: 'verify', name: 'run_command', progressTarget: '项目目录', detail: 'node .\\verify.cjs --token SAMPLE_NOT_FOR_SUMMARY' };
  const running = { ...operation, status: 'running' };
  const content = '先运行本机校验。';
  const turn = { pending: true, phase: 'tool', runtimeNarrative: true, content, operations: [{ ...running, contentOffset: content.length }] };
  const [prose, command] = messageDisplayEntries(turn);
  assert.equal(prose.text, content);
  assert.equal(command.operation.id, 'verify');
  assert.equal(operationSummary(command.operation).caption, '正在运行命令');
  assert.deepEqual(operationSummary(running), { caption: '正在运行命令', preview: 'node verify.cjs' });
  assert.deepEqual(operationSummary({ ...operation, status: 'succeeded', exitCode: 0 }), { caption: '已运行', preview: 'node verify.cjs' });
  assert.deepEqual(operationSummary({ ...operation, status: 'failed', exitCode: 2 }), { caption: '命令执行失败', preview: 'node verify.cjs' });
  assert.equal(operationSummary({ ...running, detail: 'node -e "SAMPLE_NOT_FOR_SUMMARY"' }).preview, 'node');
  assert.equal(operationSummary({ ...running, detail: '$env:TOKEN="SAMPLE_NOT_FOR_SUMMARY"; node verify.cjs' }).preview, '项目目录');
  assert.equal(operationSummary({ ...running, detail: 'Get-Content -LiteralPath "C:/secret/sample.txt"' }).preview, 'Get-Content');
});

test('settling a response stores a stable completion timestamp alongside its elapsed duration', () => {
  const settledAt = Date.UTC(2026, 10, 27, 14, 7, 2);
  const timing = settledTiming({ pending: true, startedAt: settledAt - 49 * 60_000 - 2_000 }, settledAt);
  assert.equal(timing.finishedAt, new Date(settledAt).toISOString());
  assert.equal(timing.elapsedMs, 49 * 60_000 + 2_000);
  assert.match(formatMessageClock(Date.parse(timing.finishedAt)), /^\d{2}:\d{2}$/);
  assert.equal(messageProgressState({ ...timing, pending: false }), 'complete');
});

test('the final boundary at the end means no final answer was produced', () => {
  const content = '已读取文件，仍在等待结果。';
  assert.deepEqual(messageContentParts({ content, finalContentOffset: content.length }), { activity: content, answer: '' });
  assert.deepEqual(messageContentParts({ content, finalContentOffset: 0 }), { activity: '', answer: content });
  assert.deepEqual(messageContentParts({ content, cancelled: true }), { activity: '', answer: content });
});

test('mixed operations retain order and identity as prose arrives', () => {
  const opening = '先核对项目。';
  const operations = [item('command', opening.length), item('read', opening.length, 'read_file'),
    item('skill', opening.length, 'skill_use'), item('compact', opening.length, 'context_compaction'),
    { ...item('failure', opening.length, 'register_implementation_plan'), status: 'failed' }];
  const live = messageDisplayEntries({ content: opening, operations: operations.slice(0, 2), pending: true });
  const complete = messageDisplayEntries({ content: opening + '\n\n核对结果。', operations });
  assert.deepEqual(complete.map(row => row.type), ['text', 'steps', 'operation', 'operation', 'text']);
  assert.deepEqual(complete.flatMap(row => row.entries?.map(entry => entry.operation) || row.operation || []), operations);
  assert.equal(live[1].entries[0].operation.id, complete[1].entries[0].operation.id);
});

test('live progress uses the current request and authorized tool target without exposing raw input', async () => {
  const view = await import('../src/lib/message-presentation.js');
  const start = { content: '', pending: true, phase: 'preparing' };
  assert.match(view.messageProgressLabel(start) || '', /准备.*对话/);
  let turn = view.applyTranscriptPhase(start, { phase: 'waiting', round: 1 });
  assert.match(view.messageProgressLabel(turn), /已提交.*回复或操作/);
  turn = view.applyTranscriptOperation(turn, { id: 'read', name: 'read_file', status: 'running', detail: 'unauthorized/private/file.txt' });
  assert.equal(view.messageProgressLabel(turn), '正在读取文件');
  turn = view.applyTranscriptOperation(turn, { id: 'read', status: 'running', progressTarget: 'fixture.txt' });
  assert.equal(view.messageProgressLabel(turn), '正在读取文件：fixture.txt');
  turn = view.applyTranscriptOperation(turn, { id: 'read', status: 'succeeded' });
  assert.match(view.messageProgressLabel(turn), /已完成.*结果/);
  turn = view.applyTranscriptOperation(turn, { id: 'directory', name: 'list_directory', status: 'running', path: 'C:/private/project/docs/' });
  assert.equal(view.messageProgressLabel(turn), '正在查看目录：docs');
  turn = view.applyTranscriptOperation(turn, { id: 'directory', status: 'succeeded' });
  turn = view.applyTranscriptOperation(turn, { id: 'path', name: 'inspect_path', status: 'running', path: 'C:/private/project/docs/summary.json' });
  assert.equal(view.messageProgressLabel(turn), '正在检查路径：summary.json');
  turn = view.applyTranscriptOperation(turn, { id: 'path', status: 'succeeded' });
  turn = view.applyTranscriptPhase(turn, { phase: 'waiting', round: 2 }, 1000);
  turn = view.applyTranscriptOperation(turn, { id: 'diagnostic', name: 'network_transport', status: 'succeeded' });
  assert.match(view.messageProgressLabel(turn), /第 2 轮.*下一步/);
  assert.doesNotMatch(view.messageProgressLabel(turn), /private/);
  assert.equal(view.modelWaitElapsedMs(turn, 2400), 1400);
  assert.equal(view.showTranscriptProgress(turn), true);
});

test('the current text stream, not an older paragraph, takes over the live status', async () => {
  const view = await import('../src/lib/message-presentation.js');
  const turn = view.applyTranscriptPhase({ content: '已有正文', pending: true, phase: 'waiting' }, { phase: 'streaming', round: 2 });
  assert.equal(view.showTranscriptProgress(turn), true);
  assert.equal(view.showTranscriptProgress({ ...turn, content: turn.content + '\n\n' }), true);
  assert.equal(view.showTranscriptProgress({ ...turn, content: turn.content + '\n\n新正文' }), false);
  assert.equal(view.showTranscriptProgress({ ...turn, inputQuestion: { id: 'answer' } }), false);
});

test('live progress reports the recorded active plan step and clearing a draft keeps operation anchors', async () => {
  const { currentPlanStep, formatCompletionTime, replaceTranscriptDraft } = await import('../src/lib/message-presentation.js');
  const plan = { id: 'plan', plan: [{ text: '校验写入内容', status: 'in_progress' }], status: 'succeeded', contentOffset: 2 };
  const message = { content: '开场\n\n过期正文', pending: true, phase: 'waiting', operations: [plan, item('retry', 6)] };
  assert.equal(currentPlanStep(message), '校验写入内容');
  assert.equal(currentPlanStep({ ...message, phase: 'steering' }), '');
  assert.equal(currentPlanStep({ ...message, pending: false }), '');
  const updated = replaceTranscriptDraft(message, '开场');
  assert.equal(updated.content, '开场');
  assert.deepEqual(updated.operations.map(operation => operation.contentOffset), [2, 2]);
  assert.equal(updated.operations[0], plan);
  const time = new Date(2026, 10, 27, 17, 4, 2);
  assert.equal(formatCompletionTime(time, time), '17:04:02');
  assert.equal(formatCompletionTime(time, new Date(2026, 10, 28)), '2026年11月27日 17:04:02');
});

test('completed progress is compact and recorded commentary is separated from the final answer', () => {
  const styles = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const events = fs.readFileSync(new URL('../src/components/transcript-events.css', import.meta.url), 'utf8');

  assert.match(styles, /--transcript-event-size:[^;{}]*var\(--chat-output-font-size, 14px\)/);
  assert.match(styles, /\.assistant-transcript > \.message-progress\s*\{[^{}]*font-size:\s*var\(--transcript-event-size\)/);
  assert.match(events, /\.transcript-disclosure\s*\{[^{}]*font-size:\s*var\(--transcript-event-size, inherit\)/);
  assert.deepEqual(messageContentParts({ content: '过程\n\n答复', finalContentOffset: 4 }), { activity: '过程', answer: '答复' });
  assert.deepEqual(messageContentParts({ content: '旧记录保留全文' }), { activity: '', answer: '旧记录保留全文' });
});

const item = (id, contentOffset, name = 'run_command') => ({ id, contentOffset, name, status: 'succeeded' });
const order = (message) => messageTranscript(message).map(entry => entry.type === 'text' ? entry.text : entry.operation.id);

test('a legacy streamed preface is kept in activity and excluded from both the report and clipboard', () => {
  const activity = '已阅读AGENTS.md文档。\r\n我先核对项目，再验证改动。';
  const answer = '## 方案交付\r\n正文\r\n\r\n## 验证结果\r\n通过';
  const content = activity + '\r\n\r\n' + answer;
  const source = { role: 'assistant', content, finalContentOffset: 0, delivery: { kind: 'implementation' },
    operations: [item('read', activity.length, 'read_file'), item('check', activity.length)] };
  for (const message of [source, { ...source, finalContentOffset: undefined }, JSON.parse(JSON.stringify(source))]) {
    assert.deepEqual(messageContentParts(message), { activity, answer });
    assert.equal(answerForCopy(message), answer);
    assert.deepEqual(messageDisplayEntries(message).map(row => row.type === 'text' ? [row.final, row.text] : row.type),
      [[false, activity], 'steps', [true, answer]]);
  }
  assert.equal(answerForCopy({ ...source, role: 'user' }), content);
  assert.equal(answerForCopy({ ...source, pending: true }), '');
  for (const state of [{ cancelled: true }, { error: '中断' }]) assert.equal(answerForCopy({ ...source, ...state }), content);
  assert.equal(source.finalContentOffset, 0);
});

test('delivery boundaries protect examples, ordinary text, explicit offsets and an empty final response', () => {
  const source = { role: 'assistant', finalContentOffset: 0, delivery: { kind: 'implementation' } };
  for (const content of ['引言\n\n~~~md\n## 方案交付\n~~~\n示例说明', '引言\n\n    ## 方案交付\n缩进示例',
    '先核对。\n\n## 方案交付方式\n正文', '引言\n\n## 方案交付\n', '引言\n\n> ## 方案交付\n示例']) {
    assert.deepEqual(messageContentParts({ ...source, content }), { activity: '', answer: content });
  }
  const prefix = '先核对。\n\n';
  const answer = '重要引言\n\n## 方案交付\n正文';
  const content = prefix + answer;
  assert.equal(answerForCopy({ ...source, content, finalContentOffset: prefix.length }), answer);
  assert.equal(answerForCopy({ ...source, content, finalContentOffset: content.length }), '');
  assert.equal(answerForCopy({ role: 'assistant', content }), content);
});

test('operations anchor to their first event while status and output keep updating', () => {
  const first = recordMessageOperation({ content: '先检查' }, { id: 'first', name: 'read_file', status: 'running' });
  const second = recordMessageOperation({ content: '先检查\n\n再处理', operations: first }, item('second', 0));
  const operations = recordMessageOperation({ content: '先检查\n\n再处理\n\n完成', operations: second }, { id: 'first', status: 'succeeded', output: '已读取' });
  assert.equal(operations[0].contentOffset, '先检查'.length);
  assert.equal(operations[0].output, '已读取');
  assert.deepEqual(order({ content: '先检查\n\n再处理\n\n完成', operations, pending: true }), ['先检查', 'first', '再处理', 'second', '完成']);
  assert.equal(first[0].status, 'running');
});

test('a continuation keeps a single Markdown block and old histories keep their prose and operations', () => {
  const code = '```js\nconst marker = 1;\n```';
  assert.deepEqual(order({ content: code, operations: [item('resume', 12, 'response_continue')] }), ['resume', code]);
  assert.deepEqual(order({ content: '过程\n\n答复', finalContentOffset: 4, operations: [item('old')] }), ['过程', 'old', '答复']);
  assert.deepEqual(order({ content: '旧记录', operations: [item('old'), item('invalid', 200)] }), ['old', 'invalid', '旧记录']);
});

test('removing repeated text rebases anchors before, inside, and after omitted text', () => {
  const operations = [item('first', 0), item('second', 4), item('third', 10), item('old')];
  const rebased = rebaseOperationOffsets(operations, [[2, 5], [6, 9]]);
  assert.deepEqual(rebased.map(operation => operation.contentOffset), [0, 2, 4, undefined]);
  assert.deepEqual(operations.map(operation => operation.contentOffset), [0, 4, 10, undefined]);
});


test('leading warnings stay visible and interleaved failures stay ordered inside the step disclosure', () => {
  const commentary = '我会先核对项目资料。';
  const answer = '已整理出三个建议。';
  const content = `${commentary}\n\n${answer}`;
  const team = { ...item('team', 0, 'independent_models'), status: 'running' };
  const operations = [
    item('skill', 0, 'skill_use'),
    { ...item('compaction', 0, 'context_compaction'), status: 'failed' },
    team,
    { ...item('model-1', 0, 'independent_model'), status: 'running' },
    item('adapter', 0, 'independent_model_adapter'),
    item('read', 0, 'independent_read_file'),
    item('search', 0, 'independent_search_text'),
    item('transport', 0, 'independent_network_transport'),
    item('command', commentary.length),
    { ...item('warning', commentary.length, 'independent_model'), status: 'failed' },
  ];
  const entries = messageDisplayEntries({ content, operations, finalContentOffset: commentary.length });
  assert.deepEqual(entries.map(entry => entry.type), ['operation', 'operation', 'steps', 'text', 'steps', 'text']);
  const [setup, compaction, activity, before, gap, after] = entries;
  const [command, warning] = gap.entries;
  assert.equal(setup.operation.id, 'skill');
  assert.equal(compaction.operation.id, 'compaction');
  assert.deepEqual(activity.entries.map(entry => entry.operation.id), ['team', 'model-1', 'adapter', 'read', 'search', 'transport']);
  assert.equal(activity.entries[0].operation, team);
  assert.deepEqual([before.text, command.operation.id, warning.operation.id, after.text, after.final],
    [commentary, 'command', 'warning', answer, true]);
});

test('ordinary inspection and actionable results keep their existing placement', () => {
  const operations = [item('read', 0, 'read_file'), item('search', 0, 'search_text'),
    item('edit', 0, 'edit_file'), { ...item('screenshot', 0, 'browser_screenshot'), screenshot: { path: 'saved', dataUrl: 'data:image/png;base64,AAAA' } }];
  const entries = messageDisplayEntries({ content: '答复', operations });
  assert.deepEqual(entries.map(entry => entry.type), ['steps', 'operation', 'text']);
  assert.deepEqual(entries[0].entries.map(entry => entry.operation), operations.slice(0, 3));
  assert.equal(entries[1].operation, operations[3]);
});


test('compaction warning exposes the fallback without claiming success or hiding the failure', () => {
  const operation = { name: 'context_compaction', status: 'failed', title: '上下文压缩失败', detail: '已保留原聊天，本次使用容量保护继续。' };
  assert.deepEqual(operationSummary(operation), { caption: operation.title, preview: '' });
  assert.deepEqual(operationSummary({ ...operation, detail: undefined }), { caption: operation.title, preview: '' });
  assert.deepEqual(operationSummary({ ...operation, title: '上下文已自动压缩', status: 'succeeded' }), { caption: '上下文已自动压缩', preview: '' });
});


test('transcript shows preparation and opens compaction details without duplicating their text', async () => {
  const { showTranscriptProgress, operationDetail } = await import('../src/lib/message-presentation.js');
  assert.equal(showTranscriptProgress({ pending: true }), true);
  assert.equal(showTranscriptProgress({ pending: true, phase: 'preparing' }), true);
  assert.equal(showTranscriptProgress({ pending: true, phase: 'compacting' }), true);
  const failure = { name: 'context_compaction', status: 'failed', title: '上下文压缩失败', detail: '已保留原聊天和已有摘要；容量保护允许时继续，仍超限则停止本次请求。' };
  assert.equal(operationSummary(failure).preview, '');
  assert.equal(operationDetail(failure), '未生成新摘要。已保留原聊天和已有摘要。');
  const read = { name: 'read_file', status: 'failed', detail: 'C:/项目 资料/说明.md', path: 'C:\\项目 资料\\说明.md' };
  assert.equal(operationDetail(read), '');
});


test('stopping leaves streamed text, completed operations and elapsed time in the transcript', async () => {
  const { settleChatItemTurn } = await import('../src/lib/chat-item-projection.js');
  const finishedAt = '2026-12-17T18:00:00.000Z';
  const source = { id: 'cancelled', pending: true, content: '已收到的一段回复', startedAt: Date.parse(finishedAt) - 1200,
    operations: [{ id: 'done', status: 'succeeded', contentOffset: 5 }, { id: 'open', status: 'running', contentOffset: 8 }] };
  const snapshot = settleChatItemTurn(source, { outcome: 'cancelled', finishedAt, elapsedMs: 1200 });
  assert.equal(snapshot.content, source.content);
  assert.equal(snapshot.elapsedMs, 1200);
  assert.equal(snapshot.finishedAt, finishedAt);
  assert.equal(snapshot.pending, false);
  assert.equal(snapshot.cancelled, true);
  assert.equal(messageProgressLabel(snapshot), '你已停止，已用时');
  assert.equal(messageProgressLabel({ cancelled: true, stoppedAfter: 6 }), '你已停止，已用时');
  assert.equal(messageProgressLabel({ cancelled: true }), '你已停止');
  assert.equal(messageProgressLabel({ cancelled: true, stoppedAfter: null }), '你已停止');
  assert.deepEqual(snapshot.operations, [source.operations[0], { ...source.operations[1], status: 'cancelled', endedAt: finishedAt }]);
});
