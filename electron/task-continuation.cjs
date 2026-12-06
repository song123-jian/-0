const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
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
      content: JSON.stringify({ ok: false, stopped_before_execution: true, error: '停止前此调用未执行；请依据现状决定是否仍需执行。' }) }));
  }
  return result;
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
  const instruction = '接续同一任务的中断点，只处理未完成部分。此前已展示的正文和真实工具结果保留，不重复开场、重新生成方案或重放已成功的操作。未执行、失败或被取消的调用不是成功证据；先核对相关现状再决定下一步。完成后报告实际结果与未测试项。';
  messages.push({ role: 'user', content: instruction + interruptedCommand });
  return messages;
}

function createTaskContinuationStore(directory, { encryption }) {
  const file = id => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id || '')) throw Error('无效的任务续接记录。');
    return path.join(directory, id + '.bin');
  };
  const identity = binding => JSON.stringify([binding.conversationId, path.resolve(binding.workspaceRoot), binding.fingerprint, binding.task]);
  return {
    async load(id, binding) {
      try {
        const target = file(id);
        if ((await fs.stat(target)).size > LIMIT * 2 || !encryption.isEncryptionAvailable()) return null;
        const value = JSON.parse(encryption.decryptString(await fs.readFile(target)));
        return value.version === 1 && value.identity === identity(binding) ? value.checkpoint : null;
      } catch { return null; }
    },
    async save(id, binding, checkpoint) {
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
        await fs.rename(temporary, target);
      } finally { await fs.rm(temporary, { force: true }); }
    },
    async remove(id) { await fs.rm(file(id), { force: true }); },
  };
}

module.exports = { createTaskContinuationStore, pairedCheckpoint, restoreContinuationMessages };
