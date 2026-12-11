const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { runAgentCommand } = require('./agent-command.cjs');
const { withFileCommit, withFileCommits } = require('./file-commit.cjs');
const { readInstructionFile, readDirectoryInstruction } = require('./instruction-context.cjs');
const { MAX_MOVES, inspectMoves, commitMoves } = require('./project-file-moves.cjs');
const { MAX_EDITS, MAX_PATCH_CHARS, validateEdits, inspectEdits, storePreview, getPreview, commitEdits } = require('./project-text-edits.cjs');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const IGNORED = new Set(['.git', 'node_modules', 'dist', 'release', 'target', '.next', '.cache', '__pycache__']);
const TITLES = { list_directory: '查看目录', read_file: '读取文件', read_files: '批量读取文件', search_text: '搜索内容', write_file: '写入文件', edit_file: '精确修改', preview_file_moves: '预览批量移动', move_files: '批量移动与重命名', preview_file_edits: '预览批量文本修改', edit_files: '批量修改文本', run_command: '运行命令', update_plan: '更新计划' };
const field = (description, extra = {}) => ({ type: 'string', description, ...extra });
const tool = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
function movesField(execute) {
  const properties = {
    from: field('源文件的项目相对路径'),
    to: field('目标文件的项目相对路径，目标父目录须已存在'),
    ...(execute && { expected_hash: field('预览中源文件的 SHA-256', { pattern: '^[0-9a-f]{64}$' }) }),
  };
  return { type: 'array', minItems: 1, maxItems: MAX_MOVES,
    items: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } };
}
const isMoveTool = name => name === 'preview_file_moves' || name === 'move_files';
const isBatchEditTool = name => name === 'preview_file_edits' || name === 'edit_files';
function projectBatchPath(value, action) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw Error('请输入有效的项目相对文件路径。');
  const parts = value.replaceAll('\\', '/').split('/');
  if (parts.some(part => !part || /[. ]$|[\x00-\x1f\x7f<>:"|?*]/.test(part)
    || /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)
    || part.toLowerCase() === '.git')) throw Error(`${action}只接受当前项目内的普通相对文件路径。`);
  return parts.join('/');
}
const REVIEW_READ_LIMIT = 6;
const REVIEW_READ_LINES = 60;
const READ_FILES = tool('read_files', '只读评审：一次读取最多6个文件片段，合并同一路径的重叠行。逐项核验权限，返回行号、哈希、节选和失败原因。需要更长片段时使用 read_file。', {
  files: { type: 'array', minItems: 1, maxItems: REVIEW_READ_LIMIT, items: { type: 'object', additionalProperties: false, required: ['path'], properties: {
    path: field('项目文件路径'), start_line: { type: 'integer', minimum: 1 }, max_lines: { type: 'integer', minimum: 1, maximum: REVIEW_READ_LINES },
  } } },
}, ['files']);
const AGENT_TOOLS = [
  tool('list_directory', '列出项目目录。默认排除依赖、缓存、构建和 Git 内部目录；完整访问可用绝对路径访问项目外；不跨越符号链接。', { path: field('相对项目根目录的路径，默认 .') }),
  tool('read_file', '读取 UTF-8 文本并返回完整文件 SHA256。修改已有文件前必须读取；大文件可分页。项目文件会附带沿途 AGENTS.md。完整访问也可通过绝对路径只读指定的专项流程.md。', { path: field('相对项目路径或完整访问允许的绝对路径'), start_line: { type: 'integer', minimum: 1 }, max_lines: { type: 'integer', minimum: 1, maximum: 400 } }, ['path']),
  tool('search_text', '在指定目录或文件内搜索字面文本，返回路径、行号和片段；有明确目标时先限定 path。', { query: field('区分大小写的字面文本，最多200字符'), path: field('相对项目目录或文件，默认 .') }, ['query']),
  tool('write_file', '创建或完整替换 UTF-8 无 BOM 文本。已有文件必须先 read_file 并提供原 SHA256；新文件 expected_hash 为 new。拒绝未保存编辑或并发变化。优先小范围 edit_file。', { path: field('相对项目文件路径'), content: field('完整文件内容'), expected_hash: field('read_file 返回的完整 hash；新建文件填 new') }, ['path', 'content', 'expected_hash']),
  tool('edit_file', '在文本中做一次唯一精确替换。old_text 必须非空且只出现一次，必须提供刚读取的完整文件 hash。保留原换行风格。', { path: field('相对项目文件路径'), old_text: field('要替换的唯一原文'), new_text: field('替换后的文本'), expected_hash: field('read_file 返回的 hash') }, ['path', 'old_text', 'new_text', 'expected_hash']),
  tool('preview_file_moves', '只读预览当前项目内的文件移动或重命名。检查每对路径、重名和源文件哈希。仅支持同卷普通文件，目标目录必须已经存在；一次最多 24 个文件，每个最多 2 MiB，总计最多 8 MiB。将返回的 moves 用于已授权的 move_files。', { moves: movesField(false) }, ['moves']),
  tool('move_files', '用预览返回的 moves 执行用户已授权的批量移动或重命名。执行前重新检查权限、源哈希与全部目标路径。遇到已有目标或相互占用的路径会停止。发生错误或取消时尝试回退，按实际回退结果报告，成功后可在变更记录撤销。', { moves: movesField(true) }, ['moves']),
  tool('preview_file_edits', '只读预览现有 UTF-8 文本的批量精确替换。每个项目内相对路径仅列一次，原文必须唯一。一次最多 24 个文件，单文件 2 MiB，修改前后合计 8 MiB。向用户展示变更并在答复中保留预览编号 preview_id。', {
    edits: { type: 'array', minItems: 1, maxItems: MAX_EDITS, items: { type: 'object', additionalProperties: false,
      required: ['path', 'old_text', 'new_text'], properties: {
        path: field('当前项目内现有文本文件的相对路径'),
        old_text: field('文件内唯一的非空字面原文', { minLength: 1, maxLength: MAX_PATCH_CHARS }),
        new_text: field('替换文本，留空表示删除该段文字', { maxLength: MAX_PATCH_CHARS }),
      } } },
  }, ['edits']),
  tool('edit_files', '执行用户已授权的批量文本修改，使用当前对话中 preview_file_edits 返回的 preview_id。执行前重新核验权限、所有路径及文件基线。逐个保存并回读，遇错即停止，保留已保存项并列出余项。已记录的修改可在任务文件变更中撤销。', {
    preview_id: field('已获授权的同一对话预览编号，应用重启后需重新预览'),
  }, ['preview_id']),
  tool('run_command', '在项目目录执行 PowerShell。普通命令使用当前沙箱；确需其外权限时单独请求批准，拒绝后不可原样重试。不要重放已执行的步骤，不得启动无人管理的后台服务。', {
    command: field('PowerShell 脚本，最多16000字符'), cwd: field('项目内相对目录，默认 .'), timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 },
    sandbox_permissions: field('默认 use_default；只有确需沙箱外权限时使用 require_escalated', { enum: ['use_default', 'require_escalated'] }),
    justification: field('require_escalated 时说明必要的具体操作与原因，最多 600 字'),
  }, ['command']),
  tool('update_plan', '记录本次任务计划和完成状态；这只更新工作记录，不代表已经执行。最多12步，只允许一项进行中。', { steps: { type: 'array', maxItems: 12, items: { type: 'object', properties: { text: field('可验证的步骤'), status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, required: ['text', 'status'], additionalProperties: false } } }, ['steps']),
];

