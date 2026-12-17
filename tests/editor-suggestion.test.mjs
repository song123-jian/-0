import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import editor from '../electron/editor-suggestion.cjs';

const input = (changes = {}) => ({ id: randomUUID(), kind: 'complete', before: 'const total = ', after: ';', selected: '', model: 'test', mode: 'main', ...changes });
const result = text => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ text }) } }] }));
function service(options = {}) {
  return editor.createEditorSuggestions({
    preferences: () => ({ contextAccess: 'manual', editorAutoSuggest: true }),
    connection: async () => ({ endpoint: 'https://model.test/v1/chat/completions', apiKey: 'fixture-only', model: 'test' }),
    authorize: async () => {},
    validateFile: async () => {},
    fetchImpl: async () => result('a + b'),
    ...options,
  });
}

test('a suggestion uses the saved route with bounded, tool-free data and without a file path', async () => {
  let calls = 0;
  const suggestions = service({ fetchImpl: async (url, request) => {
    calls++;
    const body = JSON.parse(request.body);
    assert.equal(url, 'https://model.test/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer fixture-only');
    assert.equal(body.model, 'test');
    assert.equal(body.stream, false);
    assert.equal(body.tools, undefined);
    assert.equal(request.redirect, 'error');
    assert.deepEqual(JSON.parse(body.messages.at(-1).content), { kind: 'complete', language: 'js', before: 'const total = ', after: ';', selected: '', instruction: '' });
    return result('a + b');
  } });
  assert.deepEqual(await suggestions.request(input({ language: 'js', path: 'C:\\private\\code.js' })), { text: 'a + b' });
  assert.equal(calls, 1);
});

test('the preview runner gets only the authorized route and a bounded tool-free editor task', async () => {
  const calls = [];
  const suggestions = service({
    connection: async (mode, model) => {
      assert.deepEqual([mode, model], ['mode6', 'selected']);
      return { endpoint: 'https://model.test/v1/chat/completions', apiKey: 'fixture-only', model, maxOutputTokens: 32768, reasoning_effort: 'high', reportUsage: true };
    },
    authorize: async (route, automatic) => { calls.push('authorize');
      assert.deepEqual([route.endpoint, route.model, route.proxyUrl, automatic], ['https://model.test/v1/chat/completions', 'selected', undefined, true]); },
    fetchImpl: async () => assert.fail('The preview must not fall back to a direct provider request'),
    runTask: async ({ connection, messages, signal, tools }) => {
      calls.push('run');
      assert.equal(connection.model, 'selected');
      assert.equal(connection.apiKey, 'fixture-only');
      assert.equal(connection.maxOutputTokens, 1536);
      assert.equal(connection.reportUsage, false);
      assert.equal(connection.reasoning_effort, '');
      assert.equal(connection.temperature, null);
      assert.equal(signal.aborted, false);
      assert.deepEqual(tools, []);
      assert.doesNotMatch(JSON.stringify(messages), /secret-name/);
      assert.deepEqual(JSON.parse(messages.at(-1).content), { kind: 'complete', language: '', before: 'const total = ', after: ';', selected: '', instruction: '' });
      return { text: '{"text":"a + b"}' };
    },
  });
  assert.deepEqual(await suggestions.request(input({ mode: 'mode6', model: 'selected', path: 'C:/project/secret-name.js', auto: true })), { text: 'a + b' });
  assert.deepEqual(calls, ['authorize', 'run']);
});

test('preview editor cancellation reaches the task runner, and invalid output is not retried directly', async () => {
  let started, release;
  const entered = new Promise(resolve => { started = resolve; });
  const fetchImpl = async () => assert.fail('unexpected direct model request');
  const suggestions = service({ fetchImpl, runTask: ({ signal }) => new Promise(resolve => {
    release = () => { assert.equal(signal.aborted, true); resolve({ text: '{"text":"stale"}' }); };
    started();
  }) });
  const payload = input();
  const pending = suggestions.request(payload);
  await entered;
  assert.equal(suggestions.cancel(payload.id), true);
  release();
  assert.deepEqual(await pending, { cancelled: true });
  await assert.rejects(service({ fetchImpl, runTask: async () => ({ text: '{"text":"x"} trailing content' }) }).request(input()), /格式无效/);
});

