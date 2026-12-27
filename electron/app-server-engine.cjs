const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { classifyOperationEffect, satisfiesToolAction } = require('./tool-effects.cjs');
const { createInterface } = require('node:readline');
const toml = require('@iarna/toml');
const { checkConnection, startProviderBridge } = require('./app-server-provider.cjs');
const { runControlledTask } = require('./app-server-controls.cjs');
const { nativeContext } = require('./app-server-native-context.cjs');
const { readModelContext } = require('./app-server-model-context.cjs');
const { abortable, stopReason } = require('./model-execution-policy.cjs');
const { redact } = require('./model-team.cjs');
const { completedEffectKey, createModelLoopGuard } = require('./model-loop-guard.cjs');
const { validateToolArguments } = require('./tool-schema.cjs');
const { trackWriteVerification, IMPLEMENTATION_FOLLOW_UP, EXECUTION_FOLLOW_UP, verificationFollowUp, unverifiedWriteText,
  GOAL_FINISH_TOOL, goalFinishInput } = require('./agent-runtime.cjs');
const { MAX_CHAT_IMAGES, normalizeChatImages, toolImageForModel, TOOL_IMAGE_EVIDENCE } = require('./chat-images.cjs');

const PROVIDER = 'scodex_bridge';

function newResult() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}

function within(promise, ms, label) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`App Server: ${label} timed out.`)), ms);
  })]).finally(() => clearTimeout(timer));
}

function startRpc(executable, home, cwd, token, receive, failure) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|windir|ComSpec|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(key)));
  // Windows resolves the default profile through the OS, not HOME. Keep this
  // internal override request-local; never use an installed or inherited CLI home.
  Object.assign(env, { CODEX_HOME: path.join(home, '.codex'), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: home, TMP: home, NO_PROXY: '127.0.0.1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', SCODEX_BRIDGE_TOKEN: token });
  const child = spawn(executable, ['app-server', '--listen', 'stdio://'], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exit = newResult();
  const pending = new Map();
  let closing = false, id = 0;
  const fail = error => {
    for (const waiting of pending.values()) waiting.reject(error);
    if (!closing) failure(error);
  };
  child.on('error', () => {
    const error = new Error('App Server: 无法启动已配置的 Codex CLI。');
    if (!child.pid) exit.resolve({ spawnFailed: true });
    fail(error);
  });
  // Windows descendants can hold the inherited stdio pipes after the CLI exits.
  child.once('exit', (code, signal) => { exit.resolve({ code, signal }); fail(new Error('App Server: Codex CLI 在回合完成前退出。')); });
  child.stdin.on('error', () => { if (!closing) fail(new Error('App Server: CLI 通信已关闭。')); });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const send = message => {
    if (closing || child.stdin.destroyed || child.stdin.writableEnded) throw new Error('App Server: CLI 通信已关闭。');
    child.stdin.write(JSON.stringify(message) + '\n');
  };
  lines.on('line', line => {
    if (closing) return;
    try {
      const message = JSON.parse(line);
      if (message.method) {
        Promise.resolve(receive(message)).catch(() => fail(new Error('App Server: CLI 请求或通知处理失败。')));
      } else if (pending.has(message.id)) {
        const { resolve, reject, method } = pending.get(message.id);
        if (message.error) reject(new Error(`App Server: ${method} 未通过（RPC ${Number(message.error.code) || 'error'}）。`));
        else resolve(message.result);
      }
    } catch {
      fail(new Error('App Server: CLI 返回无效协议帧。'));
    }
  });
  return {
    send,
    async call(method, params, timeout) {
      const requestId = ++id, waiting = newResult();
      pending.set(requestId, { ...waiting, method });
      try { send({ id: requestId, method, params }); return await (timeout ? within(waiting.promise, timeout, method) : waiting.promise); }
      finally { pending.delete(requestId); }
    },
    async close() {
      closing = true;
      child.stdin.end();
      let result;
      try { result = await within(exit.promise, 1800, 'shutdown'); }
      catch { child.kill(); result = await within(exit.promise, 3000, 'process exit'); }
      finally { lines.close(); child.stdout.destroy(); child.stderr.destroy(); }
      return result;
    },
  };
}

