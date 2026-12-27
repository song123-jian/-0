const { estimateTokens, estimateContextInput } = require('./context-compression.cjs');

const SOURCE = Symbol.for('scodex.context.source');
const CATEGORIES = ['messages', 'systemTools', 'mcpTools', 'systemPrompt', 'skills', 'other'];

function sourceMessage(message, sections = []) {
  return { ...message, [SOURCE]: { content: message.content, sections } };
}

function sourceTools(tools, category) {
  return tools.map(tool => ({ ...tool, [SOURCE]: category }));
}

function toolBreakdown(tools, total, inMessages) {
  const result = Object.fromEntries(CATEGORIES.map(key => [key, 0]));
  let remaining = total;
  tools.forEach((tool, index) => {
    const category = CATEGORIES.includes(tool[SOURCE]) ? tool[SOURCE] : 'systemTools';
    const shape = inMessages ? JSON.stringify(tool.function) : tool;
    const amount = index === tools.length - 1 ? remaining : Math.min(remaining, estimateTokens(shape));
    result[category] += amount;
    remaining -= amount;
  });
  result.other += remaining;
  return result;
}

function contextBreakdown(messages, tools, { sentTokens, toolTokens, toolsInMessages = false } = {}) {
  const result = Object.fromEntries(CATEGORIES.map(key => [key, 0]));
  for (const message of messages) {
    const total = estimateContextInput([message]);
    if (!['system', 'developer'].includes(message.role)) {
      result.messages += total;
      continue;
    }
    const source = message[SOURCE];
    if (typeof source?.content !== 'string' || typeof message.content !== 'string' || !message.content.startsWith(source.content)) {
      result.other += total;
      continue;
    }
    let remainder = total;
    let cursor = 0;
    for (const section of source.sections) {
      if (!section.text || !CATEGORIES.includes(section.category)) continue;
      const offset = message.content.indexOf(section.text, cursor);
      if (offset < 0) continue;
      const amount = Math.min(remainder, estimateTokens(section.text));
      result[section.category] += amount;
      remainder -= amount;
      cursor = offset + section.text.length;
    }
    result.systemPrompt += remainder;
  }
  // Structured channels embed the exact catalog in the system message.
  // Move its estimate out of that bucket once, keeping the input total invariant.
  const catalog = toolBreakdown(tools, toolTokens, toolsInMessages);
  if (toolsInMessages) {
    let unassigned = toolTokens;
    for (const category of ['systemPrompt', 'other']) {
      const amount = Math.min(result[category], unassigned);
      result[category] -= amount;
      unassigned -= amount;
    }
    if (unassigned > 0) return null;
  }
  for (const key of CATEGORIES) result[key] += catalog[key];
  const remainder = sentTokens - Object.values(result).reduce((sum, value) => sum + value, 0);
  if (remainder < 0) return null;
  result.other += remainder;
  return { version: 1, basis: 'local-estimate', tokens: result };
}

function normalizeContextBreakdown(value, total) {
  if (value?.version !== 1 || value.basis !== 'local-estimate' || !Number.isSafeInteger(total) || total < 0) return null;
  const tokens = Object.fromEntries(CATEGORIES.map(key => [key, value.tokens?.[key]]));
  if (Object.values(tokens).some(count => !Number.isSafeInteger(count) || count < 0)
    || Object.values(tokens).reduce((sum, count) => sum + count, 0) !== total) return null;
  return { version: 1, basis: 'local-estimate', tokens };
}

module.exports = { sourceMessage, sourceTools, contextBreakdown, normalizeContextBreakdown };
