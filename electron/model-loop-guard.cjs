const crypto = require('node:crypto');
const path = require('node:path');

const MAX_RECOVERIES = 2;
const MIN_REPEAT = 6;
const MAX_PERIOD = 4;
const HISTORY_LIMIT = MIN_REPEAT * MAX_PERIOD;
const CACHE_LIMIT = 128;
const FILE_CHANGES = new Set(['write_file', 'edit_file', 'move_files', 'spreadsheet_edit', 'image_edit', 'artifact_write', 'artifact_image']);
const READ_ONLY = new Set(['read_file', 'list_directory', 'preview_file_moves', 'search_text', 'subagent_list', 'subagent_read', 'subagent_wait', 'skill_search', 'skill_open', 'skill_list', 'skill_read',
  'image_read', 'spreadsheet_read', 'artifact_read', 'browser_snapshot', 'browser_screenshot', 'external_browser_screenshot',
  'desktop_list_windows', 'desktop_inspect', 'desktop_screenshot', 'update_plan', 'goal_finish', 'request_model_assistance', 'request_user_input']);
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function callKey(name, input) {
  const args = { ...input };
  if (['read_file', 'list_directory', 'search_text', 'write_file', 'edit_file', 'image_read', 'image_edit'].includes(name)) {
    args.path = path.posix.normalize(String(args.path || '.').replaceAll('\\', '/'));
  }
  if (name === 'image_edit') args.output_path = path.posix.normalize(String(args.output_path || '.').replaceAll('\\', '/'));
  if (name === 'read_file') { args.start_line ??= 1; args.max_lines ??= 240; }
  if (name === 'run_command') { args.cwd = path.posix.normalize(String(args.cwd || '.').replaceAll('\\', '/')); delete args.timeout_ms; }
  return digest({ name, args });
}
function completedEffectKey(name, args, workspaceRoot) {
  if (!workspaceRoot || !args) return null;
  const resolve = target => {
    const absolute = path.resolve(workspaceRoot, target);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  };
  if (name === 'run_command' && typeof args.command === 'string' && args.command.trim()) {
    return digest({ name, cwd: resolve(String(args.cwd || '.')), command: args.command });
  }
  if (name === 'image_edit' && typeof args.path === 'string' && typeof args.output_path === 'string' && Array.isArray(args.operations)) {
    return digest({ name, path: resolve(args.path), target: resolve(args.output_path), expectedHash: args.expected_hash,
      targetHash: args.output_expected_hash, operations: args.operations });
  }
  if (name === 'move_files' && Array.isArray(args.moves)
    && args.moves.every(move => typeof move?.from === 'string' && typeof move?.to === 'string')) {
    const moves = args.moves.map(({ from, to, expected_hash }) => [resolve(from), resolve(to), expected_hash]);
    return digest({ name, moves });
  }
  if (!['write_file', 'edit_file'].includes(name) || typeof args.path !== 'string') return null;
  const changes = name === 'write_file' ? { content: args.content } : { old: args.old_text, new: args.new_text };
  return digest({ name, path: resolve(args.path), expectedHash: args.expected_hash, changes });
}

function boundedSet(map, key, value) {
  map.delete(key); map.set(key, value);
  if (map.size > CACHE_LIMIT) map.delete(map.keys().next().value);
}

