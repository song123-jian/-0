const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { apiProtocol, sendModelRequest } = require('./model-api-channel.cjs');
const { isDeepStrictEqual } = require('node:util');
const { readCompletion, structuredReply, jsonToolProtocolInstruction, jsonToolWireMessages, serviceErrorDetail, isAuthenticationFailure } = require('./agent-runtime.cjs');
const { rejectsNativeTools } = require('./model-adapter.cjs');
const { abortable, createModelWatchdog, modelRequestTimeouts, createModelRequestDeadlines, stopReason } = require('./model-execution-policy.cjs');
const { rejectedReasoningSample } = require('./model-reasoning-probe.cjs');
const { TOOL_IMAGE_EVIDENCE } = require('./chat-images.cjs');
const { ModelReadError, invalidModelResponse, modelServiceRecovery, serviceRetryAfter } = require('./model-read-error.cjs');
const { networkFailure } = require('./model-network-errors.cjs');
const { modelFailureStage, modelRequestResult, confirmedNotSent, streamInterrupted, recoveryStop, recoveryNotice, streamRecoveryMessage,
  parseRetryAfter } = require('./model-recovery.cjs');

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_TOOL_IMAGE_BYTES = 16 * 1024 * 1024;
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);

class ModelResponseError extends Error {
  constructor(message, { httpStatus, code, reasoningSample, discardDraft, resumable } = {}) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
    this.reasoningSample = reasoningSample;
    this.discardDraft = discardDraft;
    this.resumable = resumable ?? (Number(httpStatus) >= 500 || httpStatus === 429
      || ['APP_SERVER_STREAM_INTERRUPTED', 'APP_SERVER_UPSTREAM_ERROR', 'APP_SERVER_NETWORK'].includes(code));
    if (this.resumable && !/继续/u.test(this.message)) this.message += ' 已完成的操作保留；结果未确认，请点击“继续”核对，不会自动重发。';
  }
}

function publicServiceMessage(httpStatus, code) {
  const detail = code === 'server_is_overloaded' || code === 'flex_unavailable' ? '模型服务暂时没有可用容量。'
    : ['insufficient_quota', 'usage_not_included', 'usage_limit_reached', 'billing_hard_limit_reached'].includes(code) ? '请核对服务额度或套餐。' : '';
  return 'App Server: 模型服务返回错误（HTTP ' + httpStatus + '）。' + detail;
}

function publicReadError(kind, httpStatus, serviceCode) {
  if (kind === 'format') return new ModelResponseError('App Server: 模型响应格式无效。请检查“模型与连接”所选的 API 通道。已完成的操作已保留。',
    { httpStatus, code: 'APP_SERVER_RESPONSE_FORMAT', discardDraft: true });
  if (kind === 'service') return new ModelResponseError(publicServiceMessage(httpStatus, serviceCode),
    { httpStatus, code: 'APP_SERVER_UPSTREAM_ERROR', discardDraft: true });
  return new ModelResponseError('App Server: 模型网络连接或响应流中断。已完成的操作已保留，可发送“继续”接续。',
    { httpStatus, code: 'APP_SERVER_STREAM_INTERRUPTED', discardDraft: true });
}

function checkConnection(connection) {
  apiProtocol(connection?.apiProtocol || 'chat');
  let endpoint;
  try { endpoint = new URL(connection?.endpoint); } catch { throw new Error('App Server: invalid model endpoint.'); }
  if (!(endpoint.protocol === 'https:' || endpoint.protocol === 'http:' && loopback.has(endpoint.hostname))
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/chat/completions')
    || typeof connection.apiKey !== 'string' || !connection.apiKey || /[\r\n]/.test(connection.apiKey)
    || typeof connection.model !== 'string' || !/^[^\x00-\x20\x7f]{1,200}$/.test(connection.model)) {
    throw new Error('App Server: unsupported model connection.');
  }
}

async function readBody(req, maxBytes) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('App Server: local provider input is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function toolOutput(value, expectedImage) {
  if (typeof value === 'string' && !expectedImage) return value;
  if (!Array.isArray(value)) throw new Error('App Server: unsupported tool output.');
  const text = [];
  let image;
  for (const part of value) {
    if (part?.type === 'input_text' && typeof part.text === 'string') text.push(part.text);
    else if (part?.type === 'input_image' && expectedImage && part.image_url === expectedImage && !image) image = part.image_url;
    else throw new Error('App Server: tool output did not match the authorized image.');
  }
  if (image !== expectedImage) throw new Error('App Server: authorized tool image did not round-trip.');
  return text.join('\n');
}

const nativeGoalContext = content => typeof content === 'string'
  && /^<codex_internal_context source="(?:goal|user_goal)">[\s\S]*<\/codex_internal_context>$/.test(content.trim());

