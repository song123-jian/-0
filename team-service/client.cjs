const path = require('node:path');
const { RESOURCE_ID, MAX_FILE_BYTES } = require('./store.cjs');
const { readSelectedArtifact, saveNewArtifact } = require('./files.cjs');

const ID_PATTERN = new RegExp(`^${RESOURCE_ID}$`);

function id(value) {
  if (!ID_PATTERN.test(value)) throw Error('请使用小写 UUID 作为项目、任务或产物 ID。');
  return value;
}

const project = value => `/v1/projects/${id(value)}`;
const task = (projectId, taskId) => `${project(projectId)}/tasks/${id(taskId)}`;
const artifact = (projectId, taskId, artifactId) => `${task(projectId, taskId)}/artifacts/${id(artifactId)}`;

function query(pathname, fields) {
  const search = new URLSearchParams(Object.entries(fields).filter(([, value]) => value !== undefined));
  return search.size ? `${pathname}?${search}` : pathname;
}

const commands = {
  me: [0, 0, () => ['GET', '/v1/me']],
  projects: [0, 1, ([after]) => ['GET', query('/v1/projects', { after })]],
  'create-project': [2, 2, ([p, name]) => ['PUT', project(p), { name }]],
  project: [1, 1, ([p]) => ['GET', project(p)]],
  'add-member': [2, 2, ([p, account]) => ['PUT', `${project(p)}/members/${encodeURIComponent(account)}`]],
  'remove-member': [2, 2, ([p, account]) => ['DELETE', `${project(p)}/members/${encodeURIComponent(account)}`]],
  tasks: [1, 3, ([p, status, after]) => ['GET', query(`${project(p)}/tasks`, { status: status || undefined, after })]],
  'create-task': [4, 5, ([p, t, assignee, title, instructions]) => ['PUT', task(p, t), { assignee, title, instructions }]],
  task: [2, 3, ([p, t, before]) => ['GET', query(task(p, t), { before })]],
  reassign: [4, 4, ([p, t, version, assignee]) => ['PATCH', task(p, t), { action: 'reassign', version: Number(version), assignee }]],
  submit: [5, 5, async ([p, t, version, a, file]) => ['PUT', artifact(p, t, a), { version: Number(version), ...await readSelectedArtifact(file) }]],
  review: [4, 5, ([p, t, version, action, note]) => ['PATCH', task(p, t), { version: Number(version), action, note }]],
  download: [4, 4, ([p, t, a, file]) => ['GET', artifact(p, t, a), undefined, path.resolve(file)]],
};

async function saveArtifact(response, target) {
  const bytes = Number(response.headers.get('content-length'));
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_FILE_BYTES) throw Error('服务器返回的产物长度无效。');
  const digest = /^sha-256=:([A-Za-z0-9+/]{43}=):$/.exec(response.headers.get('content-digest'))?.[1];
  if (!digest) throw Error('服务器返回的产物摘要无效。');
  return saveNewArtifact(target, Buffer.from(await response.arrayBuffer()), { bytes, sha256: Buffer.from(digest, 'base64').toString('hex') });
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(commands, command) || args.length < commands[command][0] || args.length > commands[command][1]) {
    throw Error(`命令或参数无效。可用命令：${Object.keys(commands).join('、')}。详细参数见 team-service/README.md。`);
  }
  const token = process.env.SCODEX_TEAM_TOKEN;
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) throw Error('请设置当前成员的 SCODEX_TEAM_TOKEN。');
  const port = process.env.SCODEX_TEAM_PORT ?? '4186';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw Error('SCODEX_TEAM_PORT 无效。');
  const [method, endpoint, payload, target] = await commands[command][2](args);
  const headers = { Authorization: `Bearer ${token}` };
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
    method, headers, body: payload === undefined ? undefined : JSON.stringify(payload),
    redirect: 'error', signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Error(`HTTP ${response.status} ${String(error.error || '').slice(0, 500)}`);
  }
  const result = target ? await saveArtifact(response, target) : response.status === 204 ? { ok: true } : await response.json();
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

main().catch(error => {
  process.stderr.write(`[team-client] ${error.message}\n`);
  process.exitCode = 1;
});
