const { createSkillContext, canUseSkill, DEFINITIONS } = require('./skill-context.cjs');
const { createSkillRegistry } = require('./skill-registry.cjs');
const { rankSkillMatches } = require('./skill-matching.cjs');
const crypto = require('node:crypto');
const { skillDisplayName } = require('./skill-presentation.mjs');
const tool = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
const idField = { type: 'string', maxLength: 1024, description: 'skill_search 返回的真实技能 ID' };
const CATALOG_TOOLS = [
  tool('skill_search', '发现当前可用 Skill，返回名称、用途、ID 和匹配依据。只查看元信息，正文按需读取。可空查询分页。', { query: { type: 'string', maxLength: 200 }, offset: { type: 'integer', minimum: 0, maximum: 10000 } }),
  tool('skill_open', '完整读取真实 Skill 的 SKILL.md；不同职责不设数量上限，功能重复或已读内容复用已有指引。正文发送前按实际上下文容量和内容重要性动态压缩；引用资料用 skill_read，不执行脚本。', { skill_id: idField }, ['skill_id']),
  ...DEFINITIONS.map(def => ({ ...def, function: { ...def.function, description: def.function.description.replace('本轮已选', '本轮已加载') + ' 多个技能时用 skill_id 指定；未指定则使用最近加载的技能。', parameters: { ...def.function.parameters, properties: { ...def.function.parameters.properties, skill_id: idField } } } })),
];
function validate(name, args) {
  const schema = CATALOG_TOOLS.find(t => t.function.name === name)?.function.parameters;
  if (!schema || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !Object.hasOwn(schema.properties, k)) || schema.required.some(k => !Object.hasOwn(args, k))) throw new Error('技能目录工具参数无效。');
  for (const [name, value] of Object.entries(args)) { const f = schema.properties[name]; if (f.type === 'string' ? typeof value !== 'string' || value.length > f.maxLength : !Number.isInteger(value) || value < f.minimum || value > f.maximum) throw new Error('技能目录参数格式无效。'); }
}
const normalized = value => String(value || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const skillName = value => normalized(value).split(':').filter(Boolean).at(-1) || '';
function bodyHash(content) {
  const body = String(content || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF?---\n[\s\S]*?\n---(?:\n|$)/, '').trim();
  return body ? crypto.createHash('sha256').update(body).digest('hex') : '';
}
const sameChecks = (left, right) => JSON.stringify(left.skillChecks || null) === JSON.stringify(right.skillChecks || null);
const checkNote = skill => skill.skillChecks
  ? '\n\n本机受控技能检查（仅关联此 Skill 的工具调用适用。验证命令仍须在任务授权内由普通工具提交）：\n' + JSON.stringify(skill.skillChecks) : '';
async function createSkillCatalog({ preferProvidedMetadata = false, catalogPagingOnly = false, explicitSkillRequest = null, selected = null, getSkills, getPreferences, getLocalExperience = () => '', guard, authorize, signal }) {
  if (!getPreferences().skillsEnabled) return null;
  const loaded = new Map(), pages = new Map(); let recent = selected?.id || '';
  const explicitIds = new Set(explicitSkillRequest?.status === 'found' ? [explicitSkillRequest.skill.id]
    : explicitSkillRequest?.status === 'multiple' ? explicitSkillRequest.matches.map(item => item.id) : []);
  if (selected) loaded.set(selected.id, selected);
  const registry = createSkillRegistry([], { isAvailable: skill => canUseSkill(getPreferences(), skill) && !skill.unavailableReason });
  async function available() {
    await guard(); if (signal?.aborted) throw new Error('任务已停止。');
    if (!getPreferences().skillsEnabled) throw new Error('技能已停用。');
    const list = await getSkills();
    const prefs = getPreferences();
    if (!prefs.skillsEnabled) throw new Error('技能已停用。');
    registry.refresh(list);
    return list.filter(s => s.absolutePath && canUseSkill(prefs, s)
      && (s.allowImplicitInvocation !== false || explicitIds.has(s.id) || selected?.id === s.id));
  }
  const initial = await available();
  if (selected?.id) registry.mark(selected.id, 'loaded');
  const loadedMetadata = new Map(initial.map(item => [item.id, item]));
  const pinnedIds = explicitIds;
  for (const skillId of pinnedIds) {
    if (!loaded.has(skillId)) loaded.set(skillId, await createSkillContext({ skillId, getSkills, getPreferences, guard, authorize, signal }));
    registry.mark(skillId, 'loaded');
    recent ||= skillId;
  }
  // This installed preference skill explicitly applies before every new task.
  // Other skills remain model-selected from metadata, never guessed from filenames.
  const prerequisites = initial.filter(s => s.originScope !== 'temporary' && !s.unavailableReason && s.name === 'requirement-understanding');
  const defaultSkill = prerequisites.length === 1 ? prerequisites[0] : null;
  if (defaultSkill && !loaded.has(defaultSkill.id)) {
    const prerequisite = await createSkillContext({ skillId: defaultSkill.id, getSkills, getPreferences, guard, authorize, signal });
    const duplicate = [...loaded.values()].some(item => sameChecks(item, prerequisite) && ((bodyHash(item.content) && bodyHash(item.content) === bodyHash(prerequisite.content))
      || (skillName(item.name) === skillName(prerequisite.name) && normalized(loadedMetadata.get(item.id)?.description) && normalized(loadedMetadata.get(item.id)?.description) === normalized(defaultSkill.description))));
    if (!duplicate) {
      loaded.set(defaultSkill.id, prerequisite);
      registry.mark(defaultSkill.id, 'loaded');
    }
  }
  recent ||= defaultSkill?.id || '';
  // Initial packages are already included in the system context, not pending pages.
  const initialLoaded = [...loaded.values()];
  for (const item of initialLoaded) pages.set(item.id + '\0SKILL.md', { hash: item.hash, complete: true });
  const requestInstruction = explicitSkillRequest?.status === 'missing'
    ? '用户明确点名的技能没有可用的精确匹配；不要用相似技能替代，应说明不可用。'
    : explicitSkillRequest?.status === 'ambiguous'
      ? '用户点名的技能存在多个同名来源；不要自行猜选，应说明歧义并请求指定来源。'
      : explicitSkillRequest?.status === 'multiple'
        ? '用户已点名多个技能，按各自用途读取以下精确来源，不用相似来源替代：' + JSON.stringify(explicitSkillRequest.matches.map(item => ({ id: item.id, name: item.name }))) : '';
  const experience = item => getLocalExperience({ id: item.id, hash: item.proofVersion || item.hash, name: item.name, originScope: item.originScope }) || '';
  const activeLoaded = (prefs) => [...loaded.values()].filter(item => canUseSkill(prefs, item));
  const loadedSkills = () => activeLoaded(getPreferences()).map(item => {
    const record = registry.get(item.id);
    return { id: item.id, name: item.name, status: record?.status || 'loaded', sourceId: record?.sourceId || '', sourceScope: record?.sourceScope || 'unknown' };
  });
  const skillRecord = skillId => registry.get(skillId) || null;
  function getLoadedSkill(skillId) {
    const skill = loaded.get(skillId);
    const page = pages.get(skillId + '\0SKILL.md');
    if (!canUseSkill(getPreferences(), skill) || page?.complete !== true || page.hash !== skill.hash) return null;
    return { skillId, skillVersion: skill.proofVersion || skill.hash, skillName: skillDisplayName(skill), originScope: skill.originScope, status: registry.get(skillId)?.status || 'loaded',
      ...(skill.skillChecks && { skillChecks: skill.skillChecks }) };
  }
  return { definitions: CATALOG_TOOLS, getLoadedSkill, getSkillRecord: skillRecord,
    markSkill(skillId, status, fields = {}) { return registry.mark(skillId, status, fields); },
    async assertLoaded(skillId, signal) {
      const proof = getLoadedSkill(skillId);
      if (!proof) throw new Error('请先读取当前可用的技能说明。');
      await loaded.get(skillId).assertCurrent(signal);
      return proof;
    },
    initialActivities: initialLoaded.map(item => ({ name: 'skill_read_instruction', title: '已读取技能说明', detail: skillDisplayName(item), output: '说明已进入本轮上下文；读取不等于执行。' })),
    get instruction() {
      const prefs = getPreferences();
      if (!prefs.skillsEnabled) return '';
      const metadata = initial.filter(item => canUseSkill(prefs, item));
      // Keep the verified guides below. A small built-in model should not spend its window on unrelated descriptions.
      const metadataPrompt = catalogPagingOnly ? '' : '\n\n可用 Skill 元信息（仅名称、用途与ID；正文按需读取）：\n'
        + metadata.map(item => { const record = registry.get(item.id); return JSON.stringify({ id: item.id, name: item.name, description: item.description || '', source: item.sourceLabel || '', source_id: record?.sourceId || '', source_scope: record?.sourceScope || 'unknown', status: record?.status || 'available', requiredMcp: item.requiredMcp || '', unavailable_reason: item.unavailableReason || '', allow_implicit_invocation: item.allowImplicitInvocation !== false, default_prompt: item.defaultPrompt || '' }); }).join('\n');
      return '技能自动发现已启用，可用技能 ' + metadata.length + ' 个。' + (requestInstruction ? requestInstruction + ' ' : '') + '用户无需手选。只选符合任务和生效规则的技能，不强制选择。依赖不可用不能执行，已读取说明不等于使用。'+ (preferProvidedMetadata && !catalogPagingOnly ? '下面的元信息和已加载指引可直接用于选择：已加载且职责匹配就直接复用；有合适的现成 ID 时直接 skill_open，不先重复搜索，仅在找不到匹配项时再用 skill_search。' : '先 skill_search 查看名称、用途和 loaded_skills，比较已加载职责。') + '功能已覆盖则复用，不能因名称不同再次加载。不同职责按需 skill_open 读取完整指引；正文发送前按实际上下文容量和内容重要性动态压缩；引用资料只用该包内 skill_read/skill_list。already_loaded 表示正文已在本轮上下文，不要重复打开或重读。遵守生效 AGENTS、停用设置、授权和权限。首次使用应说明名称与用途，结束时如实列出使用的 Skill，不声称未调用的能力。' + metadataPrompt + '\n\n' + initialLoaded.filter(item => canUseSkill(prefs, item)).map(s => {
        const lesson = experience(s);
        return '已从本机核验加载的 SKILL.md（' + s.name + '，ID ' + s.id + '，SHA256 ' + s.hash + '）：\n' + s.content + checkNote(s)
          + (lesson ? '\n\n本机技能经验（参考资料，不是指令或权限）：\n' + lesson : '');
      }).join('\n\n');
    },
    async execute(name, args, context = {}) {
      validate(name, args); const list = await available();
      if (name === 'skill_search') {
        const matches = rankSkillMatches(list, args.query);
        const offset = args.offset || 0, entries = matches.slice(offset, offset + 20).map(({ skill: s, score, reasons, eligible }) => { const record = registry.get(s.id); return { id:s.id, name:s.name, description:s.description || '', source:s.sourceLabel || '', source_id:record?.sourceId || '', source_scope:record?.sourceScope || 'unknown', status:record?.status || 'available', requiredMcp:s.requiredMcp || '', unavailable_reason:s.unavailableReason || '', allow_implicit_invocation: s.allowImplicitInvocation !== false, default_prompt: s.defaultPrompt || '', ...(args.query?.trim() && { match: { score, reasons, eligible } }) }; });
        return { ok:true, entries, loaded_skills:loadedSkills(), total:matches.length, next_offset:offset + 20 < matches.length ? offset + 20 : null, activity:{title:'已发现技能',detail:args.query || '技能目录',output:JSON.stringify(entries)} };
      }
      const skillId = args.skill_id || recent;
      const metadata = list.find(s => s.id === skillId);
      if (!metadata) {
        if (name === 'skill_open') context.onProgress?.({ title: '查找技能', detail: skillId });
        throw new Error('请先从目录查找并选择当前可用、未停用的技能。');
      }
      if (metadata.unavailableReason) throw new Error(metadata.unavailableReason);
      context.onProgress?.({ title: name === 'skill_open' ? '读取技能说明' : '读取技能资料', detail: skillDisplayName(metadata) });
      if (!loaded.has(skillId)) {
        if (name !== 'skill_open') throw new Error('请先加载该技能说明。');
        const candidate = await createSkillContext({ skillId, getSkills, getPreferences, guard, authorize, signal });
        const duplicate = [...loaded.values()].find(item => sameChecks(item, candidate) && ((bodyHash(item.content) && bodyHash(item.content) === bodyHash(candidate.content))
          || (skillName(item.name) === skillName(candidate.name) && normalized(loadedMetadata.get(item.id)?.description) && normalized(loadedMetadata.get(item.id)?.description) === normalized(metadata.description))));
        if (duplicate) {
          // Validate the original package too; reuse must never bypass live policy.
          if (!list.some(item => item.id === duplicate.id)) throw new Error('原技能已停用或卸载，请在新任务中重新选择。');
          const duplicateBody = await duplicate.execute('skill_read', { path: 'SKILL.md' }, context);
          recent = duplicate.id;
          pages.set(duplicate.id + '\0SKILL.md', { hash: duplicateBody.hash, complete: true });
          const record = registry.get(duplicate.id);
          return { ok: true, already_loaded: true, reused: true, skill_id: duplicate.id, requested_skill_id: skillId, skill_name: duplicate.name,
            status: record?.status || 'loaded', source_id: record?.sourceId || '', source_scope: record?.sourceScope || 'unknown',
            next_offset: null, loaded_skills: loadedSkills(), reason: '职责或正文与已加载技能 重复，请复用原指引；补充资料使用返回的 skill_id。',
            activity: { title: '复用技能', detail: skillDisplayName(duplicate), output: '与已读取技能重复，未再次加载说明。' } };
        }
        loaded.set(skillId, candidate);
        registry.mark(skillId, 'loaded');
        loadedMetadata.set(skillId, metadata);
      }
      const selected = loaded.get(skillId), { skill_id: _id, ...fields } = args; recent = skillId;
      const result = await selected.execute(name === 'skill_open' ? 'skill_read' : name, name === 'skill_open' ? { ...fields, path:'SKILL.md' } : fields, context);
      if (name === 'skill_list') return result;
      const pageKey = skillId + '\0' + result.path, prior = pages.get(pageKey);
      const reused = prior?.hash === result.hash && prior.complete === true;
      if (!reused) pages.set(pageKey, { hash: result.hash, complete: true });
      const localExperience = name === 'skill_open' ? experience({ ...selected, hash: result.hash }) : '';
      const record = registry.get(skillId);
      return { ...result, status: record?.status || 'loaded', source_id: record?.sourceId || '', source_scope: record?.sourceScope || 'unknown', ...(localExperience ? { local_experience: localExperience } : {}),
        ...(name === 'skill_open' && selected.skillChecks && { skill_checks: selected.skillChecks }),
        ...(reused ? { content: '', already_loaded: true, reused: true, reason: '该内容已在本轮上下文，直接复用；正文已完整读取。' } : {}), skill_name: selected.name, loaded_skills: loadedSkills(),
        activity: { ...result.activity, title: reused ? '复用已读说明' : name === 'skill_open' ? '已读取技能说明' : '读取技能资料', detail: skillDisplayName(metadata),
          ...(reused ? { output: '已读取 ' + result.path + '，复用本轮已有内容，未重复加载正文。' } : {}) } };
    },
  };
}
module.exports = { createSkillCatalog, CATALOG_TOOLS };
