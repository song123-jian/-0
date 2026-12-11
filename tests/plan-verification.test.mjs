import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');

const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'fixture' };
const tools = ['write_file', 'read_file', 'run_command', 'artifact_write', 'artifact_read', 'artifact_image', 'image_read',
  'spreadsheet_edit', 'spreadsheet_read', 'image_edit', 'update_plan'].map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }));
const action = (name, args, result) => ({ name, args, result });
const write = name => action('write_file', { path: name }, { ok: true, path: name });
const read = name => action('read_file', { path: name }, { ok: true, path: name });
const command = (exitCode, value = 'node verify.cjs changed.cjs') => action('run_command', { command: value }, { ok: exitCode === 0, exitCode });
const final = '声称已修改并且验证通过';
async function exercise(sequence, resumedOperations = [], externalOperations = [], taskOptions = {}) {
  const events = [], executed = [], requests = [];
  let current, calls = 0;
  const result = await runModelTask({ connection, messages: [{ role: 'user', content: '修改文件并验证' }], tools,
    verifyChangedFiles: true, resumedOperations, externalVerificationOperations: () => externalOperations, ...taskOptions, emit: event => events.push(event),
    fetchImpl: async (_, init) => {
      requests.push(JSON.parse(init.body).messages);
      current = sequence[calls++];
      assert.ok(current, 'unexpected additional model turn');
      const response = typeof current === 'string' ? { content: current } : { tool_calls: [{ id: 'tool' + calls,
        type: 'function', function: { name: current.name, arguments: JSON.stringify(current.args) } }] };
      return Response.json({ model: 'fixture', choices: [{ message: response }] });
    },
    executeTool: async name => { executed.push(name); assert.equal(name, current.name); return current.result; },
  });
  return { result, executed, events, calls, requests };
}

test('a pre-write or failed command cannot count as post-write verification', async () => {
  const { result, executed, calls } = await exercise([command(0), write('changed.cjs'), command(1, 'node failed-test.cjs'), final, final]);
  assert.equal(calls, 5);
  assert.deepEqual(executed, ['run_command', 'write_file', 'run_command']);
  assert.match(result.text, /未测试.*changed\.cjs/su);
  assert.doesNotMatch(result.text.slice(result.finalContentOffset), /声称已修改并且验证通过/u);
});

test('write evidence can be followed by a successful test or a readback of the changed document', async () => {
  let outcome = await exercise([write('changed.cjs'), final, command(0), '实际验证通过']);
  assert.equal(outcome.calls, 4);
  assert.match(outcome.result.text, /实际验证通过/u);
  assert.doesNotMatch(outcome.result.text, /未测试/u);
  outcome = await exercise([write('guide.md'), read('other.md'), final, read('guide.md'), '已回读文档']);
  assert.equal(outcome.calls, 5);
  assert.match(outcome.result.text, /已回读文档/u);
  assert.doesNotMatch(outcome.result.text, /未测试/u);
});

test('an unrelated successful command cannot satisfy post-write verification', async () => {
  const { result, executed } = await exercise([write('changed.cjs'), final, command(0, 'node -e "console.log(1)"'), final]);
  assert.deepEqual(executed, ['write_file', 'run_command']);
  assert.match(result.text, /未测试.*changed\.cjs/su);
  assert.doesNotMatch(result.text.slice(result.finalContentOffset), /声称已修改并且验证通过/u);
});

test('a successful production build alone is not behavioral verification', async () => {
  const { result, executed } = await exercise([write('changed.cjs'), final, command(0, 'npm run build'), final]);
  assert.deepEqual(executed, ['write_file', 'run_command']);
  assert.match(result.text, /未测试.*changed\.cjs/su);
  assert.doesNotMatch(result.text.slice(result.finalContentOffset), /声称已修改并且验证通过/u);
});

test('resumption treats the last successful write as pending until evidence arrives', async () => {
  const { result, executed } = await exercise([final, command(0), '接续后已验证'], [
    { name: 'run_command', status: 'succeeded', exitCode: 0 },
    { name: 'write_file', status: 'succeeded', path: 'changed.cjs' },
  ]);
  assert.deepEqual(executed, ['run_command']);
  assert.match(result.text, /接续后已验证/u);
  assert.doesNotMatch(result.text, /未测试/u);
});

test('each generated artifact requires a matching post-write readback', async () => {
  const cases = [
    ['artifact_write', 'artifact_read', 'guide.docx'],
    ['artifact_image', 'image_read', 'cover.png'],
    ['spreadsheet_edit', 'spreadsheet_read', 'summary.xlsx'],
    ['image_edit', 'image_read', 'edited.png'],
  ];
  for (const [writer, reader, target] of cases) {
    const writeResult = { ok: true, path: target, activity: { path: target } };
    const readResult = { ok: true, path: target, activity: { path: target } };
    const args = writer === 'image_edit' ? { path: 'source.png', output_path: target } : { path: target };
    const outcome = await exercise([
      action(writer, args, writeResult), final,
      action(reader, { path: target }, readResult), `已回读 ${target}`,
    ]);
    assert.match(outcome.result.text, new RegExp(`已回读 ${target}`));
    assert.doesNotMatch(outcome.result.text, /未测试/u);
  }
});

