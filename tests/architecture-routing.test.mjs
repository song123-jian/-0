import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { normalizeConnection, DEFAULT_CONNECTION } = require('../electron/model-connection.cjs');
const available = url => fs.existsSync(new URL(url, import.meta.url));
const routingPath = '../electron/architecture-routing.cjs';
const benchmarkPath = '../electron/model-task-benchmark.cjs';
const routing = available(routingPath) ? require(routingPath) : {};
const benchmark = available(benchmarkPath) ? require(benchmarkPath) : {};

const input = {
  ...DEFAULT_CONNECTION,
  architectureRoutingEnabled: true,
  baseUrl: 'https://primary.example/v1', model: 'primary', models: ['primary'], hasCredential: true,
  mode4BaseUrl: 'https://encoder.example/v1', mode4Model: 'encoder', mode4RouteEnabled: true, hasMode4Credential: true,
  mode5BaseUrl: 'https://decoder.example/v1', mode5Model: 'decoder', mode5RouteEnabled: true, hasMode5Credential: true,
  modelArchitectures: {
    mode4: { type: 'encoder-decoder', model: 'encoder', baseUrl: 'https://encoder.example/v1' },
    mode5: { type: 'decoder-only', model: 'decoder', baseUrl: 'https://decoder.example/v1' },
  },
};
const code = { task: 'code', selectedMode: 'main' };
const text = { task: 'text', selectedMode: 'main' };

test('architecture declarations persist with the saved model and endpoint', () => {
  const config = normalizeConnection(input);
  assert.equal(config.architectureRoutingEnabled, true);
  assert.deepEqual(config.modelArchitectures, input.modelArchitectures);
  assert.deepEqual(normalizeConnection({ ...config, mode4BaseUrl: 'https://different.example/v1' }).modelArchitectures,
    { mode5: input.modelArchitectures.mode5 });
  assert.deepEqual(normalizeConnection({ ...config, mode5Model: 'replacement' }).modelArchitectures,
    { mode4: input.modelArchitectures.mode4 });
});

test('the configured route applies to the exact model it was saved for', () => {
  const config = normalizeConnection(input);
  assert.equal(routing.configuredArchitectureRoute(config, 'mode4', 'encoder').type, 'encoder-decoder');
  assert.equal(routing.configuredArchitectureRoute(config, 'mode4').model, 'encoder');
  assert.equal(routing.configuredArchitectureRoute(config, 'mode4', 'another-model'), null);
  assert.equal(routing.configuredArchitectureRoute(config, 'main', 'primary'), null);
});

test('architecture route controls expose the reference order and labels', () => {
  assert.deepEqual(routing.ARCHITECTURE_OPTIONS, [
    { value: 'current', label: '现有 App Server 路线' },
    { value: 'app-server', label: 'Scodex App Server' },
    { value: 'decoder-only', label: 'Decoder-Only' },
    { value: 'encoder-decoder', label: 'Encoder-Decoder' },
  ]);
});

test('confirmed technical work and inline text select the declared architecture', () => {
  assert.equal(routing.selectArchitectureRoute?.(input, code)?.mode, 'mode5');
  assert.equal(routing.selectArchitectureRoute?.(input, text)?.mode, 'mode4');
  assert.deepEqual(routing.selectArchitectureRoute?.({ ...input, hasMode4Credential: false }, text),
    { mode: 'main', model: 'primary', type: 'current', task: 'text', measured: false });
  assert.equal(routing.selectArchitectureRoute?.(input, { ...code, pinned: true }), null);
  assert.equal(routing.selectArchitectureRoute?.(input, { ...code, resumed: true }), null);
});

test('automatic routing considers task compatibility and measured performance across available models', () => {
  const config = {
    ...input, advisorBaseUrl: 'https://other.example/v1', advisorModel: 'other-encoder', hasAdvisorCredential: true,
    modelArchitectures: { ...input.modelArchitectures, advisor: { type: 'encoder-decoder', model: 'other-encoder', baseUrl: 'https://other.example/v1' } },
    architectureBenchmark: { entries: [
      { mode: 'mode4', model: 'encoder', type: 'encoder-decoder', text: { passed: true, delivery: 'stream', firstTextMs: 120 } },
      { mode: 'advisor', model: 'other-encoder', type: 'encoder-decoder', text: { passed: true, delivery: 'stream', firstTextMs: 60 } },
      { mode: 'mode5', model: 'decoder', type: 'decoder-only', code: { total: 3, passed: 3 }, resume: 'passed', tools: { attempted: 2, succeeded: 2 } },
      { mode: 'main', model: 'primary', type: 'current', text: { passed: true, delivery: 'stream', firstTextMs: 20 } },
    ] },
  };
  assert.equal(routing.selectArchitectureRoute(config, text).mode, 'advisor');
  assert.equal(routing.selectArchitectureRoute(config, code).mode, 'mode5');
  assert.equal(routing.selectArchitectureRoute(config, { ...text, task: 'general' }).mode, 'main');
  assert.equal(routing.selectArchitectureRoute({ ...config, advisorRouteEnabled: false }, text).mode, 'mode4');
});

test('only an inline translation or summary uses the text task category', () => {
  assert.equal(routing.architectureTask?.({ prompt: '请翻译下面的文字：\nHello world.', mode: 'answer' }), 'text');
  assert.equal(routing.architectureTask?.({ prompt: 'Summarize this text: The order failed.', mode: 'answer' }), 'text');
  assert.equal(routing.architectureTask?.({ prompt: '请总结这个仓库的源码', mode: 'answer' }), 'general');
  assert.equal(routing.architectureTask?.({ prompt: '翻译以下内容并写入文件：\nHello.', mode: 'answer', technical: true }), 'code');
  assert.equal(routing.architectureTask?.({ prompt: 'Translate this: Hello.', mode: 'answer', attached: true }), 'general');
});

test('code checks exercise boundaries and reject code outside the fixture contract', () => {
  const grade = source => benchmark.gradeClampCode?.(source);
  assert.ok(grade('function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }')?.passed > 0);
  assert.equal(grade('function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }')?.passed,
    grade('function clamp(value, min, max) { return value < min ? min : value > max ? max : value; }')?.total);
  assert.ok(grade('function clamp(value, min, max) { return value; }')?.passed < grade('function clamp(value, min, max) { return value; }')?.total);
  assert.equal(grade('function clamp(value, min, max) { return process.exit(); }')?.passed, 0);
});
