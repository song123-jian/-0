const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createJsonStore } = require('./storage.cjs');
const executeFile = promisify(execFile);
const within = (root, candidate) => { const relative = path.relative(root, candidate); return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); };

function createWorktreeService(root, currentWorkspace, hasUnsavedWork = () => false, lifecycle = {}, gitExecutable = () => 'git') {
  const profileDirectory = path.resolve(root);
  const legacyRoot = path.join(profileDirectory, 'worktrees');
  // Keep new projects adjacent to the profile, outside the directories denied to model commands.
  const defaults = { rootDirectory: `${profileDirectory}-worktrees`, fetchBeforeCreate: false, autoCleanup: false, confirmDelete: true };
  const store = createJsonStore(path.join(root, 'worktree-state.json'), { version: 2, retainCount: 5, trees: [], snapshots: [], ...defaults });
  let operations = Promise.resolve();
  const exclusive = (action) => { const result = operations.then(action); operations = result.catch(() => {}); return result; };
  const treesOf = (data) => { if (!Array.isArray(data.trees)) throw new Error('工作树记录格式无效，原文件已保留。'); return data.trees; };
  const snapshotsOf = (data) => { if (data.snapshots === undefined) return []; if (!Array.isArray(data.snapshots)) throw new Error('工作树恢复记录格式无效，原文件已保留。'); return data.snapshots; };
  const settingsOf = (data) => {
    const settings = { ...defaults, ...Object.fromEntries(Object.keys(defaults).filter(key => data[key] !== undefined).map(key => [key, data[key]])) };
    if (typeof settings.rootDirectory === 'string' && path.relative(legacyRoot, settings.rootDirectory) === '') {
      settings.rootDirectory = defaults.rootDirectory;
    }
    return settings;
  };
  const snapshotRef = id => `refs/scodex/worktree-snapshots/${id}`;
  async function git(directory, args) {
    try {
      const result = await executeFile(await gitExecutable(), ['-c', 'core.hooksPath=' + path.join(root, 'disabled-git-hooks'), '-c', 'submodule.recurse=false', '-C', directory, ...args], { windowsHide: true, timeout: 60_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
      return result.stdout.trim();
    } catch (error) { if (error.code === 'ENOENT') throw new Error('未找到 Git，请安装 Git 后重试。'); throw new Error((error.stderr || error.message || 'Git 操作失败。').slice(0, 800)); }
  }
  async function rootFor(data) {
    const directory = path.resolve(settingsOf(data).rootDirectory);
    await fs.mkdir(directory, { recursive: true });
    if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error('工作树根目录不能是符号链接。');
    return fs.realpath(directory);
  }
  async function safeTree(tree) {
    const base = path.resolve(tree.rootDirectory || legacyRoot);
    const expected = path.join(base, tree.id);
    if (!/^[0-9a-f-]{36}$/i.test(tree.id) || path.resolve(tree.path) !== path.resolve(expected)) throw new Error('工作树记录的路径无效。');
    if ((await fs.lstat(base)).isSymbolicLink()) throw new Error('工作树根目录不能是符号链接。');
    const real = await fs.realpath(tree.path);
    if (!within(await fs.realpath(base), real) || real !== await fs.realpath(expected)) throw new Error('工作树路径越界。');
    if ((await fs.lstat(tree.path)).isSymbolicLink()) throw new Error('不能操作符号链接工作树。');
    return real;
  }
  async function workspaceRegistration(directory) {
    const data = await store.read();
    const tree = treesOf(data).find(item => path.relative(item.path, directory) === '');
    if (!tree) return { registered: false, managed: false };
    try {
      const managed = path.relative(await safeTree(tree), await fs.realpath(directory)) === '';
      return { registered: true, managed };
    } catch { return { registered: true, managed: false }; }
  }
  async function removeOne(id) {
    const state = await store.read();
    const tree = treesOf(state).find((item) => item.id === id);
    if (!tree) throw new Error('工作树不存在，请刷新后重试。');
    const real = await safeTree(tree);
    if (within(real, await fs.realpath(currentWorkspace()))) throw new Error('当前正在使用此工作树，请先切换工作区。');
    if (hasUnsavedWork(real)) throw new Error('工作树仍有未保存编辑或运行中的任务，已保留。');
    if (await git(real, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored'])) throw new Error('工作树有修改、未跟踪或忽略文件，已保留；请先保存到其他位置。');
    if (await git(real, ['rev-parse', 'HEAD']) !== tree.head) throw new Error('工作树包含创建后的提交，已保留；请先合并或备份提交。');
    if (lifecycle.beforeRemove) {
      await lifecycle.beforeRemove(tree.repository, real);
      if (await git(real, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored'])) throw new Error('清理脚本后工作树仍有文件修改，已保留。');
      if (await git(real, ['rev-parse', 'HEAD']) !== tree.head) throw new Error('清理脚本后工作树出现新提交，已保留。');
    }
    if (snapshotsOf(state).length >= 50) throw new Error('恢复点已达 50 个，请先管理旧恢复点。');
    const snapshot = { id: crypto.randomUUID(), repository: tree.repository, head: tree.head, name: tree.name, removedAt: new Date().toISOString() };
    const ref = snapshotRef(snapshot.id);
    await git(tree.repository, ['update-ref', ref, tree.head]);
    try { await store.update(data => ({ ...data, snapshots: [snapshot, ...snapshotsOf(data)] })); }
    catch (error) { await git(tree.repository, ['update-ref', '-d', ref, tree.head]).catch(() => {}); throw error; }
    try { await git(tree.repository, ['worktree', 'remove', '--', real]); }
    catch (error) {
      await store.update(data => ({ ...data, snapshots: snapshotsOf(data).filter(item => item.id !== snapshot.id) })).catch(() => {});
      await git(tree.repository, ['update-ref', '-d', ref, tree.head]).catch(() => {});
      throw error;
    }
    await store.update((data) => ({ ...data, trees: treesOf(data).filter((item) => item.id !== id) }));
    return snapshot;
  }
  return {
    async isManagedWorkspace(directory) {
      return (await workspaceRegistration(directory)).managed;
    },
    async projectAccess(directory, protectedPaths) {
      const { registered, managed } = await workspaceRegistration(directory);
      const insideProfile = within(profileDirectory, path.resolve(directory));
      if (!managed && (insideProfile || registered)) throw new Error('工作树项目必须是路径有效且已登记的工作树。');
      const paths = managed && insideProfile
        ? protectedPaths.filter(value => !value || path.relative(profileDirectory, value) !== '')
        : protectedPaths;
      return { managed, paths };
    },
    async storageDirectories() {
      const trees = treesOf(await store.read());
      const directories = await Promise.allSettled(trees.map(async (tree) => {
        const directory = await safeTree(tree);
        if (!(await fs.stat(directory)).isDirectory()) throw new Error('工作树目录不可用。');
        return directory;
      }));
      return {
        paths: directories.filter(item => item.status === 'fulfilled').map(item => item.value),
        incomplete: directories.some(item => item.status === 'rejected'),
      };
    },
    async list() {
      const data = await store.read();
      return { ...data, ...settingsOf(data), snapshots: snapshotsOf(data), trees: await Promise.all(treesOf(data).map(async (tree) => {
        try { const real = await safeTree(tree); const dirty = Boolean(await git(real, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored'])); const changedHead = await git(real, ['rev-parse', 'HEAD']) !== tree.head;
          return { ...tree, dirty, changedHead, current: within(real, await fs.realpath(currentWorkspace())) };
        } catch (error) { return { ...tree, error: error.message }; }
      })) };
    },
    create(repository) { return exclusive(async () => {
      const state = await store.read(); if (treesOf(state).length >= 20) throw new Error('最多管理 20 个工作树，请先清理旧副本。');
      const repo = await git(repository, ['rev-parse', '--show-toplevel']);
      if (settingsOf(state).fetchBeforeCreate && await git(repo, ['remote'])) await git(repo, ['fetch', '--all']);
      const head = await git(repo, ['rev-parse', '--verify', 'HEAD']);
      const directory = await rootFor(state); await fs.mkdir(path.join(root, 'disabled-git-hooks'), { recursive: true });
      const id = crypto.randomUUID(); const target = path.join(directory, id);
      await git(repo, ['worktree', 'add', '--detach', '--', target, head]);
      const tree = { id, path: target, rootDirectory: directory, repository: repo, head, name: path.basename(repo) + ' · ' + id.slice(0, 8), createdAt: new Date().toISOString() };
      try { await store.update((data) => ({ ...data, trees: [tree, ...treesOf(data)] })); }
      catch (error) { await git(repo, ['worktree', 'remove', '--', target]).catch(() => {}); throw error; }
      let setupResult;
      if (lifecycle.afterCreate) {
        try { setupResult = await lifecycle.afterCreate(repo, target); }
        catch (error) { setupResult = { ok: false, error: error.message }; }
      }
      if (setupResult?.ok === false) {
        await store.update(data => ({ ...data, trees: treesOf(data).map(item => item.id === id ? { ...item, setupError: setupResult.error } : item) }));
        return { ...tree, setupResult };
      }
      const settings = settingsOf(state);
      if (!settings.autoCleanup || settings.confirmDelete) return { ...tree, setupResult };
      const latest = await store.read();
      const eligible = [...treesOf(latest)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(latest.retainCount);
      const autoCleanupResults = [];
      for (const item of eligible) {
        try { await removeOne(item.id); autoCleanupResults.push({ id: item.id, removed: true }); }
        catch (error) { autoCleanupResults.push({ id: item.id, removed: false, error: error.message }); }
      }
      return { ...tree, setupResult, autoCleanupResults };
    }); },
    setRetention(count) { return exclusive(async () => { if (!Number.isInteger(count) || count < 0 || count > 20) throw new Error('保留数量必须在 0–20 之间。'); await store.update((data) => ({ ...data, retainCount: count })); return count; }); },
    setSettings(update) { return exclusive(async () => {
      const allowed = ['fetchBeforeCreate', 'autoCleanup', 'confirmDelete', 'rootDirectory'];
      if (!update || typeof update !== 'object' || Object.keys(update).some(key => !allowed.includes(key))) throw new Error('工作树设置无效。');
      const values = { ...update };
      for (const key of allowed.slice(0, 3)) if (key in values && typeof values[key] !== 'boolean') throw new Error('工作树设置无效。');
      if ('rootDirectory' in values) {
        if (typeof values.rootDirectory !== 'string' || !path.isAbsolute(values.rootDirectory)) throw new Error('工作树根目录必须是绝对路径。');
        const stat = await fs.lstat(values.rootDirectory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('工作树根目录必须是普通文件夹。');
        values.rootDirectory = await fs.realpath(values.rootDirectory);
        if (path.relative(legacyRoot, values.rootDirectory) === '') {
          throw new Error('旧默认根目录仅用于已有工作树，请为新工作树选择其他文件夹。');
        }
      }
      await store.update(data => ({ ...data, ...values }));
      return this.list();
    }); },
    remove(id) { return exclusive(() => removeOne(id)); },
    cleanup(ids) { return exclusive(async () => {
      const data = await store.read();
      const eligible = new Set([...treesOf(data)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(data.retainCount).map((tree) => tree.id));
      if (!Array.isArray(ids) || ids.length > 20 || new Set(ids).size !== ids.length || ids.some((id) => !eligible.has(id))) throw new Error('清理列表已变化，请刷新后重新确认。');
      const results = [];
      for (const id of ids) { try { await removeOne(id); results.push({ id, removed: true }); } catch (error) { results.push({ id, removed: false, error: error.message }); } }
      return results;
    }); },
    restoreSnapshot(id) { return exclusive(async () => {
      const state = await store.read();
      const snapshot = snapshotsOf(state).find(item => item.id === id);
      if (!snapshot || !/^[0-9a-f-]{36}$/i.test(snapshot.id) || !/^[0-9a-f]{40}$/i.test(snapshot.head)) throw new Error('恢复点不存在或记录无效。');
      if (await git(snapshot.repository, ['rev-parse', '--verify', snapshotRef(id)]) !== snapshot.head) throw new Error('恢复点对应提交已变化，已停止恢复。');
      if (treesOf(state).length >= 20) throw new Error('最多管理 20 个工作树，请先清理旧副本。');
      const directory = await rootFor(state);
      const treeId = crypto.randomUUID(), target = path.join(directory, treeId);
      await git(snapshot.repository, ['worktree', 'add', '--detach', '--', target, snapshot.head]);
      const tree = { id: treeId, path: target, rootDirectory: directory, repository: snapshot.repository, head: snapshot.head, name: `${snapshot.name} · 恢复`, createdAt: new Date().toISOString() };
      try { await store.update(data => ({ ...data, trees: [tree, ...treesOf(data)] })); }
      catch (error) { await git(snapshot.repository, ['worktree', 'remove', '--', target]).catch(() => {}); throw error; }
      return tree;
    }); },
    removeSnapshot(id) { return exclusive(async () => {
      const state = await store.read();
      const snapshot = snapshotsOf(state).find(item => item.id === id);
      if (!snapshot || !/^[0-9a-f-]{36}$/i.test(snapshot.id) || !/^[0-9a-f]{40}$/i.test(snapshot.head)) throw new Error('恢复点不存在或记录无效。');
      await git(snapshot.repository, ['update-ref', '-d', snapshotRef(id), snapshot.head]);
      try { await store.update(data => ({ ...data, snapshots: snapshotsOf(data).filter(item => item.id !== id) })); }
      catch (error) { await git(snapshot.repository, ['update-ref', snapshotRef(id), snapshot.head]).catch(() => {}); throw error; }
      return id;
    }); },
  };
}

module.exports = { createWorktreeService };
