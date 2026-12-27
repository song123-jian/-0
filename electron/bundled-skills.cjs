const fs = require('node:fs/promises');
const path = require('node:path');
const within = (root, target) => { const relative = path.relative(root, target); return relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep); };
function resolveEntry(root, relative) {
  if (typeof relative !== 'string' || !relative || /[\x00-\x1f\x7f:]/.test(relative) || relative.split(/[\\/]/).includes('..') || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) throw Error('内置技能索引路径无效。');
  const absolute = path.resolve(root, relative);
  if (!within(root, absolute)) throw Error('内置技能索引超出范围。');
  return absolute;
}
async function bundledSkillRoots(resourcesDirectory) {
  const root = path.join(resourcesDirectory, 'bundled-skills');
  let index;
  try {
    const file = path.join(root, 'bundle-index.json');
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw Error('内置技能索引无效。');
    index = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [{ path: root, sourceRoot: resourcesDirectory, label: 'Scodex 内置', scope: 'bundled', prefix: 'bundled:' }];
    throw error;
  }
  if (index.version !== 1 || !Array.isArray(index.skills) || index.skills.length > 1000) throw Error('内置技能索引版本无效。');
  const seen = new Set();
  return index.skills.map(item => {
    const manifest = resolveEntry(root, item.manifest);
    const resourceRoot = resolveEntry(root, item.resourceRoot);
    if (path.basename(manifest) !== 'SKILL.md' || !within(resourceRoot, manifest) || seen.has(manifest.toLowerCase()) || typeof item.origin !== 'string') throw Error('内置技能索引条目无效。');
    seen.add(manifest.toLowerCase());
    return { path: path.dirname(manifest), sourceRoot: resourcesDirectory, resourceRoot, label: 'Scodex 内置 · ' + item.origin.slice(0, 160), scope: 'bundled', prefix: 'bundled:' };
  });
}
module.exports = { bundledSkillRoots };