test('chat-only, disabled automatic mode, oversize and sensitive paths never hit the model', async () => {
  const denied = async () => assert.fail('unexpected model request');
  await assert.rejects(service({ preferences: () => ({ contextAccess: 'chat-only' }), fetchImpl: denied }).request(input()), /仅对话/);
  await assert.rejects(service({ preferences: () => ({}), fetchImpl: denied }).request(input({ auto: true })), /未开启/);
  await assert.rejects(service({ fetchImpl: denied }).request(input({ before: 'x'.repeat(2049) })), /超限/);
  await assert.rejects(service({ fetchImpl: denied, validateFile: async () => { throw new Error('敏感文件'); } }).request(input({ path: 'C:\\private\\.env' })), /敏感文件/);
});

test('cancelling while permission is pending prevents network transfer', async () => {
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const suggestions = service({ authorize: () => new Promise(resolve => { release = resolve; started(); }), fetchImpl: async () => assert.fail('cancelled request sent') });
  const payload = input();
  const pending = suggestions.request(payload);
  await entered;
  suggestions.cancel(payload.id);
  assert.deepEqual(await pending, { cancelled: true });
  release();
});

test('a timed-out transport that ignores abort and a stale response cannot publish text', async () => {
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const suggestions = service({ fetchImpl: () => new Promise(resolve => { release = resolve; started(); }) });
  const payload = input();
  const pending = suggestions.request(payload);
  await entered;
  suggestions.cancel(payload.id);
  release(result('stale value'));
  assert.deepEqual(await pending, { cancelled: true });
  await assert.rejects(service({ timeoutMs: 8, fetchImpl: () => new Promise(() => {}) }).request(input()), /超时/);
});

test('malformed, tool-calling and unchanged rewrite replies are not edits', async () => {
  const provider = message => async () => new Response(JSON.stringify({ choices: [{ message }] }));
  await assert.rejects(service({ fetchImpl: provider({ content: 'raw code' }) }).request(input()), /格式/);
  await assert.rejects(service({ fetchImpl: provider({ content: '{"text":"example"}', tool_calls: [{ id: 'tool' }] }) }).request(input()), /格式/);
  assert.deepEqual(await service({ fetchImpl: async () => result('same') }).request(input({ kind: 'rewrite', selected: 'same' })), { text: null });
});


test('the suggestion runner confines predicted edits to supplied nearby lines without executing tools', async () => {
  const captured = [];
  let result = { text: null, next: { line: 4, text: 'print(amount)' } };
  const suggestions = editor.createEditorSuggestions({ preferences: () => ({ contextAccess: 'manual', editorAutoSuggest: true }),
    validateFile: async () => {}, authorize: async () => {}, connection: async () => ({ model: 'fixture' }),
    runTask: async task => { captured.push(task); return { text: JSON.stringify(result) }; } });
  const nextEdit = { line: 3, original: 'total = price', current: 'amount = price', candidates: [{ line: 4, text: 'print(total)' }] };
  const input = { id: '12345678-1234-1234-1234-123456789012', kind: 'complete', auto: true, mode: 'main', model: 'fixture',
    path: 'project/fixture.py', before: 'amount = price', after: '\nprint(total)', nextEdit };
  assert.deepEqual(await suggestions.request(input), { text: null, next: result.next });
  assert.deepEqual(JSON.parse(captured[0].messages[1].content).nextEdit, nextEdit);
  assert.deepEqual(captured[0].tools, []);
  assert.doesNotMatch(JSON.stringify(captured[0].messages), /project\/fixture/);
  for (const next of [{ line: 3, text: 'no' }, { line: 4, text: 'print(total)' }, { line: 4, text: 'two\nlines' }, { line: 14, text: 'outside' }]) {
    result = { text: null, next };
    assert.deepEqual(await suggestions.request(input), { text: null });
  }
  result = { text: '+ tax', next: { line: 4, text: 'print(amount)' } };
  assert.deepEqual(await suggestions.request(input), { text: '+ tax' });
  await assert.rejects(suggestions.request({ ...input, nextEdit: { ...nextEdit, candidates: [{ line: 10, text: 'not included' }] } }), /建议上下文/);
});
