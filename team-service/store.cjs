const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VERSION = '0.1.0';
const SCHEMA_VERSION = 1;
const DEFAULT_PROFILE = 'team-collaboration';
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const PAGE_SIZE = 50;
const ACCOUNT = '[a-z0-9][a-z0-9_-]{2,39}';
const RESOURCE_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ACCOUNT_PATTERN = new RegExp(`^${ACCOUNT}$`);
const TOKEN_PATTERN = /^[a-zA-Z0-9_-]{43}$/;

class TeamError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => { throw new TeamError(status, message); };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function accountName(value) {
  if (typeof value !== 'string' || !ACCOUNT_PATTERN.test(value)) fail(400, '成员账号格式无效。');
  return value;
}

function validFields(input, fields) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !fields.includes(key))) fail(400, '请求字段有误。');
}

function textField(value, length, required = true) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > length || value.includes('\0') || (required && !value.trim())) {
    fail(400, '文本缺失或超过允许长度。');
  }
  return value.trim();
}

function versionNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail(400, '任务版本号无效。');
  return value;
}

function fileName(value) {
  const name = textField(value, 160);
  if (/[\\/:*?"<>|\p{Cc}\p{Cs}]/u.test(name) || /[. ]$/.test(name)
      || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/i.test(name)) {
    fail(400, '产物文件名无效。');
  }
  return name;
}

function fileBytes(encoded) {
  if (typeof encoded !== 'string') fail(400, '请提供产物内容。');
  if (encoded.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) fail(413, '产物超过 8 MiB。');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_FILE_BYTES) fail(413, '产物超过 8 MiB。');
  if (!bytes.length || bytes.toString('base64') !== encoded) fail(400, '产物内容为空或编码有误。');
  return bytes;
}

