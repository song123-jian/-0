'use strict';
// API wire adapters only. Execution, approvals and tool-result validation stay in App Server.
const { invalidModelResponse } = require('./model-read-error.cjs');
const { randomUUID } = require('node:crypto');
const { normalizeUsage } = require('./model-usage.cjs');
const { modelFailureStage, parseRetryAfter } = require('./model-recovery.cjs');
const API_PROTOCOLS = Object.freeze(['chat', 'responses', 'anthropic']);
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const RESPONSES_REPLAY = Symbol('Responses output items');
function apiProtocol(value = 'chat') {
  if (!API_PROTOCOLS.includes(value)) throw new Error('API 通道无效，请选择 Chat Completions、Responses 或 Messages。');
  return value;
}
function channelEndpoint(endpoint, protocol = 'chat') {
  apiProtocol(protocol);
  const url = new URL(endpoint);
  if (!/\/chat\/completions\/?$/.test(url.pathname)) throw new Error('API 通道缺少标准连接根地址。');
  url.pathname = url.pathname.replace(/\/chat\/completions\/?$/, protocol === 'responses' ? '/responses' : protocol === 'anthropic' ? '/messages' : '/chat/completions');
  return url.href;
}
function textContent(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some(item => item.type !== 'text' || typeof item.text !== 'string')) throw new Error('该 API 通道的系统/工具消息只接受文本。');
  return content.map(item => item.text).join('\n');
}
function contentParts(content, protocol, role) {
  if (content == null) return [];
  if (typeof content === 'string') return protocol === 'responses' ? content : [{ type: 'text', text: content }];
  if (!Array.isArray(content)) throw new Error('API 消息内容无效。');
  return content.map(item => {
    if (item.type === 'text' && typeof item.text === 'string') return { type: protocol === 'responses' ? role === 'assistant' ? 'output_text' : 'input_text' : 'text', text: item.text };
    if (item.type === 'image_url' && typeof item.image_url?.url === 'string') {
      const image = item.image_url;
      if (protocol === 'responses') return { type: 'input_image', image_url: image.url, ...(image.detail ? { detail: image.detail } : {}) };
      const data = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image.url);
      if (data) return { type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } };
      if (/^https:\/\//i.test(image.url)) return { type: 'image', source: { type: 'url', url: image.url } };
    }
    throw new Error('该 API 通道不支持此消息内容，未发送请求。');
  });
}
function parsedArguments(value) {
  let args;
  try { args = JSON.parse(value); } catch { throw new Error('工具调用参数不是有效 JSON，未发送请求。'); }
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具调用参数必须为对象。');
  return args;
}
function responsesInput(messages, binding) {
  const input = [];
  for (const message of messages) {
    const replay = message[RESPONSES_REPLAY];
    if (binding && replay?.binding === binding && replay.content === message.content && replay.calls === message.tool_calls) {
      input.push(...replay.items); continue;
    }
    if (message.role === 'tool') { input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: textContent(message.content) }); continue; }
    if (message.content != null) input.push({ role: message.role, content: contentParts(message.content, 'responses', message.role) });
    for (const call of message.tool_calls || []) input.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
  }
  return input;
}
function responsesBody(body, streamOptions, presentation = {}) {
  const instructions = streamOptions && body.messages.filter(message => message.role === 'system').map(message => textContent(message.content)).join('\n\n');
  const messages = streamOptions ? body.messages.filter(message => message.role !== 'system') : body.messages;
  const functionTools = (body.tools || []).map(({ function: tool }) => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: false }));
  const searchTools = presentation.webSearch && presentation.webSearch !== 'disabled' && body.tool_choice !== 'none'
    ? [{ type: 'web_search', external_web_access: presentation.webSearch === 'live' }]
    : [];
  const tools = [...functionTools, ...searchTools];
  return { model: body.model, stream: Boolean(streamOptions), store: false,
    input: [...(streamOptions?.window || []), ...responsesInput(messages, streamOptions?.binding)],
    ...(instructions ? { instructions } : {}),
    ...(streamOptions?.threshold ? { context_management: [{ type: 'compaction', compact_threshold: streamOptions.threshold }] } : {}),
    ...(streamOptions && body.tools?.length ? { include: ['reasoning.encrypted_content'] } : {}),
    ...(body.max_tokens ? { max_output_tokens: body.max_tokens } : {}),
    ...(Number.isFinite(body.temperature) ? { temperature: body.temperature } : {}),
    ...(body.reasoning_effort || presentation.summary ? { reasoning: {
      ...(body.reasoning_effort ? { effort: body.reasoning_effort } : {}),
      ...(presentation.summary ? { summary: presentation.summary } : {}),
    } } : {}),
    ...(presentation.verbosity ? { text: { verbosity: presentation.verbosity } } : {}),
    ...(tools.length ? { tools,
      tool_choice: functionTools.length && typeof body.tool_choice === 'object' ? { type: 'function', name: body.tool_choice.function.name } : body.tool_choice || 'auto',
      ...(typeof body.parallel_tool_calls === 'boolean' ? { parallel_tool_calls: body.parallel_tool_calls } : {}) } : {}) };
}
function responseSourceLinks(annotations = []) {
  const seen = new Set();
  const links = [];
  for (const annotation of annotations) {
    if (annotation?.type !== 'url_citation' || typeof annotation.url !== 'string') continue;
    let url;
    try { url = new URL(annotation.url); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || seen.has(url.href)) continue;
    seen.add(url.href);
    const label = String(annotation.title || url.hostname).slice(0, 200).replaceAll('\\', '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]');
    links.push(`[${label}](<${url.href}>)`);
  }
  return links.length ? '\n\n来源：' + links.join(' · ') : '';
}
function anthropicBody(body) {
  const system = [], messages = [];
  for (const message of body.messages) {
    if (message.role === 'system') { system.push(textContent(message.content)); continue; }
    const content = message.role === 'tool' ? [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: textContent(message.content) }]
      : contentParts(message.content, 'anthropic', message.role);
    for (const call of message.tool_calls || []) content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: parsedArguments(call.function.arguments) });
    const role = message.role === 'tool' ? 'user' : message.role;
    if (!['user', 'assistant'].includes(role)) throw new Error('Messages 通道角色无效。');
    if (!content.length) continue;
    if (messages.at(-1)?.role === role) messages.at(-1).content.push(...content);
    else messages.push({ role, content });
  }
  if (body.reasoning_effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(body.reasoning_effort)) throw new Error('Messages 通道不支持所选推理强度。');
  const choice = typeof body.tool_choice === 'object' ? { type: 'tool', name: body.tool_choice.function.name } : { type: body.tool_choice === 'required' ? 'any' : body.tool_choice || 'auto' };
  if (choice.type !== 'none' && body.parallel_tool_calls === false) choice.disable_parallel_tool_use = true;
  return { model: body.model, stream: false, max_tokens: body.max_tokens || 4096, messages, ...(system.length ? { system: system.join('\n\n') } : {}),
    ...(Number.isFinite(body.temperature) ? { temperature: body.temperature } : {}),
    ...(body.reasoning_effort ? { output_config: { effort: body.reasoning_effort } } : {}),
    ...(body.tools && choice.type !== 'none' ? { tools: body.tools.map(({ function: tool }) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })), tool_choice: choice } : {}) };
}
function completion(value, protocol, model) {
  if (!value || typeof value !== 'object') throw new Error('API 通道响应格式无效。');
  if (value.error) return { error: value.error };
  let content = '', calls = [], reason, usage;
  if (protocol === 'responses') {
    if (!Array.isArray(value.output) || !['completed', 'incomplete'].includes(value.status)) throw new Error('Responses 通道没有有效终态。');
    for (const item of value.output) {
      if (item.type === 'function_call') {
        if (!item.call_id || typeof item.name !== 'string' || typeof item.arguments !== 'string') throw new Error('Responses 工具响应无效。');
        calls.push({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } });
      } else if (item.type === 'message') {
        for (const part of item.content || []) {
          if (part.type === 'output_text' && typeof part.text === 'string') content += part.text + responseSourceLinks(part.annotations);
          else if (part.type === 'refusal') throw new Error('Responses 通道拒绝了本次请求。');
        }
      }
    }
    if (value.status === 'incomplete' && value.incomplete_details?.reason !== 'max_output_tokens') throw new Error('Responses 通道响应不完整。');
    reason = value.status === 'incomplete' ? 'length' : calls.length ? 'tool_calls' : 'stop';
    if (value.usage) usage = { prompt_tokens: value.usage.input_tokens, completion_tokens: value.usage.output_tokens, total_tokens: value.usage.total_tokens ?? value.usage.input_tokens + value.usage.output_tokens,
      ...(value.usage.input_tokens_details ? { prompt_tokens_details: value.usage.input_tokens_details } : {}),
      ...(value.usage.output_tokens_details ? { completion_tokens_details: value.usage.output_tokens_details } : {}) };
  } else {
    if (!Array.isArray(value.content) || !['end_turn', 'tool_use', 'max_tokens', 'stop_sequence', 'refusal'].includes(value.stop_reason)) throw new Error('Messages 通道没有有效终态。');
    for (const block of value.content) {
      if (block.type === 'text' && typeof block.text === 'string') content += block.text;
      else if (block.type === 'tool_use') {
        if (!block.id || typeof block.name !== 'string' || !block.input || typeof block.input !== 'object' || Array.isArray(block.input)) throw new Error('Messages 工具响应无效。');
        calls.push({ id: block.id, type: 'function', function: { name: block.name, arguments: JSON.stringify(block.input) } });
      }
    }
    reason = value.stop_reason === 'max_tokens' ? 'length' : calls.length ? 'tool_calls' : 'stop';
    if ((value.stop_reason === 'tool_use') !== Boolean(calls.length) && reason !== 'length') throw new Error('Messages 工具调用与终态不一致。');
    if (value.usage) { const input = (value.usage.input_tokens || 0) + (value.usage.cache_read_input_tokens || 0) + (value.usage.cache_creation_input_tokens || 0); usage = { prompt_tokens: input, completion_tokens: value.usage.output_tokens, total_tokens: input + value.usage.output_tokens,
      ...(value.usage.cache_read_input_tokens != null || value.usage.cache_creation_input_tokens != null ? { prompt_tokens_details: {
        cached_tokens: value.usage.cache_read_input_tokens, cache_write_tokens: value.usage.cache_creation_input_tokens } } : {}) }; }
  }
  return { model: value.model || model, choices: [{ index: 0, message: { role: 'assistant', content: content || null, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: reason }], ...(usage ? { usage } : {}) };
}
// Translate non-stream responses; independent probes can retain a byte allowance.
// Forward progress comments while buffering
// so the existing reader sees actual network activity, never fabricated model output.
function adaptedResponse(response, protocol, model, signal, maxResponseBytes) {
  const reader = response.body?.getReader();
  const encoder = new TextEncoder();
  let finished = false;
  const stream = new ReadableStream({
    async start(controller) {
      const parts = []; let size = 0;
      const abort = () => { if (!finished) { finished = true; controller.error(signal.reason || new Error('API 请求已取消。')); void reader?.cancel().catch(() => {}); } };
      signal?.addEventListener('abort', abort, { once: true });
      try {
        signal?.throwIfAborted();
        if (!reader) throw invalidModelResponse('API 通道响应为空。');
        while (true) {
          const { done, value } = await reader.read(); if (finished) return;
          if (done) break;
          size += value.byteLength; if (size > maxResponseBytes) throw new Error('API 通道响应超过诊断容量。');
          parts.push(value); controller.enqueue(encoder.encode(': upstream bytes\n\n'));
        }
        let value; try { value = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw invalidModelResponse('API 通道未返回有效 JSON。'); }
        let converted; try { converted = completion(value, protocol, model); }
        catch (error) { throw invalidModelResponse(error.message); }
        if (converted.choices) converted.choices = converted.choices.map(choice => ({ ...choice, message: undefined, delta: { ...choice.message, ...(choice.message.tool_calls ? { tool_calls: choice.message.tool_calls.map((call, index) => ({ ...call, index })) } : {}) } }));
        controller.enqueue(encoder.encode('data: ' + JSON.stringify(converted) + '\n\ndata: [DONE]\n\n'));
        finished = true; controller.close();
      } catch (error) { if (!finished) { finished = true; controller.error(error); } }
      finally { signal?.removeEventListener('abort', abort); await reader?.cancel().catch(() => {}); }
    },
    cancel() { finished = true; return reader?.cancel(); },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: { 'content-type': 'text/event-stream' } });
}
async function sendModelRequest(connection, body, { fetchImpl = fetch, signal, maxResponseBytes = MAX_RESPONSE_BYTES, responses, presentation, onResponseHeaders, ...options } = {}) {
  const protocol = apiProtocol(connection.apiProtocol || 'chat');
  const wire = protocol === 'chat' ? presentation?.verbosity ? { ...body, verbosity: presentation.verbosity } : body
    : protocol === 'responses' ? responsesBody(body, responses, presentation) : anthropicBody(body);
  const headers = protocol === 'anthropic' ? { 'content-type': 'application/json', 'x-api-key': connection.apiKey, 'anthropic-version': '2023-06-01' }
    : { 'content-type': 'application/json', authorization: 'Bearer ' + connection.apiKey };
  const response = await fetchImpl(channelEndpoint(connection.endpoint, protocol), { ...(connection.proxyUrl ? { proxyUrl: connection.proxyUrl, proxyId: connection.serviceId } : {}),
    serviceId: connection.serviceId, allowTransportFallback: Boolean(responses || options.recovery), ...options,
    method: 'POST', signal, headers, body: JSON.stringify(wire), redirect: 'error' });
  onResponseHeaders?.(response.headers);
  return protocol === 'chat' || responses && protocol === 'responses' || !response.ok ? response
    : adaptedResponse(response, protocol, body.model, signal, maxResponseBytes);
}

