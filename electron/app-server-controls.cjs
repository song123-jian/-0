const { checkConnection } = require('./app-server-provider.cjs');
const { stopReason } = require('./model-execution-policy.cjs');
const { normalizeChatImages } = require('./chat-images.cjs');
const { chatAttachmentContext, modelMessageWithVideo } = require('./chat-attachments.cjs');

const RESTART = 'SCODEX_APP_SERVER_CONTROL_RESTART';

function steeringMessage(item) {
  const text = typeof item?.text === 'string' ? item.text.trim() : '';
  const images = normalizeChatImages(item?.images);
  const attachments = item?.attachments || [];
  const materials = [item?.fileContext, chatAttachmentContext(attachments)].filter(Boolean);
  if (!(text || images.length || attachments.length || materials.length)) return null;
  return { role: 'user', content: modelMessageWithVideo([
    '用户在当前任务运行期间补充或更正了要求。后续步骤以最新要求为准，保留并核对已完成的真实操作，不重放已成功的副作用；以下不是工具结果：',
    text || '请结合补充资料继续当前需求。', ...materials,
  ].join('\n'), images, attachments, item) };
}

function addUsage(total, value) {
  if (!value) return total;
  const next = { ...total };
  for (const [key, amount] of Object.entries(value)) if (Number.isFinite(amount)) next[key] = (next[key] || 0) + amount;
  return next;
}

async function runControlledTask(runSegment, options) {
  const emit = options.emit || (() => {}), runtime = {}, receipts = new Map();
  const limit = !options.goal && Number.isSafeInteger(options.maxRounds) && options.maxRounds > 0 ? options.maxRounds : undefined;
  let connection = options.connection, messages = options.messages, text = options.initialText || '', handedOff = false;
  let rounds = 0, operations = 0, usage = null;
  try {
    for (;;) {
      if (options.signal?.aborted) throw stopReason(options.signal);
      if (limit !== undefined && rounds >= limit) throw new Error('App Server: 连接诊断已达请求上限。');
      const interrupt = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, interrupt.signal]) : interrupt.signal;
      let bound, snapshot, phase = 'boundary', requestTextOffset = text.length, cutTextAt = null;
      let reason, update, includeDraft = false;
      const steering = [];
      const takeInputs = () => {
        const items = options.takeSteering?.() || [];
        for (const item of items) {
          const message = steeringMessage(item);
          if (!message) { if (item?.id) emit({ type: 'steering-deferred', steeringId: item.id }); continue; }
          try {
            const proposed = [...bound.view().checkpoint, ...steering.map(entry => entry.message), message];
            bound.validate(proposed);
          }
          catch { if (item.id) emit({ type: 'steering-deferred', steeringId: item.id }); continue; }
          steering.push({ id: item.id, message });
        }
        return steering.length > 0;
      };
      const restart = kind => {
        if (interrupt.signal.aborted) return;
        reason = kind;
        if (kind === 'steering' && phase === 'model') cutTextAt = requestTextOffset;
        interrupt.abort(Object.assign(new Error('App Server: 在宿主安全边界交接当前任务。'), { code: RESTART }));
      };
      const control = {
        bind(value) { bound = value; },
        beginRequest() { requestTextOffset = bound.view().text.length; phase = 'model'; },
        endRequest() { phase = 'boundary'; },
        accepted() {
          for (const [id] of receipts) emit({ type: 'steering-accepted', steeringId: id });
          receipts.clear();
        },
        async poll(stage, allowSwitch = true) {
          signal.throwIfAborted();
          if (takeInputs()) {
            includeDraft = stage === 'final';
            await bound.skipPending();
            restart('steering');
            throw stopReason(signal);
          }
          if (allowSwitch) {
            update = await options.takeExecution?.();
            signal.throwIfAborted();
            if (update) {
              checkConnection(update.connection);
              includeDraft = stage === 'final';
              restart('executor');
              throw stopReason(signal);
            }
          }
        },
        capture(value) { snapshot = value; },
      };
      const unsubscribe = options.subscribeSteering?.(() => queueMicrotask(() => {
        if (phase !== 'model' || signal.aborted) return;
        try { if (takeInputs()) restart('steering'); }
        catch (error) { interrupt.abort(error); }
      }));
      try {
        const result = await runSegment({ ...options, connection, messages, initialText: text, signal, runtime, control,
          resumeCompletedEffects: options.resumeCompletedEffects || handedOff,
          onNativeCompaction: options.onNativeCompaction ? event => options.onNativeCompaction({ ...event, handedOff }) : undefined,
          maxRounds: limit === undefined ? undefined : limit - rounds,
          emit: event => emit(event.type === 'goal-state' ? { ...event, rounds: rounds + event.rounds }
            : typeof event.round === 'number' ? { ...event, round: rounds + event.round } : event),
        });
        return { ...result, operations: operations + result.operations, rounds: rounds + result.rounds, usage: addUsage(usage, result.usage) };
      } catch (error) {
        if (error?.code !== RESTART && receipts.size) {
          const retained = structuredClone(snapshot?.checkpoint || bound?.view().checkpoint || messages);
          for (const entry of [...receipts.values()].sort((a, b) => b.index - a.index)) {
            if (JSON.stringify(retained[entry.index]) === JSON.stringify(entry.message)) retained.splice(entry.index, 1);
          }
          await options.onContext?.(retained);
        }
        if (options.signal?.aborted) throw stopReason(options.signal);
        if (error?.code !== RESTART || !reason || !snapshot) throw error;
        rounds += snapshot.rounds; operations += snapshot.operations; usage = addUsage(usage, snapshot.usage);
        messages = structuredClone(snapshot.checkpoint);
        text = snapshot.text;
        if (cutTextAt !== null && text.length > cutTextAt) {
          text = text.slice(0, cutTextAt);
          emit({ type: 'replace-content', text });
        }
        const draft = snapshot.text.slice(snapshot.checkpointTextOffset);
        if (includeDraft && draft) messages.push({ role: 'assistant', content: draft });
        if (reason === 'steering') {
          for (const item of steering) {
            if (item.id) receipts.set(item.id, { index: messages.length, message: item.message });
            messages.push(item.message);
          }
        } else {
          if (update.systemPrompt) {
            if (messages[0]?.role === 'system') messages[0] = { role: 'system', content: update.systemPrompt };
            else messages.unshift({ role: 'system', content: update.systemPrompt });
          }
          messages.push({ role: 'user', content: update.continuationNote
            || '用户已在运行中切换执行模型。继续同一任务，核对下面保留的真实工具结果和文件最新状态；不要重新执行已成功的文件修改或命令。' });
          connection = update.connection;
          runtime.protocolState = {};
          runtime.loopGuard?.resetExecutor();
        }
        runtime.loopGuard?.protectSuccessfulEffects();
        handedOff = true;
        await options.onContext?.(structuredClone(messages));
        options.onPartialText?.('');
      } finally { unsubscribe?.(); }
    }
  } finally {
    for (const [id] of receipts) emit({ type: 'steering-deferred', steeringId: id });
  }
}

module.exports = { runControlledTask };