// Only actual tool results establish progress. Reworded prose and changing activity timestamps do not.
function createModelLoopGuard({ workspaceRoot, resumedOperations = [] } = {}) {
  const observed = new Map(), successfulEffects = new Map(), resumedEffects = new Map(), unknownEffects = new Map(), completedOperations = new Map();
  for (const operation of resumedOperations) {
    if (operation.status !== 'succeeded') continue;
    // Older histories retained the actual command and resolved directory, but no fingerprint.
    const key = operation.completedEffectKey || (operation.name === 'run_command' && operation.exitCode === 0 && path.isAbsolute(operation.path || '')
      ? completedEffectKey(operation.name, { command: operation.detail, cwd: operation.path }, workspaceRoot) : null);
    if (key) boundedSet(completedOperations, key, { ok: true, completed_in_prior_attempt: true });
  }
  let history = [], recoveries = 0, replayGuard = false;
  return {
    protectCompletedEffects(messages, shouldProtect = () => true) {
      const calls = new Map();
      for (const item of messages) {
        for (const call of item.tool_calls || []) calls.set(call.id, call.function);
        const call = item.role === 'tool' && calls.get(item.tool_call_id);
        if (!call || READ_ONLY.has(call.name)) continue;
        try {
          const args = JSON.parse(call.arguments), result = JSON.parse(item.content);
          if (result?.ok === true && shouldProtect(call.name, args)) boundedSet(resumedEffects, callKey(call.name, args), result);
        } catch { /* Skip unusable legacy results. */ }
      }
    },
    protectUnknownEffects(messages) {
      const calls = new Map();
      for (const item of messages) {
        for (const call of item.tool_calls || []) calls.set(call.id, call.function);
        const call = item.role === 'tool' && calls.get(item.tool_call_id);
        if (!call || READ_ONLY.has(call.name)) continue;
        try {
          const args = JSON.parse(call.arguments), result = JSON.parse(item.content);
          if (result?.outcome_unknown === true) boundedSet(unknownEffects, callKey(call.name, args), true);
        } catch { /* Skip unusable legacy results. */ }
      }
    },
    protectSuccessfulEffects() { replayGuard = true; },
    replay(name, args) {
      if (READ_ONLY.has(name)) return null;
      const key = callKey(name, args);
      if (unknownEffects.has(key)) return { ok: false, outcome_unknown: true, loop_replay_blocked: true,
        error: '此前副作用的执行结果未知，已阻止自动重发。请先只读核验相关资源；仍无法确认时停止并报告不确定性。' };
      const completed = completedOperations.size && completedOperations.get(completedEffectKey(name, args, workspaceRoot));
      if (completed) return { ok: false, loop_replay_blocked: true, cached_result: completed,
        error: '该操作已在接续前成功完成。请使用原操作记录核对结果，并继续未完成的步骤。' };
      if (!replayGuard && !resumedEffects.size) return null;
      const previous = resumedEffects.get(key) || (replayGuard && successfulEffects.get(key));
      return previous ? { ok: false, loop_replay_blocked: true, cached_result: previous,
        error: '循环恢复已拦截相同成功操作的重复提交。以下是已执行结果，请核对实际状态后换方法继续，不能重放副作用。' } : null;
    },
    observe(name, args, result, status, replayed = false) {
      const { activity, modelImages, durationMs, elapsedMs, startedAt, endedAt, ...evidence } = result || {};
      const key = callKey(name, args), resultHash = digest(evidence);
      if (observed.get(key) !== resultHash) { recoveries = 0; boundedSet(observed, key, resultHash); }
      if (!replayed && !READ_ONLY.has(name) && status === 'succeeded' && result?.ok !== false) {
        // Validation commands must run again after a real file mutation.
        if (FILE_CHANGES.has(name)) successfulEffects.clear();
        boundedSet(successfulEffects, key, evidence);
      }
      history.push(key + ':' + resultHash);
      if (history.length > HISTORY_LIMIT) history.shift();
      let period = 0;
      for (let size = 1; size <= MAX_PERIOD; size++) {
        const length = Math.max(MIN_REPEAT, size * 3);
        if (history.length < length) continue;
        const tail = history.slice(-length);
        if (tail.every((item, index) => index < size || item === tail[index - size])) { period = size; break; }
      }
      if (!period) return null;
      history = [];
      replayGuard = true;
      if (recoveries >= MAX_RECOVERIES) return { blocked: true, recoveries, period };
      recoveries++;
      return { blocked: false, recoveries, period };
    },
    resetExecutor() { history = []; recoveries = 0; },
  };
}

module.exports = { createModelLoopGuard, completedEffectKey, MAX_RECOVERIES };
