'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { normalizeAttachmentRecords } = require('./chat-attachments.cjs');
const { intentSourceKey } = require('./task-intent.cjs');
const { buildOffice, readOffice } = require('./office-artifacts.cjs');
const { tabularPlan, buildTabular } = require('./task-office-tabular.cjs');
const { withFileCommit } = require('./file-commit.cjs');
const { phases, terminal, validTaskExecution, appendExecutionEvent } = require('./task-execution-state.cjs');

const planPrefix = /^(制定办公计划|执行办公计划|查看办公计划)(?=\s|$)/u;
const tokenPattern = /^[a-f0-9]{12}$/u;
const hashPattern = /^[a-f0-9]{64}$/u;
const fileIdPattern = /^\d{1,20}:[1-9]\d{0,19}$/u;
const work = Object.freeze({
  docx: '生成正文并回读 DOCX',
  pptx: '按章节生成可编辑幻灯片并回读 PPTX',
  xlsx: '从一个约定结构的 XLSX 附件提取整数列概览并回读',
  csv: '仅索引已确认附件的名称、提取长度和摘要并回读 CSV',
});
const planSteps = type => ['批准指定资料及新建目标', work[type], '保存新文件并核对摘要'];
const maxDocumentBytes = 2 * 1024 * 1024;
const approvalLifetimeMs = 5 * 60_000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function officeCommand(prompt) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  const label = text.match(planPrefix)?.[1];
  if (!label) return null;
  const argument = text.slice(label.length).trim().replace(/[。.]$/u, '');
  if (label === '制定办公计划' && /^[1-9]\d{0,14}$/u.test(argument)) return { revision: Number(argument) };
  if (label === '查看办公计划' && tokenPattern.test(argument.toLowerCase())) return { inspect: argument.toLowerCase() };
  if (label === '执行办公计划') {
    const execute = argument.match(/^([a-f0-9]{12})(?:\s+(高优先级))?$/iu);
    if (execute) return { code: execute[1].toLowerCase(), ...(execute[2] && { priority: 'high' }) };
  }
  return { invalid: true };
}

function documentName(name) {
  return typeof name === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,95}\.(docx|pptx|xlsx|csv)$/iu.test(name)
    && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/iu.test(name);
}

function validOfficePlan(plan) {
  return Boolean(plan && Number.isSafeInteger(plan.sequence) && plan.sequence > 0
    && typeof plan.code === 'string' && tokenPattern.test(plan.code)
    && typeof plan.specCode === 'string' && tokenPattern.test(plan.specCode) && documentName(plan.filename)
    && (plan.execution === undefined || validTaskExecution(plan.execution))
    && (plan.fileId === undefined || (plan.status !== 'planned' && plan.execution
      && typeof plan.fileId === 'string' && fileIdPattern.test(plan.fileId)))
    && (plan.status === 'planned' || (['prepared', 'committed'].includes(plan.status)
      && typeof plan.sha256 === 'string' && hashPattern.test(plan.sha256))));
}

function selectedSources(confirmed, messages) {
  const wanted = new Set(confirmed.sourceKeys);
  if (!wanted.size) return [];
  const matched = new Map();
  for (let i = messages.length - 1; i >= 0 && matched.size < wanted.size; i -= 1) {
    const message = messages[i];
    if (message.role !== 'user' || message.steering || message.contextAction) continue;
    for (const item of normalizeAttachmentRecords(message.attachments)) {
      if (item.parseStatus !== 'parsed' || item.truncated) continue;
      if (Buffer.byteLength(item.text, 'utf8') > 16 * 1024) continue;
      const key = intentSourceKey(item.name, item.text, item.parseStatus);
      if (wanted.has(key)) matched.set(key, { name: item.name, text: item.text, format: item.format });
    }
  }
  if (matched.size !== wanted.size) throw new Error('已确认的附件副本缺失、摘要变化或超出范围，请重新添加完整文字附件并确认规格。');
  const sources = confirmed.sourceKeys.map(key => matched.get(key));
  if (Buffer.byteLength(JSON.stringify(sources.map(({ name, text }) => ({ name, text }))), 'utf8') > 16 * 1024) {
    throw new Error('已确认附件正文超过 16 KiB，请拆分后重新确认。');
  }
  return sources;
}

