const { DELEGATE_ROLES, labelForMode } = require('./model-modes.cjs');
const field = (description, extra = {}) => ({ type: 'string', description, ...extra });
const tool = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });

const DEFINITIONS = [
  tool('subagent_start', '由主模型分配一个受控子任务。analysis 只返回分析；edit 可在 paths 指定的互不重叠路径内读写文件。可先启动多个不重叠任务，再继续主任务。', {
    title: field('任务短标题，最多100字符'), task: field('子任务说明，最多16000字符'), mode: { type: 'string', enum: ['analysis', 'edit'], description: 'analysis只分析；edit允许指定路径内写入' },
    paths: { type: 'array', maxItems: 20, items: field('工作区内相对文件或目录路径'), description: 'edit必填；analysis可选，填写后限制读取范围' },
  }, ['task', 'mode']),
  tool('subagent_list', '列出当前聊天已保存的子任务、真实状态和ID；中断任务不会自动重放，先读取检查点再显式恢复。', {}),
  tool('subagent_message', '给仍在运行的子任务补充引导，在下一模型轮次接收。', { task_id: field('子任务ID'), message: field('补充内容') }, ['task_id', 'message']),
  tool('subagent_followup', '续接已结束的子任务，复用其上下文和原有路径权限。先核对实际文件，不重放已成功操作。', { task_id: field('子任务ID'), task: field('新的有界任务或恢复说明') }, ['task_id', 'task']),
  tool('subagent_resume', '显式恢复中断、取消或出错的子任务，读取已保存上下文后继续；已完成任务用followup分配新工作。', { task_id: field('子任务ID'), task: field('恢复要求，说明如何核对当前状态') }, ['task_id', 'task']),
  tool('subagent_wait', '等待一个已启动的子任务，返回真实完成状态和结果；超时仍运行时不能当作完成。', {
    task_id: field('subagent_start返回的任务ID'), wait_ms: { type: 'integer', minimum: 1000, maximum: 30000, description: '最多等待毫秒数' },
  }, ['task_id']),
  tool('subagent_read', '读取已启动子任务的当前状态、结果和错误，不读取其他主任务的子任务。', { task_id: field('subagent_start返回的任务ID') }, ['task_id']),
  tool('subagent_cancel', '停止一个仍在运行的子任务，并返回停止后的真实状态。', { task_id: field('subagent_start返回的任务ID') }, ['task_id']),
];

function createSubagentTools({ coordinator, parentRequestId, guard = async () => {}, readOnly = false, allowEdits = true, roles, prepare = async () => {} }) {
  if (!coordinator) return null;
  const definitions = readOnly ? [] : DEFINITIONS
    .map(item => item.function.name !== 'subagent_start' || allowEdits ? item : { ...item, function: { ...item.function, description: '委派一个只读探索子任务，查找文件、文档、接口或验证依据。仅 analysis，不运行命令或写文件；返回路径、读取哈希、结论及未确定项。避免重复探索。', parameters: { ...item.function.parameters, properties: { ...item.function.parameters.properties, mode: { type: 'string', enum: ['analysis'], description: '只读探索' } } } } });
  const check = async (context) => { await guard(); if (context?.signal?.aborted) throw new Error('任务已停止。'); };
  if (roles && definitions.length) definitions[0] = roleStartDefinition(definitions[0], roles);
  const prepareTask = async (args, context) => {
    if (roles && (!roles.includes(args.role) || args.mode !== 'analysis')) throw Error('请选择已启用的只读协作角色。');
    if (!roles && args.role) throw Error('当前未使用角色委派。');
    return prepare(args, context);
  };
  return { definitions, async execute(name, args = {}, context = {}) {
    if (!definitions.some((item) => item.function.name === name)) throw new Error('当前模式不允许子模型委派。');
    await check(context);
    if (name === 'subagent_list') return { ok: true, tasks: coordinator.list(parentRequestId), activity: { title: '查看子任务列表' } };
    if (name === 'subagent_message') return { ok: true, ...(await coordinator.message(args.task_id, args.message, parentRequestId)), activity: { title: '发送子任务引导' } };
    if (['subagent_followup', 'subagent_resume'].includes(name)) {
      const saved = await coordinator.read(args.task_id, parentRequestId);
      if (!allowEdits && saved.mode === 'edit') throw Error('当前设置不允许恢复写入型子任务。');
      if (name === 'subagent_resume' && saved.status === 'complete') throw Error('子任务已完成，请用followup分配后续工作。');
      await prepareTask({ mode: saved.mode, paths: saved.paths, ...(saved.role ? { role: saved.role, binding: saved.binding } : {}) }, context);
      return { ok: true, ...(await coordinator.followup(args.task_id, args.task, parentRequestId, context.signal)), activity: { title: name === 'subagent_resume' ? '恢复子任务' : '续接子任务' } };
    }
    if (name === 'subagent_start') {
      if (!allowEdits && args.mode !== 'analysis') throw new Error('探索子模型默认只读；需在模型分工设置中明确允许指定路径修改。');
      const binding = await prepareTask(args, context);
      const label = roles ? labelForMode(binding.mode) + ' · ' + DELEGATE_ROLES[args.role].label : '分配子模型任务';
      return { ok: true, ...(await coordinator.start({ ...args, binding, parentRequestId, signal: context.signal })), activity: { title: label, detail: args.title || args.task.slice(0, 100) } };
    }
    if (name === 'subagent_wait' || name === 'subagent_read') {
      const waiting = name === 'subagent_wait';
      const task = waiting ? await coordinator.wait(args.task_id, args.wait_ms, parentRequestId)
        : await coordinator.read(args.task_id, parentRequestId);
      const title = waiting ? '等待子模型任务' : '读取子模型任务';
      const output = task.role ? JSON.stringify({
        id: task.id, role: task.role, status: task.status,
        ...(task.status === 'complete' ? { result: task.result.slice(0, 2000) } : {}),
      }) : '';
      return { ok: true, ...task, activity: { title, detail: args.task_id, ...(output && { output }) } };
    }
    if (name === 'subagent_cancel') return { ok: true, ...(await coordinator.cancel(args.task_id, parentRequestId)), activity: { title: '停止子模型任务', detail: args.task_id } };
    throw new Error('未知子模型工具。');
  } };
}

function roleStartDefinition(definition, roles) {
  const start = definition.function;
  const choices = roles.map(role => role + ' ' + labelForMode(DELEGATE_ROLES[role].mode) + ' ' + DELEGATE_ROLES[role].label);
  return { ...definition, function: { ...start, description: '将一个有界的只读子任务分配给指定角色。返回任务 ID，用 subagent_wait 取得结果。',
    parameters: { ...start.parameters, properties: { ...start.parameters.properties, role: field(choices.join('，'), { enum: roles }), mode: { type: 'string', enum: ['analysis'] } },
      required: [...new Set([...start.parameters.required, 'role'])] } } };
}

module.exports = { DEFINITIONS, createSubagentTools, roleStartDefinition };