function storagePath(rootDirectory, profile) {
  if (!/^team-collaboration(?:-[a-z0-9][a-z0-9-]{0,63})?$/.test(profile)) fail(400, '资料目录名称无效。');
  const root = fs.realpathSync(rootDirectory);
  const data = path.join(root, 'data');
  const directory = path.join(data, profile);
  for (const candidate of [data, directory]) {
    try { fs.mkdirSync(candidate, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const info = fs.lstatSync(candidate);
    if (!info.isDirectory() || info.isSymbolicLink() || path.relative(candidate, fs.realpathSync(candidate))) {
      fail(400, '协作资料路径必须位于工作台的 data 目录。');
    }
  }
  const dbPath = path.join(directory, 'team.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const info = fs.lstatSync(dbPath + suffix, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.isSymbolicLink())) fail(400, '协作数据库路径无效。');
  }
  return dbPath;
}

const SCHEMA = `
  CREATE TABLE accounts (
    account TEXT PRIMARY KEY,
    token_hash TEXT UNIQUE,
    expires_at_ms INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner TEXT NOT NULL REFERENCES accounts(account),
    created_at_ms INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX projects_owner ON projects(owner, id);
  CREATE TABLE project_members (
    project_id TEXT NOT NULL REFERENCES projects(id),
    account TEXT NOT NULL REFERENCES accounts(account),
    PRIMARY KEY(project_id, account)
  ) STRICT;
  CREATE INDEX memberships_by_account ON project_members(account, project_id);
  CREATE TABLE tasks (
    project_id TEXT NOT NULL REFERENCES projects(id),
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    assignee TEXT NOT NULL REFERENCES accounts(account),
    definition_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'submitted', 'approved')),
    version INTEGER NOT NULL CHECK (version > 0),
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY(project_id, id)
  ) STRICT;
  CREATE INDEX tasks_by_status ON tasks(project_id, status, id);
  CREATE TABLE artifacts (
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    task_version INTEGER NOT NULL,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK (bytes = length(contents)),
    sha256 TEXT NOT NULL,
    contents BLOB NOT NULL,
    submitted_by TEXT NOT NULL REFERENCES accounts(account),
    PRIMARY KEY(project_id, task_id, id),
    UNIQUE(project_id, task_id, task_version),
    FOREIGN KEY(project_id, task_id) REFERENCES tasks(project_id, id)
  ) STRICT;
  CREATE TABLE task_events (
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    action TEXT NOT NULL,
    actor TEXT NOT NULL REFERENCES accounts(account),
    note TEXT NOT NULL,
    assignee TEXT NOT NULL REFERENCES accounts(account),
    artifact_id TEXT,
    at_ms INTEGER NOT NULL,
    PRIMARY KEY(project_id, task_id, version),
    FOREIGN KEY(project_id, task_id) REFERENCES tasks(project_id, id),
    FOREIGN KEY(project_id, task_id, artifact_id) REFERENCES artifacts(project_id, task_id, id)
  ) STRICT;
`;

const PROJECT_COLUMNS = `p.id, p.name, p.owner, p.created_at_ms AS createdAtMs,
  CASE WHEN p.owner = :account THEN 'owner' ELSE 'member' END AS role`;
const PROJECT_ACCESS = `FROM projects p LEFT JOIN project_members m
  ON m.project_id = p.id AND m.account = :account WHERE (p.owner = :account OR m.account IS NOT NULL)`;
const TASK_COLUMNS = 'id, project_id AS projectId, title, instructions, assignee, status, version, updated_at_ms AS updatedAtMs';
const ARTIFACT_COLUMNS = 'id, name, bytes, sha256, task_version AS taskVersion, submitted_by AS submittedBy';

function openTeamStore(profile = DEFAULT_PROFILE, { rootDirectory = path.resolve(__dirname, '..', '..'), timeout = 5000 } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(storagePath(rootDirectory, profile), { allowExtension: false, timeout });
  const sql = statement => db.prepare(statement);

  function transaction(write, operation) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA temp_store = MEMORY; PRAGMA trusted_schema = OFF');
    transaction(true, () => {
      const version = sql('PRAGMA user_version').get().user_version;
      if (version === SCHEMA_VERSION) return;
      if (version !== 0) fail(409, '协作数据库版本与程序不兼容。');
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function session(token, write, operation) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) fail(401, '需要有效的成员凭据。');
    return transaction(write, () => {
      const identity = sql('SELECT account, expires_at_ms AS expiresAtMs FROM accounts WHERE token_hash = ? AND expires_at_ms > ?')
        .get(hash(token), Date.now());
      if (!identity) fail(401, '成员凭据已失效或无效。');
      return operation(identity);
    });
  }

  function requireProject(account, projectId, ownerOnly = false) {
    const project = sql(`SELECT ${PROJECT_COLUMNS} ${PROJECT_ACCESS} AND p.id = :projectId`).get({ account, projectId });
    if (!project) fail(404, '对应项目不可用。');
    if (ownerOnly && project.role !== 'owner') fail(403, '此操作仅项目负责人可以执行。');
    return project;
  }

  function requireTask(projectId, id) {
    const task = sql(`SELECT ${TASK_COLUMNS} FROM tasks WHERE project_id = ? AND id = ?`).get(projectId, id);
    if (!task) fail(404, '对应任务不可用。');
    return task;
  }

  function requireAssignee(projectId, value) {
    const assignee = accountName(value);
    if (!sql('SELECT 1 FROM project_members WHERE project_id = ? AND account = ?').get(projectId, assignee)) {
      fail(400, '请将任务指派给已加入项目的成员。');
    }
    return assignee;
  }

  function requireSubmitter(account, projectId, taskId) {
    requireProject(account, projectId);
    const task = requireTask(projectId, taskId);
    if (task.assignee !== account) fail(403, '此任务仅指派成员可以提交产物。');
    return task;
  }

  function record(task, action, actor, note = '', artifactId = null) {
    sql(`INSERT INTO task_events (project_id, task_id, version, action, actor, note, assignee, artifact_id, at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(task.projectId, task.id, task.version, action, actor, note, task.assignee, artifactId, task.updatedAtMs);
  }

  function advance(task, status, action, actor, { note = '', artifactId = null, assignee = task.assignee } = {}) {
    const updated = { ...task, status, assignee, version: task.version + 1, updatedAtMs: Date.now() };
    const result = sql('UPDATE tasks SET status = ?, assignee = ?, version = ?, updated_at_ms = ? WHERE project_id = ? AND id = ? AND version = ?')
      .run(updated.status, updated.assignee, updated.version, updated.updatedAtMs, task.projectId, task.id, task.version);
    if (result.changes !== 1) fail(409, '任务已有变化，请刷新后重新操作。');
    record(updated, action, actor, note, artifactId);
    return updated;
  }

  function checkVersion(task, version) {
    if (task.version !== versionNumber(version)) fail(409, '任务已有变化，请刷新后重新操作。');
  }

  function page(rows) {
    const items = rows.slice(0, PAGE_SIZE);
    return { items, nextCursor: rows.length > PAGE_SIZE ? items.at(-1).id : null };
  }

  return {
    close: () => db.close(),
    issue(value) {
      const account = accountName(value);
      const token = randomBytes(32).toString('base64url');
      const expiresAtMs = Date.now() + 7 * 24 * 60 * 60 * 1000;
      sql(`INSERT INTO accounts VALUES (?, ?, ?) ON CONFLICT(account) DO UPDATE
        SET token_hash = excluded.token_hash, expires_at_ms = excluded.expires_at_ms`).run(account, hash(token), expiresAtMs);
      return token;
    },
    revoke(value) {
      const result = sql('UPDATE accounts SET token_hash = NULL, expires_at_ms = 0 WHERE account = ?').run(accountName(value));
      if (result.changes !== 1) fail(404, '对应成员账号不存在。');
    },
    identify: token => session(token, false, identity => identity),
    authorize(token, { projectId, taskId, version } = {}, gate) {
      return session(token, false, ({ account }) => {
        if (gate === 'owner') requireProject(account, projectId, true);
        if (gate === 'submitter') {
          const task = requireSubmitter(account, projectId, taskId);
          if (version !== undefined) {
            checkVersion(task, version);
            if (task.status !== 'open') fail(409, '此任务当前不能接收提交。');
          }
        }
      });
    },
    authorizeExecution(token, { projectId, taskId, account: assignedAccount }, expectedVersion) {
      return session(token, false, ({ account }) => {
        if (account !== assignedAccount) fail(403, '请使用此团队聊天所属的成员账号。');
        requireProject(account, projectId);
        const task = requireTask(projectId, taskId);
        if (task.assignee !== account) fail(403, '此团队任务已指派给其他成员。');
        if (task.status !== 'open') fail(409, '此团队任务当前不可执行，请查看任务状态。');
        if (expectedVersion !== undefined) checkVersion(task, expectedVersion);
        return task.version;
      });
    },
    listProjects(token, after) {
      return session(token, false, ({ account }) => page(sql(`SELECT ${PROJECT_COLUMNS} ${PROJECT_ACCESS}
        AND p.id > :after ORDER BY p.id LIMIT ${PAGE_SIZE + 1}`).all({ account, after })));
    },
    project(token, { projectId }) {
      return session(token, false, ({ account }) => {
        const project = requireProject(account, projectId);
        const members = sql('SELECT account FROM project_members WHERE project_id = ? ORDER BY account').all(projectId);
        return { ...project, members: members.map(member => member.account) };
      });
    },
    createProject(token, { projectId }, input) {
      validFields(input, ['name']);
      const name = textField(input.name, 80);
      return session(token, true, ({ account }) => {
        const result = sql('INSERT INTO projects VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING').run(projectId, name, account, Date.now());
        const project = requireProject(account, projectId, true);
        if (project.name !== name) fail(409, '项目 ID 已用于其他项目。');
        return { status: result.changes ? 201 : 200, body: project };
      });
    },
    addMember(token, { projectId, member }) {
      return session(token, true, ({ account }) => {
        const project = requireProject(account, projectId, true);
        if (member === project.owner || !sql('SELECT 1 FROM accounts WHERE account = ?').get(member)) {
          fail(400, '请选择已开通的项目成员账号。');
        }
        sql('INSERT INTO project_members VALUES (?, ?) ON CONFLICT DO NOTHING').run(projectId, member);
      });
    },
    removeMember(token, { projectId, member }) {
      return session(token, true, ({ account }) => {
        const project = requireProject(account, projectId, true);
        if (member === project.owner) fail(400, '项目负责人不能从项目中移除。');
        sql('DELETE FROM project_members WHERE project_id = ? AND account = ?').run(projectId, member);
      });
    },
    listTasks(token, { projectId }, { after, status }) {
      return session(token, false, ({ account }) => {
        requireProject(account, projectId);
        const columns = 'id, title, assignee, status, version, updated_at_ms AS updatedAtMs';
        const parameters = { projectId, after };
        if (status) parameters.status = status;
        return page(sql(`SELECT ${columns} FROM tasks WHERE project_id = :projectId AND id > :after
          ${status ? 'AND status = :status' : ''} ORDER BY id LIMIT ${PAGE_SIZE + 1}`).all(parameters));
      });
    },
    task(token, { projectId, taskId }, before) {
      return session(token, false, ({ account }) => {
        requireProject(account, projectId);
        const task = requireTask(projectId, taskId);
        const history = sql(`SELECT e.version, e.action, e.actor, e.note, e.assignee, e.at_ms AS atMs,
            a.id AS artifactId, a.name AS artifactName, a.sha256 AS artifactSha256, a.bytes AS artifactBytes,
            a.submitted_by AS submittedBy, a.task_version AS artifactTaskVersion
          FROM task_events e LEFT JOIN artifacts a
            ON a.project_id = e.project_id AND a.task_id = e.task_id AND a.id = e.artifact_id
          WHERE e.project_id = ? AND e.task_id = ? AND e.version < ? ORDER BY e.version DESC LIMIT ${PAGE_SIZE + 1}`)
          .all(projectId, taskId, before);
        const events = history.slice(0, PAGE_SIZE);
        return { ...task, history: events, nextBefore: history.length > PAGE_SIZE ? events.at(-1).version : null };
      });
    },
    createTask(token, { projectId, taskId }, input) {
      validFields(input, ['title', 'instructions', 'assignee']);
      const title = textField(input.title, 160);
      const instructions = textField(input.instructions, 16000, false);
      const assignee = accountName(input.assignee);
      const digest = hash(JSON.stringify([title, instructions, assignee]));
      return session(token, true, ({ account }) => {
        requireProject(account, projectId, true);
        const existing = sql('SELECT definition_hash FROM tasks WHERE project_id = ? AND id = ?').get(projectId, taskId);
        if (existing) {
          if (existing.definition_hash !== digest) fail(409, '任务 ID 已用于其他任务。');
          return { status: 200, body: requireTask(projectId, taskId) };
        }
        requireAssignee(projectId, assignee);
        sql("INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, 'open', 1, ?)").run(projectId, taskId, title, instructions, assignee, digest, Date.now());
        const task = requireTask(projectId, taskId);
        record(task, 'created', account);
        return { status: 201, body: task };
      });
    },
    updateTask(token, { projectId, taskId }, input) {
      validFields(input, ['action', 'version', 'assignee', 'note']);
      return session(token, true, ({ account }) => {
        requireProject(account, projectId, true);
        const task = requireTask(projectId, taskId);
        checkVersion(task, input.version);
        if (input.action === 'reassign') {
          if (task.status !== 'open') fail(409, '需先退回已提交的任务才能重新指派。');
          const assignee = requireAssignee(projectId, input.assignee);
          const note = textField(input.note, 2000, false);
          return assignee === task.assignee ? task : advance(task, 'open', 'reassigned', account, { assignee, note });
        }
        if (!['approve', 'return'].includes(input.action) || Object.hasOwn(input, 'assignee')) fail(400, '任务操作无效。');
        if (task.status !== 'submitted') fail(409, '此任务当前没有待审批的提交。');
        const note = textField(input.note, 2000, input.action === 'return');
        const artifact = sql('SELECT id, submitted_by FROM artifacts WHERE project_id = ? AND task_id = ? AND task_version = ?')
          .get(projectId, taskId, task.version);
        if (!artifact || artifact.submitted_by === account) fail(409, '此提交无法由当前账号审批。');
        return input.action === 'approve'
          ? advance(task, 'approved', 'approved', account, { note, artifactId: artifact.id })
          : advance(task, 'open', 'returned', account, { note, artifactId: artifact.id });
      });
    },
    submit(token, { projectId, taskId, artifactId }, input) {
      validFields(input, ['version', 'name', 'contentBase64']);
      const version = versionNumber(input.version);
      const name = fileName(input.name);
      const contents = fileBytes(input.contentBase64);
      const digest = hash(contents);
      return session(token, true, ({ account }) => {
        const task = requireSubmitter(account, projectId, taskId);
        const find = sql(`SELECT ${ARTIFACT_COLUMNS} FROM artifacts WHERE project_id = ? AND task_id = ? AND id = ?`);
        const existing = find.get(projectId, taskId, artifactId);
        if (existing) {
          if (existing.sha256 !== digest || existing.name !== name || existing.submittedBy !== account || existing.taskVersion !== version + 1) {
            fail(409, '产物 ID 已用于其他提交。');
          }
          return { status: 200, body: { task, artifact: existing } };
        }
        checkVersion(task, version);
        if (task.status !== 'open') fail(409, '此任务当前不能接收提交。');
        sql('INSERT INTO artifacts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(projectId, taskId, artifactId, version + 1, name, contents.length, digest, contents, account);
        const updated = advance(task, 'submitted', 'submitted', account, { artifactId });
        return { status: 201, body: { task: updated, artifact: find.get(projectId, taskId, artifactId) } };
      });
    },
    artifact(token, { projectId, taskId, artifactId }, { includeContents = true } = {}) {
      return session(token, false, ({ account }) => {
        requireProject(account, projectId);
        const columns = includeContents ? ARTIFACT_COLUMNS + ', contents' : ARTIFACT_COLUMNS;
        const artifact = sql(`SELECT ${columns} FROM artifacts WHERE project_id = ? AND task_id = ? AND id = ?`)
          .get(projectId, taskId, artifactId);
        if (!artifact) fail(404, '对应产物不可用。');
        return artifact;
      });
    },
  };
}

module.exports = { openTeamStore, TeamError, VERSION, DEFAULT_PROFILE, RESOURCE_ID, ACCOUNT, MAX_FILE_BYTES };
