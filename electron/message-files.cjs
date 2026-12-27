const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { MAX_CHAT_ATTACHMENT_BYTES } = require('./chat-attachments.cjs');
const { MAX_CHAT_VIDEO_BYTES } = require('./chat-video-format.cjs');
const within = (root, target) => { const relative = path.relative(root, target); return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)); };
const TEXT = new Set(['.md', '.txt', '.json', '.toml', '.yaml', '.yml', '.js', '.jsx', '.ts', '.tsx', '.cjs', '.mjs', '.css', '.html', '.xml', '.csv', '.log', '.ps1', '.py', '.go', '.rs', '.sql']);
const MAX_REFERENCE_BYTES = 2 * 1024 * 1024;
const positiveNumber = value => Number.isSafeInteger(value) && value > 0;

function normalizeSourceReference(input) {
  const { path: value, line, endLine, column } = input || {};
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\x00-\x1f\x7f<>|?*#"]/.test(value)
    || /^[\\/]{2}/.test(value) || /:/.test(value.replace(/^[a-z]:(?=[\\/])/i, ''))
    || value.split(/[\\/]/).some(part => part === '..' || process.platform === 'win32' && /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[. ]|$)/i.test(part))
    || process.platform === 'win32' && /^[\\/]/.test(value)) throw Error('源码路径无效，只能定位当前项目中的普通文件。');
  if (line !== undefined && !positiveNumber(line) || endLine !== undefined && (!positiveNumber(endLine) || !line || endLine < line)) throw Error('源码行号或范围无效。');
  if (column !== undefined && (!positiveNumber(column) || !line)) throw Error('源码列号无效。');
  return { path: value, line, endLine, column };
}

const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp' };

