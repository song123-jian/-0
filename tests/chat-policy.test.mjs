import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { inferWorkMode } from '../src/lib/work-mode-inference.js';
import { getChatOutput, selectChatOutput } from '../src/lib/chat-output.js';
const { requestToolsEnabled, goalInstruction, implementationProgressInstruction, continuationSource, isClearlyReadOnlyRequest, requiresToolExecution, replyMessageContext, safeHistory, desktopTaskIntent } = createRequire(import.meta.url)('../electron/chat-policy.cjs');

test('shared turn contract separates process and final without forcing reports on plain answers', () => {
  const { turnContractInstruction } = createRequire(import.meta.url)('../electron/chat-policy.cjs');
  for (const mode of ['code', 'plan', 'answer']) {
    const contract = turnContractInstruction({ mode, execution: true, readOnly: mode === 'plan',
      deliveryKind: mode === 'code' ? 'implementation' : mode });
    assert.match(contract, /执行过程与最终正文分开记录/);
    assert.match(contract, /不再次要求同一授权/);
    assert.match(contract, /不编造只读限制/);
    if (mode === 'answer') assert.doesNotMatch(contract, /方案交付/);
    else assert.match(contract, /方案交付/);
  }
});

test('normal requests automatically offer tools regardless of the obsolete execution preference', () => {
  for (const executionEnabled of [undefined, false, true]) {
    assert.equal(requestToolsEnabled({ executionEnabled }, { contextAccess: 'manual' }), true);
  }
});
test('chat-only and background requests never gain local tools', () => {
  assert.equal(requestToolsEnabled({ executionEnabled: true }, { contextAccess: 'chat-only' }), false);
  for (const requestKind of ['scheduled', 'subagent']) assert.equal(requestToolsEnabled({ requestKind, executionEnabled: true }), false);
});

test('explicit delivery in chat takes priority over the suggested Office output', () => {
  const output = getChatOutput('document');
  assert.equal(selectChatOutput({}, output).draftOutputKind, 'document');
  for (const draft of [
    '请起草盘点待办。直接在会话中交付四项内容。',
    '请仅在当前对话里给出正文。',
    '请起草一份回复。不要调用工具。',
  ]) {
    assert.equal(getChatOutput('document', draft), undefined, draft);
    assert.equal(inferWorkMode(draft), 'answer');
  }
  for (const draft of [
    '根据附件生成一个可编辑的 worklog.docx，并打开核对。',
    '生成 Word 文档。直接在会话中回复下载链接。',
  ]) assert.equal(getChatOutput('document', draft), output, draft);
});

test('a text-only Markdown request stays in chat even when it asks for code and steps', () => {
  const prompt = '这是纯对话测试。不要调用工具、联网或修改文件。\n## 代码生成\n写一段 Python 代码并给出三个检查步骤。';
  assert.equal(inferWorkMode(prompt), 'answer');
  assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), true);
  assert.equal(requiresToolExecution(prompt, 'code'), false);
  assert.equal(requestToolsEnabled({ prompt }, { contextAccess: 'full' }), false);
  assert.equal(requestToolsEnabled({ prompt: '继续' }, { contextAccess: 'full' }, { task: prompt }), false);
  assert.equal(requestToolsEnabled({ prompt: '请检查文件。不要联网或修改文件。' }, { contextAccess: 'full' }), true);
  assert.equal(requestToolsEnabled({ prompt: '请运行命令，完成后不要再调用工具。' }, { contextAccess: 'full' }), true);
});
test('revision and collaboration use only authorization from the current request', () => {
  for (const requestKind of ['revision', 'collaboration']) {
    assert.equal(requestToolsEnabled({ requestKind }), false);
    assert.equal(requestToolsEnabled({ requestKind, executionEnabled: false }), false);
    assert.equal(requestToolsEnabled({ requestKind, executionEnabled: true }), true);
  }
});
test('goals remain complete and never promise autonomous background execution', () => {
  assert.equal(goalInstruction('  '), '');
  assert.match(goalInstruction('完成计算程序'), /完成计算程序/);
  assert.match(goalInstruction('完成计算程序'), /不宣称在后台持续执行/);
  assert.ok(goalInstruction('文'.repeat(3000)).includes('文'.repeat(3000)));
});