function taskInputs(messages, resumeCompletedEffects, compactOnly = false, includeLatestInHistory = compactOnly) {
  if (!Array.isArray(messages) || !compactOnly && messages.at(-1)?.role !== 'user') throw new Error('App Server: 不支持此消息或旧工具检查点。');
  let authoredBytes = 0;
  const checkContent = (role, content) => {
    if (typeof content !== 'string') {
      if (role !== 'user' || !Array.isArray(content) || content.length < 2 || content.length > MAX_CHAT_IMAGES + 1
        || content[0]?.type !== 'text' || typeof content[0].text !== 'string' || content.slice(1).some(part => part?.type !== 'image_url'
          || normalizeChatImages([{ dataUrl: part.image_url?.url }]).length !== 1)) {
        throw new Error('App Server: 仅支持本机选中的 JPEG、PNG 或 WebP 图片，不接受外部图片地址。');
      }
    }
  };
  for (const message of messages) {
    if (!message || !['system', 'assistant', 'user', 'tool'].includes(message.role)
      || !resumeCompletedEffects && (message.role === 'tool' || message.tool_calls || message.tool_call_id)) {
      throw new Error('App Server: 不支持此消息或旧工具检查点。');
    }
    authoredBytes += Buffer.byteLength(JSON.stringify(message));
  }
  let first = 0;
  while (messages[first]?.role === 'system') first++;
  if (messages.slice(first).some(item => item.role === 'system')) throw new Error('App Server: unsupported interleaved system messages.');
  messages.slice(0, first).forEach(item => {
    if (item.tool_calls || item.tool_call_id) throw new Error('App Server: 无效的系统消息。');
    checkContent(item.role, item.content);
  });
  const authored = [], historicalAliases = new Map(), usedCalls = new Set();
  for (let index = first; index < messages.length; index++) {
    const { role, content, tool_calls: calls, tool_call_id: resultId } = messages[index];
    if (role === 'tool' || resultId != null) throw new Error('App Server: 未配对的历史工具结果。');
    if (!calls) {
      checkContent(role, content);
      authored.push({ role, content: typeof content === 'string' ? content : content.map(part => part.type === 'text'
        ? { type: 'text', text: part.text } : { type: 'image_url', image_url: { url: part.image_url.url } }) });
      continue;
    }
    if (role !== 'assistant' || !Array.isArray(calls) || !calls.length || content != null && typeof content !== 'string') {
      throw new Error('App Server: 无效的历史工具调用。');
    }
    const results = new Map();
    while (messages[index + 1]?.role === 'tool') {
      const result = messages[++index];
      if (typeof result.content !== 'string' || result.tool_calls || results.has(result.tool_call_id)) throw new Error('App Server: 无效的历史工具结果。');
      results.set(result.tool_call_id, result.content);
    }
    if (results.size !== calls.length) throw new Error('App Server: 未配对的历史工具结果。');
    if (content) authored.push({ role: 'assistant', content });
    for (const call of calls) {
      const name = call?.function?.name;
      if (call?.type !== 'function' || typeof call.id !== 'string' || !/^[^\s\x00-\x1f\x7f]{1,200}$/.test(call.id)
        || usedCalls.has(call.id) || !results.has(call.id) || !/^[a-z][a-z0-9_]{0,50}$/.test(name || '') || typeof call.function.arguments !== 'string') {
        throw new Error('App Server: 无效或重复的历史工具调用。');
      }
      let args;
      try { args = JSON.parse(call.function.arguments); } catch { throw new Error('App Server: 无效的历史工具参数。'); }
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('App Server: 无效的历史工具参数。');
      usedCalls.add(call.id);
      historicalAliases.set('scodex_' + name, name);
      const normalized = { id: call.id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
      const last = authored.at(-1);
      if (last?.role === 'assistant' && !last.tool_calls) last.tool_calls = [normalized];
      else authored.push({ role: 'assistant', content: null, tool_calls: [normalized] });
      authored.push({ role: 'tool', tool_call_id: call.id, content: results.get(call.id) });
    }
  }
  const latest = compactOnly ? null : authored.at(-1).content;
  if (!compactOnly && typeof latest === 'string' && !latest.trim()) throw new Error('App Server: 缺少本轮消息正文。');
  const partsOf = value => typeof value === 'string' ? [{ type: 'text', text: value }] : value;
  return {
    system: messages.slice(0, first).map(item => item.content),
    authored,
    authoredBytes,
    historicalAliases,
    history: (includeLatestInHistory ? authored : authored.slice(0, -1)).flatMap(({ role, content, tool_calls, tool_call_id }) => role === 'tool'
      ? [{ type: 'function_call_output', call_id: tool_call_id, output: content }]
      : [...(content != null ? [{ type: 'message', role,
        content: partsOf(content).map(part => part.type === 'text' ? { type: role === 'assistant' ? 'output_text' : 'input_text', text: part.text }
          : { type: 'input_image', image_url: part.image_url.url }) }] : []),
      ...(tool_calls || []).map(call => ({ type: 'function_call', call_id: call.id, name: 'scodex_' + call.function.name, arguments: call.function.arguments }))]),
    input: compactOnly ? [] : partsOf(latest).map(part => part.type === 'text' ? { type: 'text', text: part.text, text_elements: [] }
      : { type: 'image', url: part.image_url.url }),
  };
}

function toolBindings(tools, executeTool) {
  if (tools.length && typeof executeTool !== 'function') throw new Error('App Server: missing tool dispatcher.');
  const aliases = new Map();
  const dynamicTools = tools.map(({ type, function: tool }) => {
    if (type !== 'function' || !/^[a-z][a-z0-9_]{0,50}$/.test(tool?.name || '') || typeof tool.description !== 'string'
      || aliases.has(tool.name) || tool.parameters?.type !== 'object') throw new Error('App Server: unsupported or duplicate tool definition.');
    const alias = 'scodex_' + tool.name;
    aliases.set(tool.name, alias);
    return { type: 'function', name: alias, description: tool.description, inputSchema: tool.parameters, deferLoading: false };
  });
  return { aliases, dynamicTools };
}

async function runAppServerSegment({ executable, tempRoot = os.tmpdir(), connection, messages, tools = [], executeTool, signal,
  fetchImpl = fetch, emit = () => {}, onPartialText = () => {}, onContext = () => {}, initialText = '',
  resumeCompletedEffects = false, resumedOperations, waitIfPaused = async () => {}, workspaceRoot,
  requireToolAction = false, toolActionRequirement = 'write', verifyChangedFiles = false, externalVerificationOperations, isImplementationEvidence = () => false,
  onProgress = () => {}, beforeFinal, team = null, autoHandoff = null, maxRounds, goal = null, runtime, control,
  compactOnly = false, onNativeCompaction, referenceRoot }) {
  if (signal?.aborted) throw stopReason(signal);
  checkConnection(connection);
  const nativeGoal = Boolean(goal);
  const { system, authored, history, input, authoredBytes, historicalAliases } = taskInputs(messages, resumeCompletedEffects, compactOnly, compactOnly || nativeGoal);
  if (nativeGoal) system.push('持续目标由 Codex 调度。Codex 目标提示中的 update_goal，在此工作台使用已授权的 goal_finish 并提供实际依据。');
  if (compactOnly && !authored.length) return { text: '没有可压缩的聊天记录。', operations: 0, rounds: 0 };
  if (typeof initialText !== 'string') throw new Error('App Server: 无效的接续正文。');
  if (tools.length && typeof executeTool !== 'function') throw new Error('App Server: missing tool dispatcher.');
  if (autoHandoff?.enabled) {
    tools = [...tools, { type: 'function', function: { name: 'request_model_assistance', description: '当前任务超出自身能力时请求更高等级的已配置模型接手。提供原因和实际证据；服务、环境或权限故障应先处理，不借接力扩大授权。同一未解决问题不重复转交。', parameters: { type: 'object', properties: { reason: { type: 'string' }, evidence: { type: 'string' } }, required: ['reason', 'evidence'], additionalProperties: false } } }];
    const delegate = executeTool;
    executeTool = (name, args, context) => name === 'request_model_assistance' ? autoHandoff.requestAssistance(args) : delegate(name, args, context);
  }
  const reviewFinal = async (content, context) => {
    const review = beforeFinal ? await beforeFinal(content, context) : await team?.beforeFinal?.(content, context);
    return typeof review === 'string' ? { status: 'revise', message: review } : review;
  };
  const actionFollowUp = toolActionRequirement === 'write' ? IMPLEMENTATION_FOLLOW_UP : EXECUTION_FOLLOW_UP;
  let goalFinish, teamDeferral = '', goalOrdinal = 0;
  const goalTool = GOAL_FINISH_TOOL.function.name;
  const dispatch = goal ? async (name, args, context) => {
    if (name !== goalTool) return executeTool(name, args, context);
    const requested = goalFinishInput(args);
    if (autoHandoff?.beforeFinal()) return { ok: true, requires_mode_one_review: true, summary: '接手结果待模型1核验完善，本轮目标尚未提交完成。' };
    const summary = redact(requested.summary, [connection.apiKey]);
    const evidence = redact(requested.evidence, [connection.apiKey]);
    if (requested.status === 'blocked' && goalOrdinal < 3) return { ok: false,
      error: 'Codex 要求同一真实阻塞在 3 个连续目标回合中出现。记录本轮依据，保持目标运行并结束本轮；不要在本轮重复调用。' };
    if (requested.status === 'completed') {
      if (requireToolAction && !implementationActions) {
        return { ok: false, error: actionFollowUp };
      }
      const missing = verification?.missing();
      if (missing) return { ok: false, error: verificationFollowUp(missing) };
      const review = await reviewFinal(`${summary}\n${evidence}`, context);
      if (review?.blocked) throw Object.assign(new Error(review.message || '实现复审尚未通过验收。'), { code: 'IMPLEMENTATION_REVIEW_BLOCKED' });
      if (review) return { ok: false, error: review.message || '请核对实际结果后再次报告。' };
    }
    context.signal.throwIfAborted();
    goalFinish = { status: requested.status, summary, text: `${summary}\n依据：${evidence}` };
    return { ok: true, status: requested.status, summary, evidence };
  } : executeTool;
  if (goal) tools = [...tools, GOAL_FINISH_TOOL];
  const { aliases, dynamicTools } = toolBindings(tools, dispatch);
  const byAlias = new Map([...aliases].map(([name, alias]) => [alias, name]));
  const lifetime = new AbortController();
  const scope = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  const fault = newResult();
  const wait = work => abortable(scope, () => Promise.race([work, fault.promise]));
  const verification = runtime.verification ||= verifyChangedFiles ? trackWriteVerification(workspaceRoot, resumedOperations?.map(operation => operation.name === 'run_command'
    ? { ...operation, command: operation.command || operation.args?.command || operation.detail || '' } : operation), externalVerificationOperations) : null;
  const loopGuard = runtime.loopGuard ||= createModelLoopGuard({ workspaceRoot, resumedOperations });
  if (resumeCompletedEffects) {
    loopGuard.protectCompletedEffects(authored);
    loopGuard.protectFailedCalls(authored);
  }
  loopGuard?.protectSuccessfulEffects();
  const homeRoot = await fs.realpath(tempRoot);
  const home = await fs.mkdtemp(path.join(homeRoot, 'scodex-app-engine-'));
  let rpc, bridge, threadId, activeTurn, text = initialText, finalContentOffset = initialText.length, operations = 0;
  const configDirectory = path.join(home, '.codex');
  const native = nativeContext(configDirectory, scope, () => activeTurn);
  const goalStopped = newResult();
  let nativeGoalActive = false;
  const startGoalTurn = () => {
    textByItem.clear();
    latestCompletedAgentMessage = null;
    goalOrdinal++;
    return { completed: newResult(), next: newResult() };
  };
  let nativeWindowApplied = false;
  const finishCompactionFailure = () => {
    if (!activeTurn?.compacting) return;
    const { compactionId } = activeTurn;
    activeTurn.compacting = false;
    emit({ type: 'context-compaction-failed', mode: compactOnly ? 'manual' : 'auto', stage: 'codex', compactionId,
      message: 'Codex 未生成新的压缩结果；原聊天及已保存的摘要不变。' });
  };
  let checkpoint = [...system.map(content => ({ role: 'system', content })), ...authored], checkpointTextOffset = text.length;
  const publishContext = async () => {
    await onContext(structuredClone(checkpoint));
    checkpointTextOffset = text.length;
    onPartialText('');
  };
  let primaryError, work, reviewWork, toolHandling, dispatching = false, implementationActions = runtime.implementationActions || 0;
  const calls = new Set(), turns = new Set(), textByItem = new Map();
  let latestCompletedAgentMessage = null;
  const snapshot = () => ({ checkpoint, text, checkpointTextOffset, operations, rounds: bridge?.rounds() || 0, usage: bridge?.usage() });
  control.bind({ view: snapshot, validate: value => taskInputs(value, true), skipPending: async () => {
    const skipped = bridge?.pendingCalls(calls) || [];
    for (const pending of skipped) {
      const call = { id: pending.id, type: 'function', function: { name: pending.name, arguments: JSON.stringify(pending.args) } };
      const draft = text.slice(checkpointTextOffset), last = checkpoint.at(-1);
      if (!draft && last?.role === 'assistant' && !last.tool_calls) last.tool_calls = [call];
      else checkpoint.push({ role: 'assistant', content: draft || null, tool_calls: [call] });
      checkpoint.push({ role: 'tool', tool_call_id: pending.id,
        content: JSON.stringify({ ok: false, skipped_for_steering: true, error: '用户已更新要求，此调用未执行。请按最新要求决定下一步。' }) });
      calls.add(pending.id);
    }
    if (skipped.length) await publishContext();
  } });
  const bindTurn = (turn, id) => {
    if (typeof id !== 'string' || !id || (turn.id ? turn.id !== id : turns.has(id))) return false;
    turn.id = id;
    turns.add(id);
    return true;
  };
  const append = (itemId, delta) => {
    if (!textByItem.has(itemId)) finalContentOffset = text.length;
    textByItem.set(itemId, (textByItem.get(itemId) || '') + delta);
    if (delta && initialText && text === initialText) {
      checkpointTextOffset += 2;
      delta = '\n\n' + delta;
    }
    text += delta;
    emit({ type: 'delta', text: delta });
    onPartialText(text.slice(checkpointTextOffset));
  };
  const replaceDraft = (replacement = '') => {
    if (replacement && initialText && finalContentOffset === initialText.length) replacement = '\n\n' + replacement;
    text = text.slice(0, finalContentOffset) + replacement;
    checkpointTextOffset = Math.min(checkpointTextOffset, text.length);
    emit({ type: 'replace-content', text });
    onPartialText(text.slice(checkpointTextOffset));
  };
  // This preview is visible to Workbench but is not part of the CLI's model history or tool ledger.
  let providerDraft = '';
  const previewProviderDelta = delta => {
    const visible = !providerDraft && initialText && text === initialText ? '\n\n' + delta : delta;
    providerDraft += visible;
    emit({ type: 'delta', text: visible });
    onPartialText((text.slice(checkpointTextOffset) + providerDraft).slice(-64_000));
  };
  const discardProviderDraft = () => {
    if (!providerDraft) return;
    providerDraft = '';
    emit({ type: 'replace-content', text });
    onPartialText(text.slice(checkpointTextOffset));
  };
  const discardUnfinished = () => {
    discardProviderDraft();
    if (text.length > checkpointTextOffset) replaceDraft();
  };
  const textResult = (success, value) => ({ success, contentItems: [{ type: 'inputText', text: value }] });
  const receive = async ({ id, method, params }) => {
    if (scope.aborted) return;
    let current = activeTurn;
    if (nativeGoal && threadId && params?.threadId === threadId) {
      if (method === 'thread/goal/updated' && ['paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete'].includes(params.goal?.status)) {
        nativeGoalActive = false;
        goalStopped.resolve(params.goal);
      }
      if (method === 'turn/started' && current?.finished && !goalFinish) {
        const next = startGoalTurn();
        current.next.resolve(next);
        current = activeTurn = next;
      }
    }
    if (id !== undefined) {
      if (method !== 'item/tool/call') {
        rpc.send({ id, error: { code: -32601, message: 'Not supported by the Scodex client' } });
        fault.reject(new Error('App Server: 未允许的服务器工具或权限请求。'));
        return;
      }
      const name = byAlias.get(params?.tool), args = params?.arguments;
      if (!name || !threadId || !current?.id || current.finished || params.threadId !== threadId || params.turnId !== current.id || params.namespace != null
        || !bridge.allowsCall(params.callId, params.tool, args) || dispatching || calls.has(params.callId)) {
        rpc.send({ id, result: textResult(false, 'Tool call rejected by the Scodex host.') });
        fault.reject(new Error('App Server: 工具授权或回合标识不匹配。'));
        return;
      }
      await wait(waitIfPaused());
      await control.poll('tool', false);
      scope.throwIfAborted();
      calls.add(params.callId);
      dispatching = true;
      const handled = newResult();
      toolHandling = handled.promise;
      try {
        const opId = randomUUID(), startedAt = new Date().toISOString();
        const schemaError = validateToolArguments(tools.find(tool => tool.function?.name === name), args);
        operations++;
        onProgress();
        const call = { id: params.callId, type: 'function', function: { name, arguments: JSON.stringify(args) } };
        const draft = text.slice(checkpointTextOffset), last = checkpoint.at(-1);
        if (!draft && last?.role === 'assistant' && !last.tool_calls) last.tool_calls = [call];
        else checkpoint.push({ role: 'assistant', content: draft || null, tool_calls: [call] });
        // Persist pending calls before dispatch. The encrypted store pairs an unfinished call as not executed.
        await publishContext();
        let replay, result, denial;
        try {
          replay = loopGuard?.replay(name, args);
          if (replay) result = replay;
          else if (schemaError) result = { ok: false, error: schemaError };
          else {
            result = teamDeferral ? { ok: false, requires_advisor_review: true, reason: teamDeferral }
              : await team?.beforeTool?.(name, args);
            scope.throwIfAborted();
            if (result?.requires_advisor_review) teamDeferral = result.reason;
            else {
              emit({ type: 'operation', operation: { id: opId, name, status: 'running', startedAt } });
              work = abortable(scope, waitIfPaused).then(() => {
                scope.throwIfAborted();
                return dispatch(name, args, { signal: scope, onProgress(progress) {
                  onProgress();
                  emit({ type: 'operation', operation: { ...progress, id: opId, name, status: 'running', startedAt } });
                } });
              });
              result = await work;
            }
          }
        } catch (error) {
          result = { ok: false, error: redact(error?.message || '工具执行失败。', [connection.apiKey]) };
          if (['SCODEX_TOOL_APPROVAL_DENIED', 'IMPLEMENTATION_REVIEW_BLOCKED'].includes(error?.code)) denial = new Error(result.error);
        }
        const { activity, modelImages, ...data } = result || { ok: false, error: '工具未返回有效结果。' };
        const deferredReason = data.failure_route_stopped ? 'failure-route-stopped' : replay ? 'duplicate'
          : data.requires_instruction_review ? 'directory-rules' : data.requires_advisor_review ? 'advisor-review' : null;
        const status = data.cancelled === true || scope.aborted && data.ok !== true ? 'cancelled'
          : deferredReason ? 'deferred' : data.ok !== false ? 'succeeded' : 'failed';
        let image;
        if (status === 'succeeded' && modelImages?.length) {
          image = toolImageForModel(name, modelImages);
          if (!image || !bridge.expectToolImage(params.callId, image.dataUrl)) {
            image = undefined;
            data.imageEvidenceUnavailable = '工具已返回本机结果，但图片格式、来源或总量不符合限制，未发送图像。';
          }
        }
        const endedAt = new Date().toISOString();
        const effectKey = status === 'succeeded' && data.ok === true ? completedEffectKey(name, args, workspaceRoot) : null;
        if (satisfiesToolAction({ name, args, result: data, status, replayed: replay }, toolActionRequirement, isImplementationEvidence)) implementationActions++;
        if (status === 'succeeded' && data.ok === true || name === 'run_command' && status === 'failed') {
          verification?.record(name, activity?.path || data.path || args.path, data.exitCode ?? activity?.exitCode, status, endedAt, args.command);
        }
        const loopRecovery = loopGuard?.observe(name, args, data, status, Boolean(replay));
        if (!loopRecovery && !replay) autoHandoff?.afterTool(name, args, data, status);
        let output = redact(JSON.stringify(data), [connection.apiKey]);
        checkpoint.push({ role: 'tool', tool_call_id: params.callId, content: output });
        if (image) checkpoint.push({ role: 'user', content: [{ type: 'text', text: TOOL_IMAGE_EVIDENCE }, { type: 'image_url', image_url: { url: image.dataUrl } }] });
        // Save completed evidence even if cancellation prevents another model request.
        await publishContext();
        onProgress();
        emit({ type: 'operation', operation: { ...activity, id: opId, name, status, startedAt, endedAt,
          ...(deferredReason ? { deferredReason } : {}), ...(effectKey ? { completedEffectKey: effectKey } : {}),
          ...(data.error || data.imageEvidenceUnavailable ? { output: [data.output || activity?.output, data.error, data.imageEvidenceUnavailable].filter(Boolean).join('\n') } : {}) } });
        // A completed local effect must be durably paired before waiting for team advice.
        if (!scope.aborted && !denial && !loopRecovery && !replay && !autoHandoff?.hasPending()) {
          reviewWork = Promise.resolve(team?.afterTool?.(name, args, data, status));
          const advice = await wait(reviewWork);
          if (advice) {
            teamDeferral = '重复错误的顾问意见已返回；请主模型调整处理方式后继续。';
            data.advisor_review = '请主模型核实以下错误诊断资料，改变失败条件或方法后再继续，不能盲目重复操作。\n' + advice;
            const index = checkpoint.findIndex(item => item.role === 'tool' && item.tool_call_id === params.callId);
            output = redact(JSON.stringify(data), [connection.apiKey]);
            checkpoint[index] = { ...checkpoint[index], content: output };
            await publishContext();
          }
        }
        dispatching = false;
        if (denial) fault.reject(denial);
        else if (!scope.aborted) {
          if (name === goalTool && status === 'succeeded' && goalFinish) {
            const expected = goalFinish.status === 'completed' ? 'complete' : 'blocked';
            const updated = await wait(rpc.call('thread/goal/set', { threadId, status: expected, origin: 'automatic' }));
            if (updated?.goal?.status !== expected) throw new Error('App Server: Codex 目标状态更新未通过回读。');
            nativeGoalActive = false;
            bridge.finishGoal(params.callId, goalFinish.text);
          }
          const reply = textResult(status === 'succeeded', output);
          if (image) reply.contentItems.push({ type: 'inputImage', imageUrl: image.dataUrl });
          rpc.send({ id, result: reply });
        }
        return;
      } finally { dispatching = false; handled.resolve(); }
    }
    if (!current || current.finished || !threadId || params?.threadId !== threadId) return;
    if (native && method === 'item/started' && params.item?.type === 'contextCompaction') {
      if (!bindTurn(current, params.turnId)) { fault.reject(new Error('App Server: Codex 压缩回合不一致。')); return; }
      current.compacting = true;
      current.compactionId = params.item.id;
      current.compactionCompleted = false;
      emit({ type: 'context-compacting', mode: compactOnly ? 'manual' : 'auto', stage: 'codex', compactionId: params.item.id });
      return;
    }
    if (method === 'turn/started') {
      if (!bindTurn(current, params.turn?.id)) fault.reject(new Error('App Server: turn binding changed.'));
      return;
    }
    if (!current.id || (params.turnId || params.turn?.id) !== current.id) return;
    if (native && method === 'item/completed' && params.item?.type === 'contextCompaction') {
      current.compactionCompleted = true;
      return;
    }
    if (compactOnly || current.compacting) {
      // Codex may stream summary internals in a compact turn. Only a completed
      // replacement is published, never those deltas as conversation prose.
      if (method !== 'turn/completed') return;
    }
    if (method === 'error' && params.willRetry === true) {
      // In managed mode only the request-local bridge spends and reports recovery slots.
      if (connection.recovery) return;
      // The CLI reports the actual retry budget; upstream text never enters this notification.
      const retry = /^Reconnecting\.\.\. (\d{1,3})\/(\d{1,3})$/.exec(params.error?.message || '');
      if (retry && Number(retry[1]) <= Number(retry[2])) {
        discardUnfinished();
        emit({ type: 'phase', phase: 'retry', round: bridge.rounds(), retryIndex: Number(retry[1]), retryLimit: Number(retry[2]) });
      }
      return;
    }
    if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') append(params.itemId, params.delta);
    if (method === 'item/completed' && params.item?.type === 'agentMessage' && typeof params.item.text === 'string') {
      // Keep the provider's completed item verbatim. The transcript may add a separator
      // before resumed text; that presentation text must never satisfy goal closure.
      latestCompletedAgentMessage = { id: params.item.id, text: params.item.text };
      const prior = textByItem.get(params.item.id) || '';
      if (!params.item.text.startsWith(prior)) { fault.reject(new Error('App Server: streamed response is inconsistent.')); return; }
      const remainder = params.item.text.slice(prior.length);
      if (remainder) append(params.item.id, remainder);
    }
    if (method === 'turn/completed') {
      if (dispatching) { fault.reject(new Error('App Server: turn completed during a tool operation.')); return; }
      current.finished = true;
      current.completed.resolve(params.turn);
    }
  };
  try {
    scope.throwIfAborted();
    const cwd = path.join(home, 'workspace');
    await fs.mkdir(cwd);
    bridge = await startProviderBridge({ connection, fetchImpl, signal: scope, system, authored, authoredBytes, historicalAliases, tools, aliases,
      native, compactOnly, nativeGoal,
      onNativeCompaction: async event => {
        nativeWindowApplied = true;
        if (activeTurn) activeTurn.compacting = false;
        if (onNativeCompaction) await onNativeCompaction(event);
        else emit({ type: 'context-compacted', stage: 'codex', mode: event.mode, compactionId: event.id });
      },
      onNativeCompactionSkipped: finishCompactionFailure,
      onContext: async (messages, { compacted } = {}) => {
        // A new model window is not the durable tool-effect ledger.
        if (!compacted) checkpoint = messages;
        if (activeTurn) activeTurn.compacting = false;
        await publishContext();
      },
      beforeRequest: async options => { await wait(waitIfPaused()); await control.poll('request'); teamDeferral = ''; control.beginRequest(options); },
      onAccepted: () => control.accepted(), onRejected: () => control.rejected(), onRequestEnd: () => control.endRequest(),
      hasUnconfirmedSteering: control.hasUnconfirmedSteering,
      waitForRetry: control.waitForRetry,
      onRetry: discardUnfinished, onDraftDelta: previewProviderDelta, onDraftDiscard: discardProviderDraft,
      onFailure: fault.reject, emit, onProgress, maxRounds, continuousGoal: Boolean(goal), protocolState: runtime.protocolState ||= {} });
    // Work rules come only from Scodex's AGENTS loader, never an ambient CLI home.
    await fs.mkdir(configDirectory);
    const { config: modelContextConfig, catalog } = await readModelContext(referenceRoot, connection);
    const catalogFile = path.join(configDirectory, 'model-context.json');
    if (catalog) await fs.writeFile(catalogFile, JSON.stringify(catalog), { flag: 'wx' });
    await fs.writeFile(path.join(configDirectory, 'config.toml'), toml.stringify({
      model: connection.model, model_provider: PROVIDER, approval_policy: 'never', sandbox_mode: 'read-only',
      ...modelContextConfig, ...(catalog ? { model_catalog_json: catalogFile } : {}),
      web_search: 'disabled', project_doc_max_bytes: 0, history: { persistence: 'none' }, analytics: { enabled: false }, check_for_update_on_startup: false,
      features: { shell_tool: false, shell_snapshot: false, hooks: false, plugins: false, remote_plugin: false, goals: nativeGoal },
      model_providers: { [PROVIDER]: { name: 'Scodex request-local model bridge', base_url: bridge.baseUrl,
        wire_api: 'responses', env_key: 'SCODEX_BRIDGE_TOKEN', supports_websockets: false,
        ...(maxRounds != null || connection.recovery ? { request_max_retries: 0, stream_max_retries: 0 } : {}) } },
    }), { flag: 'wx' });
    scope.throwIfAborted();
    let toolQueue = Promise.resolve();
    rpc = startRpc(executable, home, cwd, bridge.token, message => {
      if (message.id === undefined || message.method !== 'item/tool/call') return receive(message);
      const queued = toolQueue.then(() => receive(message));
      toolQueue = queued.catch(() => {});
      return queued;
    }, fault.reject);
    await wait(rpc.call('initialize', { clientInfo: { name: 'scodex_engine', version: '1.0.0' }, capabilities: { experimentalApi: true } }));
    rpc.send({ method: 'initialized' });
    const started = await wait(rpc.call('thread/start', { model: connection.model, modelProvider: PROVIDER, cwd, ephemeral: false,
      allowProviderModelFallback: false, sandbox: 'read-only', approvalPolicy: 'never', environments: [],
      baseInstructions: system.join('\n\n'), ...(dynamicTools.length ? { dynamicTools } : {}) }));
    if (!started?.thread?.id || started.thread.modelProvider !== PROVIDER || started.model !== connection.model || started.thread.ephemeral !== false) {
      throw new Error('App Server: 线程未绑定到指定隔离的 provider 和模型。');
    }
    threadId = started.thread.id;
    native.bind(started.thread);
    if (history.length) await wait(rpc.call('thread/inject_items', { threadId, items: history }));
    if (compactOnly) {
      activeTurn = { completed: newResult() };
      await wait(rpc.call('thread/compact/start', { threadId }));
      const turn = await wait(activeTurn.completed.promise);
      if (turn.status !== 'completed' || !activeTurn.compactionCompleted) throw bridge.providerError() || new Error('App Server: Codex 上下文压缩未完成。');
      await wait(bridge.flushCompaction());
      return { text: '上下文已由 Codex 压缩，完整聊天记录已保留。', rounds: bridge.rounds(), operations, usage: bridge.usage() };
    }
    if (nativeGoal) {
      // Activating an idle Codex goal schedules the first turn itself. The real
      // user input is injected above, exactly once, before activating it.
      activeTurn = startGoalTurn();
      nativeGoalActive = true;
      const set = await wait(rpc.call('thread/goal/set', { threadId, status: 'active', origin: 'user',
        objective: goal.objective?.trim() || '完成当前用户明确启动的持续目标',
        ...(goal.tokenBudget != null && { tokenBudget: goal.tokenBudget }) }));
      if (set?.goal?.status !== 'active') throw new Error('App Server: Codex 未接受持续目标。');
    }
    let turnInput = input, planOnlyFinals = 0, askedForVerification = false, evaluating = activeTurn;
    for (;;) {
      await wait(waitIfPaused());
      if (!nativeGoal) {
        textByItem.clear();
        latestCompletedAgentMessage = null;
        evaluating = activeTurn = { completed: newResult() };
        const startedTurn = await wait(rpc.call('turn/start', { threadId, input: turnInput }));
        if (!bindTurn(evaluating, startedTurn?.turn?.id)) throw new Error('App Server: turn binding changed.');
      }
      const turn = await wait(evaluating.completed.promise);
      await wait(waitIfPaused());
      if (turn.status !== 'completed') {
        const error = bridge.providerError();
        if (error?.discardDraft) discardUnfinished();
        throw error || new Error('App Server: 回合未成功完成。');
      }
      if (evaluating.compactionCompleted && activeTurn === evaluating) await wait(bridge.flushCompaction());
      if (nativeGoal && !goalFinish) {
        const choice = await wait(Promise.race([evaluating.next.promise.then(next => ({ next })), goalStopped.promise.then(state => ({ state }))]));
        if (choice.next) { evaluating = choice.next; continue; }
        const status = choice.state?.status;
        const summary = status === 'budgetLimited' ? 'Codex 持续目标已达到令牌预算，不能报告完成。'
          : status === 'usageLimited' ? 'Codex 持续目标已达到服务用量限制，不能报告完成。'
          : status === 'blocked' ? 'Codex 已将当前目标标为受阻，未验证完成。' : 'Codex 持续目标已停止，未验证完成。';
        replaceDraft(summary);
        return { text, finalContentOffset, operations, rounds: bridge.rounds(), usage: bridge.usage(),
          goalStatus: status === 'blocked' ? 'blocked' : 'paused', goalSummary: summary };
      }
      if (!textByItem.size || !text.slice(finalContentOffset).trim()) throw new Error('App Server: 回合完成但没有正文。');
      await control.poll('final');
      if (autoHandoff?.beforeFinal()) await control.poll('final');
      let followUp;
      if (goalFinish) {
        // The transcript may insert a separator before resumed text; verify the unmodified model item.
        if (!bridge.goalFinalDelivered() || latestCompletedAgentMessage?.text !== goalFinish.text) throw new Error('App Server: 持续目标结论未完成回读。');
        break;
      } else if (requireToolAction && !implementationActions) {
        replaceDraft();
        if (++planOnlyFinals > 2) throw new Error('实施请求没有成功执行实施操作，不能把只读检查、方案或承诺当作已完成结果。');
        followUp = actionFollowUp;
      } else {
        const missing = verification?.missing();
        if (missing && !askedForVerification) {
          replaceDraft();
          askedForVerification = true;
          followUp = verificationFollowUp(missing);
        } else {
          let review;
          if (beforeFinal || team?.beforeFinal) {
            reviewWork = Promise.resolve().then(() => { scope.throwIfAborted(); return reviewFinal(text.slice(finalContentOffset), { signal: scope }); });
            review = await wait(reviewWork);
            await wait(waitIfPaused());
          }
          if (!review) {
            if (missing) replaceDraft(unverifiedWriteText(missing, verification.attempted()));
            break;
          }
          replaceDraft();
          if (review.blocked || review.status !== 'revise' || !review.message?.trim()) {
            throw Object.assign(new Error(redact(review.message || '实现复审尚未通过验收。', [connection.apiKey])), { code: 'IMPLEMENTATION_REVIEW_BLOCKED' });
          }
          followUp = '主模型须继续核对实际结果，处理以下核验资料后再提交最终答复；不要重复已经成功的副作用。\n' + review.message;
        }
      }
      bridge.expectFollowUp(followUp);
      if (nativeWindowApplied) {
        const draft = text.slice(checkpointTextOffset);
        if (draft) checkpoint.push({ role: 'assistant', content: draft });
        checkpoint.push({ role: 'user', content: followUp });
      }
      turnInput = [{ type: 'text', text: followUp, text_elements: [] }];
    }
    return { text, finalContentOffset, operations, rounds: bridge.rounds(), usage: bridge.usage(),
      ...(goalFinish ? { goalStatus: goalFinish.status, goalSummary: goalFinish.summary } : {}) };
  } catch (error) {
    primaryError = error;
    finishCompactionFailure();
    throw signal?.aborted ? stopReason(signal) : error;
  } finally {
    lifetime.abort();
    if (primaryError && nativeGoalActive && rpc && threadId) {
      await rpc.call('thread/goal/set', { threadId, status: 'paused', origin: signal?.aborted
        && signal.reason?.code !== 'SCODEX_APP_SERVER_CONTROL_RESTART' ? 'user' : 'automatic' }, 1500).catch(() => {});
    }
    if (primaryError && activeTurn?.id && !activeTurn.finished) await rpc.call('turn/interrupt', { threadId, turnId: activeTurn.id }, 1500).catch(() => {});
    const cleanup = await Promise.allSettled([rpc?.close(), bridge?.close(), work?.catch(() => {}), reviewWork?.catch(() => {}), toolHandling]);
    runtime.implementationActions = implementationActions;
    if (primaryError?.code === 'SCODEX_APP_SERVER_CONTROL_RESTART') discardProviderDraft();
    control.capture(snapshot());
    if (cleanup[0].status === 'fulfilled' && path.dirname(home) === homeRoot && path.basename(home).startsWith('scodex-app-engine-')) {
      try {
        if (await fs.realpath(home) !== home) throw new Error('App Server temp directory changed.');
        await fs.rm(home, { recursive: true, maxRetries: 4, retryDelay: 120 });
      }
      catch { emit({ type: 'notice', message: 'App Server 隔离目录未能自动清理。' }); }
    }
    // An internal restart may proceed only after the previous segment has safely exited.
    if ((!primaryError || primaryError.code === 'SCODEX_APP_SERVER_CONTROL_RESTART')
      && (cleanup.some(item => item.status === 'rejected') || cleanup[0].value?.code !== 0)) {
      throw new Error('App Server: 回合资源未安全退出。');
    }
  }
}

module.exports = { runAppServerTask: options => runControlledTask(runAppServerSegment, options) };
