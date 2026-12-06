const { createHash } = require('node:crypto');
const { cleanText } = require('./dev-services.cjs');
const { projectPathKey } = require('./project-registry.cjs');
const { createJsonStore } = require('./storage.cjs');

const trustKey = (scope, handler) => createHash('sha256').update(JSON.stringify([
  scope.projectId, projectPathKey(scope.workspaceRoot), handler.id, projectPathKey(handler.source),
])).digest('hex');

function isHookTrusted(data, scope, handler) {
  return Boolean(scope.projectId && handler?.revision && data[trustKey(scope, handler)] === handler.revision);
}

function createPromptHookTrust(file) {
  const store = createJsonStore(file, {});
  const validate = data => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无法读取钩子信任记录，原文件已保留。');
    return data;
  };
  return {
    read: async () => validate(await store.read()),
    set(scope, input, loadCurrent) {
      return store.update(async (stored) => {
        const data = validate(stored);
        const handler = await loadCurrent();
        if (!scope.projectId || !handler || handler.id !== input.id || handler.revision !== input.revision) {
          throw new Error('钩子或配置已变化，请刷新后重新确认。');
        }
        const key = trustKey(scope, handler);
        if (input.trusted) data[key] = handler.revision;
        else delete data[key];
        return data;
      });
    },
  };
}

function conversationHookOutcome(result, event) {
  if (result.timedOut || result.cancelled) return { warning: result.timedOut ? '钩子超时。' : '钩子已停止。' };
  const stderr = cleanText(result.stderr).trim();
  if (event === 'UserPromptSubmit' && result.exitCode === 2 && stderr) return { block: stderr };
  if (!result.ok) return { warning: '钩子未正常退出（退出码 ' + (result.exitCode ?? '未知') + '）。' };
  if (result.truncated) return { warning: '钩子输出超过读取上限。' };
  const stdout = String(result.stdout || '').trim();
  if (!stdout) return {};
  if (!stdout.startsWith('{') && !stdout.startsWith('[')) return { context: cleanText(stdout).trim() };
  const invalid = { warning: `钩子返回的 ${event} JSON 无效。` };
  let parsed;
  try { parsed = JSON.parse(stdout); }
  catch { return invalid; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid;
  const text = value => typeof value === 'string' ? cleanText(value).trim() : '';
  if (parsed.continue === false) return { block: text(parsed.stopReason) || '钩子要求停止发送。' };
  if (event === 'UserPromptSubmit' && parsed.decision === 'block') return text(parsed.reason) ? { block: text(parsed.reason) } : { warning: '钩子没有提供阻止发送的原因。' };
  const specific = parsed.hookSpecificOutput;
  if (specific != null && specific.hookEventName !== event) return invalid;
  const warning = text(parsed.systemMessage);
  return { ...(warning ? { warning } : {}), ...(specific ? { context: text(specific.additionalContext) } : {}) };
}

module.exports = { createPromptHookTrust, isHookTrusted, conversationHookOutcome };