test('implementation guidance calls for concrete progress updates and evidence-based closeout', () => {
  assert.equal(implementationProgressInstruction(false), '');
  const instruction = implementationProgressInstruction(true);
  assert.match(instruction, /关键阶段.*进展/);
  assert.match(instruction, /无编号二级标题“方案交付”“实施总结”“程序验收”“未完成”“验证结果”“实施下一步计划”/);
  assert.match(instruction, /独立列“交付状态”及末行“使用 Skill”/);
  assert.match(instruction, /“当前已核实状态”“目标运行链”和对象的“目标规则”/);
  assert.match(instruction, /失败、阻塞或未覆盖项/);
  assert.match(instruction, /实际工具结果/);
  assert.match(instruction, /完成时刻/);
  assert.equal(requiresToolExecution('有个问题需要修复，文字和文字中间所有的内容都要可以折叠展开', 'answer'), true);
  assert.equal(requiresToolExecution('这个问题需要修复吗？', 'answer'), false);
});

test('read-only questions use the selected model while implementation keeps independent review', () => {
  assert.equal(isClearlyReadOnlyRequest('为什么这段代码报错？', 'code'), true);
  assert.equal(isClearlyReadOnlyRequest('如何优化响应速度？', 'answer'), true);
  assert.equal(isClearlyReadOnlyRequest('为什么运行失败？请修复代码', 'answer'), false);
  assert.equal(isClearlyReadOnlyRequest('请评审附件并给出建议', 'answer'), true);
  assert.equal(isClearlyReadOnlyRequest('为什么报错？请修复代码', 'code'), false);
  assert.equal(isClearlyReadOnlyRequest('修改颜色', 'answer'), false);
  for (const prompt of ['请实施 continuation.js 并验证', '优化模式响应速度', '更新设置页面', '调整布局', '开发新功能', '制作安装包', '完成剩余任务']) {
    assert.equal(isClearlyReadOnlyRequest(prompt, 'answer'), false, prompt);
  }
  assert.equal(isClearlyReadOnlyRequest('写入报告', 'office'), false);
  assert.equal(isClearlyReadOnlyRequest('按计划执行', 'plan'), true);
});

test('code quality review respects a request not to modify project files', () => {
  const review = '检查一遍代码质量给出合理方案，只读取证，不要修改项目文件。';
  assert.equal(isClearlyReadOnlyRequest(review, 'answer'), true);
  assert.equal(requiresToolExecution(review, 'answer'), false);
  assert.equal(requiresToolExecution('检查代码质量并修改项目文件。', 'answer'), true);
});

test('desktop input intent opens app controls without classifying the task as a file modification', () => {
  const prompt = '请点击测试窗口的输入框，然后输入文字。';
  assert.deepEqual(desktopTaskIntent(prompt), { requested: true, interactive: true });
  assert.equal(isClearlyReadOnlyRequest(prompt, 'answer'), true, 'The file and command route retains read-only handling');
  for (const observation of ['查看当前窗口，列出按钮。', '请只截图查看目标窗口。', '如何点击目标窗口的按钮？', '查看 Windows 窗口，不要点击。']) {
    assert.deepEqual(desktopTaskIntent(observation), { requested: true, interactive: false }, observation);
  }
  assert.deepEqual(desktopTaskIntent('请修改 Windows 版程序的代码'), { requested: false, interactive: false });
});

test('referencing an already uploaded attachment does not request a new upload', () => {
  for (const prompt of ['请继续查看之前上传的图片。', '查看刚才已经附加的文件']) {
    assert.equal(isClearlyReadOnlyRequest(prompt, 'answer'), true);
    assert.equal(requiresToolExecution(prompt, 'answer'), false);
  }
  for (const prompt of ['请上传图片。', '请继续查看之前上传的图片，并上传到公网。', '请查看之前上传的图片，并修改项目文件']) {
    assert.equal(isClearlyReadOnlyRequest(prompt, 'answer'), false);
  }
});