function chatMessages(items, system, authored, byAlias, followUps, toolImages, validate = {}) {
  if (!Array.isArray(items)) throw new Error('App Server: unsupported Responses input.');
  const messages = system.map(content => ({ role: 'system', content }));
  const usedCalls = new Set();
  const verifiedImages = new Map(), contextualUsers = [];
  let pending = [], results = new Map();
  let removedEnvironment = false;
  for (const item of items) {
    if (item.type === 'message' && ['developer', 'system'].includes(item.role)) continue;
    if (item.type === 'reasoning') continue;
    if (item.type === 'function_call_output' && pending.some(call => call.id === item.call_id) && !results.has(item.call_id)) {
      const image = toolImages.get(item.call_id);
      const output = toolOutput(item.output, image);
      results.set(item.call_id, output);
      if (image) verifiedImages.set(item.call_id, image);
      if (results.size === pending.length) {
        for (const call of pending) {
          const last = messages.at(-1);
          if (last?.role === 'assistant' && !last.tool_calls) last.tool_calls = [call];
          else messages.push({ role: 'assistant', content: null, tool_calls: [call] });
          messages.push({ role: 'tool', tool_call_id: call.id, content: results.get(call.id) });
        }
        pending = []; results = new Map();
      }
      continue;
    }
    if (pending.length && (item.type !== 'function_call' || results.size)) throw new Error('App Server: incomplete tool history.');
    if (item.type === 'message' && ['user', 'assistant'].includes(item.role) && Array.isArray(item.content)
      && item.content.every(part => ['input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string'
        || item.role === 'user' && part?.type === 'input_image' && typeof part.image_url === 'string')) {
      const content = item.content.some(part => part.type === 'input_image') ? item.content.map(part => part.type === 'input_image'
        ? { type: 'image_url', image_url: { url: part.image_url } } : { type: 'text', text: part.text }) : item.content.map(part => part.text).join('\n');
      if (item.role === 'user' && typeof content === 'string' && (validate.environment?.has(content)
          && !validate.users?.has(JSON.stringify(content)) || !removedEnvironment && messages.length === system.length && authored[0]?.content !== content
          && /^<environment_context>\r?\n[\s\S]*\r?\n<\/environment_context>$/.test(content))) {
        removedEnvironment = true;
        continue;
      }
      if (validate.nativeGoal && item.role === 'user' && nativeGoalContext(content) && !validate.users?.has(JSON.stringify(content))) {
        contextualUsers.push({ index: messages.length, content });
      } else messages.push({ role: item.role, content });
    } else if (item.type === 'function_call' && byAlias.has(item.name) && typeof item.call_id === 'string'
      && typeof item.arguments === 'string' && !usedCalls.has(item.call_id)) {
      usedCalls.add(item.call_id);
      let args;
      try { args = JSON.parse(item.arguments); } catch { throw new Error('App Server: invalid historical tool arguments.'); }
      if (!args || typeof args !== 'object' || Array.isArray(args) || validate.call && !validate.call(item.call_id, item.name, args)) {
        throw new Error('App Server: invalid historical tool arguments.');
      }
      pending.push({ id: item.call_id, type: 'function', function: { name: byAlias.get(item.name), arguments: JSON.stringify(args) } });
    } else {
      throw new Error('App Server: unsupported Responses history item.');
    }
  }
  if (pending.length) throw new Error('App Server: missing tool result.');
  if (validate.compacting) {
    // A native compaction may drop old input after a context overflow, but may
    // neither invent user inputs/images nor introduce unauthorized tools.
    const users = messages.filter(message => message.role === 'user');
    if (users.some((message, i) => !validate.users.has(JSON.stringify(message.content))
      && !(i === users.length - 1 && typeof message.content === 'string'
        && message.content.startsWith('You are performing a CONTEXT CHECKPOINT COMPACTION.')))) {
      throw new Error('App Server: Codex 压缩输入包含未绑定的用户消息。');
    }
  } else {
    if (authored.some((message, index) => !isDeepStrictEqual(messages[system.length + index], message))) {
      throw new Error('App Server: authored context did not round-trip.');
    }
    const followUpInputs = messages.slice(system.length + authored.length).filter(message => message.role === 'user').map(message => message.content);
    if (!isDeepStrictEqual(followUpInputs, followUps)) throw new Error('App Server: host follow-up did not round-trip.');
    if (verifiedImages.size !== toolImages.size) throw new Error('App Server: missing authorized image evidence.');
  }
  contextualUsers.forEach(({ index, content }, offset) => messages.splice(index + offset, 0, { role: 'user', content }));
  // Keep the tool message text-only for gateways that only accept vision under role=user.
  return verifiedImages.size ? messages.flatMap(message => {
    const image = message.role === 'tool' && verifiedImages.get(message.tool_call_id);
    return image ? [message, { role: 'user', content: [{ type: 'text', text: TOOL_IMAGE_EVIDENCE }, { type: 'image_url', image_url: { url: image } }] }] : [message];
  }) : messages;
}

function streamResponse(res, model) {
  const id = 'resp_' + randomUUID();
  const msgId = 'msg_' + randomUUID();
  const envelope = (status, output, usage) => ({ id, model, object: 'response', status, output, ...(usage ? { usage } : {}) });
  const write = (type, fields) => {
    if (!res.destroyed) res.write(`data: ${JSON.stringify({ type, ...fields })}\n\n`);
  };
  let added = false;
  const message = (status, text) => ({ type: 'message', id: msgId, status, role: 'assistant',
    content: text ? [{ type: 'output_text', text, annotations: [] }] : [] });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  write('response.created', { response: envelope('in_progress', []) });
  return {
    progress() { write('response.in_progress', { response: envelope('in_progress', []) }); },
    fail(error) {
      write('response.failed', { response: { ...envelope('failed', []), error } });
      res.end();
    },
    delta(delta) {
      if (!added) { write('response.output_item.added', { output_index: 0, item: message('in_progress') }); added = true; }
      write('response.output_text.delta', { item_id: msgId, output_index: 0, content_index: 0, delta });
    },
    end(text, calls = [], usage) {
      const items = [];
      if (text) items.push(message('completed', text));
      for (const call of calls) items.push({ type: 'function_call', id: 'fc_' + randomUUID(), status: 'completed', call_id: call.id,
        name: call.function.name, arguments: call.function.arguments });
      items.forEach((item, output_index) => write('response.output_item.done', { output_index, item }));
      const tokens = usage && { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.totalTokens,
        ...(usage.cachedInputTokens !== undefined || usage.cacheWriteInputTokens !== undefined ? { input_tokens_details: {
          cached_tokens: usage.cachedInputTokens ?? 0, cache_write_tokens: usage.cacheWriteInputTokens } } : {}),
        ...(usage.reasoningOutputTokens !== undefined ? { output_tokens_details: { reasoning_tokens: usage.reasoningOutputTokens } } : {}) };
      write('response.completed', { response: envelope('completed', items, tokens) });
      res.end();
    },
  };
}

function boundedBody(response) {
  if (!response.body) return response;
  let size = 0;
  const body = response.body.pipeThrough(new TransformStream({ transform(chunk, controller) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('App Server: provider response is too large.');
    controller.enqueue(chunk);
  } }));
  return new Response(body, { status: response.status, headers: response.headers });
}

