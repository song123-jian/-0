'use strict';

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');

const model = 'gpt-6.2-sol';
const endpoint = 'https://catbee.online/v1/chat/completions';
const promptHash = '957342ae385a7a68d342ac7c70c8b556cb0b937e2cdff0accfd68b5012571cad';
const requestLimit = 16 * 1024;
const responseLimit = 64 * 1024;
const intentFields = ['scope', 'deliverables', 'constraints', 'sourceIds', 'assumptions', 'acceptanceCriteria', 'questions'];
const stringList = { type: 'array', items: { type: 'string' } };
const properties = {
  status: { type: 'string', enum: ['ready', 'clarify'] },
  goal: { type: 'string' },
  ...Object.fromEntries(intentFields.map(field => [field, field === 'questions' ? { ...stringList, maxItems: 1 } : stringList])),
};
const responseFormat = { type: 'json_schema', json_schema: {
  name: 'scodex_task_intent', strict: true,
  schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
} };

function readCredential() {
  const environmentCredential = process.env.SCODEX_PUBLIC_TEST_KEY?.trim();
  if (environmentCredential) {
    delete process.env.SCODEX_PUBLIC_TEST_KEY;
    if (!/^sk-[A-Za-z0-9_-]{30,180}$/u.test(environmentCredential)) {
      throw new Error('Invalid credential input.');
    }
    return Promise.resolve(environmentCredential);
  }
  const input = process.stdin;
  if (!input.isTTY) throw new Error('The public test requires an interactive terminal for the API credential.');
  return new Promise((resolve, reject) => {
    let received = '';
    const finish = (error, value) => {
      clearTimeout(timer);
      input.off('data', onData);
      input.pause();
      input.setRawMode(false);
      received = '';
      if (error) reject(new Error(error));
      else resolve(value);
    };
    const onData = bytes => {
      const chunk = bytes.toString('utf8');
      const end = chunk.search(/[\r\n]/u);
      received += end < 0 ? chunk : chunk.slice(0, end);
      if (received.length > 200 || chunk.includes('\x03')) finish('Invalid credential input.');
      else if (end >= 0) {
        const key = received.trim();
        if (/^sk-[A-Za-z0-9_-]{30,180}$/u.test(key)) finish(null, key);
        else finish('Invalid credential input.');
      }
    };
    const timer = setTimeout(() => finish('Credential input timed out.'), 25_000);
    input.setRawMode(true);
    input.on('data', onData);
    input.resume();
    console.log('SCODEX GPT TEST READY');
  });
}

async function limitedText(stream, limit, signal) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    size += chunk.byteLength;
    if (size > limit) throw new Error('Test request or response exceeded its size limit.');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

function expectedContext(entry, csv) {
  const sources = entry.attachment ? [{ id: 'A1', label: 'stock.csv', status: 'parsed', excerpt: csv }] : [];
  return {
    latest: entry.prompt, history: (entry.messages || []).map(message => ({ ...message, sourceIds: [] })),
    earlierMessagesOmitted: false, currentSources: sources.map(source => source.id), sources,
  };
}

function permit(body, cases) {
  assert.equal(body.model, model);
  assert.equal(body.temperature, 0);
  assert.equal(body.stream, false);
  assert(Number.isInteger(body.max_tokens) && body.max_tokens > 0 && body.max_tokens <= 768);
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'response_format', 'stream', 'temperature']);
  const [system, user] = body.messages;
  assert.equal(createHash('sha256').update(system.content).digest('hex'), promptHash);
  const context = JSON.parse(user.content);
  const entry = cases.get(context.latest);
  assert(entry);
  assert.deepEqual(context, entry.context);
  assert.deepEqual(body.messages, [{ role: 'system', content: system.content }, { role: 'user', content: user.content }]);
  assert.deepEqual(body.response_format, responseFormat);
  return entry.id;
}

const safeIdentifier = value => typeof value === 'string' && /^[a-zA-Z0-9_.:/-]{1,100}$/u.test(value)
  && !value.startsWith('sk-') ? value : null;

function responseMetadata(value) {
  const choice = value.choices?.[0];
  const content = choice?.message?.content;
  const details = { model: safeIdentifier(value.model), finish: safeIdentifier(choice?.finish_reason),
    errorType: safeIdentifier(value.error?.type), errorCode: safeIdentifier(value.error?.code), errorParameter: safeIdentifier(value.error?.param) };
  if (Number.isSafeInteger(value.usage?.total_tokens)) details.reportedTokens = value.usage.total_tokens;
  if (typeof content !== 'string') return details;
  try {
    const parsed = JSON.parse(content);
    details.contentShape = Array.isArray(parsed) ? 'array' : typeof parsed;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      details.decision = safeIdentifier(parsed.status);
      details.missingFields = Object.keys(properties).filter(field => !Object.hasOwn(parsed, field));
    }
  } catch { details.contentShape = /^\s*\x60{3}/u.test(content) ? 'markdown fence' : 'non-JSON'; }
  return details;
}

async function startPublicIntentRelay({ entries, csv, requests, projectContext = context => context }) {
  const secret = await readCredential();
  const relayKey = randomUUID();
  const cases = new Map(entries.map(entry => {
    const context = projectContext(expectedContext(entry, csv));
    return [context.latest, { id: entry.id, context }];
  }));
  assert.equal(cases.size, entries.length);
  const used = new Set();
  const server = http.createServer(async (request, reply) => {
    if (request.headers.authorization !== 'Bearer ' + relayKey || request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      reply.writeHead(403).end();
      return;
    }
    let raw, caseId;
    try {
      raw = await limitedText(request, requestLimit);
      caseId = permit(JSON.parse(raw), cases);
      assert(!used.has(caseId));
      used.add(caseId);
    } catch {
      requests.push({ case: caseId || null, forwarded: false, result: 'fixture validation rejected the request' });
      reply.writeHead(422).end();
      return;
    }
    const record = { case: caseId, forwarded: true };
    const started = performance.now();
    try {
      const signal = AbortSignal.timeout(120_000);
      const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal,
        headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' }, body: raw });
      record.status = response.status;
      const body = await limitedText(response.body, responseLimit, signal);
      if (body.includes(secret)) throw new Error('The provider returned protected input.');
      Object.assign(record, responseMetadata(JSON.parse(body)));
      reply.writeHead(response.status, { 'content-type': 'application/json' }).end(response.ok ? body : '');
    } catch (error) {
      record.result = error.name === 'TimeoutError' ? 'provider timeout' : 'provider transport or response error';
      if (!reply.headersSent) reply.writeHead(502).end();
    } finally {
      record.elapsedMs = Math.round(performance.now() - started);
      requests.push(record);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, relayKey, baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model, endpoint };
}

module.exports = { startPublicIntentRelay, readCredential };