test('stopped response retains partial text and real operations for continuation', () => {
  const source = { id: 'u1', role: 'user', content: '修复程序', mode: 'code', fileContext: '文件：a.js\n现有内容' };
  const interrupted = { id: 'a1', role: 'assistant', cancelled: true, content: '已定位问题', operations: [{ name: 'read_file', status: 'succeeded', path: 'a.js' }] };
  assert.equal(continuationSource('继续', [source, interrupted])?.task, '修复程序');
  const continued = { id: 'u2', role: 'user', content: '继续' };
  const stoppedAgain = { id: 'a2', role: 'assistant', cancelled: true, content: '已核对文件' };
  const repeated = continuationSource('继续', [source, interrupted, continued, stoppedAgain]);
  assert.equal(repeated?.task, '修复程序');
  assert.deepEqual(repeated?.interruptions.map(item => item.id), ['a1', 'a2']);
  assert.equal(continuationSource('继续', [source, { ...interrupted, cancelled: false }]), null);
  assert.equal(continuationSource('继续', [source, { role: 'user', content: '新消息' }]), null);
  assert.doesNotMatch(safeHistory([source, interrupted])[0].content, /文件：a.js/);
  const history = safeHistory([source, interrupted], { fileContextSourceId: source.id });
  assert.match(history[0].content, /文件：a.js/);
  assert.match(history[1].content, /已定位问题/);
  assert.match(history[1].content, /read_file · succeeded/);
  assert.match(history[1].content, /上次回答已停止/);
});

test('typed continue resumes an implementation explicitly deferred for permission and uses current access', () => {
  const source = { id: 'u1', role: 'user', content: '电脑端程序增加颜色切换功能，并保留报价字段单独复制。', mode: 'answer', executionEnabled: false };
  const handoff = { id: 'a1', role: 'assistant', content: '切到允许修改项目的模式后，发送「继续」，即可接着处理。' };
  const continuation = continuationSource('继续', [source, handoff]);

  assert.equal(continuation?.task, source.content);
  assert.equal(continuation?.permissionHandoff, true);
  assert.equal(continuation?.mode, 'code');
  assert.equal(inferWorkMode(source.content), 'code');
  assert.equal(inferWorkMode('界面颜色放在单据旁边，多增加几个颜色并加图标'), 'code');
  assert.equal(inferWorkMode('如何增加主题颜色？'), 'answer');
  assert.equal(isClearlyReadOnlyRequest(continuation.task, continuation.mode, continuation), false);
  assert.equal(requiresToolExecution(continuation.task, continuation.mode), true);
  const punctuatedTask = '电脑端程序增加颜色切换功能，并保留报价字段单独复制？';
  assert.equal(isClearlyReadOnlyRequest(punctuatedTask, continuation.mode), false);
  assert.equal(requiresToolExecution(punctuatedTask, continuation.mode), true);
  assert.equal(requestToolsEnabled({ executionEnabled: false }, { contextAccess: 'full' }, continuation), true);
  assert.equal(requestToolsEnabled({ executionEnabled: true }, { contextAccess: 'chat-only' }, continuation), false);
});

test('typed continue does not promote a read-only question or a generic completed answer', () => {
  const handoff = { id: 'a1', role: 'assistant', content: '切换到项目访问模式后，再发送「继续」。' };
  const question = { id: 'u1', role: 'user', content: '如何增加主题颜色？', mode: 'answer', executionEnabled: false };
  const completed = { id: 'a2', role: 'assistant', content: '以上是主题颜色的可选建议。' };
  assert.equal(continuationSource('继续', [question, handoff]), null);
  assert.equal(continuationSource('继续', [question, completed]), null);
});

test('stopped implementation resumes under current access without changing read-only classification', () => {
  const source = { id: 'u1', role: 'user', content: '修复程序文件', mode: 'code', executionEnabled: false };
  const stopped = { id: 'a1', role: 'assistant', cancelled: true, content: '已定位问题' };
  const continuation = continuationSource('继续', [source, stopped]);
  assert.equal(requestToolsEnabled({}, { contextAccess: 'full' }, continuation), true);
  assert.equal(isClearlyReadOnlyRequest('如何修复程序文件？', 'answer'), true);
  assert.equal(requestToolsEnabled({}, { contextAccess: 'chat-only' }, continuation), false);

  const question = { id: 'u2', role: 'user', content: '如何增加主题颜色？', mode: 'answer', executionEnabled: false };
  const stoppedQuestion = continuationSource('继续', [question, { id: 'a2', role: 'assistant', cancelled: true }]);
  assert.equal(stoppedQuestion?.mode, 'answer');
  assert.equal(isClearlyReadOnlyRequest(stoppedQuestion?.task, stoppedQuestion?.mode, stoppedQuestion), true);
  assert.equal(requiresToolExecution(stoppedQuestion?.task, stoppedQuestion?.mode), false);
});

