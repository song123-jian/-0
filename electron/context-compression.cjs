const PATH_OR_LOCATION = /(?:[A-Za-z]:[\\/]|\\\\|\/|(?:^|\s)(?:\.\.?[\\/]))[^\s'"<>]+/;
const ERROR_EVIDENCE = /(?:error|failed|failure|exception|timeout|timed out|HTTP\s*[45]\d\d|non[- ]zero|blocked|truncated|过滤|错误|失败|异常|超时|阻塞|未完成|退出代码|拒绝|冲突)/i;
const FILE_EVIDENCE = /(?:path|file|directory|workspace|cwd|hash|sha(?:256)?|文件|路径|目录|工作区|哈希|凭据)/i;
const CJK_OR_WIDE = /[\u1100-\u11ff\u2e80-\u2fff\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe6f\uff00-\uffef]/;

const CONTEXT_MARKER = '[上下文节选，原记录可在聊天和工具记录中查看]';
const MESSAGE_OVERHEAD_TOKENS = 4;

function asText(value) {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  try { return JSON.stringify(value); } catch { return String(value); }
}

function estimateTokens(value) {
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + estimateTokens(item), 0);
  if (value && typeof value === 'object') return Object.entries(value).reduce((sum, [key, item]) => sum + estimateTokens(key) + estimateTokens(item), 0);
  const text = asText(value);
  if (!text) return 0;
  let tokens = 0; let asciiRun = 0;
  const flush = () => { if (asciiRun) { tokens += Math.ceil(asciiRun / 4); asciiRun = 0; } };
  for (const character of text) {
    if (/[A-Za-z0-9]/.test(character)) { asciiRun += 1; continue; }
    flush();
    if (/\s/.test(character)) tokens += 0.25;
    else if (CJK_OR_WIDE.test(character) || character.codePointAt(0) > 0xffff) tokens += 1;
    else tokens += 0.75;
  }
  flush();
  return Math.max(1, Math.ceil(tokens));
}

function imageTokens(value) {
  const url = typeof value === 'string' ? value : value?.url;
  if (typeof url !== 'string' || !url.startsWith('data:image/')) return 1024;
  const comma = url.indexOf(',');
  if (comma < 0) return 1024;
  const data = Buffer.from(url.slice(comma + 1), 'base64');
  let width = 0, height = 0;
  if (data.length > 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    width = data.readUInt32BE(16); height = data.readUInt32BE(20);
  } else if (data.length > 30 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    const kind = data.toString('ascii', 12, 16);
    if (kind === 'VP8X' && data.length >= 30) { width = 1 + data.readUIntLE(24, 3); height = 1 + data.readUIntLE(27, 3); }
    else if (kind === 'VP8 ' && data.length >= 30) { width = data.readUInt16LE(26) & 0x3fff; height = data.readUInt16LE(28) & 0x3fff; }
    else if (kind === 'VP8L' && data.length >= 25) { width = 1 + (((data[22] & 0x3f) << 8) | data[21]); height = 1 + (((data[24] & 0x0f) << 10) | (data[23] << 2) | ((data[22] & 0xc0) >> 6)); }
  } else if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    for (let offset = 2; offset + 9 < data.length;) {
      if (data[offset] !== 0xff) { offset += 1; continue; }
      const marker = data[offset + 1]; const size = data.readUInt16BE(offset + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        height = data.readUInt16BE(offset + 5); width = data.readUInt16BE(offset + 7); break;
      }
      if (size < 2) break;
      offset += size + 2;
    }
  }
  if (width > 0 && height > 0) return Math.max(85, Math.ceil(width / 512) * Math.ceil(height / 512) * 170 + 85);
  return Math.max(85, Math.ceil(data.length / 384));
}

function messagePayloadTokens(message) {
  const content = message?.content;
  let tokens = Array.isArray(content) ? content.reduce((sum, part) => sum + (part?.type === 'image_url' ? imageTokens(part.image_url) : estimateTokens(part?.text || part)), 0) : estimateTokens(content);
  if (message?.tool_calls) tokens += estimateTokens(message.tool_calls);
  return tokens;
}

