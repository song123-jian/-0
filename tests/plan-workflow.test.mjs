import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { canImplementPlan } from '../src/lib/conversation-workflow.js';
import { inferWorkMode } from '../src/lib/work-mode-inference.js';
const require = createRequire(import.meta.url);
const { resolvePlanTurn } = require('../electron/chat-continuation.cjs');
const { implementationConfirmationContext, isClearlyReadOnlyRequest, requiresToolExecution } = require('../electron/chat-policy.cjs');

const original = { id: 'request', role: 'user', mode: 'plan', content: '修复保存功能，验证保存后重新打开仍生效。' };
const proposal = { id: 'proposal', role: 'assistant', mode: 'plan', content: '方案：修改保存逻辑，实际保存后重开验证。' };
const asksToStart = { ...proposal, content: proposal.content + '\n\n现在开始实施这版方案吗？' };
const asksAboutDirection = { ...proposal, content: proposal.content + '\n\n这个方向合适吗？' };
const questions = { id: 'details', role: 'assistant', mode: 'plan', content: '请提供项目目录和当前输入。' };

for (const prompt of ['修复保存功能，先给方案，等我确认', '先给方案，等我确认再改', '修改程序，等我确认后才动手', '先给方案，别动文件']) {
  test(`等待实施授权的表述保持只读 ${prompt}`, () => {
    assert.equal(inferWorkMode(prompt), 'plan');
    assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), true);
    assert.equal(requiresToolExecution(prompt, 'code'), false);
  });
}

test('a successful skill receipt keeps the original read-only plan available for confirmation', () => {
  const used = { ...proposal, operations: [{ name: 'skill_applied', status: 'succeeded' }] };
  const messages = [original, used];
  assert.equal(canImplementPlan({ messages }, proposal.id), true);
  const turn = resolvePlanTurn('实施下一步计划', 'code', messages, null, { explicitPlanMode: false });
  assert.equal(turn?.kind, 'confirmed');
  assert.equal(turn?.proposal?.id, proposal.id);
});

test('全部确认按编号步骤开始实施会绑定当前方案', () => {
  const turn = resolvePlanTurn('全部确认，按照以上12步开始实施', 'code', [original, proposal]);
  assert.equal(turn?.kind, 'confirmed');
  assert.equal(turn?.proposal?.id, proposal.id);
});

test('已有有效方案时，简短同意只承接明确的开工问题', () => {
  const approval = resolvePlanTurn('可以', 'answer', [original, asksToStart]);
  assert.equal(approval.kind, 'confirmed');
  assert.equal(approval.proposal.id, 'proposal');
  const context = implementationConfirmationContext('可以', 'code', [original, asksToStart]);
  assert.match(context, /修复保存功能/);
  assert.match(context, /实际保存后重开验证/);
  assert.equal(resolvePlanTurn('可以', 'answer', [original, asksAboutDirection]).kind, 'plan');
  assert.equal(resolvePlanTurn('这个方向可以，再把异常处理补一下', 'answer', [original, asksToStart]).kind, 'plan');
  assert.equal(resolvePlanTurn('把方案的测试步骤补充完整', 'code', [original, asksToStart]).kind, 'plan');
  assert.equal(resolvePlanTurn('可以吗？', 'code', [original, asksToStart]).kind, 'plan');
});

test('确认绑定选定的方案，保留原始需求和确认前的补充', () => {
  const refinement = { id: 'refinement', role: 'user', mode: 'plan', replyTo: { messageId: 'proposal' }, content: '补上空输入的验收。' };
  const newer = { ...proposal, id: 'newer', content: '更新方案：修改保存逻辑，重开验证，并测试空输入。' };
  const history = [original, proposal, refinement, newer];
  const approval = resolvePlanTurn('确认，按这版方案修改并验证', 'answer', history);
  assert.equal(approval.kind, 'confirmed');
  assert.equal(approval.proposal.id, 'newer');
  const context = implementationConfirmationContext('确认，按这版方案修改并验证', 'code', history);
  assert.match(context, /修复保存功能/);
  assert.match(context, /补上空输入的验收/);
  assert.match(context, /更新方案/);
  assert.equal(resolvePlanTurn('按这个做', 'code', history, { messageId: 'proposal' }).proposal.id, 'proposal');
});