test('delegated writes are included and prior delegated checks do not cover later writes', async () => {
  const checkAt = new Date(Date.now() - 120_000).toISOString();
  const writeAt = new Date(Date.now() - 60_000).toISOString();
  const { result, executed } = await exercise([final, command(0), '子任务文件已实际验证'], [], [
    { id: 'child:write', name: 'subagent.write_file', status: 'running', path: 'child.cjs' },
    { id: 'child:write', name: 'subagent.write_file', status: 'succeeded', path: 'child.cjs', endedAt: writeAt },
  ]);
  assert.deepEqual(executed, ['run_command']);
  assert.match(result.text, /子任务文件已实际验证/u);
  assert.doesNotMatch(result.text, /未测试/u);

  const resumed = await exercise([final, final], [
    { id: 'child:check', name: 'subagent.run_command', status: 'succeeded', exitCode: 0, endedAt: checkAt },
    { id: 'child:write', name: 'subagent.write_file', status: 'succeeded', path: 'child.cjs', endedAt: writeAt },
  ]);
  assert.match(resumed.result.text, /未测试.*child\.cjs/su);
  assert.doesNotMatch(resumed.result.text.slice(resumed.result.finalContentOffset), /声称已修改并且验证通过/u);
});

const taskStep = (text, status = 'pending') => ({ text, status });
const updatePlan = steps => action('update_plan', { steps }, { ok: true, plan: steps, activity: { plan: steps } });
const taskPlanEnabled = { followTaskPlan: true };
const recordedPlan = (plan, status = 'succeeded') => ({ name: 'update_plan', status, plan });
const finishGoal = (status, evidence = '已回读合成验收数据') => action('goal_finish', { status, summary: '任务交付', evidence });

test('provisional completion resumes the next open steps while decreasing plan backlog', async () => {
  const collect = taskStep('读取源表');
  const reconcile = taskStep('核对合计');
  const doneCollect = { ...collect, status: 'completed' };
  const doneReconcile = { ...reconcile, status: 'completed' };
  const completed = '已核对合计并交付';
  const { result, requests, executed } = await exercise([
    updatePlan([collect, reconcile]), '提前结项一', read('source.csv'),
    updatePlan([doneCollect, reconcile]), '提前结项二', read('result.csv'),
    updatePlan([doneCollect, doneReconcile]), completed,
  ], [], [], taskPlanEnabled);
  assert.deepEqual(executed, ['update_plan', 'read_file', 'update_plan', 'read_file', 'update_plan']);
  assert.match(requests[2].at(-1).content, /还有 2 步未完成/);
  assert.match(requests[5].at(-1).content, /还有 1 步未完成/);
  assert.equal(result.text, completed);
});

test('a second final response with the same unfinished count preserves a resumable turn', async () => {
  const plan = [taskStep('核对数据', 'in_progress')];
  await assert.rejects(exercise([updatePlan(plan), final, updatePlan([taskStep('复核数据')]), final], [], [],
    { ...taskPlanEnabled, requireToolAction: true }), {
    code: 'TASK_PLAN_INCOMPLETE', resumable: true, message: /还有 1 步未完成/,
  });
});

test('a resumed turn uses the latest successful plan and ignores failed updates', async () => {
  const outstanding = taskStep('核对保留的产物', 'in_progress');
  const done = { ...outstanding, status: 'completed' };
  const { result, requests } = await exercise([final, read('saved.md'), updatePlan([done]), '接续核对通过'],
    [recordedPlan([done]), recordedPlan([outstanding]), recordedPlan([done], 'failed')], [], taskPlanEnabled);
  assert.match(requests[1].at(-1).content, /还有 1 步未完成/);
  assert.equal(result.text, '接续核对通过');
});

test('a proposal may leave pending steps for review in planning mode', async () => {
  const outcome = await exercise([updatePlan([taskStep('按方案核对产物')]), '等待确认方案']);
  assert.equal(outcome.calls, 2);
  assert.equal(outcome.result.text, '等待确认方案');
});

test('goal completion follows the recorded plan and a genuine blocker can still be reported', async () => {
  const opts = { ...taskPlanEnabled, goal: { objective: '核对源表并交付' } };
  const step = taskStep('核对源表');
  const success = await exercise([
    updatePlan([step]), finishGoal('completed'), read('source.csv'),
    updatePlan([{ ...step, status: 'completed' }]), finishGoal('completed'),
  ], [], [], opts);
  assert.equal(success.result.goalStatus, 'completed');
  assert.ok(success.events.some(event => event.operation?.name === 'goal_finish' && event.operation.status === 'failed'));
  const blocked = await exercise([updatePlan([step]), finishGoal('blocked', '等待补充没有提供的表格')], [], [], opts);
  assert.equal(blocked.result.goalStatus, 'blocked');
  await assert.rejects(exercise([updatePlan([step]), finishGoal('completed'), finishGoal('completed')], [], [], opts), {
    code: 'TASK_PLAN_INCOMPLETE', resumable: true,
  });
});

test('a completed plan still requires verification of the actual delivered file', async () => {
  const outcome = await exercise([write('delivery.md'), updatePlan([taskStep('交付并核对', 'completed')]),
    final, read('delivery.md'), '文件已写入并回读'], [], [], taskPlanEnabled);
  assert.match(outcome.requests[3].at(-1).content, /delivery\.md/);
  assert.equal(outcome.result.text, '文件已写入并回读');
});
