const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { snapshot: portableSnapshot, snapshotFingerprint, mergeSnapshots } = require('./sync-snapshot.cjs');
const MAX_SYNC_BYTES = 16 * 1024 * 1024;
const { sealSnapshot, openSnapshot } = require('./sync-crypto.cjs');
const TABLE = 'scodex_sync_records';
const SYNC_ADDRESS_FRAGMENT = '#scodex-sync-v1=';
const DEFAULT_SUPABASE_SYNC = {
  projectUrl: '',
  syncId: 'default',
  enabled: false,
  autoSync: false,
};

function clean(value, limit = 512) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeProjectUrl(value, required = false) {
  const text = clean(value, 2048);
  if (!text) {
    if (required) throw new Error('请填写 Supabase 项目地址。');
    return '';
  }
  let url;
  try { url = new URL(text); } catch { throw new Error('Supabase 项目地址必须是 HTTPS 地址。'); }
  if (!(url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) || url.username || url.password || url.search || url.hash) throw new Error('Supabase 项目地址必须是 HTTPS 地址，且不能包含账号、查询参数或片段。');
  if (url.hostname === 'supabase.com') {
    const project = /^\/dashboard\/project\/([a-z0-9]{20})(?:\/|$)/.exec(url.pathname);
    if (!project || url.origin !== 'https://supabase.com') throw new Error('请填写 Supabase 项目地址或该项目的 Dashboard 链接。');
    return 'https://' + project[1] + '.supabase.co';
  }
  url.pathname = url.pathname.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  return url.href.replace(/\/+$/, '');
}

function normalizeSyncId(value) {
  const id = clean(value || DEFAULT_SUPABASE_SYNC.syncId, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error('同步空间只能包含字母、数字、点、下划线和连字符。');
  return id;
}

function normalizeSupabaseConfig(input = DEFAULT_SUPABASE_SYNC) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Supabase 配置格式无效。');
  const value = { ...DEFAULT_SUPABASE_SYNC, ...input };
  const enabled = Boolean(value.enabled);
  const projectUrl = normalizeProjectUrl(value.projectUrl, enabled);
  return { projectUrl, syncId: normalizeSyncId(value.syncId), enabled, autoSync: enabled && value.autoSync === true };
}

function keyValue(value) {
  const key = clean(value, 8192);
  if (!key || /[\r\n]/.test(key)) throw new Error('Supabase Key 格式无效。');
  const publicKeyError = '请填写 Supabase 公钥（publishable 或 anon）。';
  if (key.startsWith('sb_secret_')) throw new Error(publicKeyError);
  if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) {
    let role;
    try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role; } catch {}
    if (role !== 'anon') throw new Error(publicKeyError);
  }
  return key;
}

function validateSyncSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 16 || secret.length > 512) throw new Error('同步口令须为16至512字符。');
  return secret;
}

