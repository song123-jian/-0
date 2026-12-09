const { randomUUID } = require('node:crypto');
const { realpath } = require('node:fs/promises');
const path = require('node:path');
const { ACCOUNT, RESOURCE_ID, TeamError, openTeamStore } = require('../team-service/store.cjs');
const { readSelectedArtifact, saveNewArtifact } = require('../team-service/files.cjs');

const identifier = new RegExp(`^${RESOURCE_ID}$`);
const account = new RegExp(`^${ACCOUNT}$`);
const statuses = new Set(['', 'open', 'submitted', 'approved']);

function requireMatch(pattern, value, message) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new TeamError(400, message);
  return value;
}

const id = value => requireMatch(identifier, value, '项目、任务或产物标识有误。');
const member = value => requireMatch(account, value, '成员账号格式无效。');
const cursor = value => value === undefined || value === '' ? '' : id(value);

function taskIds(input) {
  return { projectId: id(input.projectId), taskId: id(input.taskId) };
}

function version(input) {
  if (!Number.isSafeInteger(input) || input < 1) throw new TeamError(400, '任务版本号无效。');
  return input;
}

function createDesktopTeam({ rootDirectory, chooseUpload, chooseDownload, authorizeFile }) {
  let database;
  let session;
  const store = () => database ??= openTeamStore(undefined, { rootDirectory: rootDirectory(), timeout: 300 });

  function active(expected) {
    if (!expected || expected !== session) throw new TeamError(401, '请重新登录团队账号。');
    return expected.token;
  }

  function signIn(value) {
    if (session) throw new TeamError(409, '请先退出当前团队账号。');
    const token = requireMatch(/^[A-Za-z0-9_-]{43}$/, value, '请粘贴有效的成员凭据。');
    const identity = store().identify(token);
    session = { token };
    return identity;
  }

  function bindExecution(link) {
    const expected = session;
    const token = active(expected);
    const db = store();
    const ids = { ...taskIds(link), account: member(link.account) };
    const currentVersion = db.authorizeExecution(token, ids);
    return () => db.authorizeExecution(active(expected), ids, currentVersion);
  }

  async function submit(expected, input) {
    const ids = { ...taskIds(input), version: version(input.version), artifactId: randomUUID() };
    const db = store();
    db.authorize(active(expected), ids, 'submitter');
    const chosen = await chooseUpload();
    if (!chosen) return null;
    const source = await realpath(chosen);
    db.authorize(active(expected), ids, 'submitter');
    await authorizeFile('file-read', source);
    db.authorize(active(expected), ids, 'submitter');
    const artifact = await readSelectedArtifact(source);
    return db.submit(active(expected), ids, { ...artifact, name: path.basename(chosen), version: ids.version }).body;
  }

  async function download(expected, input) {
    const ids = { ...taskIds(input), artifactId: id(input.artifactId) };
    const db = store();
    const info = db.artifact(active(expected), ids, { includeContents: false });
    const chosen = await chooseDownload(path.basename(info.name));
    if (!chosen) return null;
    const target = path.join(await realpath(path.dirname(chosen)), path.basename(chosen));
    db.artifact(active(expected), ids, { includeContents: false });
    await authorizeFile('file-write', target);
    const { contents, bytes, sha256 } = db.artifact(active(expected), ids);
    return saveNewArtifact(target, contents, { bytes, sha256 });
  }

  const actions = {
    session: () => session ? store().identify(active(session)) : null,
    signIn: (_expected, input) => signIn(input.token),
    signOut: () => { session = undefined; return null; },
    projects: (expected, input) => store().listProjects(active(expected), cursor(input.after)),
    project: (expected, input) => store().project(active(expected), { projectId: id(input.projectId) }),
    createProject: (expected, input) => store().createProject(active(expected), { projectId: randomUUID() }, { name: input.name }).body,
    addMember: (expected, input) => store().addMember(active(expected), { projectId: id(input.projectId), member: member(input.account) }),
    removeMember: (expected, input) => store().removeMember(active(expected), { projectId: id(input.projectId), member: member(input.account) }),
    tasks: (expected, input) => {
      const status = input.status ?? '';
      if (!statuses.has(status)) throw new TeamError(400, '任务状态无效。');
      return store().listTasks(active(expected), { projectId: id(input.projectId) }, { after: cursor(input.after), status });
    },
    task: (expected, input) => store().task(active(expected), taskIds(input), input.before === undefined ? Number.MAX_SAFE_INTEGER : version(input.before)),
    createTask: (expected, input) => store().createTask(active(expected), { projectId: id(input.projectId), taskId: randomUUID() }, {
      title: input.title, instructions: input.instructions, assignee: input.assignee,
    }).body,
    reassign: (expected, input) => store().updateTask(active(expected), taskIds(input), { action: 'reassign', version: input.version, assignee: input.assignee }),
    review: (expected, input) => store().updateTask(active(expected), taskIds(input), { action: input.action, version: input.version, note: input.note }),
    submit,
    download,
  };

  return {
    bindExecution,
    async request(action, input = {}) {
      const expected = session;
      try {
        if (typeof action !== 'string' || !Object.hasOwn(actions, action) || !input || typeof input !== 'object' || Array.isArray(input)) {
          throw new TeamError(400, '团队任务操作无效。');
        }
        if (!['session', 'signIn', 'signOut'].includes(action)) active(expected);
        return { ok: true, value: await actions[action](expected, input) };
      } catch (error) {
        if (error instanceof TeamError) {
          if (error.status === 401 && session === expected) session = undefined;
          return { ok: false, status: error.status, message: error.message };
        }
        if (typeof error.errcode === 'number') {
          return (error.errcode & 0xff) === 5
            ? { ok: false, status: 503, message: '团队资料正在写入，请稍后重试。' }
            : { ok: false, status: 500, message: '未能读取或保存团队资料，请检查资料目录。' };
        }
        if (action === 'submit' || action === 'download') return { ok: false, status: 400, message: error.message };
        return { ok: false, status: 500, message: '团队任务暂不可用，请检查资料目录。' };
      }
    },
    forget: () => { session = undefined; },
    close: () => {
      session = undefined;
      database?.close();
      database = undefined;
    },
  };
}

module.exports = { createDesktopTeam };
