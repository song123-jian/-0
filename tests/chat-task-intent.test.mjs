import test from 'node:test';
import assert from 'node:assert/strict';
import { inferWorkMode } from '../src/lib/work-mode-inference.js';
import { resolvePlanTurn, canImplementPlan, IMPLEMENT_PLAN_PROMPT } from '../src/lib/conversation-workflow.js';
import { isClearlyReadOnlyRequest, requiresToolExecution } from '../electron/chat-task-intent.cjs';

const request = { id: 'u', role: 'user', mode: 'plan', content: '根据成熟的案例和 想象针对程序 给出 全面优化方案？' };
const proposal = { id: 'a', role: 'assistant', mode: 'plan', content: '## 方案交付\n## 实施下一步计划\n1. 修改界面\n2. 验证程序\n## 交付状态\n**交付使用（只读方案）**' };
const history = [request, proposal];
const approval = '实施下一步计划确认授权';
const operation = command => ({ name: 'run_command', status: 'succeeded', command, detail: command });
const reply = { messageId: proposal.id };
const resolve = (prompt, messages = history, options = {}) => resolvePlanTurn(prompt, 'plan', messages, null, { explicitPlanMode: false, ...options });

test('a natural-language request for a full optimization plan stays read-only even with a program keyword', () => {
  assert.equal(inferWorkMode(request.content), 'plan');
  assert.equal(isClearlyReadOnlyRequest(request.content, 'code'), true);
  assert.equal(requiresToolExecution(request.content, 'code'), false);
  assert.equal(resolvePlanTurn(request.content, 'code', []).kind, 'plan');
});

for (const [prompt, scope] of [[approval, ''], ['全部确认，按照以上12步开始实施', ''], ['**确认** 1-9实施授权', '1-9'], ['仅执行第1步', '第1步'], [IMPLEMENT_PLAN_PROMPT, '']]) {
  test('automatic planning mode honors explicit approval and its scope ' + prompt, () => {
    assert.equal(inferWorkMode(prompt), 'code');
    const turn = resolve(prompt);
    assert.equal(turn?.kind, 'confirmed');
    assert.equal(turn.scope, scope);
    assert.equal(turn.proposal, proposal);
    assert.equal(requiresToolExecution(prompt, 'code', turn), true);
    assert.equal(resolve(prompt, history, { explicitPlanMode: true }).kind, 'plan');
    assert.equal(resolve(prompt, history, { queued: true }).kind, 'clarify');
    assert.equal(resolve(prompt, []).kind, 'clarify');
  });
}

test('negations, hypothetical approvals and quoted examples grant no authority', () => {
  for (const prompt of ['暂不实施下一步计划', '实施下一步计划确认授权？', '确认 1-9实施授权，先不要执行', '只解释“实施下一步计划确认授权”', '不要按原方案实施']) {
    assert.notEqual(resolve(prompt)?.kind, 'confirmed', prompt);
    assert.equal(requiresToolExecution(prompt, inferWorkMode(prompt)), false, prompt);
  }
});

test('proposal with read or verification commands remains implementable, unknown scripts and writes do not', () => {
  for (const command of ['Get-Content README.md', 'rg 优化 src', 'node --test tests/a.test.mjs']) {
    assert.equal(canImplementPlan({ messages: [request, { ...proposal, operations: [operation(command)] }] }, proposal.id), true, command);
  }
  for (const patch of [{ operations: [operation('node change.cjs')] }, { operations: [operation('Set-Content x y')] }, { fileChanges: { id: 'changes' } }]) {
    assert.equal(canImplementPlan({ messages: [request, { ...proposal, ...patch }] }, proposal.id), false);
  }
});

test('a successful read-only lookup with a leading sequencing word keeps the original plan available', () => {
  for (const prompt of ['查看项目文件 seed.md，不修改文件。', '先查看项目文件 seed.md，不修改文件。', '我先查询 seed.md，不改动文件。']) {
    const lookup = { id: 'u2', role: 'user', content: prompt };
    const result = { id: 'a2', role: 'assistant', content: '已查询文件，内容未修改。',
      operations: [{ name: 'read_file', status: 'succeeded', path: 'seed.md' }] };
    const messages = [...history, lookup, result];
    assert.equal(canImplementPlan({ messages }, proposal.id), true, prompt);
    const turn = resolve(approval, messages);
    assert.equal(turn?.kind, 'confirmed', prompt);
    assert.equal(turn.proposal, proposal, prompt);
  }
});

test('repeated read-only plan replies after approval retain the original proposal and requirements', () => {
  const user = { id: 'u2', role: 'user', mode: 'plan', content: approval, replyTo: reply };
  const repeated = { ...proposal, id: 'a2', content: '方案：继续确认是否修改界面。' };
  const messages = [...history, user, repeated, { ...user, id: 'u3' }, { ...repeated, id: 'a3', content: '尚未动手。', operations: [operation('Get-Item x')] }];
  const turn = resolve(approval, messages);
  assert.equal(turn?.kind, 'confirmed');
  assert.equal(turn.proposal, proposal);
  assert.equal(turn.source, request);
  assert.equal(turn.supplements.length, 2);
  assert.equal(resolve(approval, [...messages, { ...user, content: '另一个问题' }, { ...repeated, content: '无关回复。' }]).kind, 'clarify');
});

test('successful writes block repeated confirmations even when quoting the original proposal', () => {
  const messages = [...history, { id: 'u2', role: 'user', content: approval }, { id: 'a2', role: 'assistant', content: '已修改。', operations: [{ status: 'succeeded', name: 'edit_file', path: 'x' }] }];
  assert.equal(resolve(approval, messages).kind, 'clarify');
  assert.equal(resolvePlanTurn(approval, 'code', messages, reply).kind, 'clarify');
});
