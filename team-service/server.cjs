const { createServer } = require('node:http');
const { once } = require('node:events');
const { openTeamStore, TeamError, VERSION, DEFAULT_PROFILE, RESOURCE_ID, ACCOUNT, MAX_FILE_BYTES } = require('./store.cjs');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 4186;
const JSON_LIMIT = 128 * 1024;
const UPLOAD_LIMIT = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4096;
const ID_PATTERN = new RegExp(`^${RESOURCE_ID}$`);
const PROJECT = `/v1/projects/(?<projectId>${RESOURCE_ID})`;
const TASK = `${PROJECT}/tasks/(?<taskId>${RESOURCE_ID})`;
const ARTIFACT = `${TASK}/artifacts/(?<artifactId>${RESOURCE_ID})`;

const fail = (status, message) => { throw new TeamError(status, message); };
const ok = (body, status = 200) => ({ status, body });

function route(method, path, run, options = {}) {
  return { method, path: new RegExp(`^${path}$`), run, ...options };
}

const routes = [
  route('GET', '/v1/me', (db, token) => ok(db.identify(token))),
  route('GET', '/v1/projects', (db, token, _ids, query) => ok(db.listProjects(token, query.after)), { query: ['after'] }),
  route('PUT', PROJECT, (db, token, ids, _query, body) => db.createProject(token, ids, body), { limit: JSON_LIMIT }),
  route('GET', PROJECT, (db, token, ids) => ok(db.project(token, ids))),
  route('PUT', `${PROJECT}/members/(?<member>${ACCOUNT})`, (db, token, ids) => ok(db.addMember(token, ids), 204)),
  route('DELETE', `${PROJECT}/members/(?<member>${ACCOUNT})`, (db, token, ids) => ok(db.removeMember(token, ids), 204)),
  route('GET', `${PROJECT}/tasks`, (db, token, ids, query) => ok(db.listTasks(token, ids, query)), { query: ['after', 'status'] }),
  route('PUT', TASK, (db, token, ids, _query, body) => db.createTask(token, ids, body), { limit: JSON_LIMIT, gate: 'owner' }),
  route('GET', TASK, (db, token, ids, query) => ok(db.task(token, ids, query.before)), { query: ['before'] }),
  route('PATCH', TASK, (db, token, ids, _query, body) => ok(db.updateTask(token, ids, body)), { limit: JSON_LIMIT, gate: 'owner' }),
  route('PUT', ARTIFACT, (db, token, ids, _query, body) => db.submit(token, ids, body), { limit: UPLOAD_LIMIT, gate: 'submitter' }),
  route('GET', ARTIFACT, (db, token, ids) => ({ status: 200, artifact: db.artifact(token, ids) })),
];

function queryFields(search, accepted = []) {
  for (const key of search.keys()) {
    if (!accepted.includes(key) || search.getAll(key).length > 1) fail(400, '查询参数无效。');
  }
  const after = search.get('after');
  if (after !== null && !ID_PATTERN.test(after)) fail(400, '分页游标无效。');
  const before = search.get('before');
  if (before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)))) fail(400, '历史游标无效。');
  const status = search.get('status');
  if (status !== null && !['open', 'submitted', 'approved'].includes(status)) fail(400, '任务状态筛选值无效。');
  return { after: after ?? '', before: before === null ? Number.MAX_SAFE_INTEGER : Number(before), status };
}

function bearer(request) {
  const values = request.headersDistinct.authorization;
  const match = values?.length === 1 && /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(values[0]);
  if (!match) fail(401, '需要有效的成员凭据。');
  return match[1];
}

async function readJson(request, maximum) {
  if (Number(request.headers['content-length']) > maximum) fail(413, '请求体过大。');
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] || '')
      || (request.headers['content-encoding'] && request.headers['content-encoding'].toLowerCase() !== 'identity')) {
    fail(415, '请求必须使用 UTF-8 JSON。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maximum) fail(413, '请求体过大。');
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))); }
  catch { fail(400, '请求不是有效的 UTF-8 JSON。'); }
}

