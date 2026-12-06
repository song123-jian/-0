// The bundled Codex App Server validates goal objectives after trimming Unicode whitespace.
const MAX_CONVERSATION_GOAL_CHARS = 4000;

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

module.exports = { MAX_CONVERSATION_GOAL_CHARS, normalizeConversationGoal, validateConversationGoal };
