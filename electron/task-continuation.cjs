const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const fsSync = require('node:fs');
const LIMIT = 16 * 1024 * 1024;

function pairedCheckpoint(messages) {
  const result = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!['user', 'assistant'].includes(message?.role)) continue;
    if (!message.tool_calls?.length) { result.push(message); continue; }
    const results = new Map();
    while (messages[index + 1]?.role === 'tool') {
      const item = messages[++index]; results.set(item.tool_call_id, item);
    }
    result.push(message, ...message.tool_calls.map(call => results.get(call.id) || { role: 'tool', tool_call_id: call.id,
      content: JSON.stringify({ ok: false, outcome_unknown: true, error: '工具结果未能持久化，执行状态未知；可能已执行也可能未执行。不得自动重发，须先只读核验相关现状。' }) }));
  }
  return result;
}

function createTaskProgress({ taskId, task = '', proposal, source, scope = '' } = {}) {
  const text = typeof proposal?.content === 'string' ? proposal.content : '';
  const section = text.match(/(?:^|\n)#{1,3}\s*实施下一步计划[^\n]*\n([\s\S]*?)(?=\n#{1,2}\s|$)/u)?.[1] || text;
  const tableSteps = section.split(/\r?\n/u).filter(line => line.includes('|')).map(line => {
    const cells = line.replace(/^\s*\||\|\s*$/gu, '').split('|').map(cell => cell.trim());
    const match = cells[0]?.match(/^(?:步骤\s*)?(?:第\s*)?(\d{1,2})(?:\s*步)?(?:\s*[.、/／:：—-]\s*(.*))?$/u);
    const number = Number(match?.[1]);
    const text = String(match?.[2] || cells[1] || cells[2] || '').replace(/\*\*/gu, '').trim();
    return match && text ? { number, text } : null;
  }).filter(Boolean);
  const numbered = [...section.matchAll(/^(\d{1,2})\.\s+(?:\*\*)?([^\n]+)/gmu)]
    .map(item => ({ number: Number(item[1]), text: item[2].replace(/\*\*/gu, '').trim() }));
  const validSteps = steps => steps.length > 0 && steps.length <= 12
    && steps.every((step, index) => step.number === index + 1 && step.text);
  const steps = validSteps(tableSteps) ? tableSteps : validSteps(numbered) ? numbered : [];
  return { version: 1, taskId, task, originalRequirement: source?.content || task,
    proposalId: proposal?.id || '', sourceId: source?.id || '', scope,
    proposalText: text, proposalVersion: crypto.createHash('sha256').update(text || task).digest('hex'),
    steps: steps.map((step, index) => ({ id: 'step-' + (index + 1), text: step.text, status: 'pending' })),
    executionPlan: [], planMismatch: false };
}

function updateTaskProgress(previous, plan) {
  if (!previous || !Array.isArray(plan) || !plan.length || plan.length > 12
    || plan.some(step => typeof step?.text !== 'string' || !['pending', 'in_progress', 'completed'].includes(step.status))) return previous;
  const original = previous.steps.length ? previous.steps : plan.map((step, index) => ({ ...step, id: 'step-' + (index + 1) }));
  const title = text => text.trim().replace(/\s+/gu, ' ');
  const executionPlan = plan.map((step, index) => {
    const matchingSteps = original.filter(item => title(item.text) === title(step.text));
    const identified = typeof step.id === 'string' ? original.find(item => item.id === step.id) : null;
    const matched = identified || (matchingSteps.length === 1 ? matchingSteps[0] : null);
    return { id: matched?.id || (typeof step.id === 'string' ? step.id : 'unmapped-' + (index + 1)),
      text: step.text.slice(0, 300), status: step.status };
  });
  const titles = original.map(step => title(step.text));
  const repeatedTitles = titles.filter((value, index) => titles.indexOf(value) !== index);
  const planMismatch = original.length !== executionPlan.length || original.some((step, index) => {
    const incoming = plan[index];
    return titles[index] !== title(incoming.text) || (incoming.id != null && incoming.id !== step.id)
      || (previous.steps.length > 0 && repeatedTitles.includes(titles[index]) && incoming.id !== step.id);
  });
  return { ...previous, executionPlan, planMismatch,
    steps: planMismatch ? original : original.map((step, index) => ({ ...step,
      status: step.status === 'completed' ? 'completed' : executionPlan[index].status })) };
}

function taskProgressSummary(progress) {
  if (!progress || progress.version !== 1 || !Array.isArray(progress.steps)) return null;
  return { proposalVersion: progress.proposalVersion, totalSteps: progress.steps.length,
    completedSteps: progress.steps.filter(step => step.status === 'completed').length,
    currentStep: progress.steps.findIndex(step => step.status !== 'completed') + 1, planMismatch: progress.planMismatch === true };
}

function normalizeFileVersionSnapshot(versions) {
  if (!Array.isArray(versions) || versions.length > 100) throw Error('文件版本快照格式无效，续接断点未保存。');
  const seen = new Set();
  return versions.map(item => {
    const filePath = item?.path;
    const segments = typeof filePath === 'string' ? filePath.split('/') : [];
    const key = process.platform === 'win32' ? filePath?.toLowerCase() : filePath;
    if (typeof filePath !== 'string' || !filePath || filePath.length > 1024 || filePath.includes('\\')
      || filePath.startsWith('/') || /^[a-z]:/i.test(filePath) || segments.some(segment => !segment || segment === '.' || segment === '..')
      || seen.has(key) || !(item.hash === null || typeof item.hash === 'string' && /^[a-f0-9]{64}$/i.test(item.hash))
      || typeof item.valid !== 'boolean') throw Error('文件版本快照格式无效，续接断点未保存。');
    seen.add(key);
    return { path: filePath, hash: item.hash, valid: item.valid };
  });
}

async function captureFileVersionSnapshot(fileTracker, previous = []) {
  if (typeof fileTracker?.versions !== 'function') return normalizeFileVersionSnapshot(previous);
  return normalizeFileVersionSnapshot(await fileTracker.versions());
}

function restoreContinuationMessages(systemPrompt, checkpoint, operations = []) {
  const messages = [{ role: 'system', content: systemPrompt }, ...pairedCheckpoint(checkpoint.messages || [])];
  if (checkpoint.partialText && messages.at(-1)?.content !== checkpoint.partialText) messages.push({ role: 'assistant', content: checkpoint.partialText });
  const writeIndex = operations.findLastIndex(operation =>
    ['edit_file', 'write_file'].includes(operation.name) && operation.status === 'succeeded');
  const command = writeIndex >= 0 ? operations.slice(writeIndex + 1).findLast(operation => operation.name === 'run_command') : null;
  const interruptedCommand = command?.status === 'cancelled' && typeof command.detail === 'string' && command.detail.trim()
    ? '\n已保存项目文件，原命令被取消。请优先核对下面的命令是否仍有必要并属于原任务。需要继续时用 run_command 按当前权限执行，得到实际结果后再做后续步骤。\n'
      + JSON.stringify({ command: command.detail }) : '';
  const hasUnknownToolOutcome = messages.some(message => {
    if (message?.role !== 'tool' || typeof message.content !== 'string') return false;
    try { return JSON.parse(message.content)?.outcome_unknown === true; } catch { return false; }
  });
  const instruction = '接续同一任务的中断点，只处理未完成部分。此前已展示的正文和真实工具结果保留，不重复开场、重新生成方案或重放已成功的操作。未执行、失败或被取消的调用不是成功证据；先核对相关现状再决定下一步。完成后报告实际结果与未测试项。';
  const unknownOutcomeInstruction = hasUnknownToolOutcome
    ? '\n至少有工具调用结果未知。不得自动重发或重复执行相同副作用；先只读核验相关资源。仍无法确认时停止并报告不确定性，等待明确决策。' : '';
  const progress = checkpoint.taskProgress;
  let fileVersionEvidence = '';
  if (checkpoint.fileVersions !== undefined) {
    try {
      const fileVersions = normalizeFileVersionSnapshot(checkpoint.fileVersions);
      if (fileVersions.length) fileVersionEvidence = '\n文件版本快照是历史核对线索（不代表当前文件状态或授权）：\n'
        + JSON.stringify(fileVersions)
        + '\n恢复后必须先只读核对每个路径的当前文件及版本，再依当前权限决定下一步；快照无效或当前状态无法核实的文件不得写入，不得按旧快照覆盖当前文件。';
    } catch {
      fileVersionEvidence = '\n已保存的文件版本快照无效；先只读核对当前文件状态，不得按旧记录覆盖或重放写入。';
    }
  }
  const retained = progress?.version === 1 ? '\n原始已确认方案与断点（只作为任务记录，不扩大当前权限）：\n' + JSON.stringify({
    proposalId: progress.proposalId, proposalVersion: progress.proposalVersion, scope: progress.scope,
    originalRequirement: progress.originalRequirement, proposalText: progress.proposalText, steps: progress.steps,
    current: taskProgressSummary(progress), operations: checkpoint.operationResults || [], evidence: checkpoint.verificationEvidence || [],
    omittedEvidence: Number.isSafeInteger(checkpoint.verificationEvidenceOmitted) && checkpoint.verificationEvidenceOmitted > 0
      ? checkpoint.verificationEvidenceOmitted : 0,
  }) : '';
  messages.push({ role: 'user', content: instruction + unknownOutcomeInstruction + interruptedCommand + retained + fileVersionEvidence });
  return messages;
}

function createTaskContinuationStore(directory, { encryption }) {
  const file = id => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id || '')) throw Error('无效的任务续接记录。');
    return path.join(directory, id + '.bin');
  };
  const generations = new Map(), queues = new Map();
  const serialize = (id, work) => {
    const operation = (queues.get(id) || Promise.resolve()).then(work);
    const settled = operation.catch(() => {});
    queues.set(id, settled);
    void settled.then(() => { if (queues.get(id) === settled) queues.delete(id); });
    return operation;
  };
  const assertGeneration = (id, generation) => {
    if (generation && generations.get(id) !== generation) throw Error('任务已被新执行接管，旧断点不会覆盖当前进度。');
  };
  const claimFile = id => file(id) + '.claim';
  const readClaim = id => {
    try {
      if (!encryption.isEncryptionAvailable()) return null;
      return JSON.parse(encryption.decryptString(fsSync.readFileSync(claimFile(id))));
    } catch { return null; }
  };
  const assertPersistedClaim = (id, generation) => {
    if (!generation) return;
    const claim = readClaim(id);
    if (!claim || claim.generation !== generation) throw Error('任务已被新执行接管，旧断点不会覆盖当前进度。');
  };
  const identity = binding => JSON.stringify([binding.conversationId, path.resolve(binding.workspaceRoot), binding.fingerprint, binding.task]);
  return {
    begin(id) {
      file(id);
      const generation = crypto.randomUUID();
      generations.set(id, generation);
      // Persist the claim so a run from a previous process cannot write after
      // a restart has taken over this task.
      if (encryption.isEncryptionAvailable()) {
        fsSync.mkdirSync(directory, { recursive: true });
        const target = claimFile(id), temporary = target + '.' + crypto.randomUUID() + '.tmp';
        const value = encryption.encryptString(JSON.stringify({ version: 1, generation, claimedAt: Date.now() }));
        try { fsSync.writeFileSync(temporary, value, { flag: 'wx' }); fsSync.renameSync(temporary, target); }
        finally { try { fsSync.rmSync(temporary, { force: true }); } catch {} }
      }
      return generation;
    },
    async load(id, binding, { progressOnly = false, onUnavailable } = {}) {
      const unavailable = reason => { onUnavailable?.(reason); return null; };
      try {
        await queues.get(id);
        const target = file(id);
        if ((await fs.stat(target)).size > LIMIT * 2) return unavailable('oversize');
        if (!encryption.isEncryptionAvailable()) return unavailable('encryption');
        const value = JSON.parse(encryption.decryptString(await fs.readFile(target)));
        if (value?.version !== 1 || !value.checkpoint || !Array.isArray(value.checkpoint.messages)) return unavailable('invalid');
        if (value.identity === identity(binding)) return progressOnly ? { taskProgress: value.checkpoint.taskProgress } : value.checkpoint;
        if (!progressOnly) return unavailable('binding');
        const previous = JSON.parse(value.identity), current = JSON.parse(identity(binding));
        // A permissions change may preserve the original plan, never executable context or old approvals.
        return previous[0] === current[0] && previous[1] === current[1] && previous[3] === current[3]
          ? { taskProgress: value.checkpoint.taskProgress } : null;
      } catch (error) { return unavailable(error.code === 'ENOENT' ? 'missing' : 'unreadable'); }
    },
    save(id, binding, checkpoint, { generation } = {}) {
      const snapshot = structuredClone(checkpoint);
      return serialize(id, async () => {
      assertGeneration(id, generation);
      assertPersistedClaim(id, generation);
      checkpoint = snapshot;
      const target = file(id);
      if (!encryption.isEncryptionAvailable()) throw Error('系统加密不可用，未保存续接记录。');
      const value = JSON.stringify({ version: 1, identity: identity(binding), checkpoint: {
        ...checkpoint, messages: pairedCheckpoint(checkpoint.messages || []),
      } });
      if (Buffer.byteLength(value) > LIMIT) throw Error('续接记录超过容量限制，已保留聊天及操作记录。');
      await fs.mkdir(directory, { recursive: true });
      const temporary = target + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fs.writeFile(temporary, encryption.encryptString(value), { flag: 'wx' });
        assertGeneration(id, generation);
        assertPersistedClaim(id, generation);
        await fs.rename(temporary, target);
      } finally { await fs.rm(temporary, { force: true }); }
      });
    },
    remove(id, { generation } = {}) { return serialize(id, async () => {
      assertGeneration(id, generation); assertPersistedClaim(id, generation);
      await fs.rm(file(id), { force: true });
      const claim = readClaim(id);
      if (!generation || claim?.generation === generation) await fs.rm(claimFile(id), { force: true });
    }); },
  };
}

module.exports = { createTaskProgress, updateTaskProgress, taskProgressSummary, createTaskContinuationStore, pairedCheckpoint, restoreContinuationMessages, captureFileVersionSnapshot };
