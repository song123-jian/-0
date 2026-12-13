'use strict';

const { MODEL_MODES, modeField, credentialField, modeRouteEnabled } = require('./model-modes.cjs');

const ARCHITECTURE_NAMES = Object.freeze({
  current: '现有 App Server 路线',
  'app-server': 'Scodex App Server',
  'decoder-only': 'Decoder-Only',
  'encoder-decoder': 'Encoder-Decoder',
});
const ARCHITECTURE_OPTIONS = Object.freeze(Object.entries(ARCHITECTURE_NAMES).map(([value, label]) => ({ value, label })));

function normalizeArchitectureSettings(input, config) {
  const modelArchitectures = {};
  for (const { id } of MODEL_MODES) {
    const entry = input.modelArchitectures?.[id];
    if (entry && ['app-server', 'decoder-only', 'encoder-decoder'].includes(entry.type)
      && entry.model && entry.model === config[modeField(id, 'model')]
      && entry.baseUrl && entry.baseUrl === config[modeField(id, 'baseUrl')]) {
      modelArchitectures[id] = { type: entry.type, model: entry.model, baseUrl: entry.baseUrl };
    }
  }
  return { architectureRoutingEnabled: input.architectureRoutingEnabled === true, modelArchitectures };
}

function architectureProfiles(config, { requireCredential = true } = {}) {
  return MODEL_MODES.filter(({ id }) => modeRouteEnabled(config, id) && config[modeField(id, 'model')]
    && (!requireCredential || config[credentialField(id)] === true)).map(({ id }) => ({
    mode: id,
    model: config[modeField(id, 'model')],
    type: normalizeArchitectureSettings({ modelArchitectures: { [id]: config.modelArchitectures?.[id] } }, config).modelArchitectures[id]?.type || 'current',
  }));
}

function architectureTask({ prompt, mode, technical, attached, pinned } = {}) {
  if (technical || mode === 'code') return 'code';
  if (attached || pinned || mode !== 'answer') return 'general';
  const command = String(prompt || '').trim().match(/^([^\n:：]{1,120})(?:[:：]|\r?\n)\s*(\S)/u)?.[1]?.trim();
  if (!command) return 'general';
  const chinese = /^(?:(?:请|帮我|只|仅|把|将)\s*)*(?:翻译|概括|摘要|总结)\s*(?:以下|下列|下面(?:的)?|这段|上述)?\s*(?:文字|文本|内容|段落|句子)?(?:\s*(?:为|成)\s*[\p{L} ]{1,18})?$/u;
  const english = /^(?:please\s+)?(?:translate|summari[sz]e)(?:\s+(?:this|the following))?(?:\s+(?:text|paragraph|sentence))?(?:\s+(?:to|into)\s+[a-z]{2,18})?$/iu;
  return chinese.test(command) || english.test(command) ? 'text' : 'general';
}

const measured = (entry, task) => task === 'code'
  ? entry?.resume === 'passed' && entry?.code?.total > 0 && entry.code.passed === entry.code.total && entry.tools?.succeeded > 0
  : entry?.text?.passed === true;

const ms = value => Number.isFinite(value) && value >= 0 ? value : Infinity;
const toolRate = entry => entry?.tools?.attempted > 0 ? entry.tools.succeeded / entry.tools.attempted : 0;
function comparisonOrder(a, b, task, selectedMode) {
  const metric = task === 'general' ? 'text' : task;
  const metricA = a.result[metric], metricB = b.result[metric];
  return (task === 'code' ? toolRate(b.result) - toolRate(a.result) : 0)
    || Number(metricB.delivery === 'stream') - Number(metricA.delivery === 'stream')
    || ms(metricA.firstTextMs) - ms(metricB.firstTextMs)
    || ms(metricA.durationMs) - ms(metricB.durationMs)
    || Number(b.profile.mode === selectedMode) - Number(a.profile.mode === selectedMode);
}

function selectArchitectureRoute(config, { task, selectedMode, pinned, resumed } = {}) {
  if (!config?.architectureRoutingEnabled || pinned || resumed || !['code', 'text', 'general'].includes(task)) return null;
  const preferred = {
    text: ['encoder-decoder', 'app-server', 'current', 'decoder-only'],
    code: ['decoder-only', 'app-server', 'current', 'encoder-decoder'],
    general: ['app-server', 'current', 'decoder-only', 'encoder-decoder'],
  }[task];
  const entries = config.architectureBenchmark?.entries || [];
  const ranked = architectureProfiles(config).map(profile => ({
    profile,
    result: entries.find(entry => entry.mode === profile.mode && entry.model === profile.model && entry.type === profile.type),
  }));
  const affinity = entry => preferred.indexOf(entry.profile.type);
  const preferredMode = (a, b) => Number(b.profile.mode === selectedMode) - Number(a.profile.mode === selectedMode);
  const proven = ranked.filter(({ result }) => measured(result, task))
    .sort((a, b) => affinity(a) - affinity(b) || comparisonOrder(a, b, task, selectedMode));
  const unmeasured = ranked.filter(({ result }) => !result).sort((a, b) => affinity(a) - affinity(b) || preferredMode(a, b));
  const selected = proven[0]?.profile || unmeasured[0]?.profile;
  return selected ? { ...selected, task, measured: proven.length > 0 } : null;
}

function configuredArchitectureRoute(config, mode, model) {
  const entry = config?.modelArchitectures?.[mode];
  if (!entry) return null;
  const route = normalizeArchitectureSettings({ modelArchitectures: { [mode]: entry } }, config).modelArchitectures[mode];
  return route && (!model || model === route.model) ? route : null;
}

function isArchitectureRoute(value) {
  return typeof value === 'string' && Object.hasOwn(ARCHITECTURE_NAMES, value);
}

function routeBinding(connection, { mode, type, task }) {
  return { mode, type, task, model: connection.model, endpoint: connection.localModel || connection.endpoint,
    apiProtocol: connection.apiProtocol, reasoningEffort: connection.reasoning_effort || '' };
}

function sameRoute(binding, connection) {
  const sameModel = binding.model === connection.model && binding.endpoint === (connection.localModel || connection.endpoint);
  const legacyTranslation = binding.apiProtocol === 'local-process' && binding.endpoint === 'opus-mt-en-zh' && connection.apiProtocol === 'chat';
  return sameModel && (binding.apiProtocol === connection.apiProtocol || legacyTranslation);
}

module.exports = { ARCHITECTURE_NAMES, ARCHITECTURE_OPTIONS, normalizeArchitectureSettings, architectureProfiles, architectureTask, selectArchitectureRoute, configuredArchitectureRoute, isArchitectureRoute, routeBinding, sameRoute };