const fileIdentity = stats => stats.dev.toString() + ':' + stats.ino.toString();
const stagePath = (directory, attemptId, format) => path.join(directory, 'office-' + attemptId + '.' + format);
const outputFormat = filename => path.extname(filename).slice(1).toLowerCase();

async function statFile(target) {
  return fs.lstat(target, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

async function verifyReceipt(target, expected, expectedFileId) {
  const initial = await statFile(target);
  if (!initial?.isFile() || initial.size > BigInt(maxDocumentBytes)) throw new Error('无法核对保存回执，请检查项目目录中的文件。');
  const observedId = fileIdentity(initial);
  const identityError = () => new Error('目标文件身份与保存回执不符，请核对现有文件。');
  if (expectedFileId && observedId !== expectedFileId) throw identityError();
  const size = Number(initial.size);
  const handle = await fs.open(target, 'r');
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || fileIdentity(opened) !== observedId || opened.size !== initial.size) throw identityError();
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const current = await statFile(target);
    if (!current?.isFile() || fileIdentity(current) !== observedId
      || current.size !== initial.size || current.mtimeNs !== initial.mtimeNs
      || offset !== size || hash(bytes.subarray(0, offset)) !== expected) {
      throw new Error('目标摘要与保存回执不符，请核对现有文件。');
    }
  } finally { await handle.close(); }
}