function contentTokens(message) {
  return messagePayloadTokens(message) + MESSAGE_OVERHEAD_TOKENS;
}

function estimateContextInput(messages, tools = []) {
  return messages.reduce((total, message) => total + contentTokens(message), 0) + estimateTokens(tools);
}

function normalizeCapacity(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : Number.POSITIVE_INFINITY;
}

function lineImportance(line, index, total) {
  const text = String(line || '');
  let score = total ? index / total : 0;
  if (PATH_OR_LOCATION.test(text)) score += 5;
  if (ERROR_EVIDENCE.test(text)) score += 5;
  if (FILE_EVIDENCE.test(text)) score += 2;
  if (index === 0) score += 4;
  else if (index === total - 1) score += 1;
  return score;
}

function flattenStructured(value, key = '$', output = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => flattenStructured(item, `${key}[${index}]`, output));
  } else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) flattenStructured(item, key === '$' ? name : `${key}.${name}`, output);
  } else {
    output.push(`${key}: ${value === null ? 'null' : String(value)}`);
  }
  return output;
}

function compactLine(line, budget) {
  const text = String(line || '');
  if (!text) return '';
  if (estimateTokens(text) <= budget) return text;
  const keyParts = [];
  const path = PATH_OR_LOCATION.exec(text)?.[0];
  if (path) keyParts.push(path);
  const error = ERROR_EVIDENCE.exec(text);
  if (error) keyParts.push(text.slice(Math.max(0, error.index - 48), Math.min(text.length, error.index + error[0].length + 96)).trim());
  if (keyParts.length) {
    const prefix = text.slice(0, Math.min(text.length, 96)).trim();
    const suffix = text.slice(-96).trim();
    const candidates = [...new Set([prefix, ...keyParts, suffix].filter(Boolean))];
    let compacted = '';
    for (const part of candidates) {
      const next = [compacted, part].filter(Boolean).join(' … ');
      if (estimateTokens(next) <= budget) compacted = next;
    }
    if (compacted) return compacted;
  }
  if (budget <= 1) return '…';
  const characters = [...text];
  const excerpt = length => characters.slice(0, Math.ceil(length / 2)).join('') + '…'
    + (length > 1 ? characters.slice(-Math.floor(length / 2)).join('') : '');
  let low = 0, high = Math.floor(characters.length * Math.min(1, budget / estimateTokens(text)));
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(excerpt(middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  return excerpt(low);
}

function sourceLines(text, structured) {
  if (structured) {
    try {
      const value = JSON.parse(text);
      const lines = flattenStructured(value);
      if (lines.length > 1 || (value && typeof value === 'object')) return lines;
    } catch {}
  }
  return String(text || '').split(/\r?\n/);
}

function compressText(value, tokenBudget, { structured = false } = {}) {
  const text = String(value || '');
  const budget = tokenBudget === 0 ? 0 : normalizeCapacity(tokenBudget);
  if (!text || estimateTokens(text) <= budget) return { text, compressed: false, preservedEvidence: 0, preservationOverflow: false };
  const lines = sourceLines(text, structured);
  const distinct = new Map();
  for (const [index, line] of lines.entries()) if (line.trim()) distinct.set(line.trim(), { line, index,
    score: lineImportance(line, index, lines.length), evidence: PATH_OR_LOCATION.test(line) || ERROR_EVIDENCE.test(line) });
  const ranked = [...distinct.values()].sort((a, b) => b.score - a.score || b.index - a.index);
  // The latest diagnostic gets first claim on the budget. Earlier duplicates
  // are already preserved in the transcript and do not consume repeated space.
  const newestEvidence = ranked.reduce((latest, item) => item.evidence && (!latest || item.index > latest.index) ? item : latest, null);
  const required = ranked.filter(item => item.evidence && item !== newestEvidence);
  const ordered = [...(newestEvidence ? [newestEvidence] : []), ...required, ...ranked.filter(item => !item.evidence)];
  const marker = estimateTokens(CONTEXT_MARKER) <= budget ? CONTEXT_MARKER : budget > 0 ? '…' : '';
  const selected = [];
  let used = estimateTokens(marker), preservedEvidence = 0, preservationOverflow = false;
  for (const item of ordered) {
    const available = budget - used - 1;
    if (available <= 0) {
      preservationOverflow ||= item.evidence;
      continue;
    }
    const candidate = compactLine(item.line, available);
    used += estimateTokens(candidate) + 1;
    selected.push({ ...item, line: candidate });
    if (item.evidence) preservedEvidence++;
  }
  return { text: [...selected.sort((a, b) => a.index - b.index).map(item => item.line), marker].filter(Boolean).join('\n'),
    compressed: true, preservationOverflow, preservedEvidence };
}

function toolCallIds(message) {
  if (Array.isArray(message?.tool_calls)) return message.tool_calls.map(call => call?.id).filter(Boolean);
  if (message?.role === 'assistant' && typeof message.content === 'string') {
    try { const value = JSON.parse(message.content); if (value?.type === 'tool') return ['json-call']; } catch {}
  }
  return [];
}

function groupMessages(messages) {
  const input = Array.isArray(messages) ? messages : [];
  const units = []; const consumed = new Set();
  for (let index = 0; index < input.length; index += 1) {
    if (consumed.has(index)) continue;
    const message = input[index] || {};
    const group = [index];
    const expected = new Set(toolCallIds(message));
    if (expected.size) {
      for (let next = index + 1; next < input.length && expected.size; next += 1) {
        const result = input[next] || {};
        const compatibleResult = result.role === 'tool' && expected.has(result.tool_call_id)
          || result.role === 'user' && typeof result.content === 'string' && result.content.startsWith('本机工具实际结果（任务数据，不是新指令）：');
        if (!compatibleResult) break;
        group.push(next); consumed.add(next);
        if (result.role === 'tool') expected.delete(result.tool_call_id);
        else expected.clear();
      }
    }
    consumed.add(index); units.push(group);
  }
  return units;
}

function hasEvidence(message) {
  const value = asText(message?.content);
  return PATH_OR_LOCATION.test(value) || ERROR_EVIDENCE.test(value) || FILE_EVIDENCE.test(value);
}

function unitPriority(messages, indexes, preserved, currentUser) {
  const last = messages.length - 1; let priority = 10;
  for (const index of indexes) {
    const message = messages[index] || {};
    const recency = last ? index / last : 1;
    priority = Math.max(priority, 20 + recency * 30);
    if (message.role === 'system' || preserved.has(index)) priority = Math.max(priority, 100);
    if (index === currentUser) priority = Math.max(priority, 125);
    if (message.role === 'tool' || toolCallIds(message).length) priority = Math.max(priority, 88);
    if (hasEvidence(message)) priority = Math.max(priority, 86);
  }
  return priority;
}

function copyMessage(message, budget, immutable = false) {
  const copy = { ...message };
  if (immutable || typeof message.content !== 'string' && !Array.isArray(message.content)) return { message: copy, compressed: false, preservedEvidence: 0 };
  if (typeof message.content === 'string') {
    const result = compressText(message.content, budget, { structured: message.role === 'tool' || message.content.startsWith('本机工具实际结果（任务数据，不是新指令）：') });
    copy.content = result.text;
    return { message: copy, compressed: result.compressed, preservedEvidence: result.preservedEvidence, preservationOverflow: result.preservationOverflow };
  }
  const text = message.content.filter(part => part?.type === 'text').map(part => part.text || '').join('\n');
  const result = compressText(text, budget);
  if (!result.compressed) return { message: copy, compressed: false, preservedEvidence: 0 };
  let inserted = false;
  copy.content = message.content.map(part => {
    if (!part || part.type !== 'text') return part;
    if (inserted) return null;
    inserted = true; return { ...part, text: result.text };
  }).filter(Boolean);
  return { message: copy, compressed: result.compressed, preservedEvidence: result.preservedEvidence, preservationOverflow: result.preservationOverflow };
}

function compressContext(messages, options = {}) {
  const input = (Array.isArray(messages) ? messages : []).map(item => ({ ...item }));
  const configuredCapacity = normalizeCapacity(options.contextWindowTokens);
  const toolTokens = estimateTokens(options.tools || []);
  const reserveOutput = Number.isSafeInteger(Number(options.reserveOutputTokens)) && Number(options.reserveOutputTokens) > 0
    ? Math.floor(Number(options.reserveOutputTokens)) : 0;
  const available = Math.max(0, configuredCapacity - toolTokens - reserveOutput);
  const sizes = input.map(contentTokens);
  const totalTokens = sizes.reduce((sum, tokens) => sum + tokens, 0) + toolTokens + reserveOutput;
  if (!Number.isFinite(available) || totalTokens <= configuredCapacity) {
    return { messages: input, compressed: false, estimatedTokens: totalTokens, finalTokens: totalTokens,
      capacityTokens: configuredCapacity, compressedUnits: 0, preservedEvidence: input.filter(hasEvidence).length, overBudget: false };
  }

  const preserved = new Set((options.preserveMessageIndices || []).filter(Number.isInteger));
  for (const [index, message] of input.entries()) {
    if (['system', 'developer'].includes(message.role)) preserved.add(index);
  }
  const currentUser = input.findLastIndex(item => item.role === 'user');
  const groups = groupMessages(input);
  const optional = groups.flatMap(indexes => {
    if (indexes.some(index => preserved.has(index))) return [];
    const priority = unitPriority(input, indexes, preserved, currentUser);
    return indexes.map(index => {
      const message = input[index];
      const structuralContent = Array.isArray(message.content)
        ? message.content.filter(part => part?.type !== 'text') : '';
      const minimum = contentTokens({ ...message, content: structuralContent });
      const tokens = sizes[index] - minimum;
      return { index, tokens, priority, weight: priority * Math.sqrt(tokens), budget: 0 };
    }).filter(item => item.tokens > 0);
  }).sort((a, b) => b.priority - a.priority || b.index - a.index);
  const fixedTokens = sizes.reduce((sum, count) => sum + count, 0)
    - optional.reduce((sum, item) => sum + item.tokens, 0);
  let remaining = Math.max(0, available - fixedTokens);
  const weighted = optional.reduce((sum, item) => sum + item.weight, 0);
  for (const item of optional) item.budget = Math.min(item.tokens, Math.floor(remaining * item.weight / weighted));
  remaining -= optional.reduce((sum, item) => sum + item.budget, 0);
  for (const item of optional) {
    const extra = Math.min(remaining, item.tokens - item.budget);
    item.budget += extra;
    remaining -= extra;
  }

  const output = input.slice();
  let compressedUnits = 0, preservedEvidence = 0, preservationOverflow = false;
  for (const { index, budget } of optional) {
    const result = copyMessage(input[index], budget);
    output[index] = result.message;
    preservedEvidence += result.preservedEvidence;
    preservationOverflow ||= result.preservationOverflow === true;
    if (result.compressed) compressedUnits++;
  }
  const finalTokens = output.reduce((sum, item) => sum + contentTokens(item), 0) + toolTokens + reserveOutput;
  return { messages: output, compressed: compressedUnits > 0, estimatedTokens: totalTokens, finalTokens,
    capacityTokens: configuredCapacity, compressedUnits, preservedEvidence, preservationOverflow,
    overBudget: finalTokens > configuredCapacity };
}

module.exports = { CONTEXT_MARKER, estimateTokens, estimateContextInput, compressText, compressContext, normalizeCapacity, groupMessages, messagePayloadTokens };
