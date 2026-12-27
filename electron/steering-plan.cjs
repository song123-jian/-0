const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const title = value => value.trim().replace(/\s+/gu, ' ');

const STEERING_PREFIX = '用户在当前任务运行期间补充或更正了要求。';

function isSteeringInput(message) {
  const text = Array.isArray(message?.content) ? message.content.find(part => part?.type === 'text')?.text : message?.content;
  return message?.role === 'user' && typeof text === 'string' && text.startsWith(STEERING_PREFIX);
}

function steeringInstruction(id) {
  const binding = idPattern.test(id || '') ? ' 本次补充编号 ' + id + '。' : '';
  return STEERING_PREFIX + '按最新要求继续，保留并核对已完成的真实操作，不重放已成功的副作用。'
    + binding + ' 当前任务已有计划并开放 update_plan 时，请先合并补充，保留已完成步骤的原文和状态。'
    + ' 在 supplements 填写本次 id。若已修改计划，填写 disposition=applied 和新建或修改步骤的完整 step 文本。'
    + ' 如经核对原计划已覆盖或无需调整，填写 disposition=unchanged 和具体 reason。'
    + ' 无法核实时不要填写回执。计划更新不代表步骤已执行。以下是用户要求：';
}

function normalizeSteeringPlanReceipt(value) {
  if (!value || !['pending', 'unconfirmed', 'applied', 'unchanged'].includes(value.status)
    || !idPattern.test(value.taskId || '') || !Number.isSafeInteger(value.revision) || value.revision < 0) return null;
  if (value.status === 'applied' && (!value.revision || typeof value.step !== 'string' || !value.step.trim() || value.step.length > 300)) return null;
  if (value.status === 'unchanged' && (!value.revision || typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 300)) return null;
  return { status: value.status, taskId: value.taskId, revision: value.revision,
    ...(value.status === 'applied' && { step: value.step }), ...(value.status === 'unchanged' && { reason: value.reason }) };
}

function createSteeringPlan(requestId) {
  let taskId = requestId, current = [], revision = 0;
  const received = new Map();
  return {
    restore(progress, supplements = []) {
      taskId = progress?.taskId || requestId;
      current = progress?.executionPlan?.length ? progress.executionPlan : progress?.steps || [];
      revision = Number.isSafeInteger(progress?.executionPlanRevision) && progress.executionPlanRevision >= 0
        ? progress.executionPlanRevision : Number(current.length > 0);
      for (const entry of supplements) {
        const receipt = normalizeSteeringPlanReceipt(entry.plan);
        if (entry.status !== 'accepted' || !idPattern.test(entry.id || '') || receipt?.taskId !== taskId
          || receipt.revision > revision || !['pending', 'unconfirmed'].includes(receipt.status)) continue;
        received.set(entry.id, { baseline: current.map(step => title(step.text)), revision: receipt.revision, settled: false });
      }
    },
    receive(id) {
      if (!idPattern.test(id || '') || received.has(id)) return null;
      received.set(id, { baseline: current.map(step => title(step.text)), revision, settled: false });
      return { status: 'pending', taskId, revision };
    },
    update(plan, supplements = []) {
      if (received.size) {
        const completed = current.filter(step => step.status === 'completed').map(step => title(step.text));
        const retained = plan.filter(step => step.status === 'completed').map(step => title(step.text));
        for (const step of completed) {
          const index = retained.indexOf(step);
          if (index < 0) throw Error('计划未更新。请保留已完成步骤的原文与状态，再更新受补充影响的步骤。');
          retained.splice(index, 1);
        }
      }
      const changed = plan.length !== current.length || plan.some((step, index) =>
        step.text !== current[index].text || step.status !== current[index].status);
      const nextRevision = changed ? revision + 1 : revision;
      const receipts = [], unconfirmed = [];
      for (const entry of supplements) {
        const record = received.get(entry.id);
        if (!record || record.settled || receipts.some(value => value.id === entry.id)) { unconfirmed.push(entry.id); continue; }
        const step = typeof entry.step === 'string' && plan.find(item => title(item.text) === title(entry.step));
        let receipt;
        if (entry.disposition === 'applied' && step && changed && nextRevision > record.revision
          && plan.filter(item => title(item.text) === title(step.text)).length === 1
          && !record.baseline.includes(title(step.text))
          && !current.some(item => title(item.text) === title(step.text))) {
          receipt = normalizeSteeringPlanReceipt({ status: 'applied', taskId, revision: nextRevision, step: step.text });
        } else if (entry.disposition === 'unchanged' && record.baseline.length) {
          receipt = normalizeSteeringPlanReceipt({ status: 'unchanged', taskId, revision: nextRevision, reason: entry.reason });
        }
        if (receipt) receipts.push({ id: entry.id, ...receipt });
        else unconfirmed.push(entry.id);
      }
      for (const receipt of receipts) received.get(receipt.id).settled = true;
      current = plan.map(({ text, status }) => ({ text, status }));
      revision = nextRevision;
      return { revision, receipts, unconfirmed };
    },
  };
}

module.exports = { steeringInstruction, isSteeringInput, createSteeringPlan, normalizeSteeringPlanReceipt };
