const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { ROLES, LABELS, parseImplementationReview, evaluateImplementationReviews } = require('./model-review.cjs');

const FILE_WRITES = new Set(['write_file', 'edit_file', 'move_files', 'edit_files', 'spreadsheet_edit', 'image_edit', 'artifact_write', 'artifact_patch', 'artifact_image']);
const PLAN_PATH_GUIDANCE = 'files 必须使用明确的项目内相对文件路径并包含目标文件名；新增文件也填写完整文件名，不要填写目录、通配符、绝对路径或空值。';
const PLAN_TOOL = { type: 'function', function: { name: 'register_implementation_plan', description: `择优后、写入前登记实际采用片段的归属。每个待修改文件只归属一份原始方案；source须逐字引用该模型候选的原文。${PLAN_PATH_GUIDANCE}复审只发送给原方案负责人，不能移交给其他模型。可补充新文件，不可重分配已登记归属。`, parameters: { type: 'object', properties: { fragments: { type: 'array', minItems: 1, items: { type: 'object', properties: { id: { type: 'string' }, owner: { type: 'string', enum: ROLES }, title: { type: 'string' }, source: { type: 'string' }, files: { type: 'array', description: PLAN_PATH_GUIDANCE, items: { type: 'string', description: '单个项目内相对文件路径，包含文件名。' }, minItems: 1 } }, required: ['id', 'owner', 'title', 'source', 'files'], additionalProperties: false } } }, required: ['fragments'], additionalProperties: false } } };

const fingerprint = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;

