const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { readSkillPackageSnapshot, listPackageFiles } = require('../electron/skill-package.cjs');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const slash = value => value.replaceAll(path.sep, '/');
const exists = file => fs.access(file).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error));
async function bundleCurrentSkills({ sources, destination, receipt }) {
  // Sources are an explicit local manifest. No downloads, plugin activation or account settings are imported.
  if (!Array.isArray(sources) || sources.length > 1000 || !path.isAbsolute(destination)) throw Error('技能打包输入无效。');
  const resolveTarget = relative => {
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative)
      || /[\x00-\x1f\x7f:]/.test(relative) || relative.split(/[\\/]/).includes('..')) throw Error('技能打包目标路径无效。');
    const absolute = path.resolve(destination, relative), boundary = path.relative(destination, absolute);
    if (boundary === '..' || boundary.startsWith('..' + path.sep) || path.isAbsolute(boundary)) throw Error('技能打包目标越界。');
    return absolute;
  };
  for (const source of sources) {
    const manifest = resolveTarget(source.manifest), resourceRoot = resolveTarget(source.resourceRoot);
    const boundary = path.relative(resourceRoot, manifest);
    if (path.basename(manifest) !== 'SKILL.md' || boundary === '..' || boundary.startsWith('..' + path.sep) || path.isAbsolute(boundary)) throw Error('技能资源范围无效。');
  }
  await fs.mkdir(destination, { recursive: true });
  const indexFile = path.join(destination, 'bundle-index.json');
  if (await exists(indexFile)) throw Error('内置技能快照已经存在，请使用新目标。');
  const skills = [], aliases = [], files = new Map(), seen = new Map(), shared = new Set();
  async function copyTree(source, relative) {
    const snapshot = await listPackageFiles(source, { includeContent: true });
    for (const entry of snapshot.files) {
      const name = slash(path.join(relative, entry.path));
      const target = resolveTarget(name);
      if (files.has(name)) { if (files.get(name).sha256 !== entry.sha256) throw Error('技能资源目标冲突。'); continue; }
      if (await exists(target)) {
        if (digest(await fs.readFile(target)) !== entry.sha256) throw Error('现有技能资源不同。');
      } else {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, entry.data, { flag: 'wx' });
      }
      if (digest(await fs.readFile(target)) !== entry.sha256) throw Error('技能资源复制校验失败。');
      files.set(name, { path: name, bytes: entry.size, sha256: entry.sha256 });
    }
    const after = await listPackageFiles(source);
    if (JSON.stringify(snapshot.files.map(({data,...rest})=>rest)) !== JSON.stringify(after.files)) throw Error('技能源在复制期间变化。');
  }
  for (const source of sources) {
    const snapshot = await readSkillPackageSnapshot(source.source);
    const sourceRoot = path.dirname(source.source);
    const targetRoot = path.dirname(source.manifest);
    await copyTree(sourceRoot, targetRoot);
    if (source.sharedSource && !shared.has(source.sharedSource)) {
      for (const entry of await fs.readdir(source.sharedSource, { withFileTypes: true })) {
        // Shared references are retained at their original relative paths. Executable plugin servers/configs stay outside this snapshot.
        if (entry.isDirectory() && ['docs','references','scripts','assets','examples','templates'].includes(entry.name)) await copyTree(path.join(source.sharedSource,entry.name), path.join(source.resourceRoot,entry.name));
        if (entry.isFile() && /^LICENSE(?:[.-]|$)/i.test(entry.name)) {
          const name = slash(path.join(source.resourceRoot,entry.name)), data = await fs.readFile(path.join(source.sharedSource,entry.name));
          await fs.mkdir(path.dirname(path.join(destination,name)),{recursive:true});
          await fs.writeFile(path.join(destination,name),data,{flag:'wx'}); files.set(name,{path:name,bytes:data.length,sha256:digest(data)});
        }
      }
      shared.add(source.sharedSource);
    }
    if ((await readSkillPackageSnapshot(source.source)).fingerprint !== snapshot.fingerprint) throw Error('技能源在打包期间变化。');
    const canonical = seen.get(snapshot.fingerprint);
    aliases.push({ origin: source.origin, manifest: source.manifest, canonical: canonical || source.manifest });
    if (!canonical) {
      seen.set(snapshot.fingerprint, source.manifest);
      skills.push({ name: snapshot.name, origin: source.origin, manifest: source.manifest, resourceRoot: source.resourceRoot, fingerprint: snapshot.fingerprint, files: snapshot.files.length });
    }
  }
  // Index only canonical packages. Duplicate source trees remain available to original relative references.
  const result = { version: 1, createdAt: new Date().toISOString(), sourceCount: sources.length, skills, aliases,
    files: [...files.values()].sort((a,b)=>a.path.localeCompare(b.path,'en')), note: '技能指引与配套资料已内置。外部工具、插件连接、账号和授权仍按实际可用状态检查。' };
  await fs.writeFile(indexFile, JSON.stringify(result,null,2)+'\n', { flag: 'wx' });
  const readback = JSON.parse(await fs.readFile(indexFile,'utf8')); if(readback.skills.length!==skills.length)throw Error('索引回读失败。');
  if(receipt)await fs.writeFile(receipt,JSON.stringify({...result,destination,indexSha256:digest(await fs.readFile(indexFile))},null,2)+'\n',{flag:'wx'});
  return { sourceCount:sources.length,skills:skills.length,files:files.size,bytes:[...files.values()].reduce((s,x)=>s+x.bytes,0),indexSha256:digest(await fs.readFile(indexFile)) };
}
module.exports = { bundleCurrentSkills };
if(require.main===module) { const [config] = process.argv.slice(2); fs.readFile(config,'utf8').then(JSON.parse).then(bundleCurrentSkills).then(x=>console.log(JSON.stringify(x,null,2))).catch(e=>{console.error(e);process.exitCode=1;}); }