test('in-place continuation preserves the interrupted work mode despite implementation wording', () => {
  for (const mode of ['answer', 'plan', 'code', 'office']) {
    const source = { id: 'u1', role: 'user', content: '请修复程序文件', mode };
    const stopped = { id: 'a1', role: 'assistant', cancelled: true, mode };
    assert.equal(continuationSource('', [source, stopped], stopped.id)?.mode, mode);
    assert.equal(continuationSource('继续', [source, stopped])?.mode, mode);
    assert.equal(continuationSource('继续', [source, { ...stopped, mode: undefined }])?.mode, mode);
    assert.equal(continuationSource('继续', [{ ...source, mode: 'code' }, stopped])?.mode, mode);
    if (mode === 'plan') {
      const resume = continuationSource('继续', [source, stopped]);
      assert.equal(isClearlyReadOnlyRequest(resume.task, resume.mode, resume), true);
      assert.equal(requiresToolExecution(resume.task, resume.mode), false);
    }
  }
});

test('continuation history avoids repeating candidate payloads while keeping file evidence', () => {
  const messages = [{ role: 'assistant', content: '部分回答', cancelled: true, operations: [
    { name: 'candidate_scores', status: 'succeeded', detail: '候选达标', output: 'large-ranking-payload' },
    { name: 'read_file', status: 'succeeded', path: 'a.js', output: 'actual-file-evidence' },
  ] }];
  const content = safeHistory(messages, { compactReviewOutputs: true })[0].content;
  assert.doesNotMatch(content, /large-ranking-payload/);
  assert.match(content, /candidate_scores · succeeded · 候选达标/);
  assert.match(content, /actual-file-evidence/);
});

test('a fresh read-only code review keeps decisions and file evidence without resending stale tool bodies', () => {
  const body = '38: important evidence\n' + 'OLD-RAW '.repeat(9000);
  const messages = [{ id: 'user', role: 'user', content: 'Keep current keyboard behavior' },
    { id: 'reply', role: 'assistant', content: 'Check the quote delegate and test ordering', operations: [
      { name: 'read_file', status: 'succeeded', path: 'quote_delegate.py', detail: 'Lines 38-98', output: body },
      { name: 'search_text', status: 'succeeded', path: 'tests/', output: 'tests/test_qt.py:12: verify_path\n' + body },
      { name: 'run_command', status: 'succeeded', detail: 'Run existing tests', exitCode: 0, output: '3 tests passed' },
    ] }];
  const projected = safeHistory(messages, { leanReview: true });
  assert.equal(projected[0].content, messages[0].content);
  assert.ok(projected[1].content.length < 4096);
  for (const text of ['quote_delegate.py', 'Lines 38-98', 'tests/test_qt.py:12:', '3 tests passed', 'Check the quote delegate']) {
    assert.ok(projected[1].content.includes(text), text);
  }
  assert.match(safeHistory(messages)[1].content, /OLD-RAW /);
  assert.equal(messages[1].operations[0].output, body);
});

test('explicit implementation and plan execution require tool action', () => {
  for (const prompt of ['按上述方案实施', '给出方案按照建议实施', '修复这个异常', '重新构建程序', '请实施文件修改', '请落实这个功能', '[验收] 请实施 continuation.js 并验证']) assert.equal(requiresToolExecution(prompt, 'code'), true, prompt);
  assert.equal(isClearlyReadOnlyRequest('请给出实施方案和步骤', 'code'), true);
  assert.equal(requiresToolExecution('请给出实施方案和步骤', 'code'), false);
  assert.equal(requiresToolExecution('请只解释如何实施', 'answer'), false);
  assert.equal(requiresToolExecution('写一封邮件', 'office'), false);
  assert.equal(requiresToolExecution('按计划执行', 'plan'), false);
});

