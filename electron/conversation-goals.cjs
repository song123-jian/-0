// The bundled Codex App Server validates goal objectives after trimming Unicode whitespace.
const MAX_CONVERSATION_GOAL_CHARS = 4000;

function goalTimestamp(value) {
  const timestamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : null;
}

function goalElapsedMs(run, now = Date.now()) {
  const elapsedMs = Math.max(0, Math.floor(Number(run?.elapsedMs) || 0));
  if (run?.status !== 'running') return elapsedMs;
  const startedAt = goalTimestamp(run.startedAt);
  const currentTime = goalTimestamp(now);
  if (startedAt === null || currentTime === null || currentTime < startedAt) return elapsedMs;
  return elapsedMs + currentTime - startedAt;
}

function normalizeGoalRun(value, now = Date.now(), pauseRunning = false) {
  if (!value || typeof value !== 'object') return undefined;
  const status = ['running', 'completed', 'blocked', 'paused', 'budget'].includes(value.status) ? value.status : 'paused';
  const normalizedStatus = status === 'running' && pauseRunning ? 'paused' : status;
  const elapsedMs = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(Number(value.elapsedMs) || 0)));
  const startedAt = normalizedStatus === 'running' ? goalTimestamp(value.startedAt) ?? goalTimestamp(now) : null;
  const runId = typeof value.runId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value.runId) ? value.runId : '';
  const messageId = typeof value.messageId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value.messageId) ? value.messageId : '';
  return {
    status: normalizedStatus,
    rounds: Math.max(0, Math.floor(Number(value.rounds) || 0)),
    summary: String(value.summary || ''),
    elapsedMs,
    ...(runId ? { runId } : {}),
    ...(messageId ? { messageId } : {}),
    ...(startedAt !== null ? { startedAt } : {}),
  };
}

function transitionGoalRun(value, status, now = Date.now(), patch = {}) {
  const elapsedMs = goalElapsedMs(value, now);
  return normalizeGoalRun({ ...value, ...patch, status, elapsedMs, ...(status === 'running' ? { startedAt: now } : { startedAt: undefined }) }, now);
}

function normalizeConversationGoal(value) {
  return typeof value === 'string' ? value : '';
}

function validateConversationGoal(value) {
  const objective = normalizeConversationGoal(value).replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  if (!objective) return { objective, error: '目标不能为空。' };
  let length = 0;
  for (const _ of objective) {
    if (++length > MAX_CONVERSATION_GOAL_CHARS) return { objective, error: `目标最多 ${MAX_CONVERSATION_GOAL_CHARS} 个字符。` };
  }
  return { objective, error: '' };
}

function matchesGoalPrompt(prompt, objective) {
  return typeof prompt === 'string' && Boolean(objective)
    && (prompt.startsWith('开始此目标：' + objective + '\n') || prompt.startsWith('继续此目标：' + objective + '\n'));
}

module.exports = {
  MAX_CONVERSATION_GOAL_CHARS,
  matchesGoalPrompt,
  goalElapsedMs,
  normalizeConversationGoal,
  normalizeGoalRun,
  transitionGoalRun,
  validateConversationGoal,
};