test('实施推荐绑定实际方案标题，安全限制和排队仍优先', () => {
  const title = '表格工作台 + 按需展开详情';
  const recommendation = { ...proposal, mode: 'answer', content: `**推荐：${title}**\n\n1. 修改表格界面。\n2. 验证详情展开。` };
  const history = [{ ...original, mode: 'answer' }, recommendation];
  const prompt = `实施推荐：${title}方案`;
  assert.equal(inferWorkMode(prompt), 'code');
  assert.equal(resolvePlanTurn(prompt, 'code', history)?.kind, 'confirmed');
  assert.match(implementationConfirmationContext(prompt, 'code', history), /按需展开详情/);
  assert.equal(resolvePlanTurn(prompt, 'code', history, null, { queued: true })?.kind, 'clarify');
  assert.equal(resolvePlanTurn(prompt, 'code', [])?.kind, 'clarify');
  assert.equal(resolvePlanTurn('实施推荐：另一个不匹配的方案', 'code', history)?.kind, 'clarify');
  assert.notEqual(resolvePlanTurn(prompt + '，不要修改文件。', 'code', history)?.kind, 'confirmed');
  assert.equal(resolvePlanTurn(prompt, 'plan', history)?.kind, 'plan');
});

test('只读评审表格经“继续”后可被明确确认，并绑定回原始请求', () => {
  const request = { id: 'review-request', role: 'user', mode: 'answer', content: '请只读检查报价模块代码质量，给出合理修复建议和验收用例。' };
  const failed = { id: 'review-failed', role: 'assistant', mode: 'answer', content: '评审请求中断。', error: '受控模型请求中断。',
    operations: [{ name: 'read_file', status: 'succeeded', path: 'src/quote.cjs' }, { name: 'update_plan', status: 'succeeded' }] };
  const continued = { id: 'review-continue', role: 'user', mode: 'answer', content: '继续' };
  const report = { id: 'review-report', role: 'assistant', mode: 'answer', content: [
    '| 优先级 | 代码评审发现 | 建议 |',
    '| --- | --- | --- |',
    '| 高 | 保存失败后可能丢失原记录关联。 | 先生成并校验候选单据，成功后再替换报价来源和记录 ID。 |',
    '',
    '验收优先补齐三组用例',
    '1. 覆盖 30 条及 31 条记录，确认失败后 ID 和总数不变。',
    '2. 清空并刷新后，确认旧详情不会残留。',
  ].join('\n') };
  const history = [request, failed, continued, report];
  const prompt = '开始按现有方案实施';
  const turn = resolvePlanTurn(prompt, 'code', history);
  assert.equal(inferWorkMode(prompt), 'code');
  assert.equal(turn.kind, 'confirmed');
  assert.equal(turn.source.id, request.id);
  const context = implementationConfirmationContext(prompt, 'code', history, null, turn);
  assert.match(context, /只读检查报价模块代码质量/);
  assert.match(context, /保存失败后可能丢失原记录关联/);
  assert.match(context, /继续/);
  assert.equal(resolvePlanTurn(prompt, 'code', [request, { ...report, content: '建议修改保存逻辑并运行测试。' }]).kind, 'clarify');
  assert.equal(resolvePlanTurn(prompt, 'code', [request, { ...report, content: report.content.replace('验收优先补齐三组用例', '补充说明') }]).kind, 'clarify');
  assert.equal(resolvePlanTurn(prompt, 'code', history, null, { queued: true }).kind, 'clarify');
  assert.equal(resolvePlanTurn(prompt + '，但不要修改文件', 'code', history)?.kind, undefined);
  assert.equal(resolvePlanTurn(prompt, 'plan', history).kind, 'plan');
});