test('a direct request for a supplementary artifact enables execution within the current permission mode', () => {
  for (const prompt of ['请继续当前任务，补一份 Markdown 说明。', '再补一份 PDF 报告。', '请补写一份 DOCX 文档。']) {
    assert.equal(isClearlyReadOnlyRequest(prompt, inferWorkMode(prompt)), false, prompt);
    assert.equal(requiresToolExecution(prompt, inferWorkMode(prompt)), true, prompt);
    assert.equal(isClearlyReadOnlyRequest(prompt, 'plan'), true, prompt);
    assert.equal(requestToolsEnabled({ prompt }, { contextAccess: 'chat-only' }), false, prompt);
  }
  for (const prompt of [
    '如何补一份 Markdown 说明？',
    '请解释一下“补一份 Markdown 说明”的意思。',
    '请补一份 Markdown 说明，直接在聊天中回复。',
    '请补一份 Markdown 说明，等待我确认后再执行。',
    '请补一份 Markdown 说明，不要修改文件。',
    '请补一份 Markdown 说明，不要调用工具。',
  ]) {
    assert.equal(isClearlyReadOnlyRequest(prompt, inferWorkMode(prompt)), true, prompt);
    assert.equal(requiresToolExecution(prompt, inferWorkMode(prompt)), false, prompt);
  }
});

test('explicit command requests require an actual tool action while explanations and read-only limits do not', () => {
  for (const prompt of ['请运行命令给 resume-main.txt 追加一行，并完成剩余修改和核验。', '运行命令 node --version', '请帮我执行一下命令：node verify.cjs']) {
    assert.equal(requiresToolExecution(prompt, 'answer'), true, prompt);
  }
  for (const prompt of ['请只解释如何运行命令', '如何运行命令？', '请说明运行命令的作用', '请运行命令，等待我确认后再执行']) {
    assert.equal(requiresToolExecution(prompt, 'answer'), false, prompt);
  }
  assert.equal(requiresToolExecution('请运行命令 node --version', 'plan'), false);
});

test('reply context resolves the original message and rejects missing targets', () => {
  const history = [{ id: 'u1', role: 'user', content: '修复文件' }, { id: 'a1', role: 'assistant', content: '先检查原实现' }];
  assert.match(replyMessageContext({ messageId: 'a1' }, history), /先检查原实现/);
  assert.equal(replyMessageContext({ messageId: 'missing' }, history), '');
  assert.equal(replyMessageContext(null, history), '');
});


test('explicit continuation anchors the last stopped turn without a user prompt', () => {
  const source = { id: 'u1', role: 'user', content: '修复程序' };
  const initial = { id: 'a1', role: 'assistant', cancelled: true };
  const stopped = { id: 'a2', role: 'assistant', resumable: true };
  const messages = [source, initial, stopped];
  const resumed = continuationSource('', messages, stopped.id);
  assert.equal(resumed?.task, source.content);
  assert.deepEqual(resumed.interruptions.map(item => item.id), ['a1', 'a2']);
  assert.equal(continuationSource('', messages, initial.id), null);
  assert.equal(continuationSource('', [...messages, { ...stopped, pending: true }], stopped.id), null);
  assert.equal(continuationSource('', [{ ...source, content: '', attachments: [{ name: 'fixture.txt' }] }, stopped], stopped.id)?.task, '请查看这些附件。');
});

test('execution evidence separates test-only and command-only requests from modification work', () => {
  const { toolActionRequirement } = createRequire(import.meta.url)('../electron/chat-task-intent.cjs');
  for (const prompt of ['请执行项目测试，用语法检查核验项目脚本并报告结果。', '请运行项目测试并报告结果。']) {
    assert.equal(toolActionRequirement(prompt, 'code'), 'verify', prompt);
  }
  for (const prompt of ['运行命令 node --version', '请帮我执行一下命令：node verify.cjs']) {
    assert.equal(toolActionRequirement(prompt, 'answer'), 'command', prompt);
  }
  for (const prompt of ['按方案实施并运行测试', '修改代码并执行测试', '执行项目测试然后部署程序', '执行测试并提交代码',
    '请运行命令给 resume-main.txt 追加一行，并完成剩余修改和核验。', '请执行项目测试，失败时修复代码']) {
    assert.equal(toolActionRequirement(prompt, 'code'), 'write', prompt);
  }
  assert.equal(toolActionRequirement('请执行项目测试', 'code', { kind: 'confirmed' }), 'write');
  assert.equal(toolActionRequirement('请只解释如何执行项目测试', 'answer'), 'write');
});
