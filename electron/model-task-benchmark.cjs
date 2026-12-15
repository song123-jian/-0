'use strict';

const vm = require('node:vm');
const { pairedCheckpoint } = require('./task-continuation.cjs');

const TOOL = 'read_clamp_fixture';
const SOURCE = 'function clamp(value, min, max) { return Math.max(min, value); }';
const SPEC = '修复 clamp.js 中的 clamp(value, min, max)，把有限数字 value 限制在闭区间 [min, max]（min ≤ max）。最终只提交单个 JavaScript 函数，函数体用一条 return 表达式，可使用参数、数字、比较、三元运算以及 Math.min/Math.max。';
const START = SPEC + ' 先调用 read_clamp_fixture，参数 path 为 clamp.js，读取当前实现，等待续接再提交修复。';
const RESUME = '继续完成原任务。使用已有的 clamp.js 工具结果，只返回修正后的函数。';
const TEXT = '请概括这段文字为一句中文，保留订单号、失败原因和是否重试。订单 A-17 提交失败，原因是库存不足。系统不会自动重试。';
const GENERAL = '这是通用问答对比。只返回“通用对话”四个字，不要补充其他内容。';
const OFFICE = '这是办公数据对比。只返回“办公与数据”五个字，不要补充其他内容。';
const tools = [{ type: 'function', function: { name: TOOL, description: '读取本次对比使用的 clamp.js 示例源码。', parameters: {
  type: 'object', properties: { path: { type: 'string', enum: ['clamp.js'] } }, required: ['path'], additionalProperties: false,
} } }];
const MAX_ROUND_MS = 45_000;

const checks = [
  [-5, 0, 10, 0], [14, 0, 10, 10], [5, 0, 10, 5], [0, 0, 10, 0], [10, 0, 10, 10],
  [-2.5, -8, -1, -2.5], [-0.8, -8, -1, -1], [-10, -8, -1, -8], [12, 3, 3, 3],
];
const stripFence = value => String(value || '').trim().replace(/^\x60{3}(?:javascript|js)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/iu, '$1');

function gradeClampCode(value) {
  const outcome = { passed: 0, total: checks.length };
  const source = stripFence(value);
  if (source.length > 1200) return outcome;
  // Evaluate only a single arithmetic expression. No variables, calls, or properties beyond this contract.
  const expression = /^function\s+clamp\s*\(\s*value\s*,\s*min\s*,\s*max\s*\)\s*\{\s*return\s+([^;{}]+?)\s*;?\s*\}$/u.exec(source)?.[1];
  if (!expression || /\/[*/]|[+\-]{2}|\*\*|=>/u.test(expression)
    || expression.replace(/(?:\bMath\.(?:min|max)\b|\b(?:value|min|max)\b|\d+(?:\.\d+)?|[<>!=?:(),+\-*/%&|\s])/gu, '')) return outcome;
  // A standalone assignment or a malformed expression fails the restricted contract.
  if (/(^|[^<>=!])=(?![=])/u.test(expression)) return outcome;
  try {
    const sample = new vm.Script('Object.freeze([' + checks.map(args => 'clamp(' + args.slice(0, 3).join(',') + ')').join(',')
      + ']); function clamp(value, min, max) { return (' + expression + '); }');
    const actual = sample.runInNewContext(Object.create(null), { contextCodeGeneration: { strings: false, wasm: false }, timeout: 50 });
    outcome.passed = checks.filter((args, index) => actual[index] === args[3]).length;
  } catch {}
  return outcome;
}

function gradeSummary(value) {
  const text = String(value || '').trim();
  return text.length > 0 && text.length <= 180 && /\bA-17\b/iu.test(text)
    && /库存不足|缺货/u.test(text) && /(?:不会|未|不再|不支持|不)\s*(?:自动)?重试/u.test(text)
    && !/\n/u.test(text);
}

