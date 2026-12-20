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

test('shared turn plan pins an explicit selection, media or continuation before choosing an automatic route', () => {
  const request = { selectedMode: 'main', model: 'primary', modelSelection: 'auto', taskInput: { prompt: '翻译：Hello world', mode: 'answer' } };
  assert.equal(routing.resolveTurnRoute(input, request).mode, 'mode4');
  for (const pinned of [{ modelSelection: 'manual' }, { hasImages: true }, { continuation: {} }, { options: { compactOnly: true } }]) {
    const plan = routing.resolveTurnRoute(input, { ...request, ...pinned });
    assert.equal(plan.mode, 'main');
    assert.equal(plan.automatic, false);
  }
});

test('images can use a verified visual candidate without changing manual, video or resume routes', () => {
  const config = { ...input, visionModels: { mode5: 'decoder' } };
  const request = { selectedMode: 'main', model: 'primary', modelSelection: 'auto', hasImages: true,
    taskInput: { prompt: '给出带截图的成熟改造方案', mode: 'plan' } };
  const chosen = routing.resolveTurnRoute(config, request);
  assert.equal(chosen.mode, 'mode5');
  assert.equal(chosen.selectedArchitecture.reason, 'vision-verified');
  assert.equal(chosen.task, 'general');
  for (const pinned of [{ modelSelection: 'manual' }, { hasVideo: true }, { continuation: {} }, { eligible: () => false }]) {
    assert.equal(routing.resolveTurnRoute(config, { ...request, ...pinned }).mode, 'main');
  }
  assert.equal(routing.resolveTurnRoute({ ...config, visionModels: { main: 'primary', mode5: 'decoder' } }, request).mode, 'main');
  assert.equal(routing.resolveTurnRoute({ ...config, visionModels: { mode5: 'another-model' } }, request).mode, 'main');
});

test('architecture declarations persist with the saved model and endpoint', () => {
  const config = normalizeConnection(input);
  assert.equal(config.architectureRoutingEnabled, true);
  assert.deepEqual(config.modelArchitectures, input.modelArchitectures);
  const tagged = normalizeConnection({ ...config, modelArchitectures: { ...config.modelArchitectures,
    main: { type: 'app-server', model: config.model, baseUrl: config.baseUrl } } });
  for (const key of ['model', 'baseUrl', 'apiProtocol', 'mode4Model', 'mode4BaseUrl', 'mode4ApiProtocol']) {
    assert.equal(tagged[key], config[key], key);
  }
  const defaultRoute = normalizeConnection({ ...tagged, modelArchitectures: { ...tagged.modelArchitectures,
    main: { type: 'current', model: tagged.model, baseUrl: tagged.baseUrl } } });
  assert.equal(defaultRoute.modelArchitectures.main, undefined);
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
    { value: 'current', label: '默认（不指定用途）' },
    { value: 'app-server', label: '通用对话与办公' },
    { value: 'decoder-only', label: '代码与工具' },
    { value: 'encoder-decoder', label: '翻译与摘要' },
  ]);
});

