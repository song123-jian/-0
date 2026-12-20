const resultTools = new Set([
  'write_file', 'edit_file', 'artifact_write', 'artifact_patch',
  'artifact_image', 'spreadsheet_edit', 'image_edit',
]);

const isResultWrite = operation => operation.status === 'succeeded' && operation.replayed !== true
  && resultTools.has(operation.name?.replace(/^(?:subagent\.|takeover_|independent_)+/u, ''));

export function hasTaskResultEvidence(messages) {
  return taskChangeIds(messages).length > 0 || messages.some(message => message.role === 'assistant'
    && message.operations?.some(operation => isResultWrite(operation) && typeof operation.path === 'string' && operation.path.length > 0));
}

export function taskFile(workspaceRoot, value) {
  if (typeof workspaceRoot !== 'string' || typeof value !== 'string' || value.length > 4096) return null;
  const windows = /^[a-z]:[\\/]/i.test(workspaceRoot);
  if (!windows && !/^\/(?!\/)/.test(workspaceRoot)) return null;
  const normalize = path => windows ? path.replaceAll('\\', '/') : path;
  const keyOf = path => windows ? path.toLowerCase() : path;
  const root = normalize(workspaceRoot).replace(/\/+$/, '');
  const target = normalize(value);
  const absolute = /^(?:[a-z]:)?\//i.test(target);
  if (absolute && !keyOf(target).startsWith(keyOf(root + '/'))) return null;
  const relative = absolute ? target.slice(root.length + 1) : target.replace(/^\.\//, '');
  const segments = relative.split('/');
  if (segments.some(part => !part || part === '.' || part === '..' || /[\x00-\x1f\x7f]/.test(part)
    || windows && (/[:<>|?*"]/u.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:[. ]|$)/i.test(part)))) return null;
  const path = root + '/' + relative;
  return { path: windows ? path.replaceAll('/', '\\') : path, relative, name: segments.at(-1), key: keyOf(relative) };
}

export function checkDeliveryFile(grant, file, root) {
  if (!grant?.selectedPath) throw Error('目标已不是文件。');
  if (!file.receipt) return;
  if (taskFile(root, grant.selectedPath)?.key !== file.key || grant.size !== file.receipt.size || grant.mtimeMs !== file.receipt.mtimeMs) {
    throw Error('交付文件已变化。可在全部结果中核对当前文件。');
  }
}

export function taskChangeIds(messages) {
  return [...new Set(messages.filter(message => message.role === 'assistant' && !message.pending)
    .map(message => message.fileChanges?.id).filter(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))];
}

export function collectTaskResults(messages, summaries, workspaceRoot, { turnId } = {}) {
  const files = new Map();
  const record = (path, kind, stamp, changeId) => {
    const file = taskFile(workspaceRoot, path);
    if (!file) return;
    files.delete(file.key);
    if (kind !== 'deleted') files.set(file.key, { ...file, kind, stamp, ...(changeId && { changeId }) });
  };
  for (const message of messages) {
    if (message.role !== 'assistant' || turnId && message.id !== turnId) continue;
    const summary = message.pending ? null : summaries.get(message.fileChanges?.id);
    if (summary?.undone || turnId && summary?.undoPending) continue;
    for (const operation of message.operations || []) {
      if (isResultWrite(operation)) {
        record(operation.path, 'written', operation.id || operation.endedAt || message.id);
      }
    }
    for (const file of summary?.files || []) {
      if (['added', 'modified', 'deleted'].includes(file.kind)) record(file.path, file.kind, summary.id || message.id, summary.undoPending ? undefined : summary.id);
    }
  }
  const results = [...files.values()].reverse();
  if (!turnId) return results;
  const delivery = messages.find(message => message.id === turnId)?.delivery;
  if (!delivery) return results;
  const declared = new Map(delivery.artifacts.map(receipt => [taskFile(workspaceRoot, receipt.path)?.key, receipt]));
  return results.filter(file => declared.has(file.key)).map(file => ({ ...file, receipt: declared.get(file.key) }));
}