function normalizeCompactedWindow(items) {
  if (!Array.isArray(items) || !items.length || items.length > 512) return null;
  let compactions = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object') return null;
    if (item.type === 'compaction') {
      if (typeof item.encrypted_content !== 'string' || !item.encrypted_content.trim()
        || (item.id != null && typeof item.id !== 'string')) return null;
      compactions++;
    } else if (item.type === 'message') {
      if (!['user', 'assistant'].includes(item.role) || (typeof item.content !== 'string' && !Array.isArray(item.content))) return null;
    } else if (!['reasoning', 'function_call', 'function_call_output', 'configuration_update', 'web_search_call'].includes(item.type)) return null;
  }
  return compactions === 1 && Buffer.byteLength(JSON.stringify(items)) <= MAX_RESPONSE_BYTES ? items : null;
}

async function requestResponsesCompaction(connection, messages, { fetchImpl = fetch, signal, window = [], onMetrics } = {}) {
  if (!onMetrics) return fetchResponsesCompaction(connection, messages, { fetchImpl, signal, window });
  const callId = randomUUID(), started = performance.now();
  let usage = null, httpStatus = null, retryAfter = null, transport, networkErrorCode, status = 'failed';
  try {
    const result = await fetchResponsesCompaction(connection, messages, { signal, window,
      onUsage: value => { usage = normalizeUsage(value); }, fetchImpl: async (url, init) => {
        const response = await fetchImpl(url, { ...init, onTransportAttempt: event => { transport = event.transport; } });
        httpStatus = response.status;
        retryAfter = parseRetryAfter(response.headers.get('retry-after'));
        return response;
      } });
    status = 'succeeded';
    return result;
  } catch (error) {
    if (signal?.aborted) status = 'cancelled';
    networkErrorCode = error.cause?.code || error.code;
    throw error;
  } finally {
    onMetrics({ type: 'request-metrics', requestKind: 'compact', callId, model: connection.model, serviceId: connection.serviceId,
      pricing: connection.pricing, status, usage, transport, networkErrorCode, httpStatus, retryAfter,
      failureStage: modelFailureStage({ status, httpStatus, transport, networkErrorCode, responseStarted: Boolean(httpStatus) }),
      delivery: 'buffered', durationMs: Math.round(performance.now() - started) });
  }
}