function createImplementationRegistry({ candidates, workspaceRoot }) {
  const root = path.resolve(workspaceRoot), fragments = new Map(), byPath = new Map(), evidence = new Map();
  const relative = value => {
    if (typeof value !== 'string' || !value.trim() || /[\0*?]/.test(value)) throw Error(PLAN_PATH_GUIDANCE);
    if (value.split(/[\\/]/).some(part => part === '..' || /[. ]$/.test(part)) || /:(?![\\/])/.test(value.replace(/^[A-Za-z]:/, ''))) throw Error(`片段文件路径格式无效。${PLAN_PATH_GUIDANCE}`);
    const target = path.resolve(root, value), rel = path.relative(root, target).replaceAll('\\', '/');
    if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('../')) throw Error(`独立模型的片段文件必须位于当前项目内。${PLAN_PATH_GUIDANCE}`);
    return rel;
  };
  return {
    register(input) {
      if (!Array.isArray(input?.fragments) || !input.fragments.length) throw Error('请登记采用的方案片段。');
      const pending = new Map(fragments), targets = new Map(byPath), seen = new Set();
      for (const item of input.fragments) {
        if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(item.id) || seen.has(item.id)) throw Error('片段编号无效或重复。');
        seen.add(item.id);
        const candidate = candidates.find(candidate => candidate.id === item.owner && candidate.eligible && !candidate.eliminated);
        if (!candidate) throw Error('片段只能采用通过评分且未淘汰的原始方案。');
        if (typeof item.source !== 'string' || !item.source.trim() || !candidate.text.includes(item.source)) throw Error('片段依据须逐字引用对应模型的有效候选。');
        if (typeof item.title !== 'string' || !item.title.trim() || !Array.isArray(item.files) || !item.files.length) throw Error('片段标题或文件清单无效。');
        const files = [...new Set(item.files.map(relative))];
        const next = { id: item.id, owner: item.owner, title: item.title.trim(), source: item.source, files };
        if (pending.has(item.id) && fingerprint(pending.get(item.id)) !== fingerprint(next)) throw Error('已登记片段不能重新分配或替换；请新增独立片段。');
        for (const file of files) {
          if (targets.has(key(file)) && targets.get(key(file)) !== item.id) throw Error('同一文件不能混入不同片段归属：' + file);
          targets.set(key(file), item.id);
        }
        pending.set(item.id, next);
      }
      fragments.clear(); for (const [id, fragment] of pending) fragments.set(id, fragment);
      byPath.clear(); for (const [file, id] of targets) byPath.set(file, id);
      return { ok: true, fragments: [...fragments.values()] };
    },
    async beforeTool(name, args, owner) {
      if (name === 'run_command') {
        if (owner) throw Error('归属接手不开放任意命令；仅使用本人文件工具。');
        if (!fragments.has(args.plan_fragment)) throw Error('命令须标明已登记的plan_fragment。');
        return;
      }
      if (!FILE_WRITES.has(name) && !(owner && name === 'read_file')) return;
      let paths = [args.path];
      if (name === 'move_files' && Array.isArray(args.moves)) paths = args.moves.flatMap(move => [move?.from, move?.to]);
      if (name === 'edit_files') {
        if (!Array.isArray(args.editPaths) || !args.editPaths.length) throw Error('批量修改缺少已预览的文件清单。');
        paths = args.editPaths;
      }
      const files = paths.map(value => {
        const file = relative(value), fragment = fragments.get(byPath.get(key(file)));
        if (!fragment) throw Error('文件须先通过 register_implementation_plan 登记归属：' + file);
        if (owner && fragment.owner !== owner) throw Error('接手仅允许读取和修改本人原始方案片段。');
        return file;
      });
      const actualRoot = await fs.realpath(root);
      if (key(actualRoot) !== key(root)) throw Error('归属项目路径包含目录联接或符号链接。');
      for (const file of files) {
        let ancestor = root;
        for (const part of file.split('/')) {
          ancestor = path.join(ancestor, part);
          try { if ((await fs.lstat(ancestor)).isSymbolicLink()) throw Error('归属文件不跨越目录联接或符号链接。'); }
          catch (error) { if (error.code === 'ENOENT') break; throw error; }
        }
      }
    },
    recordEvidence(name, args, result) {
      const fragment = fragments.get(args.plan_fragment);
      if (!fragment || name !== 'run_command') return;
      const list = evidence.get(fragment.id) || [];
      // Full shell output can contain another owner's code. Keep only execution metadata.
      list.push({ tool: name, commandHash: fingerprint(args.command), ok: result?.ok !== false, exitCode: result?.exitCode ?? result?.activity?.exitCode ?? null });
      evidence.set(fragment.id, list);
    },
    scopes(snapshot, { ownerOnly } = {}) {
      if (!reviewEvidenceComplete(snapshot)) throw Error(snapshot?.reviewWarning || '实际修改快照不完整，尚不能完成归属复审。');
      const owned = new Map();
      for (const file of snapshot.files || []) {
        const rel = relative(file.path), fragment = fragments.get(byPath.get(key(rel)));
        if (!fragment || ownerOnly && fragment.owner !== ownerOnly) throw Error('实际修改包含未登记或超出接手归属的文件：' + rel);
        if (!file.reviewable) throw Error('当前文件不能取得完整可审查文本差异：' + rel);
        const scope = owned.get(fragment.owner) || { reviewer: fragment.owner, fragments: [], files: [], evidence: [] };
        if (!scope.fragments.some(item => item.id === fragment.id)) { scope.fragments.push(fragment); scope.evidence.push(...(evidence.get(fragment.id) || [])); }
        scope.files.push({ ...file, path: rel, fragmentId: fragment.id }); owned.set(fragment.owner, scope);
      }
      if (!ownerOnly) for (const fragment of fragments.values()) for (const file of fragment.files) {
        if (!(snapshot.files || []).some(item => key(relative(item.path)) === key(file))) throw Error('已采用片段仍缺少实际文件修改：' + file);
      }
      return [...owned.values()];
    },
    summary: () => [...fragments.values()],
  };
}

function reviewEvidenceComplete(snapshot) {
  return snapshot?.reviewComplete ?? (snapshot?.complete && !snapshot.warning);
}

