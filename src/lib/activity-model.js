export function baseOperationName(name) {
  return name?.replace(/^(?:independent_|subagent\.|takeover_)+/, '');
}

// Text, delivered media and compaction notices are boundaries, never summaries of adjacent calls.
export function groupActivities(transcript) {
  const firstText = transcript.findIndex(entry => entry.type === 'text');
  const lastText = transcript.findLastIndex(entry => entry.type === 'text');
  const rows = [];
  let pending = [];
  function flush() {
    if (!pending.length) return;
    const single = pending.length === 1 && !pending[0].operation.visualization;
    rows.push(single ? pending[0] : { type: 'steps', entries: pending });
    pending = [];
  }
  for (const [index, entry] of transcript.entries()) {
    const { operation } = entry;
    if (operation?.name === 'model_quality_warning') continue;
    const image = operation?.status === 'succeeded' && operation.screenshot?.dataUrl;
    const chart = operation?.visualization && (index < firstText || index > lastText);
    if (!operation || image || chart || operation.name === 'context_compaction') {
      flush();
      rows.push(entry);
    } else {
      pending.push(entry);
    }
  }
  flush();
  return rows;
}

// An explicit choice outlives progress updates and a single row becoming a group.
export function activityRowOpen(operation, choices) {
  return choices.get('row:' + operation.id) ?? false;
}

export function activityGroupState(entries, active, choices) {
  const key = 'group:' + entries[0].operation.id;
  const running = active && entries.some(({ operation }) => operation.status === 'running');
  const selected = entries.some(({ operation }) => choices.get('row:' + operation.id));
  return { key, running, open: choices.get(key) ?? selected };
}
