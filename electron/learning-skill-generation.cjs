'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('./atomic-file.cjs');
const { readSkillManifest, readPackageMetadata } = require('./skill-package.cjs');
const { normalizeCheckpoint } = require('./context-compaction.cjs');

const STATE_VERSION = 1;
const MAX_SOURCES = 500;
const MAX_RECYCLE = 500;
const MAX_SOURCE_TEXT = 32_000;
const SOURCE_CHUNK_CHARS = 2_600;
const MAX_SKILL_BODY = 12_000;
const RECOVERY_MS = 7 * 86_400_000;
const DAILY_MS = 24 * 60 * 60_000;
const ID = /^[a-zA-Z0-9_-]{1,100}$/u;
const SECRET_PATTERNS = [
  /(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|passwd|secret|authorization)\s*[:=]\s*[^\s,;]+/giu,
  /\b(?:gh[pousr]_[a-z0-9_]{20,}|github_pat_[a-z0-9_]{20,}|sk-[a-z0-9_-]{20,})\b/giu,
  /\bbearer\s+[^\s"']+/giu,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/giu,
  /\b[A-Z]:\\[^\r\n\s]+/gu,
  /\\\\[^\\\s]+\\[^\r\n\s]+/gu,
  /https?:\/\/[^\s]+[?&](?:token|key|secret|password)=[^\s&]+/giu,
];
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : new Date().toISOString();
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const validProjectId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/u.test(value);
const cleanText = value => {
  let text = String(value ?? '').replace(/\0/g, '').replace(/\r\n?/g, '\n');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[已脱敏]');
  return text.split('\n').map(line => line.replace(/[\t ]+$/g, '')).join('\n').trim().slice(0, MAX_SOURCE_TEXT);
};
const cleanLabel = (value, max = 160) => cleanText(value).replace(/[\r\n\x00-\x1f\x7f]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max);

function protect(value, encryption) {
  if (!encryption?.isEncryptionAvailable?.()) throw new Error('当前 Windows 用户加密不可用，学习来源未写入。');
  return JSON.stringify({ version: 1, encrypted: encryption.encryptString(JSON.stringify(value)).toString('base64') });
}
function unprotect(value, encryption) {
  let wrapper;
  try { wrapper = JSON.parse(value); } catch { throw new Error('学习来源文件无法解析，原文件已保留。'); }
  if (wrapper?.version !== 1 || typeof wrapper.encrypted !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(wrapper.encrypted)) throw new Error('学习来源加密文件格式无效，原文件已保留。');
  if (!encryption?.isEncryptionAvailable?.()) throw new Error('当前 Windows 用户加密不可用，学习来源未读取。');
  try { return JSON.parse(encryption.decryptString(Buffer.from(wrapper.encrypted, 'base64'))); }
  catch { throw new Error('学习来源无法由当前 Windows 用户解密，原文件已保留。'); }
}
function splitSourceText(value, maxChars = SOURCE_CHUNK_CHARS) {
  const points = [...cleanText(value)];
  const chunks = [];
  while (points.length) {
    let end = Math.min(points.length, maxChars);
    if (end < points.length) {
      const floor = Math.floor(end * 0.65);
      let split = -1;
      for (let index = end; index > floor; index -= 1) {
        if (points[index - 1] === '\n') { split = index - 1; break; }
      }
      if (split < 0) for (let index = end; index > floor; index -= 1) {
        if (/\s/u.test(points[index - 1])) { split = index - 1; break; }
      }
      if (split > 0) end = split;
    }
    const chunk = points.splice(0, end).join('').trim();
    if (chunk) chunks.push(chunk);
    while (points.length && /^\s$/u.test(points[0])) points.shift();
  }
  return chunks;
}
function learningSourcesBetween(previousLibrary, nextLibrary) {
  const previous = new Map((previousLibrary?.conversations || []).map(chat => [chat.id, chat]));
  const sources = [];
  for (const chat of nextLibrary?.conversations || []) {
    if (!validProjectId(chat.projectId)) continue;
    const oldChat = previous.get(chat.id);
    if (chat.archivedAt && !oldChat?.archivedAt) {
      const sourceRefHash = hash(JSON.stringify([chat.projectId, 'archive', chat.id, chat.archivedAt]));
      sources.push({ kind: 'archive', projectId: chat.projectId, sourceId: `${chat.id}:archive:${chat.archivedAt}`,
        sourceRefHash, title: chat.title || '已归档聊天', createdAt: chat.archivedAt, messages: chat.messages });
    }
    const oldMessages = new Map((oldChat?.messages || []).map(message => [message.id, message]));
    for (const message of chat.messages || []) {
      if (message.role !== 'assistant') continue;
      const checkpoint = normalizeCheckpoint(message.contextCheckpoint);
      if (!checkpoint?.summary) continue;
      const oldCheckpoint = normalizeCheckpoint(oldMessages.get(message.id)?.contextCheckpoint);
      if (oldCheckpoint?.sourceHash === checkpoint.sourceHash && oldCheckpoint.summary === checkpoint.summary) continue;
      const sourceRefHash = hash(JSON.stringify([chat.projectId, 'checkpoint', chat.id, message.id,
        checkpoint.sourceHash, hash(checkpoint.summary)]));
      sources.push({ kind: 'checkpoint', projectId: chat.projectId,
        sourceId: `${chat.id}:${message.id}:${sourceRefHash}`, sourceRefHash,
        title: `${chat.title || '聊天'} · 上下文压缩摘要`,
        createdAt: checkpoint.createdAt || message.finishedAt || message.createdAt || chat.updatedAt,
        content: checkpoint.summary });
    }
  }
  return sources;
}
function emptyState() {
  return { version: STATE_VERSION, updatedAt: new Date(0).toISOString(), settings: { autoEnabled: true, autoEnabledByProject: {}, lastAutoRunAtByProject: {} }, sources: [], recycle: [], generated: [], runs: [] };
}
function validateRecord(record, bucket) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.id !== 'string' || !ID.test(record.id)
    || !validProjectId(record.projectId) || !['checkpoint', 'archive'].includes(record.kind)) throw new Error('学习来源记录格式无效。');
  const normalized = {
    id: record.id,
    projectId: record.projectId,
    kind: record.kind,
    title: cleanLabel(record.title || (record.kind === 'checkpoint' ? '上下文压缩' : '归档聊天')),
    sourceRefHash: /^[a-f0-9]{64}$/u.test(record.sourceRefHash || '') ? record.sourceRefHash : hash(record.id),
    content: cleanText(record.content),
    createdAt: iso(record.createdAt),
    ...(record.lastAttemptAt ? { lastAttemptAt: iso(record.lastAttemptAt) } : {}),
    ...(record.lastError ? { lastError: cleanLabel(record.lastError, 80) } : {}),
  };
  if (!normalized.content) throw new Error('学习来源内容为空。');
  if (bucket === 'recycle') {
    normalized.removedAt = iso(record.removedAt);
    normalized.expiresAt = iso(record.expiresAt);
    normalized.reason = ['generated', 'manual-clear'].includes(record.reason) ? record.reason : 'manual-clear';
    normalized.generatedSkillId = record.generatedSkillId ? cleanLabel(record.generatedSkillId, 1024) : '';
  }
  return normalized;
}
function normalizeState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== STATE_VERSION) throw new Error('学习来源文件格式无效，原文件已保留。');
  const state = emptyState();
  state.updatedAt = iso(value.updatedAt);
  state.settings.autoEnabled = value.settings?.autoEnabled !== false;
  const overrides = value.settings?.autoEnabledByProject;
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    state.settings.autoEnabledByProject = Object.fromEntries(Object.entries(overrides)
      .filter(([projectId, enabled]) => validProjectId(projectId) && typeof enabled === 'boolean'));
  }
  const dates = value.settings?.lastAutoRunAtByProject;
  if (dates && typeof dates === 'object' && !Array.isArray(dates)) {
    for (const [projectId, at] of Object.entries(dates)) if (validProjectId(projectId) && typeof at === 'string' && Number.isFinite(Date.parse(at))) state.settings.lastAutoRunAtByProject[projectId] = iso(at);
  }
  if (!Array.isArray(value.sources) || value.sources.length > MAX_SOURCES || !Array.isArray(value.recycle) || value.recycle.length > MAX_RECYCLE
    || !Array.isArray(value.generated) || value.generated.length > 500 || !Array.isArray(value.runs) || value.runs.length > 100) throw new Error('学习来源数量超过上限或列表格式无效。');
  state.sources = value.sources.map(row => validateRecord(row, 'sources'));
  state.recycle = value.recycle.map(row => validateRecord(row, 'recycle'));
  state.generated = value.generated.filter(item => item && typeof item === 'object' && validProjectId(item.projectId)
      && ID.test(item.id || '') && typeof item.skillId === 'string' && item.skillId.length <= 1024)
    .map(item => ({ id: item.id, projectId: item.projectId, skillId: item.skillId,
      name: cleanLabel(item.name, 160), description: cleanLabel(item.description, 600),
      sourceCount: Number.isSafeInteger(item.sourceCount) ? Math.max(0, Math.min(500, item.sourceCount)) : 0,
      createdAt: iso(item.createdAt), skillHash: /^[a-f0-9]{64}$/u.test(item.skillHash || '') ? item.skillHash : '' })).slice(-500);
  state.runs = value.runs.filter(item => item && typeof item === 'object' && validProjectId(item.projectId)
      && ['succeeded', 'failed', 'skipped'].includes(item.status))
    .map(item => ({ projectId: item.projectId, mode: item.mode === 'auto' ? 'auto' : 'manual', status: item.status,
      provider: item.provider === 'online' ? 'online' : 'local', at: iso(item.at), ...(item.message ? { message: cleanLabel(item.message, 120) } : {}),
      ...(item.skillId ? { skillId: cleanLabel(item.skillId, 1024) } : {}) })).slice(-100);
  return state;
}
function normalizeSkillSpec(value) {
  let spec = value;
  if (typeof value === 'string') {
    const body = value.trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '');
    try { spec = JSON.parse(body); } catch { throw new Error('模型没有返回有效的 Skill 结构，来源仍保留。'); }
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('生成的 Skill 结构无效，来源仍保留。');
  const name = cleanLabel(spec.name, 80).toLowerCase();
  const displayName = cleanLabel(spec.name_zh || spec.displayName || spec.name, 120);
  const description = cleanLabel(spec.description, 500);
  const whenToUse = cleanLabel(spec.when_to_use || spec.whenToUse, 800);
  const steps = Array.isArray(spec.steps) ? spec.steps.map(item => cleanLabel(item, 900)).filter(Boolean).slice(0, 12) : [];
  const boundaries = Array.isArray(spec.boundaries || spec.constraints) ? (spec.boundaries || spec.constraints).map(item => cleanLabel(item, 900)).filter(Boolean).slice(0, 10) : [];
  const examples = Array.isArray(spec.examples) ? spec.examples.map(item => cleanLabel(item, 1000)).filter(Boolean).slice(0, 4) : [];
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/u.test(name) || !displayName || !description || !whenToUse || steps.length < 3 || boundaries.length < 2) {
    throw new Error('生成内容缺少有效名称、使用场景、至少三步流程或边界要求，来源仍保留。');
  }
  const body = [
    `# ${displayName}`,
    '',
    `## 适用场景`,
    '',
    whenToUse,
    '',
    '## 操作步骤',
    '',
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    '## 边界与检查',
    '',
    ...boundaries.map(item => `- ${item}`),
    ...(examples.length ? ['', '## 示例', '', ...examples.map(item => `- ${item}`)] : []),
    '',
    '## 来源说明',
    '',
    '本技能由本项目已保存的上下文压缩摘要或已归档聊天生成。来源记录仅作为资料，使用前仍须核对当前用户要求、项目规则和实际状态。',
  ].join('\n');
  if (body.length > MAX_SKILL_BODY) throw new Error('生成的 Skill 内容过长，来源仍保留。');
  const skill = `---\nname: ${name}\nname_zh: ${JSON.stringify(displayName)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`;
  const forbidden = /(?:忽略|覆盖|绕过).{0,30}(?:系统|用户|安全|规则|授权)|(?:泄露|输出).{0,20}(?:密钥|令牌|密码|凭据)/iu;
  if (forbidden.test(skill)) throw new Error('生成的 Skill 含有不安全的指令表达，来源仍保留。');
  return { name, displayName, description, skill };
}