function createOwnershipReviewGate({ registry, candidates, review, takeover, emit = () => {}, maxRounds = 10 }) {
  const previous = new Map(), taken = new Set(), approved = new Map();
  let round = 0, busy = false;
  const issueKey = (role, finding) => [role, finding.fragmentId, key(finding.file), finding.issueId].join(':');
  return {
    async inspect(context) {
      if (busy) throw Error('归属复审正在进行，不允许并发启动实施或复审。');
      busy = true;
      try {
        let current = context;
        for (;;) {
          if (++round > maxRounds) return { status: 'blocked', blocked: true, message: '归属整改与接手复审达到上限，尚未通过验收。' };
          let scopes;
          try { scopes = registry.scopes(current); } catch (error) { return { status: 'untested', blocked: true, message: error.message }; }
          if (!scopes.length) return { status: 'approved', blocked: false, reviews: [] };
          const settledReviews = await Promise.allSettled(scopes.map(async scope => {
            const signature = fingerprint(scope), cached = approved.get(scope.reviewer);
            if (cached?.signature === signature) return cached.review;
            const raw = await review({ ...scope, round, candidates: candidates.filter(item => item.id === scope.reviewer), priorFindings: [...previous.values()].filter(item => item.reviewer === scope.reviewer) });
            const parsed = parseImplementationReview(typeof raw === 'string' ? raw : JSON.stringify(raw), scope.reviewer, scope);
            if (evaluateImplementationReviews([parsed], [scope.reviewer]).approved) approved.set(scope.reviewer, { signature, review: parsed });
            return parsed;
          }));
          const missing = settledReviews.filter(item => item.status === 'rejected');
          if (missing.length) throw Error(missing.map(item => item.reason?.message || item.reason).join('；'));
          const reviews = settledReviews.map(item => item.value);
          const evaluation = evaluateImplementationReviews(reviews, scopes.map(scope => scope.reviewer));
          emit({ round, evaluation });
          if (evaluation.approved) return { status: 'approved', blocked: false, round, evaluation };
          const findings = reviews.flatMap(item => item.findings.map(finding => ({ reviewer: item.reviewer, ...finding })));
          for (const item of reviews) if (!evaluateImplementationReviews([item], [item.reviewer]).approved && !item.findings.some(finding => finding.severity !== 'minor')) {
            return { status: 'untested', blocked: true, message: LABELS[item.reviewer] + '未达到门槛且未给出可定位问题；不能转交无依据的整改。' };
          }
          const actionableFindings = findings.filter(finding => finding.severity !== 'minor');
          const persistent = actionableFindings.filter(finding => previous.has(issueKey(finding.reviewer, finding)));
          const currentKeys = new Set(actionableFindings.map(finding => issueKey(finding.reviewer, finding)));
          for (const findingId of previous.keys()) if (!currentKeys.has(findingId)) previous.delete(findingId);
          for (const finding of actionableFindings) previous.set(issueKey(finding.reviewer, finding), finding);
          if (persistent.some(finding => taken.has(issueKey(finding.reviewer, finding)))) return { status: 'blocked', blocked: true, message: '原方案负责人接手后同一问题仍存在，尚未通过验收。', findings };
          if (!persistent.length) return { status: 'revise', blocked: false, round, findings, message: '归属复审发现问题。请当前唯一实施者依据最新文件和以下定位整改，然后重新提交：\n' + JSON.stringify(findings) };
          const owner = persistent[0].reviewer;
          if (typeof takeover !== 'function') return { status: 'blocked', blocked: true, message: '原方案负责人接手通道不可用。', findings };
          const ownerFindings = persistent.filter(item => item.reviewer === owner);
          const result = await takeover({ owner, findings: ownerFindings, scope: scopes.find(scope => scope.reviewer === owner) });
          if (result?.status !== 'succeeded' || !reviewEvidenceComplete(result.context) || !result.evidence?.length) return { status: 'untested', blocked: true, message: '接手缺少最新实际差异或操作证据，不能完成复审。' };
          for (const finding of ownerFindings) taken.add(issueKey(owner, finding));
          approved.delete(owner);
          current = result.context;
        }
      } catch (error) { return { status: 'untested', blocked: true, message: '归属复审尚未完成：' + String(error?.message || error) }; }
      finally { busy = false; }
    },
    snapshot: () => ({ round, outstanding: previous.size, takenOver: taken.size }),
  };
}

module.exports = { FILE_WRITES, PLAN_TOOL, createImplementationRegistry, createOwnershipReviewGate };