function parseSyncAddress(value) {
  if (!value) return null;
  const address = typeof value === 'string' ? value.trim() : '';
  if (!address) throw new Error('同步口令格式无效。');
  const fragmentIndex = address.indexOf('#');
  const fragment = address.slice(fragmentIndex);
  const encoded = fragment.slice(SYNC_ADDRESS_FRAGMENT.length);
  const invalid = '同步口令无效，请从已连接的设备重新复制。';
  if (!fragment.startsWith(SYNC_ADDRESS_FRAGMENT) || encoded.length > 16384 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error(invalid);
  const projectUrl = normalizeProjectUrl(address.slice(0, fragmentIndex), true);
  try {
    const pairing = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (pairing.projectUrl !== projectUrl || typeof pairing.syncId !== 'string') throw new Error(invalid);
    return { projectUrl, syncId: normalizeSyncId(pairing.syncId), syncSecret: validateSyncSecret(pairing.syncSecret) };
  } catch { throw new Error(invalid); }
}

function createSupabaseSync(file, { encryption, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!encryption || typeof encryption.encryptString !== 'function' || typeof encryption.decryptString !== 'function') throw new Error('当前系统不支持安全凭据存储。');
  let state;
  let readError = '';
  let queue = Promise.resolve();

  const ensure = async () => {
    if (state) return;
    try {
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      const config = normalizeSupabaseConfig(saved.config);
      // Pre-dashboard settings retain their encrypted credentials and merge base until connected.
      if (saved.dashboardConnected !== true) {
        config.enabled = false;
        config.autoSync = false;
      }
      state = {
        config,
        dashboardConnected: saved.dashboardConnected === true,
        base: saved.base ? portableSnapshot(saved.base) : null,
        encryptedSecret: clean(saved.encryptedSecret, 32768),
        encryptedKey: clean(saved.encryptedKey, 32768),
        version: Number.isSafeInteger(saved.version) && saved.version >= 0 ? saved.version : 0,
      };
    } catch (error) {
      if (error.code !== 'ENOENT') readError = 'Supabase 配置无法读取；原文件已保留，请修正后重启程序。';
      state = { config: normalizeSupabaseConfig(), encryptedKey: '', version: 0 };
    }
  };

  const publicState = () => ({
    ...state.config,
    hasCredential: Boolean(state.encryptedKey),
    hasSyncSecret: Boolean(state.encryptedSecret),
    credentialSource: state.encryptedKey ? 'Windows 加密凭据' : '',
    version: state.version,
    error: readError,
  });

  const persist = async () => {
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.writeFile(temporary, JSON.stringify(state, null, 2), { flag: 'wx' });
      await fs.rename(temporary, file);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  };

  const setVersion = async (version) => {
    if (state.version === version) return;
    const previous = state.version;
    state.version = version;
    try { await persist(); } catch (error) { state.version = previous; throw error; }
  };

  const decryptKey = () => {
    if (!state.encryptedKey) throw new Error('请先在设置中连接 Supabase 项目。');
    if (!encryption.isEncryptionAvailable()) throw new Error('当前 Windows 用户的凭据加密不可用。');
    let key;
    try { key = encryption.decryptString(Buffer.from(state.encryptedKey, 'base64')); }
    catch { throw new Error('当前 Windows 用户无法解密 Supabase 公钥，请重新连接项目。'); }
    return keyValue(key);
  };

  const decryptSecret = () => {
    if (state.encryptedSecret && encryption.isEncryptionAvailable()) {
      try { return validateSyncSecret(encryption.decryptString(Buffer.from(state.encryptedSecret, 'base64'))); } catch {}
    }
    throw new Error('无法读取同步口令，请从已连接的设备重新复制。');
  };

  const request = async (url, options, key, remoteId = state.config.syncId) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        ...options,
        signal: controller.signal,
        redirect: 'error',
        headers: {
          apikey: key,
          ...(!key.startsWith('sb_publishable_') && { authorization: `Bearer ${key}` }),
          'x-scodex-sync-id': remoteId,
          ...(options?.headers || {}),
        },
      });
      let body = null;
      if (response.body) { const reader = response.body.getReader(); const chunks = []; let size = 0; try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > MAX_SYNC_BYTES + 65536) throw new Error('同步响应超过16MB上限。'); chunks.push(Buffer.from(value)); } } finally { await reader.cancel().catch(() => {}); } try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('同步服务未返回有效JSON。'); } }
      if (!response.ok) {
        const message = `HTTP ${response.status}`;
        const error = new Error(`Supabase 请求失败（${message}）。`);
        error.status = response.status;

        throw error;
      }
      return body;
    } catch (error) {
      if (error?.status) throw error;
      if (error instanceof TypeError || error?.name === 'AbortError') throw new Error('无法连接 Supabase，请检查项目地址、网络或超时配置。');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };

  const recordUrl = (config, query = '') => `${config.projectUrl}/rest/v1/${TABLE}${query}`;
  const readRemote = async (key, remoteId = state.config.syncId) => {
    const query = `?select=sync_id,version,payload,updated_at&sync_id=eq.${encodeURIComponent(remoteId)}`;
    const body = await request(recordUrl(state.config, query), { method: 'GET' }, key, remoteId);
    if (!Array.isArray(body)) throw new Error('远端同步记录格式无效。');
    const record = body[0] || null;
    if (record && (!Number.isSafeInteger(record.version) || record.version < 1 || !record.payload || typeof record.payload !== 'object')) throw new Error('远端版本或内容格式无效。');
    return record;
  };

  const push = async (snapshot, remoteId, knownRemote) => {
    await ensure();
    if (readError) throw new Error(readError);
    if (!state.config.enabled) throw new Error('请先在设置中启用 Supabase 应用同步。');
    remoteId ||= state.config.syncId;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error('同步内容格式无效。');
    const expectedVersion = Number.isSafeInteger(snapshot.version) && snapshot.version >= 0 ? snapshot.version : state.version;
    const payload = { ...snapshot };
    delete payload.version;
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_SYNC_BYTES) throw new Error('同步内容超过16MB上限；请先归档或减少附件。');
    const key = decryptKey();
    const remote = knownRemote === undefined ? await readRemote(key, remoteId) : knownRemote;
    if (remote && Number(remote.version) !== expectedVersion) return { status: 'conflict', expectedVersion, remote };
    const next = { sync_id: remoteId, version: expectedVersion + 1, payload };
    let result;
    if (!remote) {
      try {
        result = await request(recordUrl(state.config), { method: 'POST', headers: { 'content-type': 'application/json', prefer: 'return=representation', }, body: JSON.stringify(next) }, key, remoteId);
      } catch (error) {
        if (error.status !== 409) throw error;
        return { status: 'conflict', expectedVersion, remote: await readRemote(key, remoteId) };
      }
    } else {
      const query = `?sync_id=eq.${encodeURIComponent(remoteId)}&version=eq.${expectedVersion}`;
      result = await request(recordUrl(state.config, query), { method: 'PATCH', headers: { 'content-type': 'application/json', prefer: 'return=representation', }, body: JSON.stringify({ version: next.version, payload }) }, key, remoteId);
      if (!Array.isArray(result) || !result[0]) return { status: 'conflict', expectedVersion, remote: await readRemote(key, remoteId) };
    }
    const saved = Array.isArray(result) ? result[0] : null;
    if (!saved || saved.version !== next.version) throw new Error('远端未确认写入，未推进本地同步版本。');
    await setVersion(saved.version);
    return { status: 'synced', version: state.version, record: saved || next };
  };

  return {
    async get() { await queue; await ensure(); return publicState(); },
    async getSyncAddress() {
      await queue;
      await ensure();
      if (readError) throw new Error(readError);
      const { projectUrl, syncId, enabled } = state.config;
      if (!enabled) throw new Error('请先连接 Supabase 项目。');
      const pairing = { projectUrl, syncId, syncSecret: decryptSecret() };
      return projectUrl + SYNC_ADDRESS_FRAGMENT + Buffer.from(JSON.stringify(pairing)).toString('base64url');
    },
    save(input) {
      const operation = queue.then(async () => {
        await ensure();
        if (readError) throw new Error(readError);
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Supabase 配置格式无效。');
        const previous = state;
        const projectUrl = normalizeProjectUrl(input.projectUrl, Boolean(input.enabled));
        const pairing = parseSyncAddress(input.pairing);
        if (pairing && pairing.projectUrl !== projectUrl) throw new Error('同步口令属于另一个 Supabase 项目，请选择对应项目。');
        const options = pairing ? { ...input, ...pairing } : input;
        const sameProject = projectUrl === previous.config.projectUrl;
        const config = normalizeSupabaseConfig({ ...options, projectUrl,
          syncId: options.syncId ?? (sameProject ? previous.config.syncId : undefined) });
        const targetChanged = !sameProject || config.syncId !== previous.config.syncId;
        let encryptedKey = sameProject ? previous.encryptedKey : '';
        if (options.anonKey !== undefined && typeof options.anonKey !== 'string') throw new Error('Supabase 公钥格式无效。');
        if (options.anonKey?.trim()) {
          if (!encryption.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，未保存 Supabase 公钥。');
          encryptedKey = encryption.encryptString(keyValue(options.anonKey)).toString('base64');
        } else if (config.enabled && !encryptedKey) {
          throw new Error('首次连接需要从 Supabase 项目读取公钥。');
        }
        let encryptedSecret = targetChanged ? '' : previous.encryptedSecret;
        if (options.syncSecret !== undefined || (config.enabled && !encryptedSecret)) {
          if (!encryption.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用。');
          const secret = options.syncSecret === undefined ? crypto.randomBytes(32).toString('base64url') : validateSyncSecret(options.syncSecret);
          let savedSecret = '';
          try { if (encryptedSecret) savedSecret = decryptSecret(); } catch {}
          if (secret !== savedSecret) encryptedSecret = encryption.encryptString(secret).toString('base64');
        }
        const changed = targetChanged || encryptedSecret !== previous.encryptedSecret;
        const nextState = { config, dashboardConnected: config.enabled, encryptedKey, encryptedSecret,
          version: changed ? 0 : previous.version, base: changed ? null : previous.base };
        state = nextState;
        try { await persist(); } catch (error) { state = previous; throw error; }
        return publicState();
      });
      queue = operation.catch(() => {});
      return operation;
    },
    disconnect() {
      const operation = queue.then(async () => {
        await ensure();
        if (readError) throw new Error(readError);
        if (!state.config.enabled) return publicState();
        const previous = state;
        state = { ...previous, dashboardConnected: false, config: { ...previous.config, enabled: false, autoSync: false } };
        try { await persist(); } catch (error) { state = previous; throw error; }
        return publicState();
      });
      queue = operation.catch(() => {});
      return operation;
    },
    push(input) { const op = queue.then(() => push(input)); queue = op.catch(() => {}); return op; },
    sync(input) {
      const operation = queue.then(async () => {
        await ensure(); if (readError) throw new Error(readError);
        if (!state.config.enabled) throw new Error('请先启用同步。');
        const secret = decryptSecret();
        const remoteId = crypto.createHmac('sha256', secret).update('scodex-sync:' + state.config.syncId).digest('hex');
        const local = portableSnapshot(input);
        const remote = await readRemote(decryptKey(), remoteId);
        const remoteSnapshot = remote ? portableSnapshot(await openSnapshot(remote.payload, secret)) : null;
        const merged = remoteSnapshot ? mergeSnapshots(state.base, input, remoteSnapshot) : { snapshot: local, conflicts: 0 };
        if (remoteSnapshot && snapshotFingerprint(merged.snapshot) === snapshotFingerprint(remoteSnapshot)) {
          await setVersion(remote.version);
          return { status: 'synced', version: remote.version, ...merged };
        }

        const sealed = await sealSnapshot(merged.snapshot, secret);
        const result = await push({ ...sealed, version: remote?.version || 0 }, remoteId, remote);
        if (result.status === 'conflict') return { status: 'conflict' };

        return { status: 'synced', version: result.version, ...merged };
      }); queue = operation.catch(() => {}); return operation;
    },
    accept(version, snapshot) {
      const operation = queue.then(async () => {
        await ensure(); if (state.version !== version) throw new Error('同步版本已变化，未推进合并基线。');
        const previous = state.base;
        const next = portableSnapshot(snapshot);
        if (previous && snapshotFingerprint(previous) === snapshotFingerprint(next)) return;
        state.base = next;
        try { await persist(); } catch (error) { state.base = previous; throw error; }
      }); queue = operation.catch(() => {}); return operation;
    },
    flush: () => queue,
  };
}

module.exports = { DEFAULT_SUPABASE_SYNC, normalizeSupabaseConfig, createSupabaseSync };