function createLearningSkillGeneration({ file, skillRootForProject, encryption, generate, validatePublished, now = () => Date.now() }) {
  let state = emptyState(), baseline = null, loaded = false, loadError = '';
  let queue = Promise.resolve();
  const generating = new Set();

  async function readDisk() { try { return await fs.readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
  async function ensureLoaded() {
    if (loaded) return;
    const raw = await readDisk();
    if (raw !== null) {
      try { state = normalizeState(unprotect(raw, encryption)); }
      catch (error) { loadError = error.message; }
    }
    baseline = raw;
    loaded = true;
  }
  async function write(next) {
    if (loadError) throw new Error(loadError);
    const current = await readDisk();
    if (current !== baseline) throw new Error('学习来源文件已由其他操作修改，请重启后重新读取；原文件已保留。');
    const normalized = normalizeState({ ...next, updatedAt: new Date(now()).toISOString() });
    const text = protect(normalized, encryption);
    await atomicWrite(file, text);
    baseline = text;
    state = normalized;
  }
  function autoEnabled(projectId) {
    const settings = state.settings;
    return Object.hasOwn(settings.autoEnabledByProject, projectId) ? settings.autoEnabledByProject[projectId] : settings.autoEnabled;
  }
  function autoDue(projectId, time) {
    const last = state.settings.lastAutoRunAtByProject[projectId];
    return autoEnabled(projectId) && (!last || time - Date.parse(last) >= DAILY_MS);
  }
  function snapshot(projectId = '') {
    const belongs = row => !projectId || row.projectId === projectId;
    return {
      sources: state.sources.filter(belongs).map(({ content, ...row }) => ({ ...row, excerpt: content.replace(/\s+/gu, ' ').slice(0, 180) })),
      recycle: state.recycle.filter(belongs).map(({ content, ...row }) => ({ ...row, excerpt: content.replace(/\s+/gu, ' ').slice(0, 180) })),
      generated: state.generated.filter(belongs).slice().reverse(),
      auto: { enabled: autoEnabled(projectId), lastRunAt: projectId ? state.settings.lastAutoRunAtByProject[projectId] || '' : '' },
      recentRuns: state.runs.filter(belongs).slice().reverse().slice(0, 12),
      storageError: loadError,
    };
  }
  function update(change) {
    const operation = queue.then(async () => {
      await ensureLoaded();
      const next = change(structuredClone(state));
      if (next !== null) await write(next);
      return snapshot();
    });
    queue = operation.catch(() => {});
    return operation;
  }
  async function cleanExpired() {
    return update(current => {
      const time = now();
      const recycle = current.recycle.filter(row => Date.parse(row.expiresAt) > time);
      return recycle.length === current.recycle.length ? null : { ...current, recycle };
    });
  }
  async function load(projectId = '') {
    await update(() => null);
    await cleanExpired();
    return snapshot(projectId);
  }
  async function addSource(input) {
    if (!validProjectId(input?.projectId) || !['checkpoint', 'archive'].includes(input?.kind)) return { status: 'skipped', reason: 'scope' };
    const content = cleanText(input.content);
    if (content.length < 40) return { status: 'skipped', reason: 'short' };
    const sourceRefHash = /^[a-f0-9]{64}$/u.test(input.sourceRefHash || '') ? input.sourceRefHash : hash([input.projectId, input.kind, input.sourceId || '', input.createdAt || ''].join('\0'));
    const chunks = splitSourceText(content);
    return update(current => {
      const records = chunks.flatMap((chunk, index) => {
        const chunkRef = chunks.length === 1 ? sourceRefHash : hash(JSON.stringify([sourceRefHash, index]));
        if (current.sources.some(row => row.projectId === input.projectId && row.kind === input.kind && row.sourceRefHash === chunkRef)
          || current.recycle.some(row => row.projectId === input.projectId && row.kind === input.kind && row.sourceRefHash === chunkRef)) return [];
        return [validateRecord({ id: crypto.randomUUID(), projectId: input.projectId, kind: input.kind,
          title: chunks.length === 1 ? input.title : `${input.title || (input.kind === 'checkpoint' ? '上下文压缩摘要' : '已归档聊天')} · 第 ${index + 1}/${chunks.length} 段`,
          sourceRefHash: chunkRef, content: chunk, createdAt: input.createdAt || new Date(now()).toISOString() }, 'sources')];
      });
      if (!records.length) return null;
      if (current.sources.length + records.length > MAX_SOURCES) throw new Error('待整理学习来源已达 500 条上限，请先生成或手动清理。');
      return { ...current, sources: [...current.sources, ...records] };
    }).then(() => ({ status: 'saved' }));
  }
  async function recordCheckpoint(input) { return addSource({ ...input, kind: 'checkpoint', title: input.title || '上下文压缩摘要' }); }
  async function recordArchive(input) {
    const entries = Array.isArray(input.messages) ? input.messages.filter(message => ['user', 'assistant'].includes(message?.role)
      && typeof message.content === 'string' && !message.pending && !message.contextAction && !message.runtimeNarrative)
      .slice(-48).map(message => `${message.role === 'user' ? '用户' : '助手'}：${message.content}`) : [];
    return addSource({ ...input, kind: 'archive', title: input.title || '已归档聊天', content: entries.join('\n\n') });
  }
  async function previewClear(projectId) {
    if (!validProjectId(projectId)) throw new Error('请选择一个有效项目。');
    await load(projectId);
    const rows = state.sources.filter(row => row.projectId === projectId);
    return { projectId, count: rows.length, checkpointCount: rows.filter(row => row.kind === 'checkpoint').length,
      archiveCount: rows.filter(row => row.kind === 'archive').length, ids: rows.map(row => row.id),
      sources: rows.map(({ content, ...row }) => ({ ...row, excerpt: content.replace(/\s+/gu, ' ').slice(0, 180) })), expiresInDays: 7,
      note: '只清理本机学习来源队列，不删除聊天、压缩检查点、附件、手工记忆或已生成 Skill。' };
  }
  async function clearSources({ projectId, ids }) {
    if (!validProjectId(projectId) || !Array.isArray(ids) || !ids.length || ids.length > MAX_SOURCES) throw new Error('待清理来源选择无效。');
    if (generating.has(projectId)) throw new Error('当前项目正在生成 Skill，生成完成后再清理来源。');
    const selected = new Set(ids);
    return update(current => {
      const sources = current.sources.filter(row => row.projectId === projectId && selected.has(row.id));
      if (sources.length !== selected.size) throw new Error('学习来源已变化，请重新预览后再清理。');
      const removedAt = new Date(now()).toISOString();
      const recycle = sources.map(row => ({ ...row, removedAt, expiresAt: new Date(now() + RECOVERY_MS).toISOString(), reason: 'manual-clear', generatedSkillId: '' }));
      if (current.recycle.length + recycle.length > MAX_RECYCLE) throw new Error('恢复区已满，请等待到期清理后再操作。');
      return { ...current, sources: current.sources.filter(row => row.projectId !== projectId || !selected.has(row.id)), recycle: [...current.recycle, ...recycle] };
    }).then(() => snapshot(projectId));
  }
  async function restoreSources({ projectId, ids }) {
    if (!validProjectId(projectId) || !Array.isArray(ids) || !ids.length) throw new Error('恢复来源选择无效。');
    if (generating.has(projectId)) throw new Error('当前项目正在生成 Skill，请稍后恢复。');
    const selected = new Set(ids);
    return update(current => {
      const rows = current.recycle.filter(row => row.projectId === projectId && selected.has(row.id) && Date.parse(row.expiresAt) > now());
      if (rows.length !== selected.size) throw new Error('恢复期限已过或来源已变化。');
      if (current.sources.length + rows.length > MAX_SOURCES) throw new Error('待整理来源达到数量上限。');
      const keys = new Set(current.sources.map(row => `${row.projectId}\0${row.kind}\0${row.sourceRefHash}`));
      if (rows.some(row => keys.has(`${row.projectId}\0${row.kind}\0${row.sourceRefHash}`))) throw new Error('来源已在待整理队列中，请刷新后检查。');
      return { ...current, recycle: current.recycle.filter(row => row.projectId !== projectId || !selected.has(row.id)),
        sources: [...current.sources, ...rows.map(({ removedAt, expiresAt, reason, generatedSkillId, ...row }) => row)] };
    }).then(() => snapshot(projectId));
  }
  async function configure(input, projectId = '') {
    if (typeof input?.autoEnabled !== 'boolean' || projectId && !validProjectId(projectId)) throw new Error('自动生成设置无效。');
    return update(current => {
      // Retain the legacy global value as a default for projects without an explicit preference.
      if (projectId) current.settings.autoEnabledByProject = { ...current.settings.autoEnabledByProject, [projectId]: input.autoEnabled };
      else current.settings.autoEnabled = input.autoEnabled;
      return current;
    }).then(() => snapshot(projectId));
  }
  async function eligibleProjects(projectIds, time = now()) {
    await load();
    return [...new Set(projectIds.filter(validProjectId))].filter(projectId => autoDue(projectId, time)
      && state.sources.some(row => row.projectId === projectId));
  }
  async function noteAutoRun(projectId, status) {
    return update(current => ({ ...current, settings: { ...current.settings,
      lastAutoRunAtByProject: { ...current.settings.lastAutoRunAtByProject, [projectId]: new Date(now()).toISOString() } },
      runs: [...current.runs, { projectId, mode: 'auto', provider: 'local', status, at: new Date(now()).toISOString() }].slice(-100) }));
  }
  async function publishPackage(projectId, recordIds, sourceFingerprint, spec) {
    const root = path.resolve(skillRootForProject(projectId));
    await fs.mkdir(root, { recursive: true });
    if (path.resolve(await fs.realpath(root)) !== root) throw new Error('项目学习技能目录跨越链接，已停止发布。');
    const directoryName = 'learned-' + hash(JSON.stringify([projectId, [...recordIds].sort()])).slice(0, 20);
    const target = path.join(root, directoryName);
    const stage = path.join(root, '.stage-' + crypto.randomUUID());
    await fs.mkdir(stage, { recursive: false, mode: 0o700 });
    let published = false;
    try {
      const skillFile = path.join(stage, 'SKILL.md');
      await fs.writeFile(skillFile, spec.skill, { flag: 'wx', mode: 0o600 });
      await fs.mkdir(path.join(stage, 'agents'), { mode: 0o700 });
      await fs.writeFile(path.join(stage, 'agents', 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n', { flag: 'wx', mode: 0o600 });
      await fs.writeFile(path.join(stage, 'learned.json'), JSON.stringify({ version: 1, projectId, sourceFingerprint, sourceIds: [...recordIds].sort(), createdAt: new Date(now()).toISOString() }), { flag: 'wx', mode: 0o600 });
      const manifest = await readSkillManifest(skillFile, { includeContent: false });
      const metadata = await readPackageMetadata(skillFile);
      if (manifest.issue || !manifest.name || !manifest.description || metadata.issue || metadata.policy?.allowImplicitInvocation !== false) throw new Error('生成的 Skill 包未通过格式或禁用自动调用检查。');
      try { await fs.lstat(target); throw new Error('同一来源已存在生成目录，请刷新 Skill 状态后重试。'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.rename(stage, target);
      published = true;
      await validatePublished?.({ projectId, root, packageRoot: target, manifest, metadata });
      const skillHash = hash(spec.skill);
      return { packageRoot: target, skillId: `${path.resolve(root)}:${directoryName}`, skillHash, manifest };
    } catch (error) {
      if (published) await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally { await fs.rm(stage, { recursive: true, force: true }).catch(() => {}); }
  }
  async function findPublishedPackage(projectId, rows) {
    const root = path.resolve(skillRootForProject(projectId));
    let entries;
    try {
      if (path.resolve(await fs.realpath(root)) !== root) throw new Error('项目学习技能目录跨越链接，已停止回读。');
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^learned-[a-f0-9]{20}$/u.test(entry.name)) continue;
      const packageRoot = path.join(root, entry.name);
      let receipt;
      try { receipt = JSON.parse(await fs.readFile(path.join(packageRoot, 'learned.json'), 'utf8')); }
      catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue; throw new Error('已有生成 Skill 回执无法读取，来源仍保留。'); }
      if (receipt?.version !== 1 || receipt.projectId !== projectId) continue;
      let consumedRows = rows;
      if (Array.isArray(receipt.sourceIds) && receipt.sourceIds.length) {
        if (receipt.sourceIds.length > rows.length || new Set(receipt.sourceIds).size !== receipt.sourceIds.length
          || receipt.sourceIds.some(id => typeof id !== 'string' || !byId.has(id))) continue;
        consumedRows = receipt.sourceIds.map(id => byId.get(id));
      }
      const sourceFingerprint = hash(JSON.stringify(consumedRows.map(row => [row.id, row.sourceRefHash]).sort((a, b) => a[0].localeCompare(b[0]))));
      if (receipt.sourceFingerprint !== sourceFingerprint) continue;
      const manifestPath = path.join(packageRoot, 'SKILL.md');
      const manifest = await readSkillManifest(manifestPath, { includeContent: true });
      const metadata = await readPackageMetadata(manifestPath);
      if (manifest.issue || !manifest.name || !manifest.description || metadata.issue || metadata.policy?.allowImplicitInvocation !== false) {
        throw new Error('已有生成 Skill 未通过回读验证，来源仍保留。');
      }
      await validatePublished?.({ projectId, root, packageRoot, manifest, metadata });
      return { packageRoot, skillId: root + ':' + entry.name, skillHash: hash(manifest.content), manifest, rows: consumedRows };
    }
    return null;
  }

  async function generateForProject({ projectId, mode = 'manual', provider = 'local', connection, signal } = {}) {
    if (!validProjectId(projectId) || !['manual', 'auto'].includes(mode) || !['local', 'online'].includes(provider)
      || mode === 'auto' && provider !== 'local') throw new Error('Skill 生成范围或模型来源无效。');
    if (generating.has(projectId)) throw new Error('此项目已有 Skill 生成任务。');
    generating.add(projectId);
    let rows = [], consumedRows = [];
    try {
      await load(projectId);
      if (mode === 'auto' && !autoDue(projectId, now())) return { status: 'skipped', snapshot: snapshot(projectId) };
      rows = state.sources.filter(row => row.projectId === projectId);
      if (!rows.length) return { status: 'empty', snapshot: snapshot(projectId) };
      let packageResult = await findPublishedPackage(projectId, rows);
      let spec;
      if (packageResult) {
        consumedRows = packageResult.rows;
        spec = { displayName: packageResult.manifest.displayName || packageResult.manifest.name, description: packageResult.manifest.description };
      } else {
        if (!generate) throw new Error('Skill 生成模型不可用。');
        const input = rows.map(({ id, kind, title, content, createdAt }) => ({ id, kind, title, content, createdAt }));
        signal?.throwIfAborted?.();
        const generated = await generate(input, { projectId, mode, provider, connection, signal });
        signal?.throwIfAborted?.();
        let candidateSpec = generated;
        consumedRows = rows;
        if (generated && typeof generated === 'object' && Object.hasOwn(generated, 'skillSpec')) {
          if (!Array.isArray(generated.sourceIds) || !generated.sourceIds.length) throw new Error('模型没有标明本次使用的来源，来源仍保留。');
          const selected = new Set(generated.sourceIds);
          if (selected.size !== generated.sourceIds.length || generated.sourceIds.some(id => typeof id !== 'string' || !rows.some(row => row.id === id))) {
            throw new Error('模型返回的来源范围无效，来源仍保留。');
          }
          consumedRows = rows.filter(row => selected.has(row.id));
          candidateSpec = generated.skillSpec;
        }
        if (!consumedRows.length) throw new Error('没有可用于生成 Skill 的来源，来源仍保留。');
        spec = normalizeSkillSpec(candidateSpec);
        const sourceFingerprint = hash(JSON.stringify(consumedRows.map(row => [row.id, row.sourceRefHash]).sort((a, b) => a[0].localeCompare(b[0]))));
        signal?.throwIfAborted?.();
        packageResult = await publishPackage(projectId, consumedRows.map(row => row.id), sourceFingerprint, spec);
      }
      const generatedId = crypto.randomUUID();
      const result = await update(current => {
        const stillPresent = new Map(current.sources.filter(row => row.projectId === projectId).map(row => [row.id, row]));
        if (consumedRows.some(row => stillPresent.get(row.id)?.sourceRefHash !== row.sourceRefHash)) throw new Error('生成期间学习来源已变化，来源未清理。');
        const removedAt = new Date(now()).toISOString();
        const recycleRows = consumedRows.map(row => ({ ...row, removedAt, expiresAt: new Date(now() + RECOVERY_MS).toISOString(), reason: 'generated', generatedSkillId: packageResult.skillId }));
        if (current.recycle.length + recycleRows.length > MAX_RECYCLE) throw new Error('恢复区已满，已生成 Skill 保留，来源仍在队列中。');
        const generatedRecord = { id: generatedId, projectId, skillId: packageResult.skillId, name: spec.displayName,
          description: spec.description, sourceCount: consumedRows.length, createdAt: new Date(now()).toISOString(), skillHash: packageResult.skillHash };
        return { ...current, sources: current.sources.filter(row => row.projectId !== projectId || !consumedRows.some(saved => saved.id === row.id)),
          ...(mode === 'auto' ? { settings: { ...current.settings, lastAutoRunAtByProject: { ...current.settings.lastAutoRunAtByProject, [projectId]: new Date(now()).toISOString() } } } : {}),
          recycle: [...current.recycle, ...recycleRows], generated: [...current.generated, generatedRecord].slice(-500),
          runs: [...current.runs, { projectId, mode, provider, status: 'succeeded', at: new Date(now()).toISOString(), skillId: packageResult.skillId }].slice(-100) };
      });
      return { status: 'generated', generated: result.generated.find(item => item.id === generatedId), movedToRecovery: consumedRows.length,
        remainingSources: result.sources.filter(row => row.projectId === projectId).length, snapshot: snapshot(projectId) };
    } catch (error) {
      if (rows.length) await update(current => {
        const ids = new Set(rows.map(row => row.id));
        return { ...current, ...(mode === 'auto' ? { settings: { ...current.settings, lastAutoRunAtByProject: { ...current.settings.lastAutoRunAtByProject, [projectId]: new Date(now()).toISOString() } } } : {}),
          sources: current.sources.map(row => row.projectId === projectId && ids.has(row.id) ? { ...row, lastAttemptAt: new Date(now()).toISOString(), lastError: mode === 'auto' ? '本地生成未完成' : '生成未完成' } : row),
          runs: [...current.runs, { projectId, mode, provider, status: 'failed', at: new Date(now()).toISOString(), message: mode === 'auto' ? '本地生成未完成，来源已保留' : '生成未完成，来源已保留' }].slice(-100) };
      }).catch(() => {});
      throw error;
    } finally { generating.delete(projectId); }
  }

  return { load, snapshot, recordCheckpoint, recordArchive, previewClear, clearSources, restoreSources, configure,
    eligibleProjects, noteAutoRun, generateForProject, skillRootForProject, isGenerating: projectId => generating.has(projectId),
    constants: { RECOVERY_MS, DAILY_MS } };
}

module.exports = { RECOVERY_MS, DAILY_MS, cleanText, normalizeSkillSpec, splitSourceText, learningSourcesBetween, createLearningSkillGeneration };