function respond(response, { status, body, artifact }) {
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (status === 401) response.setHeader('WWW-Authenticate', 'Bearer');
  if (status === 204) return response.end();
  if (artifact) {
    const name = encodeURIComponent(artifact.name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16)}`);
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${name}`);
    response.setHeader('Content-Length', artifact.bytes);
    response.setHeader('Content-Digest', `sha-256=:${Buffer.from(artifact.sha256, 'hex').toString('base64')}:`);
    return response.end(artifact.contents);
  }
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  return response.end(JSON.stringify(body));
}

async function handle(request, response, store) {
  try {
    const localPort = request.socket.localPort;
    const authority = `${HOST}:${localPort}`;
    const hosts = request.headersDistinct.host;
    if (hosts?.length !== 1 || (hosts[0] !== authority && !(localPort === 80 && hosts[0] === HOST))) {
      fail(400, '请使用协作服务的本机地址。');
    }
    const origin = new URL(`http://${authority}`).origin;
    const token = bearer(request);
    let url;
    try { url = new URL(request.url, origin); } catch { fail(400, '请求路径无效。'); }
    if (url.origin !== origin || !request.url.startsWith('/')) fail(400, '请求路径无效。');
    const endpoint = routes.find(candidate => candidate.method === request.method && candidate.path.test(url.pathname));
    if (!endpoint) fail(404, '对应接口不可用。');
    const ids = endpoint.path.exec(url.pathname).groups || {};
    const query = queryFields(url.searchParams, endpoint.query);
    let body;
    if (endpoint.limit) {
      store.authorize(token, ids, endpoint.gate);
      body = await readJson(request, endpoint.limit);
    } else if (Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']) {
      fail(400, '此接口不接收请求体。');
    }
    respond(response, endpoint.run(store, token, ids, query, body));
  } catch (error) {
    if (response.destroyed) return;
    if (response.headersSent) return response.destroy();
    if (!request.complete) response.setHeader('Connection', 'close');
    if (error instanceof TeamError) return respond(response, ok({ error: error.message }, error.status));
    if (typeof error.errcode === 'number' && (error.errcode & 0xff) === 5) {
      return respond(response, ok({ error: '协作资料正在写入，请稍后重试。' }, 503));
    }
    process.stderr.write(`[team-service] 请求失败 (${error.code || error.name})\n`);
    respond(response, ok({ error: '协作服务处理失败。' }, 500));
  }
}

async function serve(store, port, profile) {
  const server = createServer({ headersTimeout: 10000, requestTimeout: 20000, connectionsCheckingInterval: 5000 },
    (request, response) => { void handle(request, response, store); });
  server.maxConnections = 32;
  server.setTimeout(20000, socket => socket.destroy());
  const listening = once(server, 'listening');
  server.listen(port, HOST);
  await listening;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => { if (server.listening) server.close(() => store.close()); });
  }
  process.stdout.write(JSON.stringify({ version: VERSION, url: `http://${HOST}:${server.address().port}`, profile }) + '\n');
}

async function main() {
  const [command, value, ...extra] = process.argv.slice(2);
  if (!['serve', 'issue', 'revoke'].includes(command) || extra.length || (command !== 'serve' && !value)) {
    fail(400, '用法：node team-service/server.cjs serve [端口] | issue <成员账号> | revoke <成员账号>');
  }
  const port = value === undefined ? DEFAULT_PORT : Number(value);
  if (command === 'serve' && (!/^\d+$/.test(String(value ?? DEFAULT_PORT)) || !Number.isInteger(port) || port < 0 || port > 65535)) {
    fail(400, '服务端口无效。');
  }
  const profile = process.env.SCODEX_TEAM_PROFILE ?? DEFAULT_PROFILE;
  const store = openTeamStore(profile);
  let serving = false;
  try {
    if (command === 'serve') {
      await serve(store, port, profile);
      serving = true;
    } else if (command === 'issue') {
      process.stdout.write(store.issue(value) + '\n');
    } else {
      store.revoke(value);
    }
  } finally {
    if (!serving) store.close();
  }
}

main().catch(error => {
  process.stderr.write(`[team-service] ${error.message}\n`);
  process.exitCode = 1;
});