async function fetchResponsesCompaction(connection, messages, { fetchImpl, signal, window, onUsage = () => {} }) {
  const url = new URL(channelEndpoint(connection.endpoint, 'responses'));
  url.pathname += '/compact';
  const response = await fetchImpl(url.href, { ...(connection.proxyUrl ? { proxyUrl: connection.proxyUrl, proxyId: connection.serviceId } : {}), method: 'POST', signal, redirect: 'error', allowTransportFallback: false,
    headers: { authorization: 'Bearer ' + connection.apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ model: connection.model, input: [...window, ...responsesInput(messages)] }) });
  const rejected = unsupported => Object.assign(new Error('Responses 压缩请求未完成（HTTP ' + response.status + '）。'), { unsupported, httpStatus: response.status });
  const checkSupport = [400, 422].includes(response.status);
  if (!response.ok && !checkSupport) {
    await response.body?.cancel().catch(() => {});
    throw rejected([404, 405, 501].includes(response.status));
  }
  const reader = response.body?.getReader();
  if (!reader) throw response.ok ? invalidModelResponse('Responses 压缩响应为空。') : rejected(false);
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw invalidModelResponse('Responses 压缩项超出保存容量。');
      chunks.push(value);
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw response.ok ? invalidModelResponse('Responses 压缩响应不是有效的 JSON。') : rejected(false); }
    if (!response.ok) {
      const error = data?.error;
      const detail = typeof error?.message === 'string' ? error.message.slice(0, 1000) : '';
      throw rejected(error?.code === 'unsupported_operation'
        || (/not (?:currently )?supported|does not support|unsupported|not implemented/i.test(detail)
          && /\bcompact(?:ion)?\b/i.test(detail)));
    }
    onUsage(data?.usage);
    const compacted = normalizeCompactedWindow(data?.output);
    if (!compacted) throw invalidModelResponse('Responses 未返回有效的加密压缩项。');
    return compacted;
  } finally { await reader.cancel().catch(() => {}); }
}

module.exports = { API_PROTOCOLS, apiProtocol, channelEndpoint, sendModelRequest, completion,
  RESPONSES_REPLAY, normalizeCompactedWindow, requestResponsesCompaction };