async function runOfficeCommand({ command, store, binding, readCurrent, assertCurrent, resolveTarget, authorize, approve, generate, track,
  stageDirectory, emit, runId = randomUUID(), signal, acquire = async () => () => {} }) {
  if (command.invalid) throw new Error('请发送「制定办公计划 规格版本」「执行办公计划 计划编号」或「查看办公计划 计划编号」。');
  const state = await store.load(binding);
  const confirmed = state.confirmed;
  const plan = state.officePlan;
  const currentPlan = validOfficePlan(plan) && plan.sequence === state.sequence && plan.specCode === confirmed?.code;
  if (!confirmed || state.draft || state.officeReady !== true) throw new Error('请先确认当前需求规格，再制定或执行办公计划。');

  async function savePlan(values, previous, check = assertCurrent) {
    const officePlan = { ...values, sequence: previous.sequence + 1 };
    return store.update(binding, previous.sequence, { officePlan }, check);
  }

  if (command.revision) {
    if (command.revision !== confirmed.number) throw new Error('所选规格版本已失效，请核对当前已确认版本。');
    const { deliverables } = confirmed.spec;
    if (deliverables.length !== 1 || !documentName(deliverables[0])) {
      throw new Error('当前办公计划支持一个明确命名的新文件，可选 DOCX、PPTX、XLSX 概览或 CSV 附件索引。');
    }
    const format = outputFormat(deliverables[0]);
    tabularPlan(format, confirmed.spec.goal, selectedSources(confirmed, await readCurrent()));
    const next = currentPlan ? plan : (await savePlan({
      specCode: confirmed.code, code: randomBytes(6).toString('hex'), filename: deliverables[0], status: 'planned',
    }, state)).officePlan;
    return { type: 'complete', operations: 0, text: [
      '**办公计划 · 需求第 ' + confirmed.number + ' 版**',
      '目标文件 **' + next.filename + '**',
      ...planSteps(format).map((step, index) => (index + 1) + '. ' + step),
      '核对后发送 **执行办公计划 ' + next.code + '**。可追加「高优先级」，也可发送 **查看办公计划 ' + next.code + '** 查询状态。',
    ].join('\n\n') };
  }

  if (!currentPlan || plan.code !== (command.code || command.inspect)) throw new Error('计划编号无效或已失效，请核对当前规格和计划。');
  const prior = plan.execution?.events.at(-1);
  if (command.inspect) {
    await readCurrent();
    // App Server grants this turn exclusive access to its conversation.
    const lastPhase = prior?.reason === 'network' ? 'waiting_network' : prior?.phase;
    const phase = plan.status === 'committed' ? 'succeeded' : plan.status === 'prepared' ? 'recovery_required'
      : lastPhase && (terminal.has(lastPhase) ? lastPhase : 'interrupted');
    const recovery = phase === 'recovery_required' ? '请执行同一计划以核对保存回执。'
      : phase === 'waiting_network' ? '网络恢复后，请执行同一计划并重新批准。'
        : phase === 'interrupted' ? '请执行同一计划并重新批准后继续。' : '';
    return { type: 'complete', operations: 0, text: [
      '**办公计划状态 · ' + (phase ? phases[phase] : '尚未执行') + '**',
      phase === 'interrupted' ? '上次记录：' + phases[prior.phase] : '',
      recovery,
    ].filter(Boolean).join('\n\n') };
  }
  const filename = plan.filename;
  const format = outputFormat(filename);
  const steps = planSteps(format);
  const savedMessage = '办公计划已完成。已保存并核对 **' + filename + '**。';
  const target = await resolveTarget(filename);
  const getSources = async signal => selectedSources(confirmed, await readCurrent(signal));
  const stageNotice = () => emit({ type: 'notice', message: '办公暂存未能清理，请从本次隔离资料的应用临时目录核对。' });
  await getSources();

  if (plan.status !== 'planned') {
    await authorize('file-read', target);
    return withFileCommit(target, async () => {
      await resolveTarget(filename);
      await verifyReceipt(target, plan.sha256, plan.status === 'prepared' ? plan.fileId : undefined);
      await getSources();
      if (plan.status === 'prepared') {
        const execution = prior && appendExecutionEvent(plan.execution, prior.attemptId, 'succeeded', prior.priority);
        await savePlan({ ...plan, status: 'committed', ...(execution && { execution }) }, state);
      }
      if (plan.fileId && prior) {
        const temporary = stagePath(stageDirectory, prior.attemptId, format);
        const removeStage = async () => {
          if (!(await fs.lstat(stageDirectory)).isDirectory()) throw new Error('办公暂存目录已变化。');
          const stats = await statFile(temporary);
          if (!stats) return;
          if (!stats.isFile() || fileIdentity(stats) !== plan.fileId) throw new Error('办公暂存文件已变化。');
          await fs.unlink(temporary);
        };
        await removeStage().catch(stageNotice);
      }
      return { type: 'complete', operations: 0, text: savedMessage + ' 本次已复核原回执。' };
    });
  }

  const startedAt = new Date().toISOString();
  const priority = command.priority === 'high' ? 'high' : 'normal';
  let snapshot = state;
  let step = 0;

  async function advance(phase, completed, values = snapshot.officePlan, check = assertCurrent) {
    const execution = appendExecutionEvent(values.execution, runId, phase, priority);
    const event = { ...execution.events.at(-1), phase };
    snapshot = await savePlan({ ...values, execution }, snapshot, check);
    step = completed;
    const status = ['recovery_required', 'waiting_network'].includes(phase) ? 'interrupted' : terminal.has(phase) ? phase : 'running';
    emit({ type: 'operation', operation: { id: runId, name: 'update_plan', title: '办公计划 · ' + phases[phase],
      startedAt, status, detail: phases[phase], taskExecution: event,
      ...(status !== 'running' && { endedAt: new Date().toISOString() }),
      plan: steps.map((text, index) => ({ text, status: index < completed ? 'completed'
        : index === completed && status === 'running' ? 'in_progress' : 'pending' })),
    } });
  }

  const ensureNewTarget = async () => {
    await resolveTarget(filename);
    try {
      await fs.lstat(target);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    throw new Error('目标文件已存在，请确认使用新的文件名。');
  };
  let release, approvalDeadline, expiresAt;
  const expired = () => approvalDeadline && (approvalDeadline.aborted || performance.now() >= expiresAt);
  const expiredError = () => new Error('本次批准已过期，请重新执行计划并批准。');
  function assertApproved() {
    assertCurrent();
    if (expired()) throw expiredError();
  }
  try {
    await authorize('file-write', target);
    await ensureNewTarget();
    const localTabular = format === 'xlsx' || format === 'csv';
    if (prior && !terminal.has(prior.phase)) {
      const execution = appendExecutionEvent(plan.execution, prior.attemptId, 'interrupted', prior.priority);
      snapshot = await savePlan({ ...plan, execution }, snapshot);
    }
    const sourceNames = localTabular ? null : (await getSources()).map(source => source.name);
    await advance('approval', 0);
    await approve({ title: '允许按已确认的办公计划生成新文件？', path: target,
      note: localTabular ? '仅处理本机当前确认的附件并新建此文件。' + work[format] + '。'
        : '仅以当前确认的规格和引用附件向本机回环模型生成正文，然后新建此 ' + format.toUpperCase() + '。',
      allowLabel: '允许生成',
    }, sourceNames);
    approvalDeadline = AbortSignal.timeout(approvalLifetimeMs);
    expiresAt = performance.now() + approvalLifetimeMs;
    const approvedSignal = signal ? AbortSignal.any([signal, approvalDeadline]) : approvalDeadline;
    const readApprovedSources = async (requestSignal = approvedSignal) => {
      assertApproved();
      const sources = await getSources(requestSignal);
      assertApproved();
      return sources;
    };
    await advance('queued', 1);
    release = await acquire(approvedSignal, priority);
    const sources = await readApprovedSources();
    await ensureNewTarget();
    await advance('generating', 1, undefined, assertApproved);
    let bytes;
    if (localTabular) {
      const rows = tabularPlan(format, confirmed.spec.goal, sources);
      bytes = await buildTabular(format, rows);
    } else {
      const doc = await generate(confirmed.spec, sources.map(({ name, text }, index) => ({ id: confirmed.spec.sourceIds[index], name, text })), {
        signal: approvedSignal, beforeRequest: readApprovedSources,
        onRetry: () => advance('retrying', 1, undefined, assertApproved),
      });
      bytes = await buildOffice(doc, format);
      const original = await readOffice(bytes, filename);
      if (!original.editable || !original.text.trim()) throw new Error('生成的办公文件未通过回读校验。');
    }
    if (bytes.length > maxDocumentBytes) throw new Error('新办公文件超过 2 MiB，无法保存。');
    const sha256 = hash(bytes);
    await track(() => withFileCommit(target, async () => {
      await readApprovedSources();
      await ensureNewTarget();
      assertApproved();
      const temporary = stagePath(stageDirectory, runId, format);
      const handle = await fs.open(temporary, 'wx');
      try {
        let fileId;
        try {
          await handle.writeFile(bytes);
          await handle.sync();
          fileId = fileIdentity(await handle.stat({ bigint: true }));
          if (!fileIdPattern.test(fileId)) throw new Error('无法取得办公暂存文件的身份。');
        } finally { await handle.close(); }
        await readApprovedSources();
        await ensureNewTarget();
        await verifyReceipt(temporary, sha256, fileId);
        await advance('committing', 2, { ...snapshot.officePlan, status: 'prepared', sha256, fileId }, assertApproved);
        let attempted = false;
        try {
          await readApprovedSources();
          await resolveTarget(filename);
          assertApproved();
          attempted = true;
          await fs.link(temporary, target);
        } catch (error) {
          if (!attempted || error.code === 'EEXIST') {
            snapshot = await savePlan({ ...snapshot.officePlan, status: 'planned', sha256: undefined, fileId: undefined }, snapshot, () => {});
          }
          throw error;
        }
        await verifyReceipt(target, sha256, fileId);
        // The file is already published. Finish its receipt even if a stop arrived after linking.
        await advance('succeeded', steps.length, { ...snapshot.officePlan, status: 'committed' }, () => {});
        emit({ type: 'file-changed', path: target });
      } finally {
        await fs.unlink(temporary).catch(stageNotice);
      }
    }));
    return { type: 'complete', operations: 1, text: savedMessage };
  } catch (error) {
    const current = snapshot.officePlan;
    const waitingForNetwork = current.status === 'planned' && !signal?.aborted && !expired()
      && error.code === 'SCODEX_OFFICE_NETWORK_PENDING';
    if (current.status !== 'committed' && current.execution?.events.at(-1)?.attemptId === runId) {
      const phase = current.status === 'prepared' ? 'recovery_required'
        : signal?.aborted ? 'cancelled' : waitingForNetwork ? 'waiting_network' : 'failed';
      await advance(phase, step, current, () => {}).catch(() => {
        emit({ type: 'notice', message: '本次执行状态未能保存，请重新打开计划核对。' });
      });
    }
    if (current.status === 'planned' && !signal?.aborted && expired()) throw expiredError();
    if (waitingForNetwork) throw new Error('模型网络暂不可用，已保留办公计划。恢复后发送「执行办公计划 ' + plan.code + '」并重新批准。');
    throw error;
  } finally {
    release?.();
  }
}

module.exports = { officeCommand, validOfficePlan, runOfficeCommand };
