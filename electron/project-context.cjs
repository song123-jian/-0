const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { sensitive } = require('./agent-tools.cjs');

const ignored = new Set(['node_modules', 'vendor', 'dist', 'dist-mobile', 'build', 'release', 'target', 'bin', 'obj',
  'coverage', 'backups', 'App', 'App.previous', '手动删除', '__pycache__', 'venv']);
const manifests = new Map([['package.json', 'JavaScript/TypeScript'], ['pyproject.toml', 'Python'], ['requirements.txt', 'Python'],
  ['Cargo.toml', 'Rust'], ['go.mod', 'Go'], ['CMakeLists.txt', 'C/C++'], ['pom.xml', 'Java'], ['build.gradle', 'Java/Kotlin'], ['build.gradle.kts', 'Java/Kotlin'], ['composer.json', 'PHP']]);
const sourceExtension = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|cs|java|kt|kts|c|cc|cpp|h|hpp|html|css|scss|swift|m|mm|php|rb|sh|ps1)$/i;
const portable = value => value.split(path.sep).join('/');
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value;

async function discoverProjectContext({ workspaceRoot, guard = async () => {}, signal }) {
  const root = path.resolve(workspaceRoot), roots = new Map(), files = [], warnings = [];
  const check = async () => { await guard(); if (signal?.aborted) throw Error('任务已停止。'); };
  const addRoot = relative => {
    const key = portable(relative) || '.';
    if (!roots.has(key)) roots.set(key, { path: key, manifests: [], technologies: [], entries: [] });
    return roots.get(key);
  };
  const queue = [''];
  for (let index = 0; index < queue.length; index++) {
    await check();
    const relative = queue[index], directory = path.join(root, relative);
    if (pathKey(await fs.realpath(directory)) !== pathKey(directory)) { warnings.push('跳过链接目录：' + portable(relative)); continue; }
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); }
    catch (error) { if (['EACCES', 'EPERM', 'ENOENT'].includes(error.code)) { warnings.push('目录未读取：' + portable(relative)); continue; } throw error; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const next = path.join(relative, entry.name), target = path.join(root, next);
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || sensitive(portable(next))) continue;
      if (entry.isDirectory()) { if (!ignored.has(entry.name)) queue.push(next); continue; }
      if (!entry.isFile()) continue;
      if (sourceExtension.test(entry.name)) files.push(portable(next));
      const technology = manifests.get(entry.name) || (/\.(?:csproj|sln)$/i.test(entry.name) ? '.NET' : '');
      if (!technology) continue;
      const project = addRoot(relative);
      project.manifests.push(entry.name);
      project.technologies.push(technology);
      // Only package metadata is read. Script bodies, credential files and
      // arbitrary project text never become implicit system instructions.
      if (entry.name === 'package.json') {
        await check();
        let handle;
        try {
          if ((await fs.lstat(target)).isSymbolicLink() || pathKey(await fs.realpath(target)) !== pathKey(target)) continue;
          handle = await fs.open(target, 'r');
          const before = await handle.stat(), bytes = await handle.readFile(), after = await handle.stat();
          if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) { warnings.push('清单读取时发生变化：' + portable(next)); continue; }
          const pkg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
          project.manifestHash = crypto.createHash('sha256').update(bytes).digest('hex');
          if (typeof pkg.name === 'string' && /^[\w@./-]+$/.test(pkg.name)) project.name = pkg.name;
          project.dependencies = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(name => /^[\w@./-]+$/.test(name));
          project.scripts = Object.keys(pkg.scripts || {}).filter(name => /^[\w:.-]+$/.test(name));
        } catch (error) { warnings.push('清单无法解析：' + portable(next)); }
        finally { await handle?.close(); }
      }
    }
  }
  if (!roots.size && files.length) addRoot('');
  for (const project of roots.values()) {
    project.technologies = [...new Set(project.technologies)];
    const prefix = project.path === '.' ? '' : project.path + '/';
    project.entries = files.filter(file => file.startsWith(prefix) && /(?:^|\/)(?:main|index|app|server|Program|Application)(?:\.[^.]+)?\.[^.]+$/i.test(file));
  }
  await check();
  return { workspaceRoot: root, roots: [...roots.values()], sourceFiles: files, warnings,
    note: '依据当前目录与清单的只读识别；尚未读取源码正文或执行构建。实施前用文件工具读取相关源码及最新哈希。' };
}

module.exports = { discoverProjectContext };