test('继续后的确认携带成功副作用作为历史证据，而不要求重放', () => {
  const request = { id: 'write-request', role: 'user', mode: 'code', content: '修复 src/quote.cjs 并运行测试。' };
  const interrupted = { id: 'write-interrupted', role: 'assistant', mode: 'code', content: '验证阶段中断。', error: '测试命令失败。',
    operations: [{ name: 'write_file', status: 'succeeded', path: 'src/quote.cjs' }, { name: 'run_command', status: 'failed', detail: '验证失败' }] };
  const continued = { id: 'write-continue', role: 'user', mode: 'code', content: '继续' };
  const plan = { id: 'write-plan', role: 'assistant', mode: 'answer', content: '实施方案：保留已经写入的修复，核对当前文件后重新运行 node tests/quote.test.cjs 验证。' };
  const history = [request, interrupted, continued, plan];
  const turn = resolvePlanTurn('按现有方案实施', 'code', history);
  assert.equal(turn.kind, 'confirmed');
  assert.equal(turn.source.id, request.id);
  const context = implementationConfirmationContext('按现有方案实施', 'code', history, null, turn);
  assert.match(context, /src\/quote\.cjs/);
  assert.match(context, /不得重放|不要重放|已成功/u);
});

test('找不到可实施方案时，确认词无法获得写入和命令权限', () => {
  for (const history of [[], [original, questions], [original, { ...proposal, cancelled: true }], [original, { ...proposal, resumable: true }],
    [{ ...original, mode: 'answer' }, { ...proposal, mode: 'answer', content: '缓存用于保存读取结果。' }]]) {
    const turn = resolvePlanTurn('按推荐实施', 'code', history);
    assert.equal(turn.kind, 'clarify');
    assert.equal(isClearlyReadOnlyRequest('按推荐实施', 'code', null, turn), true);
    assert.equal(requiresToolExecution('按推荐实施', 'code', turn), false);
    assert.equal(implementationConfirmationContext('按推荐实施', 'code', history), '');
  }
  assert.equal(resolvePlanTurn('可以', 'code', [original, asksToStart], null, { queued: true }).kind, 'clarify');
  assert.equal(resolvePlanTurn('按这个做', 'code', [original, proposal], { messageId: 'missing' }).kind, 'clarify');
  assert.equal(resolvePlanTurn('确认，按这个做', 'plan', [original, proposal]).kind, 'plan');
  assert.equal(canImplementPlan({ messages: [original, questions] }, questions.id), false);
  assert.equal(canImplementPlan({ messages: [original, { ...proposal, resumable: true }] }, proposal.id), false);
  assert.equal(canImplementPlan({ messages: [original, proposal, { id: 'compact', role: 'assistant', contextAction: true }] }, proposal.id), true);
});

test('明确的直接实施或先写步骤再实施保留现有路径', () => {
  for (const prompt of ['直接修复保存功能并验证', '修复程序，无需等我确认', '先给出方案，然后实施', '给出方案按照建议实施']) {
    assert.equal(inferWorkMode(prompt), 'code');
    assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), false);
    assert.equal(requiresToolExecution(prompt, 'code'), true);
    assert.equal(resolvePlanTurn(prompt, 'code', []), null);
  }
});

test('否定、评审和连续写在同一句中的等待要求优先于实施词', () => {
  for (const prompt of ['请先给方案并等待我确认', '先给方案我确认后再修改', '按这个做之前先审查方案，等我确认']) {
    assert.equal(inferWorkMode(prompt), 'plan', prompt);
    assert.equal(isClearlyReadOnlyRequest(prompt, 'code'), true, prompt);
  }
  assert.notEqual(resolvePlanTurn('不要按这个做', 'code', [original, proposal])?.kind, 'confirmed');
  assert.equal(isClearlyReadOnlyRequest('不要按这个做', 'code'), true);
  assert.equal(inferWorkMode('先给方案再修改代码并验证'), 'code');
});

test('新主题的计划不继承旧计划，历史旧回复不能接收简短同意', () => {
  const independent = { id: 'new-topic', role: 'user', mode: 'plan', content: '请给出侧边栏布局方案。' };
  const later = { ...proposal, id: 'layout', content: '布局方案：调整侧边栏尺寸并检查窄屏。' };
  const history = [original, asksToStart, independent, later];
  assert.equal(resolvePlanTurn('按这版方案实施', 'code', history).source.id, independent.id);
  assert.notEqual(resolvePlanTurn('可以', 'answer', history, { messageId: proposal.id })?.kind, 'confirmed');
  const edited = { ...proposal, role: 'assistant', mode: 'code', operations: [{ name: 'write_file', status: 'succeeded' }] };
  assert.equal(canImplementPlan({ messages: [original, edited] }, edited.id), false);
});