const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');
const inside = (root, target) => { const rel = path.relative(root, target); return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)); };
function sensitive(relative) {
  return relative.split(/[\\/]/).some((part) => /^(?:secrets|\.ssh|\.aws|\.azure|\.codex|\.scodex)$/i.test(part)
    || /^(?:\.env(?:\..*)?|auth\.json|credentials(?:\..*)?|.*\.(?:dpapi|pem|pfx|p12|key))$/i.test(part));
}
function textContent(buffer) {
  let value; try { value = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { throw new Error('文件不是有效 UTF-8 文本，请先在编辑器转换编码。'); }
  if (value.includes('\0')) throw new Error('二进制文件不能通过文本工具读写。');
  return value;
}
function fileDiff(relative, before, after) {
  const a = before.replace(/\r\n/g, '\n').split('\n'); const b = after.replace(/\r\n/g, '\n').split('\n');
  let start = 0; while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  if (start === a.length && start === b.length) return '';
  let ai = a.length; let bi = b.length; while (ai > start && bi > start && a[ai - 1] === b[bi - 1]) { ai -= 1; bi -= 1; }
  const first = Math.max(0, start - 3); const tail = Math.min(3, a.length - ai, b.length - bi);
  const lines = [`--- a/${relative}`, `+++ b/${relative}`, `@@ -${first + 1},${ai - first + tail} +${first + 1},${bi - first + tail} @@`,
    ...a.slice(first, start).map((s) => ' ' + s), ...a.slice(start, ai).map((s) => '-' + s), ...b.slice(start, bi).map((s) => '+' + s), ...a.slice(ai, ai + tail).map((s) => ' ' + s)];
  const value = lines.join('\n'); return value.length > 24_000 ? value.slice(0, 24_000) + '\n[差异显示已截断；请打开文件检查完整内容]' : value;
}

function createAgentTools({ workspaceRoot, readOnly = false, batchReads = false, allowReadOnlyCommands = false, fullAccess = false, allowedPaths = [], allowedTools = null, guard = async () => {}, authorize = async () => {},
  isDirty = () => false, protectedPaths = [], environment = async () => process.env, onFileChanged = () => {}, commandCapture = action => action(), instructionsPreloaded = [], referenceHome = null, beginMoveRecovery, editPreviewScope = crypto.randomUUID() }) {
  const observed = new Map();
  const ruleKey = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  const deliveredRules = new Map(instructionsPreloaded.map(rule => [ruleKey(rule.path), rule.hash]));
  const rootPromise = fs.realpath(workspaceRoot);
  const configuredRoot = path.resolve(workspaceRoot);
  const batchScope = JSON.stringify([ruleKey(configuredRoot), editPreviewScope]);
  const scopes = allowedPaths.map((value) => path.relative(configuredRoot, path.resolve(configuredRoot, value)));
  const unrestricted = fullAccess && !scopes.length;
  const referenceProcedure = unrestricted && referenceHome ? path.join(referenceHome, 'AGENTS-配套', '专项流程.md') : null;
  const protectedRoots = protectedPaths.filter(Boolean).map(value => path.resolve(value));
  const isProtected = (root, target) => sensitive(inside(root, target) ? path.relative(root, target) : target)
    || protectedRoots.some(directory => inside(directory, target));
  const deniedPath = '模型工具不读取或修改凭据、应用配置及受保护目录。';
  const scoped = (root, target) => !scopes.length || scopes.some((scope) => inside(path.resolve(root, scope), target));
  function explainPathFailure(value, error, kind = '目标路径') {
    if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) return error;
    const message = error.code === 'ENOENT'
      ? `${kind}不存在：${value}。请先用 list_directory 查看父目录，再使用实际存在的项目相对路径。`
      : `${kind}路径中的某一级不是目录：${value}。请核对父级路径；查看目录时需指向文件夹。`;
    const rootHint = !scopes.length && !path.isAbsolute(value) && kind !== '命令工作目录'
      ? '若不确定父目录，请调用 list_directory，参数为 {"path":"."}，从返回结果使用实际相对路径；不要拼接项目名。' : '';
    const explained = new Error(message + rootHint, { cause: error });
    explained.code = error.code;
    return explained;
  }
  async function resolve(value = '.', allowMissing = false, inheritedRule = false, kind = '目标路径', workspaceOnly = false) {
    const root = await rootPromise;
    if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\x00-\x1f]/.test(value)) throw new Error('项目路径无效。');
    const absolute = path.resolve(root, value); const rel = path.relative(root, absolute);
    const inWorkspace = inside(root, absolute);
    if (!inWorkspace && (workspaceOnly || !unrestricted)) throw new Error('模型工具只能访问当前项目内的路径。');
    if (!inheritedRule && !scoped(root, absolute)) throw new Error('目标路径不在主模型分配范围内。');
    if (isProtected(root, absolute)) throw new Error(deniedPath);
    if (!unrestricted && rel.split(path.sep).some((s) => s.toLowerCase() === '.git')) throw new Error('不直接读写 Git 内部数据；请使用经过权限检查的 Git 命令。');
    let ancestor = inWorkspace ? root : path.parse(absolute).root;
    const suffix = path.relative(ancestor, absolute);
    const parts = suffix ? suffix.split(path.sep) : [];
    for (let i = 0; i < parts.length; i += 1) {
      ancestor = path.join(ancestor, parts[i]);
      try {
        const info = await fs.lstat(ancestor);
        if (info.isSymbolicLink()) {
          if (workspaceOnly || !unrestricted) throw new Error('模型工具不跨越符号链接或目录联接。');
          const realTarget = path.join(await fs.realpath(ancestor), ...parts.slice(i + 1));
          if (isProtected(root, realTarget)) throw new Error(deniedPath);
        }
      }
      catch (error) {
        if (error.code === 'ENOENT' && allowMissing) break;
        throw explainPathFailure(value, error, kind);
      }
    }
    return { root, target: absolute, relative: (inWorkspace ? rel : absolute).replaceAll(path.sep, '/') || '.' };
  }
  async function read(target) {
    const info = await fs.stat(target); if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('文本工具只处理 2 MB 以内的普通文件。');
    const data = await fs.readFile(target); if (data.length > MAX_FILE_BYTES) throw new Error('文件在读取期间超过大小限制。');
    return { data, content: textContent(data), hash: hash(data) };
  }
  async function instructions(target) {
    const root = await rootPromise; const result = [];
    let directory = path.dirname(target); const dirs = [];
    const boundary = inside(root, target) || !unrestricted ? root : path.parse(target).root;
    while (inside(boundary, directory)) { dirs.unshift(directory); if (directory === boundary) break; directory = path.dirname(directory); }
    for (const dir of dirs) {
      try {
        const value = await readDirectoryInstruction(dir);
        if (!value || ruleKey(value.path) === ruleKey(target)) continue;
        const item = await resolve(value.path, false, true);
        if (deliveredRules.get(ruleKey(item.target)) !== value.hash) result.push({ path: item.relative, content: value.content, hash: value.hash, truncated: false });
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    for (const rule of result) deliveredRules.set(ruleKey(path.resolve(root, rule.path)), rule.hash);
    return result;
  }
  function rulesFirst(rules) { return { ok: false, requires_instruction_review: true, instructions: rules, error: '发现新的或已变化的目录 AGENTS.md，尚未执行此操作。先按这些指引核对当前方案，再提交操作。', activity: { title: '已加载目录规则 · 原操作未执行', detail: rules.map(rule => rule.path).join('、') } }; }
  const progressTarget = (item) => item.relative === '.' ? '项目目录' : path.basename(item.target);
  function resolveMovePath(value, allowMissing) {
    return resolve(projectBatchPath(value, '移动'), allowMissing, false, allowMissing ? '目标文件' : '源文件', true);
  }
  async function fileMoves(name, args, context) {
    const apply = name === 'move_files';
    if (apply && readOnly) throw Error('当前任务只读，不能移动文件。');
    if (!Array.isArray(args.moves) || !args.moves.length || args.moves.length > MAX_MOVES) {
      throw Error('请提供 1–24 对源路径和目标路径。');
    }
    const check = async () => {
      await guard();
      if (context.signal?.aborted) throw Error('任务已停止。');
    };
    const moves = [];
    const rules = [];
    for (const move of args.moves) {
      await check();
      if (!move || typeof move !== 'object') throw Error('请提供源文件和目标文件路径。');
      if (apply && (typeof move.expected_hash !== 'string' || !/^[0-9a-f]{64}$/.test(move.expected_hash))) {
        throw Error('执行批量移动需要预览返回的源文件 SHA-256。');
      }
      const from = await resolveMovePath(move.from, false);
      const to = await resolveMovePath(move.to, true);
      rules.push(...await instructions(from.target), ...await instructions(to.target));
      moves.push({ from, to, expectedHash: move.expected_hash });
    }
    if (rules.length) return rulesFirst(rules);
    const targets = moves.flatMap(({ from, to }) => [from.target, to.target]);
    for (const target of targets) {
      await check();
      await authorize(apply ? 'file-write' : 'file-read', { path: target }, context);
    }
    const inspect = () => inspectMoves(moves, { verifyHash: apply, check, isDirty });
    const title = TITLES[name];
    const mapping = moves.map(({ from, to }) => from.relative + ' → ' + to.relative).join('\n');
    if (!apply) {
      const preview = await inspect();
      return { ok: true, moves: preview.moves.map(({ from, to, before }) => ({
        from: from.relative, to: to.relative, expected_hash: before.hash,
      })), total_bytes: preview.totalBytes, activity: { title, detail: moves.length + ' 项待移动', output: mapping } };
    }
    return withFileCommits(targets, async () => {
      const plan = await inspect();
      const result = await commitMoves(plan.moves, { check, isDirty, beginRecovery: beginMoveRecovery, onFileChanged: target => {
        observed.delete(target);
        onFileChanged(target);
      } });
      if (result.ok) return { ...result, count: moves.length, total_bytes: plan.totalBytes,
        activity: { title, detail: moves.length + ' 项已移动并回读校验', output: mapping } };
      const detail = result.rollback.complete ? '未完成移动，已恢复原位' : '未能完全回退，请检查路径';
      const output = [result.error, ...result.rollback.unresolved.map(({ from, to }) => from + ' → ' + to)].join('\n');
      return { ...result, activity: { title, detail, output } };
    });
  }
  const previewEditPaths = id => getPreview(id, batchScope).edits.map(edit => edit.path);
  async function fileEdits(name, args, context) {
    const apply = name === 'edit_files';
    if (apply && readOnly) throw Error('当前任务只读，不能批量修改文件。');
    const preview = apply ? getPreview(args.preview_id, batchScope) : null;
    const requested = preview ? preview.edits : args.edits;
    validateEdits(requested);
    const check = async () => {
      await guard();
      if (context.signal?.aborted) throw Error('任务已停止。');
    };
    const edits = [], rules = [];
    for (const edit of requested) {
      await check();
      const item = await resolve(projectBatchPath(edit.path, '批量修改'), false, false, '待修改文件', true);
      rules.push(...await instructions(item.target));
      edits.push({ item, edit });
    }
    if (rules.length) return rulesFirst(rules);
    for (const { item } of edits) {
      await check();
      await authorize(apply ? 'file-write' : 'file-read', { path: item.target }, context);
    }
    const title = TITLES[name];
    if (!apply) {
      const files = await inspectEdits(edits, { check, isDirty });
      const previewId = storePreview(batchScope, edits, files);
      const diff = files.map(({ item, content, changed }) => fileDiff(item.relative, content, changed)).filter(Boolean).join('\n');
      const entries = files.map(({ item, before, afterHash }) => ({ path: item.relative, before_hash: before.hash, after_hash: afterHash,
        ...(before.content.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) && { remove_utf8_bom: true }) }));
      const detail = `${files.length} 项待修改 · 预览编号 ${previewId}`;
      return { ok: true, preview_id: previewId, files: entries, activity: { title, detail, diff: diff.length > 24_000
        ? diff.slice(0, 24_000) + '\n[批量差异显示已截断，请分批预览]'
        : diff, output: entries.map(file => file.path + (file.remove_utf8_bom ? '（保存时移除 UTF-8 BOM）' : '')).join('\n') } };
    }
    const result = await commitEdits(args.preview_id, preview, edits, { check, isDirty, onFileChanged: target => {
      observed.delete(target);
      onFileChanged(target);
    } });
    const detail = `${result.count}/${edits.length} 项已写入`;
    const output = [...result.files.map(file => `${file.path} · ${file.verified ? '已回读校验' : '需要核对实际内容'}`),
      ...result.pending.map(target => `${target} · 未写入`)].join('\n');
    const changedPaths = result.files.map(file => file.path);
    return { ...result, output, activity: { title, detail, output, changedPaths } };
  }
  async function save(args, edit, context) {
    if (readOnly) throw new Error('规划模式只读，不能写文件。');
    const item = await resolve(args.path, !edit);
    const rules = await instructions(item.target); if (rules.length) return rulesFirst(rules);
    await authorize('file-write', { path: item.target }, context);
    await guard(); if (context.signal?.aborted) throw new Error('任务已停止。');
    context.onProgress?.({ progressTarget: progressTarget(item) });
    if (isDirty(item.target)) throw new Error('此文件在工作台中有未保存修改，请先保存或取消编辑。');
    let original;
    try { original = await read(item.target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (original ? observed.get(item.target) !== args.expected_hash || original.hash !== args.expected_hash : args.expected_hash !== 'new') throw new Error('文件基线已变化或尚未读取。请重新 read_file 后再修改；新文件使用 expected_hash=new。');
    let content = args.content;
    if (edit) {
      if (!original) throw new Error('修改的文件不存在。');
      if (typeof args.old_text !== 'string' || !args.old_text || typeof args.new_text !== 'string') throw new Error('精确替换需要非空原文和替换文本。');
      const oldText = args.old_text.replace(/\r\n/g, '\n'); const normalized = original.content.replace(/\r\n/g, '\n');
      if (normalized.split(oldText).length !== 2) throw new Error('原文未匹配或出现多次，请读取正确范围并提供唯一上下文。');
      content = normalized.replace(oldText, () => args.new_text.replace(/\r\n/g, '\n'));
      if (original.content.includes('\r\n')) content = content.replace(/\n/g, '\r\n');
    }
    if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new Error('写入内容必须是 2 MB 以内的文本。');
    content = content.replace(/^\uFEFF/, '');
    const data = Buffer.from(content, 'utf8'); const temporary = item.target + '.scodex-' + crypto.randomUUID() + '.tmp';
    await fs.mkdir(path.dirname(item.target), { recursive: true });
    return withFileCommit(item.target, async () => {
    try {
      await fs.writeFile(temporary, data, { flag: 'wx' });
      await guard(); if (context.signal?.aborted) throw new Error('任务已停止。');
      const fresh = await resolve(args.path, true);
      if (fresh.target !== item.target || isDirty(item.target)) throw new Error('编辑状态或路径已变化，未覆盖文件。');
      let current; try { current = await fs.readFile(item.target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (original ? !current || hash(current) !== original.hash : Boolean(current)) throw new Error('写入前文件被其他程序修改，未覆盖原文件。');
      if (original) await fs.rename(temporary, item.target);
      else { await fs.link(temporary, item.target); await fs.unlink(temporary); }
      const savedHash = hash(await fs.readFile(item.target));
      if (savedHash !== hash(data)) throw new Error('写入后文件发生变化，请重新读取检查。');
      observed.set(item.target, savedHash); onFileChanged(item.target);
      return { ok: true, path: item.relative, hash: savedHash, bytes: data.length,
        activity: { title: TITLES[edit ? 'edit_file' : 'write_file'], path: item.target, detail: item.relative, diff: fileDiff(item.relative, original?.content || '', content), output: `${data.length} 字节 · 已写入并回读校验` } };
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
    });
  }
  function textReadResult(item, value, args, instructions) {
    const lines = value.content.split(/\r?\n/);
    const start = Math.max(1, Math.floor(Number(args.start_line) || 1));
    const count = Math.min(400, Math.max(1, Math.floor(Number(args.max_lines) || 240)));
    const preview = lines.slice(start - 1, start - 1 + count).map((line, i) => (start + i) + ': ' + line).join('\n');
    const excerpt = preview.slice(0, 32_000);
    return { ok: true, path: item.relative, hash: value.hash, total_lines: lines.length, start_line: start, content: excerpt,
      truncated: preview.length > excerpt.length || start > 1 || start - 1 + count < lines.length, instructions,
      activity: { title: TITLES.read_file, path: item.target, detail: item.relative + ' · 从第 ' + start + ' 行', output: excerpt } };
  }
  async function readFiles(files, context) {
    if (!Array.isArray(files) || !files.length || files.length > REVIEW_READ_LIMIT) throw new Error('请提供 1–6 个文件片段。');
    const byPath = new Map();
    for (const file of files) {
      const start = file?.start_line ?? 1, count = file?.max_lines ?? 30;
      if (typeof file?.path !== 'string' || !file.path.trim() || !Number.isSafeInteger(start) || start < 1
        || !Number.isSafeInteger(count) || count < 1 || count > REVIEW_READ_LINES || !Number.isSafeInteger(start + count)) throw new Error('文件路径或读取行范围无效。');
      const ranges = byPath.get(file.path) || [];
      ranges.push({ path: file.path, start, end: start + count });
      byPath.set(file.path, ranges);
    }
    const merged = [];
    for (const ranges of byPath.values()) for (const range of ranges.sort((a, b) => a.start - b.start)) {
      const previous = merged.at(-1);
      if (previous?.path === range.path && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
      else merged.push(range);
    }
    const reads = [], readPaths = new Set();
    for (const range of merged) {
      await guard();
      context.signal?.throwIfAborted();
      try {
        const { activity, ...result } = await execute('read_file', { path: range.path, start_line: range.start, max_lines: range.end - range.start }, { ...context, onProgress: undefined });
        readPaths.add(activity.path);
        reads.push({ ...result, content: result.content.slice(0, 1600), truncated: result.truncated || result.content.length > 1600 });
      } catch (error) {
        context.signal?.throwIfAborted();
        if (error.code === 'SCODEX_TOOL_APPROVAL_DENIED') throw error;
        reads.push({ ok: false, path: range.path, start_line: range.start, error: error.message });
      }
    }
    const succeeded = reads.filter(item => item.ok).length;
    return { ok: succeeded > 0, reads, activity: { title: TITLES.read_files, detail: `${succeeded}/${reads.length} 个片段已读取`,
      readPaths: [...readPaths], ...(succeeded !== reads.length && { incompleteRead: true }),
      output: reads.map(item => `${item.path}:${item.start_line}\n${item.ok ? item.content : item.error}`).join('\n\n') } };
  }
  async function execute(name, args, context = {}) {
    if (Array.isArray(allowedTools) && !allowedTools.includes(name)) throw new Error('当前子任务未开放此工具。');
    await guard(); if (context.signal?.aborted) throw new Error('任务已停止。');
    const searching = name === 'search_text';
    if (searching && (typeof args.query !== 'string' || !args.query || args.query.length > 200)) throw new Error('搜索内容应为 1–200 个字符。');
    const inputPath = typeof args.path === 'string' ? args.path : '';
    context.onProgress?.({ title: TITLES[name] || name, detail: searching ? args.query : inputPath,
      ...(searching && { path: inputPath || '.' }) });
    if (name === 'read_files') {
      if (!readOnly || !batchReads) throw new Error('当前任务未开放批量读取。');
      return readFiles(args.files, context);
    }
    if (isMoveTool(name)) return fileMoves(name, args, context);
    if (isBatchEditTool(name)) return fileEdits(name, args, context);
    if (name === 'write_file' || name === 'edit_file') return save(args, name === 'edit_file', context);
    if (name === 'update_plan') {
      if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 12 || args.steps.filter((s) => s?.status === 'in_progress').length > 1
        || args.steps.some((s) => !s || typeof s.text !== 'string' || !s.text.trim() || s.text.length > 300 || !['pending', 'in_progress', 'completed'].includes(s.status))) throw new Error('计划应为 1–12 个有效步骤，且最多一个进行中。');
      const plan = args.steps.map((s) => ({ text: s.text, status: s.status }));
      return { ok: true, plan, activity: { title: TITLES[name], plan } };
    }
    // Only this explicit text read can reach the designated appendix. It does
    // not resolve through projectFiles or add ancestor instructions.
    if (name === 'read_file' && referenceProcedure && typeof args.path === 'string' && path.isAbsolute(args.path)
      && ruleKey(args.path) === ruleKey(referenceProcedure)) {
      await authorize('file-read', { path: referenceProcedure }, context);
      await guard();
      if (context.signal?.aborted) throw new Error('任务已停止。');
      context.onProgress?.({ progressTarget: path.basename(referenceProcedure) });
      const value = await readInstructionFile(referenceProcedure, { label: '专项流程.md', maxBytes: MAX_FILE_BYTES, singleLink: true });
      return textReadResult({ target: referenceProcedure, relative: referenceProcedure.replaceAll(path.sep, '/') }, value, args, []);
    }
    const kind = name === 'list_directory' ? '目录' : name === 'run_command' ? '命令工作目录' : '目标路径';
    const requestedPath = name === 'run_command' ? args.cwd || '.' : args.path || '.';
    const item = await resolve(requestedPath, false, false, kind);
    if (name === 'run_command') {
      if (readOnly && !allowReadOnlyCommands) throw new Error('规划模式不能执行命令。');
      if (!(await fs.stat(item.target)).isDirectory()) throw new Error('命令目录不是文件夹。');
      if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 16_000 || args.command.includes('\0')) throw new Error('命令必须为 1–16000 个字符。');
      const rules = await instructions(path.join(item.target, '__scodex_command__')); if (rules.length) return rulesFirst(rules);
      const authorization = await authorize('agent-command', { path: item.target, command: args.command,
        sandboxPermissions: args.sandbox_permissions, justification: args.justification }, context);
      await guard(); if (context.signal?.aborted) throw new Error('任务已停止。');
      context.onProgress?.({ title: TITLES[name], detail: args.command, path: item.target, progressTarget: progressTarget(item) });
      const commandEnvironment = await environment();
      const result = await commandCapture(async () => {
        await guard(); if (context.signal?.aborted) throw new Error('任务已停止。');
        context.onProgress?.({ title: TITLES[name], detail: args.command, path: item.target });
        if (readOnly && !authorization?.sandbox && authorization?.escalated !== true) throw new Error('只读命令缺少沙箱授权。');
        authorization?.beforeRun?.();
        return runAgentCommand({ command: args.command, cwd: item.target, timeoutMs: args.timeout_ms, signal: context.signal,
          environment: commandEnvironment, onOutput: context.onProgress, sandbox: authorization?.sandbox });
      }, context);
      return { ...result, activity: {
        title: TITLES[name], detail: args.command, path: item.target, output: result.output,
        exitCode: result.exitCode, truncated: result.truncated,
        ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      } };
    }
    await authorize('file-read', { path: item.target }, context);
    context.onProgress?.({ progressTarget: progressTarget(item), ...(searching && { path: item.relative }) });
    if (name === 'list_directory') {
      let entries;
      try {
        const info = await fs.stat(item.target);
        if (!info.isDirectory()) throw new Error(`指定路径不是目录：${item.relative}。请提供文件夹路径；读取文件请使用 read_file。`);
        entries = await fs.readdir(item.target, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw explainPathFailure(requestedPath, error, '目录');
        throw error;
      }
      const visible = entries.filter((entry) => !IGNORED.has(entry.name) && !sensitive(entry.name) && (unrestricted || !entry.isSymbolicLink()));
      const items = visible.slice(0, 250).map((e) => ({ name: e.name, directory: e.isDirectory() }));
      return { ok: true, path: item.relative, items, truncated: visible.length > items.length, activity: { title: TITLES[name], detail: item.relative, output: items.map((i) => (i.directory ? '📁 ' : '') + i.name).join('\n') } };
    }
    if (name === 'read_file') {
      const value = await read(item.target); observed.set(item.target, value.hash);
      return textReadResult(item, value, args, await instructions(item.target));
    }
    if (searching) {
      const queue = [{ target: item.target, depth: 0 }]; const matches = []; let visited = 0; let truncated = false;
      for (let i = 0; i < queue.length; i += 1) {
        await guard(); if (context.signal?.aborted) throw new Error('任务已停止。');
        if (++visited > 6000 || matches.length >= 60) { truncated = true; break; }
        const entry = queue[i]; let info; try { info = await fs.lstat(entry.target); } catch { continue; }
        if (sensitive(path.relative(item.root, entry.target)) || !unrestricted && info.isSymbolicLink()) continue;
        if (info.isDirectory()) {
          if (entry.depth >= 8) { truncated = true; continue; }
          let children; try { children = await fs.readdir(entry.target, { withFileTypes: true }); } catch { continue; }
          for (const child of children) if (!IGNORED.has(child.name) && !sensitive(child.name) && (fullAccess || !child.isSymbolicLink())) queue.push({ target: path.join(entry.target, child.name), depth: entry.depth + 1 });
        } else if (info.isFile() && info.size <= 512 * 1024) {
          try {
            const fresh = await resolve(entry.target); const value = await read(fresh.target); const lines = value.content.split(/\r?\n/);
            for (const [index, line] of lines.entries()) if (line.includes(args.query)) { matches.push({ path: fresh.relative, line: index + 1, text: line.slice(0, 500) }); if (matches.length >= 60) { truncated = true; break; } }
          } catch {}
        }
      }
      const output = matches.map((match) => `${match.path}:${match.line} ${match.text}`).join('\n');
      return { ok: true, matches, truncated, activity: { title: TITLES[name], detail: args.query, path: item.relative,
        output: output || (truncated ? '未在已扫描范围内找到匹配内容。' : '未找到匹配内容。'), truncated } };
    }
    throw new Error('未知工具。');
  }
  const availableTools = readOnly && batchReads ? [...AGENT_TOOLS, READ_FILES] : AGENT_TOOLS;
  // Bounded, name-only hint for a new read-only review. Not evidence of file contents.
  async function reviewDirectory({ signal, authorizeRead = authorize } = {}) {
    await guard(); signal?.throwIfAborted();
    const item = await resolve('.', false, false, '目录');
    if (ruleKey(item.root) !== ruleKey(configuredRoot)) return null;
    await authorizeRead('file-read', { path: item.root });
    const directory = await fs.opendir(item.root);
    const items = [];
    let scanned = 0, bytes = 0, truncated = false;
    for await (const entry of directory) {
      signal?.throwIfAborted();
      if (++scanned > 120) { truncated = true; break; }
      const name = entry.name;
      if (name.startsWith('.') || /[\x00-\x1f\x7f]|密钥|口令|密码|凭据|凭证/.test(name) || IGNORED.has(name) || IGNORED.has(name.toLowerCase())
        || entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory()) || isProtected(item.root, path.join(item.root, name))) continue;
      const value = { name, directory: entry.isDirectory() };
      bytes += Buffer.byteLength(JSON.stringify(value)) + 1;
      if (items.length >= 24 || bytes > 2048) { truncated = true; break; }
      items.push(value);
    }
    await guard(); signal?.throwIfAborted();
    if (ruleKey(await fs.realpath(item.root)) !== ruleKey(item.root)) return null;
    items.sort((a, b) => a.name.localeCompare(b.name));
    return { items, truncated };
  }
  const definitions = availableTools.filter(({ function: { name } }) => {
    if (Array.isArray(allowedTools) && !allowedTools.includes(name)) return false;
    if (!readOnly) return true;
    return !['write_file', 'edit_file', 'move_files', 'edit_files'].includes(name) && (name !== 'run_command' || allowReadOnlyCommands);
  }).map(definition => unrestricted && !isMoveTool(definition.function.name) && !isBatchEditTool(definition.function.name)
    ? { ...definition, function: { ...definition.function, description: definition.function.description + ' 完整访问已启用，可按当前 Windows 账号权限使用项目外绝对路径。' } }
    : definition);
  return { execute, reviewDirectory, previewEditPaths, projectFiles: { resolve, resolveMovePath, instructions }, definitions,
    async projectInstructions() { try { const item = await resolve('AGENTS.md'); return (await readInstructionFile(item.target)).content; } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } } };
}

module.exports = { AGENT_TOOLS, MAX_FILE_BYTES, TITLES, createAgentTools, fileDiff, sensitive };
