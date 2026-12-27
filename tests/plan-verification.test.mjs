import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');

const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'fixture' };
const tools = ['write_file', 'read_file', 'run_command', 'artifact_write', 'artifact_read', 'artifact_image', 'image_read',
  'spreadsheet_edit', 'spreadsheet_read', 'image_edit'].map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }));
const action = (name, args, result) => ({ name, args, result });
const write = name => action('write_file', { path: name }, { ok: true, path: name });
const read = name => action('read_file', { path: name }, { ok: true, path: name });
const command = (exitCode, value = 'node verify.cjs changed.cjs') => action('run_command', { command: value }, { ok: exitCode === 0, exitCode });
const final = '声称已修改并且验证通过';
async function exercise(sequence, resumedOperations = [], externalOperations = []) {
  const events = [], executed = [];
  let current, calls = 0;
  const result = await runModelTask({ connection, messages: [{ role: 'user', content: '修改文件并验证' }], tools,
    verifyChangedFiles: true, resumedOperations, externalVerificationOperations: () => externalOperations, emit: event => events.push(event),
    fetchImpl: async () => {
      current = sequence[calls++];
      assert.ok(current, 'unexpected additional model turn');
      const response = typeof current === 'string' ? { content: current } : { tool_calls: [{ id: 'tool' + calls,
        type: 'function', function: { name: current.name, arguments: JSON.stringify(current.args) } }] };
      return Response.json({ model: 'fixture', choices: [{ message: response }] });
    },
    executeTool: async name => { executed.push(name); assert.equal(name, current.name); return current.result; },
  });
  return { result, executed, events, calls };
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
  const { result, executed } = await exercise([final, command(0, 'node verify.cjs child.cjs'), '子任务文件已实际验证'], [], [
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
