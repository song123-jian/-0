const fs = require('node:fs/promises');
const path = require('node:path');
const toml = require('@iarna/toml');

const positive = value => Number.isSafeInteger(value) && value > 0;
const inside = (root, file) => {
  const relative = path.relative(root, file);
  return Boolean(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

async function localText(root, name) {
  const resolved = path.resolve(root, name);
  if (!inside(root, resolved)) return null;
  const actual = await fs.realpath(resolved);
  if (!inside(root, actual)) return null;
  const handle = await fs.open(actual, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null;
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) return null;
    return bytes.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
  } finally { await handle.close(); }
}

async function readModelContext(referenceRoot, connection) {
  // An explicit Scodex capacity is independent of any desktop reference profile.
  if (positive(connection.contextWindowTokens)) return { config: { model_context_window: connection.contextWindowTokens } };
  if (!referenceRoot) return { config: {} };
  try {
    const root = await fs.realpath(referenceRoot);
    if (root.startsWith('\\\\')) return { config: {} };
    const reference = toml.parse(await localText(root, 'config.toml') || '');
    let entry;
    if (typeof reference.model_catalog_json === 'string' && reference.model_catalog_json) {
      const catalog = JSON.parse(await localText(root, reference.model_catalog_json) || 'null');
      const matches = Array.isArray(catalog?.models) ? catalog.models.filter(item => item?.slug === connection.model) : [];
      if (matches.length === 1) entry = matches[0];
    }
    if (!entry && reference.model !== connection.model) return { config: {} };
    const config = {};
    for (const key of ['model_context_window', 'model_auto_compact_token_limit']) {
      if (positive(reference[key])) config[key] = reference[key];
    }
    if (['total', 'body_after_prefix'].includes(reference.model_auto_compact_token_limit_scope)) {
      config.model_auto_compact_token_limit_scope = reference.model_auto_compact_token_limit_scope;
    }
    const postTurn = reference.model_post_turn_compact_threshold_percent;
    if (Number.isInteger(postTurn) && postTurn >= 0 && postTurn <= 100) config.model_post_turn_compact_threshold_percent = postTurn;
    if (!entry || ![entry.context_window, entry.max_context_window, entry.auto_compact_token_limit].some(positive)) return { config };

    // Project only context metadata into the isolated CLI. In particular the
    // desktop catalog cannot introduce prompts, providers, tools or privileges.
    const model = { slug: connection.model, display_name: connection.model, shell_type: 'shell_command',
      base_instructions: 'Use the instructions supplied by the host for this task.',
      visibility: 'list', supported_in_api: true, priority: 0, supported_reasoning_levels: [],
      support_verbosity: false, input_modalities: ['text', 'image'], experimental_supported_tools: [],
      truncation_policy: { mode: 'bytes', limit: 10000 } };
    for (const key of ['context_window', 'max_context_window', 'auto_compact_token_limit']) {
      if (positive(entry[key])) model[key] = entry[key];
    }
    if (positive(entry.effective_context_window_percent) && entry.effective_context_window_percent <= 100) {
      model.effective_context_window_percent = entry.effective_context_window_percent;
    }
    const truncation = entry.truncation_policy;
    if (['bytes', 'tokens'].includes(truncation?.mode) && positive(truncation.limit)) {
      model.truncation_policy = { mode: truncation.mode, limit: truncation.limit };
    }
    return { config, catalog: { models: [model] } };
  } catch {
    // An unavailable or malformed external profile must not block a bound model.
    return { config: {} };
  }
}

// Model context defaults used when a route has no explicit capacity metadata.
// Keeping the matching entries here supports installs without a Codex profile.
const solModel = 'gpt-6.2-sol';
const solLimits = Object.freeze({ capacity: 1_050_000, maxInputTokens: 922_000, maxOutputTokens: 128_000, threshold: 829_500 });
const comparisonModels = new Map([
  ['gpt-6.2-astra', { context_window: 272_000, auto_compact_token_limit: 244_800 }],
]);

function modelOutputReservation(connection, capacity = Infinity) {
  const requested = positive(connection.maxOutputTokens) ? connection.maxOutputTokens : 0;
  if (connection.model !== solModel) return requested;
  const reserve = Math.min(requested || solLimits.maxOutputTokens, solLimits.maxOutputTokens);
  return reserve < capacity ? reserve : Math.max(1, Math.floor(capacity / 5));
}

function resolveStandaloneModelContext(connection, reference = {}) {
  const config = { ...reference.config };
  if (positive(connection.compactThreshold)) config.model_auto_compact_token_limit = connection.compactThreshold;
  const model = reference.catalog?.models[0] || (!positive(connection.contextWindowTokens) && comparisonModels.get(connection.model)) || {};
  const configuredCapacity = [connection.contextWindowTokens, config.model_context_window, model.context_window, model.max_context_window].find(positive);
  if (connection.model === solModel) {
    const capacity = Math.min(configuredCapacity || Infinity, solLimits.capacity);
    const usable = Math.min(solLimits.threshold, solLimits.maxInputTokens, capacity,
      positive(model.effective_context_window_percent) ? Math.floor(capacity * model.effective_context_window_percent / 100) : Infinity);
    const threshold = Math.min(usable, ...[config.model_auto_compact_token_limit, model.auto_compact_token_limit].filter(positive));
    return { capacity, usable, threshold, scope: 'total', maxInputTokens: solLimits.maxInputTokens, maxOutputTokens: solLimits.maxOutputTokens };
  }
  const capacity = configuredCapacity;
  const percent = model.effective_context_window_percent ?? 95;
  const scope = config.model_auto_compact_token_limit_scope === 'body_after_prefix' ? 'body_after_prefix' : 'total';
  const configured = config.model_auto_compact_token_limit;
  const modelLimit = model.auto_compact_token_limit;
  const nativeLimit = capacity ? Math.floor(capacity * 0.9) : Infinity;
  const threshold = scope === 'body_after_prefix' && positive(configured) ? configured
    : Math.min(nativeLimit, [configured, modelLimit].find(positive) || Infinity);
  return {
    capacity,
    usable: capacity ? Math.floor(capacity * percent / 100) : undefined,
    threshold,
    scope,
  };
}

function reachedAutoCompaction(policy, tokens, prefixTokens) {
  if (policy.usable !== undefined && tokens >= policy.usable) return true;
  const counted = policy.scope === 'body_after_prefix' ? Math.max(0, tokens - (prefixTokens ?? tokens)) : tokens;
  return counted >= policy.threshold;
}

module.exports = { solModel, readModelContext, resolveStandaloneModelContext, reachedAutoCompaction, modelOutputReservation };
