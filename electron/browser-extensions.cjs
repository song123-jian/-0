const fs = require('node:fs/promises');
const path = require('node:path');
const { createJsonStore } = require('./storage.cjs');

function createBrowserExtensions({ session, root }) {
  const store = createJsonStore(path.join(root, 'browser-extensions.json'), { version: 1, entries: [] });
  const loaded = new Map();
  const errors = new Map();
  let queue = Promise.resolve();
  const exclusive = action => { const result = queue.then(action); queue = result.catch(() => {}); return result; };
  const entriesOf = state => {
    if (!Array.isArray(state.entries)) throw new Error('浏览器扩展记录格式无效，原文件已保留。');
    return state.entries;
  };
  const key = directory => process.platform === 'win32' ? directory.toLowerCase() : directory;
  async function inspect(directory) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('请选择扩展文件夹。');
    const resolved = await fs.realpath(directory);
    if (!(await fs.lstat(resolved)).isDirectory()) throw new Error('扩展路径不是文件夹。');
    const manifestPath = path.join(resolved, 'manifest.json');
    if ((await fs.lstat(manifestPath)).isSymbolicLink()) throw new Error('扩展清单不能是符号链接。');
    let manifest;
    try { manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')); }
    catch { throw new Error('无法读取扩展 manifest.json。'); }
    if (!manifest || ![2, 3].includes(manifest.manifest_version) || typeof manifest.name !== 'string' || !manifest.name.trim()
      || typeof manifest.version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(manifest.version)) throw new Error('扩展清单缺少有效名称、版本或格式。');
    const permissions = [...(Array.isArray(manifest.permissions) ? manifest.permissions : []),
      ...(Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [])]
      .filter(item => typeof item === 'string').slice(0, 30);
    const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
    const matches = [...new Set(scripts.flatMap(script => Array.isArray(script?.matches) ? script.matches : [])
      .filter(match => typeof match === 'string' && match.trim()))];
    const matchLimit = 8;
    return { path: resolved, name: manifest.name.slice(0, 120), version: manifest.version, permissions,
      contentScriptMatches: matches.slice(0, matchLimit).map(match => match.length > 160 ? `${match.slice(0, 159)}…` : match),
      additionalContentScriptMatches: Math.max(0, matches.length - matchLimit) };
  }
  async function list() {
    const state = await store.read();
    return entriesOf(state).map(entry => ({ ...entry,
      loaded: loaded.has(key(entry.path)), error: errors.get(key(entry.path)) || '' }));
  }
  async function load(entry) {
    const extension = await session.loadExtension(entry.path, { allowFileAccess: false });
    loaded.set(key(entry.path), extension.id);
    errors.delete(key(entry.path));
  }
  return {
    inspect,
    list: () => exclusive(list),
    restore: () => exclusive(async () => {
      const state = await store.read();
      for (const entry of entriesOf(state)) {
        if (!entry?.enabled || typeof entry.path !== 'string' || !path.isAbsolute(entry.path)) continue;
        try { await load(entry); } catch (error) { errors.set(key(entry.path), String(error.message || error).slice(0, 300)); }
      }
      return list();
    }),
    add: directory => exclusive(async () => {
      const { path: resolved, name, version, permissions } = await inspect(directory);
      const entry = { path: resolved, name, version, permissions };
      const state = await store.read();
      if (entriesOf(state).some(item => key(item.path) === key(entry.path))) throw new Error('此扩展已添加。');
      if (state.entries.length >= 20) throw new Error('最多添加 20 个浏览器扩展。');
      await load(entry);
      try { await store.update(data => ({ ...data, entries: [...entriesOf(data), { ...entry, enabled: true }] })); }
      catch (error) { session.removeExtension(loaded.get(key(entry.path))); loaded.delete(key(entry.path)); throw error; }
      return list();
    }),
    setEnabled: (directory, enabled) => exclusive(async () => {
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('扩展路径无效。');
      const state = await store.read();
      const entry = entriesOf(state).find(item => key(item.path) === key(directory));
      if (!entry) throw new Error('扩展记录已变化，请刷新。');
      if (enabled && !loaded.has(key(directory))) await load(entry);
      if (!enabled && loaded.has(key(directory))) { session.removeExtension(loaded.get(key(directory))); loaded.delete(key(directory)); }
      try { await store.update(data => ({ ...data, entries: entriesOf(data).map(item => key(item.path) === key(directory) ? { ...item, enabled: Boolean(enabled) } : item) })); }
      catch (error) { if (enabled) { session.removeExtension(loaded.get(key(directory))); loaded.delete(key(directory)); } else await load(entry); throw error; }
      return list();
    }),
    remove: directory => exclusive(async () => {
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('扩展路径无效。');
      const state = await store.read();
      const entry = entriesOf(state).find(item => key(item.path) === key(directory));
      if (!entry) throw new Error('扩展记录已变化，请刷新。');
      if (loaded.has(key(directory))) { session.removeExtension(loaded.get(key(directory))); loaded.delete(key(directory)); }
      try { await store.update(data => ({ ...data, entries: entriesOf(data).filter(item => key(item.path) !== key(directory)) })); }
      catch (error) { if (entry.enabled) await load(entry); throw error; }
      errors.delete(key(directory));
      return list();
    }),
  };
}

module.exports = { createBrowserExtensions };