function createMessageFiles({ authorize, openDirectory, revealFile, openFile, now = Date.now }) {
  const grants = new Map();
  const absolute = (value) => {
    if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value) || !path.isAbsolute(value) || /^\\\\|^\/\//.test(value) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value))) throw Error('请使用本机绝对文件或文件夹路径。');
    return path.resolve(value);
  };
  const checked = async (value, scope) => {
    const target = absolute(value);
    if (scope && !within(scope, target)) throw Error('只能定位当前项目中的源码文件。');
    if (!scope) await authorize('file-read', { path: target });
    try {
      const real = await fs.realpath(target);
      if (scope && !within(scope, real)) throw Error('不能通过链接定位当前项目之外的文件。');
      if (scope || real !== target) await authorize('file-read', { path: real });
      const info = await fs.stat(real);
      if (!info.isFile() && !info.isDirectory()) throw Error('目标不是普通文件或文件夹。');
      return { target: real, info };
    } catch (error) { if (error.code === 'ENOENT') throw Error('文件或文件夹不存在。'); throw error; }
  };
  const resolve = async (id, value) => {
    const grant = grants.get(id);
    if (!grant || grant.expires <= now()) { grants.delete(id); throw Error('文件浏览授权已过期，请重新点击消息中的路径。'); }
    if (!within(grant.root, absolute(value))) throw Error('只能浏览本次点击路径所在的目录。');
    const resolved = await checked(value);
    if (!within(grant.root, resolved.target)) throw Error('不能通过链接访问授权目录以外的位置。');
    return { ...resolved, root: grant.root };
  };
  return {
    async reference(input, workspaceRoot) {
      const { path: target, line, endLine, column } = normalizeSourceReference(input);
      const root = await fs.realpath(workspaceRoot);
      const { target: file, info } = await checked(path.resolve(root, target), root);
      if (!info.isFile()) throw Error('源码位置指向文件夹，不是普通文件。');
      if (info.size > MAX_REFERENCE_BYTES) throw Error('文件超过 2 MiB，不能定位源码预览。');
      const bytes = await fs.readFile(file);
      if (bytes.length > MAX_REFERENCE_BYTES) throw Error('文件超过 2 MiB，不能定位源码预览。');
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw Error('该文件不是 UTF-8 文本，不能定位源码行。'); }
      if (text.includes('\0')) throw Error('该文件不是普通文本，不能定位源码行。');
      const rows = text.split(/\r\n?|\n/), anchor = line || 1, last = endLine || anchor;
      if (last > rows.length) throw Error(`引用范围超出文件：当前共有 ${rows.length} 行。`);
      if (column > rows[anchor - 1].length + 1) throw Error('引用列号超出此行。');
      const from = Math.max(1, anchor - 8), to = Math.min(rows.length, anchor + 64, Math.max(anchor + 18, last + 8));
      const lines = rows.slice(from - 1, to).map((row, index) => {
        const number = from + index;
        const start = number === line && column > 1900 ? column - 500 : 0;
        const snippet = row.slice(start, start + 2000);
        return { number, text: snippet, clippedBefore: start > 0, clippedAfter: start + snippet.length < row.length,
          ...(number === line && column && { cursor: column - 1 - start }) };
      });
      return { path: file, displayPath: path.relative(root, file).split(path.sep).join('/'), line, endLine, column,
        totalLines: rows.length, lines, rangeClipped: last > to };
    },
    async readAttachment(value, scope, assertCurrent) {
      assertCurrent();
      if (process.platform === 'win32' && typeof value === 'string' && value.slice(2).includes(':')) {
        throw Error('请选择当前项目中的普通产物文件。');
      }
      const { target, info } = await checked(value, scope);
      if (!info.isFile()) throw Error('请选择文件。');
      const image = /\.(?:png|jpe?g|webp)$/i.test(path.basename(target));
      const limit = image ? 24 * 1024 * 1024 : MAX_CHAT_ATTACHMENT_BYTES;
      if (info.size > limit) throw Error(`单个${image ? '图片不能超过 24' : '文件不能超过 8'} MB。`);
      assertCurrent();
      const handle = await fs.open(target, 'r');
      try {
        const current = await handle.stat();
        if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size
          || await fs.realpath(target) !== target) throw Error('文件在读取前已变化，请重新添加。');
        assertCurrent();
        const bytes = Buffer.alloc(current.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        assertCurrent();
        if (offset !== current.size || (await handle.stat()).mtimeMs !== current.mtimeMs) {
          throw Error('文件在读取时已变化，请重新添加。');
        }
        return { path: target, content: bytes.subarray(0, offset) };
      } finally { await handle.close(); }
    },
    async readMediaSource(value, scope, assertCurrent) {
      assertCurrent();
      const { target, info } = await checked(value, scope);
      if (!info.isFile()) throw Error('请选择文件。');
      if (!/\.(?:mp4|webm)$/iu.test(target)) throw Error('项目视频资料只支持 MP4 或 WebM。');
      if (info.size > MAX_CHAT_VIDEO_BYTES) throw Error('单个视频不能超过 512 MB。');
      assertCurrent();
      const handle = await fs.open(target, 'r');
      try {
        const current = await handle.stat();
        if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size
          || await fs.realpath(target) !== target) throw Error('文件在读取前已变化，请重新添加。');
        const digest = crypto.createHash('sha256');
        for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 })) {
          assertCurrent();
          digest.update(chunk);
        }
        assertCurrent();
        const latest = await handle.stat();
        if (['dev', 'ino', 'size', 'mtimeMs'].some(key => latest[key] !== current[key])) {
          throw Error('文件在读取时已变化，请重新添加。');
        }
        return { path: target, size: latest.size, mtimeMs: latest.mtimeMs, hash: digest.digest('hex') };
      } finally { await handle.close(); }
    },
    clear() { grants.clear(); },
    async locate(value, reveal = true, scope) {
      const { target, info } = await checked(value, scope);
      const directory = info.isDirectory() ? target : path.dirname(target);
      const id = crypto.randomUUID();
      for (const [key, grant] of grants) if (grant.expires <= now()) grants.delete(key);
      if (grants.size >= 16) grants.delete(grants.keys().next().value);
      grants.set(id, { root: directory, expires: now() + 30 * 60 * 1000 });
      let notice = '';
      if (reveal) {
        try { await authorize('external-open', { path: target }); if (info.isDirectory()) await openDirectory(target); else await revealFile(target); }
        catch (error) { notice = '文件页已定位；资源管理器未打开：' + error.message; }
      }
      return { id, path: target, directory, root: directory, selectedPath: info.isFile() ? target : '', notice,
        ...(info.isFile() && { size: info.size, mtimeMs: info.mtimeMs }) };
    },
    async list(id, value) {
      const { target: directory, info, root } = await resolve(id, value);
      if (!info.isDirectory()) throw Error('目标不是文件夹。');
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const visible = entries.filter(entry => !entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory())).slice(0, 1200);
      const items = await Promise.all(visible.map(async entry => ({ name: entry.name, path: path.join(directory, entry.name), directory: entry.isDirectory(), size: entry.isFile() ? await fs.stat(path.join(directory, entry.name)).then(stat => stat.size, () => 0) : 0 })));
      items.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
      return { root, directory, items, truncated: entries.length > visible.length };
    },
    async preview(id, value) {
      const { target, info } = await resolve(id, value);
      if (!info.isFile()) return { kind: 'directory', path: target };
      const ext = path.extname(target).toLowerCase();
      const result = { path: target, selectedPath: target, name: path.basename(target), size: info.size, mtimeMs: info.mtimeMs, kind: 'unsupported' };
      if (IMAGES[ext] && info.size <= 8 * 1024 * 1024) return { ...result, kind: 'image', dataUrl: `data:${IMAGES[ext]};base64,` + (await fs.readFile(target)).toString('base64') };
      if ((!TEXT.has(ext) && path.basename(target) !== '.gitignore') || info.size > 2 * 1024 * 1024) return result;
      const bytes = await fs.readFile(target);
      if (bytes.includes(0)) return result;
      let content; try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return { ...result, note: '该文件不是 UTF-8 文本，请使用系统应用打开。' }; }
      return { ...result, kind: ext === '.md' ? 'markdown' : 'text', content: content.slice(0, 128000), truncated: content.length > 128000 };
    },
    async saveCopy(id, value, workspaceRoot, assertCurrent, chooseDestination) {
      assertCurrent();
      const root = await fs.realpath(workspaceRoot);
      const source = await resolve(id, value);
      if (!within(root, source.target) || !source.info.isFile()) throw Error('只能另存当前项目中的普通文件。');
      assertCurrent();
      const selected = await chooseDestination(source.target);
      if (!selected) return null;
      assertCurrent();
      const requested = absolute(selected);
      if (process.platform === 'win32' && requested.slice(2).includes(':')) throw Error('请选择普通文件名。');
      const directory = await fs.realpath(path.dirname(requested));
      const destination = path.join(directory, path.basename(requested));
      await authorize('file-write', { path: destination });
      const current = await resolve(id, value);
      const changed = current.target !== source.target || !current.info.isFile()
        || ['dev', 'ino', 'size', 'mtimeMs'].some(key => current.info[key] !== source.info[key]);
      if (changed || !grants.has(id)) throw Error('产物在保存前已变化，请重新打开产物。');
      if (await fs.realpath(directory) !== directory) throw Error('保存位置已变化，请重新选择。');
      assertCurrent();
      try { await fs.copyFile(current.target, destination, fs.constants.COPYFILE_EXCL); }
      catch (error) {
        if (error.code === 'EEXIST') throw Error('目标文件已存在，请使用其他文件名。');
        throw error;
      }
      return { path: destination };
    },
    async reveal(id, value) {
      const { target, info } = await resolve(id, value);
      await authorize('external-open', { path: target });
      if (info.isDirectory()) await openDirectory(target); else await revealFile(target);
      return true;
    },
    async open(id, value) {
      const { target, info } = await resolve(id, value);
      if (!info.isFile()) throw Error('请选择文件。');
      await authorize('external-open', { path: target });
      return openFile(target);
    },
  };
}
module.exports = { createMessageFiles, normalizeSourceReference };