test('confirmed technical work and inline text select the declared architecture', () => {
  assert.equal(routing.selectArchitectureRoute?.(input, code)?.mode, 'mode5');
  assert.equal(routing.selectArchitectureRoute?.(input, text)?.mode, 'mode4');
  assert.deepEqual(routing.selectArchitectureRoute?.({ ...input, hasMode4Credential: false }, text), {
    mode: 'main', model: 'primary', type: 'current', task: 'text', matched: false, measured: false,
    candidateLevel: 'default', reason: 'default-route', comparisonStatus: 'not-measured',
  });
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

test('the existing shared classifier retains its original decision contract', () => {
  assert.equal(routing.architectureTask?.({ prompt: '请翻译下面的文字：\nHello world.', mode: 'answer' }), 'text');
  assert.equal(routing.architectureTask?.({ prompt: 'Summarize this text: The order failed.', mode: 'answer' }), 'text');
  assert.equal(routing.architectureTask?.({ prompt: '请总结这个仓库的源码', mode: 'answer' }), 'general');
  assert.equal(routing.architectureTask?.({ prompt: '翻译以下内容并写入文件：\nHello.', mode: 'answer', technical: true }), 'code');
  assert.equal(routing.architectureTask?.({ prompt: 'Translate this: Hello.', mode: 'answer', attached: true }), 'general');
});

test('online classification reads the instruction rather than keywords from inline source', () => {
  for (const prompt of [
    '请翻译下面的文字：\n请修复程序，执行修改并更新项目。',
    '将以下会议纪要总结为三条要点：\n第一项是修改 Python 脚本。',
    'Please translate the following text into Simplified Chinese:\nRepair the code and open the workbook.',
    'Summarize this transcript:\nThe team will implement the code change.',
  ]) {
    assert.equal(routing.isInlineTextRequest(prompt), true, prompt);
    assert.equal(routing.onlineArchitectureTask({ prompt, mode: 'code', technical: true }), 'text', prompt);
  }
});

test('online classification distinguishes office outputs, code deliverables and general questions', () => {
  const classify = (prompt, options = {}) => routing.onlineArchitectureTask({ prompt, mode: 'answer', ...options });
  assert.equal(classify('生成一份办公汇报 PPT：\n原材料涉及 Python 代码。', { mode: 'code' }), 'office');
  assert.equal(classify('Analyze this CSV dataset.', { attached: true }), 'office');
  assert.equal(classify('生成一段 Python 脚本，处理 CSV 数据', { mode: 'office' }), 'code');
  assert.equal(classify('运行命令检查日志。', { technical: true }), 'code');
  assert.equal(classify('早上好。'), 'general');
  assert.equal(classify('翻译以下内容：Hello.', { mode: 'plan' }), 'general');
  assert.equal(classify('把已解析的附件翻译成中文。', { attached: true, sourceResolved: true }), 'text');
  assert.equal(classify('总结已解析文件中的会议纪要。', { attached: true, sourceResolved: true }), 'text');
  assert.equal(classify('请总结已解析文件中的会议纪要。', { attached: true, sourceResolved: true }), 'text');
  assert.equal(classify('把译文写入文件：\nHello.', { sourceResolved: true }), 'code');
  assert.equal(classify('执行命令并更新程序。'), 'code');
  assert.equal(classify('生成办公报告并保存为文档。'), 'office');
});

test('inline routing does not treat attachments, missing source, or a requested file write as pure text', () => {
  const prompt = '翻译以下内容：Hello.';
  assert.equal(routing.onlineArchitectureTask({ prompt, mode: 'answer', attached: true }), 'general');
  assert.equal(routing.onlineArchitectureTask({ prompt, mode: 'answer', attached: true, sourceResolved: false }), 'general');
  assert.equal(routing.onlineArchitectureTask({ prompt, mode: 'answer', attached: true, sourceResolved: true }), 'text');
  assert.equal(routing.onlineArchitectureTask({ prompt, mode: 'code', pinned: true }), 'code');
  assert.equal(routing.isInlineTextRequest('请翻译下面的文字：   '), false);
  assert.equal(routing.isInlineTextRequest('翻译以下内容并保存为文件：Hello.'), false);
  assert.equal(routing.onlineArchitectureTask({ prompt: '翻译以下内容并写入文件：\nHello.', mode: 'answer', technical: true }), 'code');
  const fenced = ['请翻译以下内容：', '\x60\x60\x60text', 'Hello.', '\x60\x60\x60'];
  assert.equal(routing.isInlineTextRequest(fenced.join('\n')), true);
  assert.equal(routing.isInlineTextRequest([...fenced, '请把译文写入文件。'].join('\n')), false);
});

test('code and text use a compatible fallback without selecting an unrelated specialist', () => {
  const config = {
    ...input, hasCredential: false, advisorBaseUrl: 'https://office.example/v1', advisorModel: 'office', hasAdvisorCredential: true,
    modelArchitectures: { ...input.modelArchitectures, advisor: { type: 'app-server', model: 'office', baseUrl: 'https://office.example/v1' } },
  };
  assert.equal(routing.selectArchitectureRoute({ ...config, mode4RouteEnabled: false }, text)?.mode, 'advisor');
  assert.equal(routing.selectArchitectureRoute({ ...config, mode4BaseUrl: '' }, text)?.mode, 'advisor');
  assert.equal(routing.selectArchitectureRoute({ ...config, mode4Model: '', hasAdvisorCredential: false }, text), null);
  assert.equal(routing.selectArchitectureRoute({ ...config, mode5RouteEnabled: false, hasAdvisorCredential: false }, code), null);
  assert.equal(routing.selectArchitectureRoute({ ...config, architectureRoutingEnabled: false }, code), null);
  assert.equal(routing.selectArchitectureRoute(config, { ...code, task: 'unknown' }), null);
});

test('an unsuccessful sample removes a specialist for that task only', () => {
  const config = { ...input, architectureBenchmark: { entries: [
    { mode: 'mode4', model: 'encoder', type: 'encoder-decoder', text: { passed: false } },
    { mode: 'mode5', model: 'decoder', type: 'decoder-only', code: { passed: 3, total: 3 }, resume: 'failed', tools: { attempted: 1, succeeded: 1 } },
    { mode: 'main', model: 'primary', type: 'current', text: { passed: false } },
  ] } };
  assert.equal(routing.selectArchitectureRoute(config, text), null);
  assert.equal(routing.selectArchitectureRoute(config, code)?.mode, 'main');
  for (const task of ['office', 'general']) {
    const selected = routing.selectArchitectureRoute(config, { task, selectedMode: 'mode4' });
    assert.equal(selected?.mode, 'main');
    assert.equal(selected.measured, false);
  }
});

test('automatic routing reports candidate level, reason, comparison status, and app-server tie priority', () => {
  const config = {
    ...input,
    advisorBaseUrl: 'https://app.example/v1', advisorModel: 'app', advisorRouteEnabled: true, hasAdvisorCredential: true,
    modelArchitectures: {
      ...input.modelArchitectures,
      advisor: { type: 'app-server', model: 'app', baseUrl: 'https://app.example/v1' },
    },
  };
  const general = routing.selectArchitectureRoute(config, { task: 'general', selectedMode: 'main' });
  assert.equal(general.mode, 'advisor');
  assert.equal(general.candidateLevel, 'preferred');
  assert.equal(general.reason, 'task-preferred');
  assert.equal(general.comparisonStatus, 'not-measured');

  const office = routing.selectArchitectureRoute(config, { task: 'office', selectedMode: 'main' });
  assert.equal(office.mode, 'advisor');
  assert.equal(office.type, 'app-server');
  assert.equal(office.task, 'office');
});

test('old architecture benchmark entries remain valid without general or office metrics', () => {
  const oldEntry = { mode: 'mode5', model: 'decoder', type: 'decoder-only', tools: { attempted: 1, succeeded: 1 },
    resume: 'passed', code: { total: 1, passed: 1 }, text: { passed: true } };
  const config = { ...input, architectureBenchmark: { version: 1, finishedAt: '2026-12-14T00:00:00.000Z', entries: [oldEntry] } };
  assert.equal(routing.selectArchitectureRoute(config, code)?.mode, 'mode5');
  assert.equal(routing.selectArchitectureRoute(config, { task: 'general', selectedMode: 'main' })?.mode, 'main');
  assert.equal(benchmark.gradeGeneral('通用对话') , true);
  assert.equal(benchmark.gradeOffice('办公与数据。'), true);
});

test('code checks exercise boundaries and reject code outside the fixture contract', () => {
  const grade = source => benchmark.gradeClampCode?.(source);
  assert.ok(grade('function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }')?.passed > 0);
  assert.equal(grade('function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }')?.passed,
    grade('function clamp(value, min, max) { return value < min ? min : value > max ? max : value; }')?.total);
  assert.ok(grade('function clamp(value, min, max) { return value; }')?.passed < grade('function clamp(value, min, max) { return value; }')?.total);
  assert.equal(grade('function clamp(value, min, max) { return process.exit(); }')?.passed, 0);
});


test('fully extracted attachments can answer a bounded text task without tools', () => {
  const { isResolvedAttachmentTextRequest } = require('../electron/architecture-routing.cjs');
  const parsed = { parsed: true, parseStatus: 'parsed', text: 'synthetic check string' };
  const materials = { attachments: [parsed] };
  assert.equal(isResolvedAttachmentTextRequest('请总结附件。', materials), true);
  assert.equal(isResolvedAttachmentTextRequest('请只读核对附件正文并返回其中的校验字符。', materials), true);
  assert.equal(isResolvedAttachmentTextRequest('请总结附件并保存到文件。', materials), false);
  assert.equal(isResolvedAttachmentTextRequest('请使用 read_file 核对工作区文件。', materials), false);
  for (const changed of [{ images: [{}] }, { droppedFolders: [{}] }, { skillId: 'picked' },
    { attachments: [parsed, { ...parsed, truncated: true }] }, { fileContext: 'unresolved' }]) {
    assert.equal(isResolvedAttachmentTextRequest('请总结附件。', { ...materials, ...changed }), false);
  }
});