function gradeExactLabel(value, label) {
  const text = String(value || '').trim().replace(/[“”"'。.!！?？\s]/gu, '');
  return text === label;
}

const gradeGeneral = value => gradeExactLabel(value, '通用对话');
const gradeOffice = value => gradeExactLabel(value, '办公与数据');

async function benchmarkArchitectureProfile(run, profile, connection, { signal } = {}) {
  const settings = { ...connection, maxOutputTokens: 768, retryLimit: 0, reportUsage: false };
  const executionRoute = profile.type;
  const options = { connection: settings, executionRoute, maxRounds: 1 };
  const requestSignal = (...extra) => AbortSignal.any([AbortSignal.timeout(MAX_ROUND_MS), ...(signal ? [signal] : []), ...extra]);
  const user = content => ({ role: 'user', content });
  const attempts = { attempted: 0, succeeded: 0 };
  let checkpoint = null, initialStatus = 'no-tool';
  const interruption = new AbortController();
  try {
    await run({ ...options, messages: [user(START)], tools, signal: requestSignal(interruption.signal),
      executeTool: async (name, args) => {
        attempts.attempted++;
        if (name !== TOOL || args?.path !== 'clamp.js' || attempts.succeeded) return { ok: false, error: '无效或重复的样例读取。' };
        attempts.succeeded++;
        return { ok: true, path: 'clamp.js', source: SOURCE };
      },
      onContext: messages => {
        if (checkpoint || !attempts.succeeded || !messages.some(message => message.role === 'tool' && message.content.includes(SOURCE))) return;
        checkpoint = pairedCheckpoint(messages);
        interruption.abort(new Error('任务对比已在工具返回处建立续接断点。'));
      },
    });
  } catch {
    if (!checkpoint) initialStatus = 'failed';
  }
  const runFinal = async (messages, resumeCompletedEffects = false) => {
    signal?.throwIfAborted();
    const started = performance.now();
    let first, last, delivery, laterCharacters = 0, text = '';
    try {
      ({ text } = await run({ ...options, messages, resumeCompletedEffects, signal: requestSignal(),
        emit: event => {
          if (event.type === 'request-metrics' && event.requestKind === 'model') delivery = event.delivery;
          if (event.type !== 'delta' || typeof event.text !== 'string' || !event.text.trim()) return;
          const now = performance.now();
          if (first === undefined) first = now;
          else { last = now; laterCharacters += [...event.text].length; }
        },
      }));
    } catch {}
    const streamed = last > first && delivery !== 'buffered';
    return { text, firstTextMs: first === undefined ? null : Math.round(first - started),
      durationMs: Math.round(performance.now() - started),
      delivery: first === undefined ? null : delivery || (streamed ? 'stream' : 'single-chunk'),
      charsPerSecond: streamed ? Math.round(laterCharacters * 1000 / (last - first)) : null };
  };
  const codeResult = await runFinal(checkpoint ? [...checkpoint, user(RESUME)] : [user(SPEC + '\n当前实现：\n' + SOURCE)], Boolean(checkpoint));
  const { text: code, ...codeTiming } = codeResult;
  const grade = gradeClampCode(code);
  const resume = checkpoint ? grade.passed === grade.total ? 'passed' : 'failed' : initialStatus === 'failed' ? 'unavailable' : 'no-tool';
  const { text, ...textTiming } = await runFinal([user(TEXT)]);
  const { text: general, ...generalTiming } = await runFinal([user(GENERAL)]);
  const { text: office, ...officeTiming } = await runFinal([user(OFFICE)]);
  signal?.throwIfAborted();
  settings.apiKey = null;
  return { ...profile, tools: attempts, resume, code: { ...grade, ...codeTiming }, text: { passed: gradeSummary(text), ...textTiming },
    general: { passed: gradeGeneral(general), ...generalTiming }, office: { passed: gradeOffice(office), ...officeTiming } };
}

module.exports = { benchmarkArchitectureProfile, gradeClampCode, gradeSummary, gradeGeneral, gradeOffice };