// Pass HTTP retry/context decisions to Codex, but never relay an upstream
// error body or credential to the local session. Read only structured codes.
const httpFailureMessage = status => status === 403 ? '模型服务拒绝了本次请求（HTTP 403）。请检查模型访问权限和服务方限制。'
  : `App Server: 模型服务请求失败（HTTP ${status}）。`;

async function codexHttpError(response, apiKey, options) {
  let service = {};
  const detail = await serviceErrorDetail(response, apiKey, { ...options, onService: value => { service = value; } });
  const retryAfter = response.headers.get('retry-after');
  return { status: response.status, retryAfter, service, authentication: isAuthenticationFailure(detail), message: httpFailureMessage(response.status) };
}

async function startProviderBridge({ connection, fetchImpl, signal, system, authored, authoredBytes = 0, historicalAliases = new Map(),
  tools, aliases, onContext = () => {}, beforeRequest = async () => {}, onAccepted = () => {}, onRejected = () => {}, onRequestEnd = () => {},
  onFailure, emit, onProgress, maxRounds, continuousGoal = false, protocolState = {}, hasUnconfirmedSteering = () => false,
  native, compactOnly, nativeGoal, onNativeCompaction = () => {}, onNativeCompactionSkipped = () => {}, onRetry = () => {},
  onDraftDelta = () => {}, onDraftDiscard = () => {}, waitForRetry = wait => wait() }) {
  checkConnection(connection);
  const { endpoint, apiKey, model, reasoning_effort, maxOutputTokens, reportUsage, temperature } = connection;
  const token = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  const byAlias = new Map([...historicalAliases, ...[...aliases].map(([name, alias]) => [alias, name])]);
  const historicalCallIds = new Set(authored.flatMap(message => (message.tool_calls || []).map(call => call.id)));
  const sentCalls = new Map();
  const historicalCalls = new Map(authored.flatMap(message => (message.tool_calls || []).map(call =>
    [call.id, { name: 'scodex_' + call.function.name, args: JSON.parse(call.function.arguments) }])));
  const allowsHistoryCall = (id, alias, args) => {
    const found = historicalCalls.get(id) || sentCalls.get(id);
    return found?.name === alias && isDeepStrictEqual(found.args, args);
  };
  const followUps = [];
  const codexTransport = Boolean(native) && maxRounds == null;
  const recovery = connection.recovery;
  const timeouts = codexTransport && !recovery ? {} : { ...modelRequestTimeouts(), ...connection.requestTimeouts };
  const providerBody = response => codexTransport ? response : boundedBody(response);
  let providerError, retryDraft = false;
  // A host control handoff does not start a new provider negotiation.
  let protocol = protocolState.protocol ||= tools.length ? connection.toolProtocol === 'json' ? 'json' : 'native' : 'none';
  protocolState.requests ??= 0;
  const compatibilityInstruction = tools.length ? jsonToolProtocolInstruction(tools) : '';
  const roundLimit = continuousGoal ? Number.POSITIVE_INFINITY
    : Number.isSafeInteger(maxRounds) && maxRounds > 0 ? maxRounds : Number.POSITIVE_INFINITY;
  const toolImages = new Map();
  let count = 0, busy = false, usage = null, failed = false, hostFinal, toolImageBytes = 0;
  let windowId, compactRequest, compacted = false, modelBase = authored, followUpStart = 0, imagesInWindow = toolImages;
  const regularTurns = new Set(), knownEnvironment = new Set();
  const knownUsers = () => new Set([...modelBase.filter(message => message.role === 'user').map(message => message.content), ...followUps.slice(followUpStart)].map(value => JSON.stringify(value)));
  const adoptReplacement = async record => {
    if (native.windowOf(record) === windowId) throw new Error('App Server: Codex 压缩未开启新的上下文窗口。');
    const messages = [];
    let includesCurrent = false, summary = false;
    for (const item of record.replacement_history) {
      if (item.type !== 'message' || item.role !== 'user') continue;
      const meta = item.internal_chat_message_metadata_passthrough;
      const kinds = meta?.content_item_kinds || [];
      if (item.content?.length !== 1 || item.content[0]?.type !== 'input_text' || typeof item.content[0].text !== 'string') {
        throw new Error('App Server: 不支持 Codex 原生压缩记录的消息格式。');
      }
      const content = item.content[0].text;
      if (kinds.includes('environments.environment_context')) { knownEnvironment.add(content); continue; }
      if (nativeGoal && nativeGoalContext(content) && !knownUsers().has(JSON.stringify(content))) continue;
      if (kinds.includes('compaction.summary') && content === record.message) summary = true;
      else if (meta?.turn_id === compactRequest?.turn_id && kinds.some(kind => kind === 'user.text')) includesCurrent = true;
      messages.push({ role: 'user', content });
    }
    if (!summary) throw new Error('App Server: Codex 压缩结果缺少已确认的摘要。');
    const pending = !compactOnly && !nativeGoal && !includesCurrent && !regularTurns.has(compactRequest?.turn_id)
      ? (followUps.length ? { role: 'user', content: followUps.at(-1) } : authored.at(-1)) : null;
    modelBase = pending ? [...messages, pending] : messages;
    followUpStart = followUps.length;
    imagesInWindow = new Map();
    windowId = native.windowOf(record);
    compacted = true;
    compactRequest = null;
    await onNativeCompaction({ messages: structuredClone(messages), summary: record.message, includesCurrent, mode: compactOnly ? 'manual' : 'auto', id: windowId });
  };
  const requestMessages = async req => {
    // Extra room must come from host-authored data, not a size claimed by the client.
    const input = await readBody(req, codexTransport ? Infinity : MAX_BYTES + authoredBytes + toolImageBytes);
    if (input.model !== model || input.stream !== true || input.previous_response_id != null) throw new Error('App Server: model or stream binding changed.');
    const metadata = native?.identify(req, input);
    const compacting = metadata?.request_kind === 'compaction';
    const available = Array.isArray(input.tools) ? input.tools : [];
    const names = new Set(available.filter(tool => tool.type === 'function').map(tool => tool.name));
    if (compacting ? available.length !== 0 : [...aliases.values()].some(name => !names.has(name))) {
      throw new Error('App Server: Codex 模型请求与注册工具不一致。');
    }
    if (metadata) {
      if (windowId && windowId !== metadata.window_id) {
        if (!compactRequest) throw new Error('App Server: 未确认的 Codex 上下文窗口变化。');
        await adoptReplacement(await native.read(metadata.window_id));
      } else if (!compacting && compactRequest) {
        compactRequest = null;
        onNativeCompactionSkipped();
      }
      windowId ??= metadata.window_id;
    }
    const users = knownUsers();
    const messages = chatMessages(input.input, system, modelBase, byAlias, followUps.slice(followUpStart), imagesInWindow,
      { compacting, nativeGoal, users, environment: knownEnvironment, ...(compacting || compacted ? { call: allowsHistoryCall } : {}) });
    if (compacting) compactRequest = metadata;
    else {
      // Roll back provisional prose before publishing a new checkpoint offset.
      if (retryDraft) { onRetry(); retryDraft = false; }
      if (metadata) regularTurns.add(metadata.turn_id);
      const audit = nativeGoal ? messages.filter(message => message.role !== 'user' || !nativeGoalContext(message.content)
        || users.has(JSON.stringify(message.content))) : messages;
      await onContext(structuredClone(audit), { compacted });
    }
    await beforeRequest({ compacting });
    return { messages, compacting };
  };
  const handleRequest = async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(404).end(); return;
    }
    // Each CLI session owns its turn; a competing local HTTP exchange must
    // never cancel the accepted request or be reported as a round budget.
    if (failed || busy || hostFinal?.delivered) { res.writeHead(409).end(); return; }
    if (!hostFinal && count >= roundLimit) {
      res.writeHead(429).end();
      failed = true;
      onFailure(new Error('App Server: 连接诊断已达请求上限。'));
      return;
    }
    busy = true;
    if (hostFinal) {
      // Close the validated goal locally after App Server has paired the finish call with its tool result.
      try {
        const { messages, compacting } = await requestMessages(req);
        if (compacting) throw new Error('App Server: 未预期的目标收尾压缩。');
        signal.throwIfAborted();
        const result = messages.at(-1);
        if (result?.role !== 'tool' || result.tool_call_id !== hostFinal.callId || JSON.parse(result.content).ok !== true) throw new Error('Unpaired goal result');
        const stream = streamResponse(res, model);
        hostFinal.delivered = true;
        stream.delta(hostFinal.text);
        stream.end(hostFinal.text);
      } catch {
        failed = true;
        if (!signal.aborted) onFailure(new Error('App Server: 持续目标的工具结果往返不一致。'));
        if (!res.headersSent) res.writeHead(502).end(); else res.destroy();
      } finally { busy = false; onRequestEnd(); }
      return;
    }
    const local = new AbortController();
    let upstreamStream;
    const upstreamSignal = AbortSignal.any([signal, local.signal]);
    let watch = createModelWatchdog(upstreamSignal), deadlines;
    const streamingRequest = apiProtocol(connection.apiProtocol || 'chat') === 'chat';
    const disconnect = () => { if (!res.writableEnded) local.abort(); };
    res.once('close', disconnect);
    let since, callId, protocolOnWire, transport, transportFallback, retryAttempt = false, attemptRecorded = false;
    const elapsed = () => Math.max(0, Math.round(performance.now() - since));
    let firstTokenMs, firstTextMs, firstToolCallMs, firstVisibleTextMs, firstByteMs, responseHeadersMs;
    let lastChunkMs, lastChunkAt, lastProgressMs, streamIncomplete, responseError, retryAfter, recoveryStopReason;
    let serviceDecision, httpRejection, queuedRetry, circuitAttempt;
    const finishFailover = outcome => {
      const probe = circuitAttempt?.finish(outcome);
      circuitAttempt = undefined;
      if (!probe) return false;
      const now = new Date().toISOString(), failed = probe.state === 'open';
      emit({ type: 'operation', operation: { id: randomUUID(), name: 'model_failover_probe', title: '备用线路恢复探测',
        status: failed ? 'failed' : 'succeeded', startedAt: now, endedAt: now,
        detail: failed ? '探测失败，重新进入冷却。' : `有效响应 ${probe.successes}/${probe.required}。` } });
      return failed;
    };
    let httpStatus, stepUsage, status = 'failed', networkErrorCode, requestKind, delivery, awaitingUpstream = false;
    const beginAttempt = toolProtocol => {
      upstreamSignal.throwIfAborted();
      watch.close();
      watch = createModelWatchdog(upstreamSignal);
      const previous = callId;
      callId = randomUUID(); since = performance.now(); attemptRecorded = false; retryAttempt = Boolean(previous);
      protocolOnWire = toolProtocol;
      transport = connection.proxyUrl ? 'proxy' : ''; transportFallback = null;
      firstTokenMs = firstTextMs = firstToolCallMs = firstVisibleTextMs = firstByteMs = responseHeadersMs = null;
      lastChunkMs = lastChunkAt = lastProgressMs = httpStatus = stepUsage = networkErrorCode = null;
      streamIncomplete = false; responseError = retryAfter = recoveryStopReason = delivery = serviceDecision = httpRejection = undefined;
      deadlines = createModelRequestDeadlines(watch, timeouts, { streaming: streamingRequest });
      if (previous && requestKind === 'model') emit({ type: 'phase', phase: 'waiting', round: protocolState.requests });
    };
    const recordAttempt = () => {
      if (!callId || attemptRecorded) return;
      attemptRecorded = true;
      const failureStage = (status === 'failed' && (responseError || serviceDecision?.stage)) || modelFailureStage({ status, httpStatus, networkErrorCode, transport,
        responseStarted: httpStatus !== null, streamIncomplete });
      emit({ type: 'request-metrics', ...recovery?.snapshot(), callId, retry: retryAttempt, model, serviceId: connection.serviceId,
        pricing: connection.pricing, requestKind, toolProtocol: protocolOnWire, status, durationMs: elapsed(), httpStatus,
        responseHeadersMs, responseHeadersReceived: httpStatus !== null, firstTokenMs, firstByteMs, firstTextMs, firstToolCallMs,
        firstVisibleTextMs, lastChunkMs, lastChunkAt, lastProgressMs, delivery, usage: stepUsage, networkErrorCode, transport, transportFallback,
        reasoningEffort: reasoning_effort || '', retryAfter, failureStage, recoveryStopReason, serviceErrorCode: serviceDecision?.code,
        requestResult: status === 'failed' && serviceDecision?.retryCode ? 'rejected'
          : modelRequestResult({ status, httpStatus, networkErrorCode, failureStage }) });
    };
    const claim = (kind, code) => !upstreamSignal.aborted && connection.retryLimit > 0 && recovery?.claim(kind, code);
    const retryWaitLimited = () => !upstreamSignal.aborted && connection.retryLimit > 0 && recovery?.available() && recovery.retryAfterExceedsLimit(retryAfter);
    const recover = async () => {
      const ticket = recovery.snapshot();
      recordAttempt();
      watch.close();
      await waitForRetry(() => recovery.wait({ signal: upstreamSignal, emit, ticket, retryAfter }));
      queuedRetry = ticket;
    };
    const markChunk = () => {
      lastChunkMs = elapsed(); lastChunkAt = new Date().toISOString(); firstByteMs ??= lastChunkMs;
      deadlines.onChunk();
    };
    try {
      const { messages, compacting } = await requestMessages(req);
      const requestProtocol = () => compacting ? 'none' : protocol;
      watch.signal.throwIfAborted();
      count++; requestKind = compacting ? 'compact' : 'model';
      if (!compacting) {
        protocolState.requests++;
        emit({ type: 'phase', phase: 'waiting', round: protocolState.requests });
      }
      if (continuousGoal) emit({ type: 'goal-state', status: 'running', rounds: count });
      const managedStream = Boolean(recovery) && !compacting;
      let accepted = false;
      const request = async () => {
        upstreamSignal.throwIfAborted();
        const wire = requestProtocol() === 'json' ? jsonToolWireMessages(messages) : messages;
        if (requestProtocol() === 'json') {
          if (wire[0]?.role === 'system') wire[0] = { ...wire[0], content: wire[0].content + '\n\n' + compatibilityInstruction };
          else wire.unshift({ role: 'system', content: compatibilityInstruction });
        }
        const body = { model, stream: true, messages: wire,
          ...(Number.isFinite(temperature) ? { temperature } : {}), ...(reasoning_effort ? { reasoning_effort } : {}),
          ...(maxOutputTokens ? { max_tokens: maxOutputTokens } : {}), ...(reportUsage ? { stream_options: { include_usage: true } } : {}),
          ...(requestProtocol() === 'native' ? { tools, tool_choice: 'auto', parallel_tool_calls: false } : {}) };
        for (;;) {
          beginAttempt(requestProtocol());
          const attemptSignal = watch.signal;
          awaitingUpstream = true;
          let response;
          circuitAttempt = connection.beginFailoverAttempt?.();
          if (circuitAttempt === null) {
            recoveryStopReason = 'circuit-open';
            throw new ModelResponseError('备用线路仍在冷却或已有探测，本轮未向该线路发送资料。', { resumable: true });
          }
          deadlines.begin();
          try {
            response = await abortable(attemptSignal, () => {
              recovery?.startRetry(queuedRetry);
              queuedRetry = undefined;
              return sendModelRequest(connection, body, { fetchImpl, signal: attemptSignal,
                onTransportAttempt: event => { if (!attemptSignal.aborted) transport = event.transport; },
                onTransportFallback: event => { if (!attemptSignal.aborted) transportFallback = event; },
                ...(recovery && { recovery, waitForRetry: async wait => { deadlines.suspend(); await waitForRetry(wait); deadlines.begin(); },
                  mayRecover: () => !attemptSignal.aborted && connection.retryLimit > 0 && recovery.available(), onRecoveryPhase: emit }),
                ...(codexTransport && { maxResponseBytes: Infinity }) });
            });
          } catch (error) {
            if (attemptSignal.aborted) throw stopReason(attemptSignal);
            const failure = networkFailure(error);
            networkErrorCode = failure?.code || null;
            const preSend = confirmedNotSent(networkErrorCode);
            const probeFailed = preSend && finishFailover('pre-send-failure');
            if (!preSend || probeFailed || !claim('pre-send', networkErrorCode)) {
              recoveryStopReason = probeFailed ? 'circuit-open' : preSend ? recoveryStop(connection.retryLimit > 0 ? recovery?.snapshot() : null) : 'retry-unsafe';
              throw error;
            }
            await recover();
            continue;
          }
          awaitingUpstream = false;
          deadlines.onHeaders(response.ok && !/application\/json/i.test(response.headers.get('content-type') || ''));
          httpStatus = response.status; responseHeadersMs = elapsed();
          if (recovery && (response.status === 429 || response.status >= 500 && !hasUnconfirmedSteering())) {
            httpRejection = await codexHttpError(response, apiKey, { signal: watch.signal, onChunk: markChunk });
            serviceDecision = modelServiceRecovery(httpRejection.service, { httpStatus, authentication: httpRejection.authentication });
            retryAfter = serviceRetryAfter(parseRetryAfter(httpRejection.retryAfter), httpRejection.service);
            const code = serviceDecision.retryCode;
            const unhealthy = code || response.status >= 500 && serviceDecision.stop !== 'non-retryable';
            const probeFailed = unhealthy && finishFailover('response-failure');
            const waitLimited = code && retryWaitLimited();
            if (code && !probeFailed && !waitLimited && claim(code === 'HTTP_429' ? 'rejected' : 'service', code)) {
              await recover();
              continue;
            }
            recoveryStopReason = probeFailed ? 'circuit-open' : waitLimited ? 'wait-limit'
              : code ? recoveryStop(connection.retryLimit > 0 ? recovery.snapshot() : null) : serviceDecision.stop;
          }
          if (recovery && [408, 429].includes(response.status)) recoveryStopReason ||= 'retry-unsafe';
          return response;
        }
      };
      const readReply = async () => {
        for (;;) {
          let response = await request();
          // A first-request HTTP rejection cannot have produced user text or a host tool effect.
          if (requestProtocol() === 'native' && [400, 422].includes(response.status)) {
            const detail = await serviceErrorDetail(boundedBody(response.clone()), apiKey, { signal: watch.signal, onChunk: markChunk });
            watch.clear('chunk');
            if (!isAuthenticationFailure(detail) && rejectsNativeTools({ httpStatus: response.status, providerDetail: detail })) {
              if (protocolState.requests !== 1 || connection.recovery && !connection.recovery.adapt?.('tools')) {
                void response.body?.cancel().catch(() => {});
                throw new ModelResponseError(`App Server: 模型服务请求失败（HTTP ${response.status}）。`, { httpStatus: response.status });
              }
              recordAttempt();
              finishFailover('ignored');
              void response.body?.cancel().catch(() => {});
              protocol = protocolState.protocol = 'json';
              const now = new Date().toISOString();
              emit({ type: 'operation', operation: { id: randomUUID(), name: 'tool_compat', title: '工具通道自动适配', status: 'succeeded',
                startedAt: now, endedAt: now, detail: '服务明确不支持原生工具请求，本任务改用兼容 JSON 通道；权限和已保存设置不变。' } });
              response = await request();
            }
          }
          if (!compacting && hasUnconfirmedSteering() && ([401, 403].includes(response.status) || response.status >= 500)) {
            if (response.status < 500) onRejected();
            void response.body?.cancel().catch(() => {});
            throw new ModelResponseError(httpFailureMessage(response.status), { httpStatus: response.status });
          }
          if (!response.ok && codexTransport) {
            const error = httpRejection || await codexHttpError(response, apiKey, { signal: watch.signal, onChunk: markChunk });
            serviceDecision ??= modelServiceRecovery(error.service, { httpStatus, authentication: error.authentication });
            if (recovery) recoveryStopReason ??= serviceDecision.stop === 'non-retryable' || httpStatus >= 500 || httpStatus === 408 ? serviceDecision.stop : undefined;
            const note = recoveryStopReason && recovery ? ' ' + recoveryNotice(recovery.snapshot(), recoveryStopReason) : '';
            providerError = new ModelResponseError(error.message + note, { httpStatus: error.status, code: error.service.code });
            const detail = { message: error.service.retryHint || error.message, code: error.service.code, type: error.service.type };
            if (upstreamStream) upstreamStream.fail(detail);
            else res.writeHead(error.status, { 'content-type': 'application/json', ...(error.retryAfter ? { 'retry-after': error.retryAfter } : {}) })
              .end(JSON.stringify({ error: detail }));
            return null;
          }
          if (!response.ok) {
            let reasoningSample;
            if (connection.inspectReasoning === true && protocol === 'none' && reasoning_effort && [400, 422].includes(response.status)) {
              const detail = await serviceErrorDetail(boundedBody(response), apiKey, { signal: watch.signal, onChunk: markChunk });
              reasoningSample = rejectedReasoningSample(response.status, detail, reasoning_effort);
            } else void response.body?.cancel().catch(() => {});
            const note = recoveryStopReason && recovery ? ' ' + recoveryNotice(recovery.snapshot(), recoveryStopReason) : '';
            throw new ModelResponseError(httpFailureMessage(response.status) + note, { httpStatus: response.status, reasoningSample,
              resumable: recovery && httpStatus === 408 ? true : undefined });
          }
          providerError = undefined;
          if (!compacting && !accepted) { accepted = true; onAccepted(); }
          delivery = apiProtocol(connection.apiProtocol || 'chat') === 'chat' && requestProtocol() !== 'json'
            && /text\/event-stream/i.test(response.headers.get('content-type') || '') ? 'stream' : 'buffered';
          upstreamStream ??= streamResponse(res, model);
          const streaming = streamingRequest && !/application\/json/i.test(response.headers.get('content-type') || '');
          let progressSentAt = performance.now();
          const liveText = text => {
            if (!compacting && text.trim()) firstVisibleTextMs ??= elapsed();
            if (managedStream) onDraftDelta(text); else upstreamStream.delta(text);
          };
          try {
            // Some gateways send usage after finish_reason even without stream_options.
            return await readCompletion(providerBody(response), { signal: watch.signal, apiKey,
              onDelta: requestProtocol() === 'json' ? undefined : liveText,
              onProgress: () => { lastProgressMs = elapsed(); deadlines.onProgress(); onProgress?.(); }, onActivity: kind => {
                if (kind === 'transport') return;
                firstTokenMs ??= elapsed();
                if (kind === 'text') firstTextMs ??= elapsed();
                if (kind === 'tool') firstToolCallMs ??= elapsed();
              }, onChunk: () => {
                markChunk();
                if (codexTransport && performance.now() - progressSentAt >= 1000) {
                  progressSentAt = performance.now(); upstreamStream.progress();
                }
              }, onUsage: value => { stepUsage = value; }, usageGraceMs: codexTransport || reportUsage ? 150 : 0, nativeResponses: codexTransport });
          } catch (error) {
            if (upstreamSignal.aborted) throw error;
            const stop = watch.signal.aborted ? stopReason(watch.signal) : null;
            if (managedStream && !stop && error instanceof ModelReadError && error.kind === 'service') {
              serviceDecision = modelServiceRecovery(error.service, { httpStatus, inResponse: true,
                responseProgressed: lastProgressMs !== null || firstTokenMs !== null || Boolean(stepUsage) });
              const code = serviceDecision.retryCode;
              const probeFailed = code && finishFailover('response-failure');
              if (code) retryAfter = serviceRetryAfter(parseRetryAfter(response.headers.get('retry-after')), error.service);
              const waitLimited = code && retryWaitLimited();
              if (code && !probeFailed && !waitLimited && claim('service', code)) {
                onDraftDiscard();
                upstreamStream.progress();
                await recover();
                continue;
              }
              recoveryStopReason = probeFailed ? 'circuit-open' : waitLimited ? 'wait-limit' : code
                ? recoveryStop(connection.retryLimit > 0 ? recovery.snapshot() : null) : serviceDecision.stop;
              throw new ModelResponseError(streamRecoveryMessage(serviceDecision.code, recovery.snapshot(), recoveryStopReason,
                publicServiceMessage(httpStatus, serviceDecision.code)),
                { httpStatus, code: 'APP_SERVER_UPSTREAM_ERROR' });
            }
            const code = stop?.code || (error instanceof ModelReadError && error.kind === 'interrupted'
              ? error.networkCode || 'MODEL_STREAM_INTERRUPTED' : null);
            streamIncomplete = streamInterrupted(code) && (streaming || !stop);
            if (!managedStream || !streamIncomplete) throw error;
            networkErrorCode = code;
            const probeFailed = finishFailover('response-failure');
            const preserveDraft = stop?.code === 'MODEL_SSE_IDLE' && firstVisibleTextMs !== null;
            if (probeFailed || preserveDraft || !claim('stream', code)) {
              recoveryStopReason = probeFailed ? 'circuit-open' : preserveDraft ? 'retry-unsafe' : recoveryStop(connection.retryLimit > 0 ? recovery.snapshot() : null);
              throw new ModelResponseError(streamRecoveryMessage(code, recovery.snapshot(), recoveryStopReason),
                { httpStatus, code: 'APP_SERVER_STREAM_INTERRUPTED' });
            }
            onDraftDiscard();
            upstreamStream.progress();
            await recover();
          }
        }
      };
      let reply = await readReply();
      if (!reply) return;
      if (reply.finishReason === 'length') throw new ModelResponseError('App Server: 模型输出达到长度上限，正文可能不完整。', { code: 'APP_SERVER_INCOMPLETE' });
      if (requestProtocol() === 'json') {
        if (reply.tool_calls?.length) throw new ModelResponseError('App Server: JSON 工具兼容响应不能混入原生工具调用。', { code: 'APP_SERVER_INCOMPLETE' });
        try { reply = structuredReply(reply); } catch (error) { throw new ModelResponseError('App Server: ' + error.message, { code: 'APP_SERVER_INCOMPLETE' }); }
        if (!reply) throw new ModelResponseError('App Server: JSON 工具兼容响应无效。', { code: 'APP_SERVER_INCOMPLETE' });
        if (reply.content && !managedStream) {
          if (!compacting && reply.content.trim()) firstVisibleTextMs ??= elapsed();
          upstreamStream.delta(reply.content);
        }
      }
      const calls = reply.tool_calls || [];
      if (compacting && calls.length || new Set(calls.map(call => call.id)).size !== calls.length
        || calls.some(call => !aliases.has(call.function.name) || sentCalls.has(call.id) || historicalCallIds.has(call.id))) {
        throw new ModelResponseError('App Server: unregistered or repeated tool call.', { code: 'APP_SERVER_INCOMPLETE' });
      }
      if (!reply.content?.trim() && !calls.length) {
        if (codexTransport) throw invalidModelResponse('模型未返回正文或有效工具调用。');
        throw new ModelResponseError('App Server: 模型未返回正文或有效工具调用。', { code: 'APP_SERVER_INCOMPLETE' });
      }
      const validated = calls.map(call => {
        let args;
        try { args = JSON.parse(call.function.arguments); } catch { throw new Error('App Server: invalid tool arguments.'); }
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('App Server: tool arguments must be an object.');
        return { call, args, alias: aliases.get(call.function.name) };
      });
      watch.signal.throwIfAborted();
      for (const { call, args, alias } of validated) {
        call.function.name = alias;
        sentCalls.set(call.id, { name: alias, args });
      }
      if (managedStream) {
        onDraftDiscard();
        if (reply.content) {
          if (reply.content.trim()) firstVisibleTextMs ??= elapsed();
          upstreamStream.delta(reply.content);
        }
      }
      if (stepUsage) usage = Object.fromEntries(Object.entries(stepUsage).map(([key, value]) => [key, (usage?.[key] || 0) + value]));
      upstreamStream.end(reply.content, calls, stepUsage);
      status = 'succeeded';
      finishFailover('success');
    } catch (error) {
      const failure = error instanceof ModelReadError ? error : null;
      const stop = watch.signal.aborted ? stopReason(watch.signal) : null;
      networkErrorCode ||= stop?.code || failure?.networkCode || (failure?.kind === 'interrupted' ? 'MODEL_STREAM_INTERRUPTED' : null);
      if (!attemptRecorded) responseError = failure?.kind === 'format' ? 'response-format' : failure?.kind === 'service' ? 'response-service' : undefined;
      if (signal.aborted || local.signal.aborted) {
        recoveryStopReason = 'cancelled';
        status = signal.reason?.code === 'SCODEX_APP_SERVER_CONTROL_RESTART' ? 'steered' : 'cancelled';
        if (codexTransport && local.signal.aborted && !signal.aborted && res.headersSent) retryDraft = true;
      }
      else if (codexTransport && !watch.signal.aborted && upstreamStream && failure && ['format', 'service'].includes(failure.kind)) {
        retryDraft = true;
        providerError = publicReadError(failure.kind, httpStatus, failure.service?.code);
        if (failure.kind === 'service') {
          const { code = 'server_error', retryHint } = failure.service || {};
          upstreamStream.fail({ code, message: retryHint || providerError.message });
        } else res.end(); // Native Codex decides whether to reconnect when no completed event exists.
        return;
      }
      else if (requestKind === 'model' && hasUnconfirmedSteering() && awaitingUpstream && !confirmedNotSent(networkErrorCode)) {
        failed = true;
        recoveryStopReason ||= 'retry-unsafe';
        providerError = new ModelResponseError('App Server: 补充需求送达未确认，本轮未自动重发。', { code: 'APP_SERVER_NETWORK' });
        onFailure(providerError);
        if (!res.headersSent) res.writeHead(502).end(); else res.destroy();
        return;
      }
      else if (error instanceof ModelResponseError && upstreamStream && (streamIncomplete || recovery && serviceDecision)) {
        providerError = error;
        if (!codexTransport) { failed = true; onFailure(error); }
        upstreamStream.fail({ code: 'server_error', message: error.message });
        return;
      } else if (codexTransport && (awaitingUpstream || failure?.kind === 'interrupted' || stop?.timeout)) {
        retryDraft = !recovery && res.headersSent;
        if (stop?.timeout) recoveryStopReason ||= 'deadline';
        providerError = recovery ? new ModelResponseError(stop?.message ||
          `App Server: 模型网络请求失败（${networkErrorCode || '未知网络错误'}）。本轮未自动重发。`,
        { httpStatus, code: 'APP_SERVER_NETWORK' }) : publicReadError('interrupted', httpStatus);
      } else {
        failed = true;
        if (stop?.timeout) recoveryStopReason ||= 'deadline';
        providerError = stop?.timeout && recovery ? new ModelResponseError(
          stop.message + ' 请求结果未确认，本轮未自动重发。已完成的操作保留，可继续原任务。', { httpStatus, resumable: true })
          : stop || (failure ? publicReadError(failure.kind, httpStatus, failure.service?.code)
          : error instanceof ModelResponseError ? error
            : String(error?.message || '').startsWith('App Server:')
              ? new ModelResponseError(error.message, { code: 'APP_SERVER_INCOMPLETE' })
              : awaitingUpstream && networkErrorCode ? new ModelResponseError(
                `App Server: 模型网络请求失败（${networkErrorCode}）。本轮未自动重发。`, { httpStatus, code: 'APP_SERVER_NETWORK' })
                : new Error('App Server: 本机模型适配器启动失败。'));
        if (providerError.discardDraft && recovery) onDraftDiscard();
        onFailure(providerError);
      }
      if (!res.headersSent) res.writeHead(502).end(); else res.destroy();
    } finally {
      const unhealthy = responseError === 'response-format' || serviceDecision?.stop === 'retry-unsafe' && Boolean(upstreamStream)
        || watch.signal.aborted && stopReason(watch.signal).timeout;
      finishFailover(status === 'failed' && !upstreamSignal.aborted && unhealthy ? 'response-failure' : 'ignored');
      watch.close(); res.off('close', disconnect); busy = false; onRequestEnd();
      recordAttempt();
    }
  };
  const handlers = new Set();
  const server = http.createServer((req, res) => {
    const pending = handleRequest(req, res);
    handlers.add(pending);
    pending.then(() => handlers.delete(pending), error => {
      handlers.delete(pending);
      onFailure(error);
      res.destroy();
    });
  });
  // The authenticated, request-local CLI transport owns normal model deadlines.
  if (codexTransport) server.requestTimeout = 0;
  server.on('error', () => onFailure(new Error('App Server: 本机模型适配器启动失败。')));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, token, rounds: () => count, usage: () => usage, providerError: () => providerError,
    allowsCall: (id, alias, args) => sentCalls.get(id)?.name === alias && isDeepStrictEqual(sentCalls.get(id).args, args),
    pendingCalls: completed => [...sentCalls].filter(([id]) => !completed.has(id)).map(([id, call]) => ({ id, name: byAlias.get(call.name), args: call.args })),
    expectToolImage: (id, dataUrl) => {
      if (!sentCalls.has(id) || toolImages.has(id)) throw new Error('App Server: tool image is not bound to a new tool call.');
      const bytes = Buffer.byteLength(dataUrl);
      if (!codexTransport && toolImageBytes + bytes > MAX_TOOL_IMAGE_BYTES) return false;
      toolImages.set(id, dataUrl);
      imagesInWindow.set(id, dataUrl);
      toolImageBytes += bytes;
      return true;
    },
    expectFollowUp: input => { followUps.push(input); },
    flushCompaction: async () => {
      if (compactRequest) await adoptReplacement(await native.read());
    },
    finishGoal: (callId, text) => {
      if (!continuousGoal || hostFinal || sentCalls.get(callId)?.name !== aliases.get('goal_finish')) throw new Error('App Server: 持续目标结束调用未通过授权。');
      hostFinal = { callId, text, delivered: false };
    },
    goalFinalDelivered: () => hostFinal?.delivered === true,
    close: async () => {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      // HTTP sockets may close before onContext finishes its durable host save.
      await Promise.all([...handlers]);
    },
  };
}

module.exports = { ModelResponseError, checkConnection, startProviderBridge };
