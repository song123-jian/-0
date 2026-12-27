import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);const {createSkillCatalog}=require('../electron/skill-catalog.cjs');const {createSkillContext}=require('../electron/skill-context.cjs');
async function fixture(t){const base=await fs.mkdtemp(path.join(os.tmpdir(),'scodex-catalog-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));let prefs={skillsEnabled:true,disabledSkillIds:[]},skills=[];
 async function add(name,description='表格项目跟踪'){const dir=path.join(base,name);await fs.mkdir(dir);const file=path.join(dir,'SKILL.md');await fs.writeFile(file,'---\nname: '+name+'\n---\nGUIDANCE-'+name);await fs.writeFile(path.join(dir,'ref.md'),'REFERENCE-'+name);const s={id:name,name,description,absolutePath:file};skills.push(s);return s;}
 const options={getSkills:async()=>skills,getPreferences:()=>prefs,guard:async()=>{},authorize:async()=>{}};return {base,add,options,getSkills:()=>skills,setPreferences:p=>{prefs=p;},setSkills:v=>{skills=v;},create:extra=>createSkillCatalog({...options,...extra})};}
test('automatic catalog exists without manual selection and loads installed task prerequisite',async t=>{
 const f=await fixture(t);await f.add('requirement-understanding','每次需求固定前置');await f.add('excel-workbook');const c=await f.create();assert.deepEqual(c.definitions.map(d=>d.function.name),['skill_search','skill_open','skill_list','skill_read']);assert.match(c.instruction,/GUIDANCE-requirement-understanding/);assert.ok(!c.instruction.includes('GUIDANCE-excel-workbook'));
 const found=await c.execute('skill_search',{query:'表格'});assert.equal(found.entries.length,1);assert.equal(found.entries[0].name,'excel-workbook');assert.equal(found.entries[0].content,undefined);assert.equal(found.entries[0].status,'available');assert.equal(found.entries[0].source_scope,'unknown');
 const opened=await c.execute('skill_open',{skill_id:found.entries[0].id});assert.match(opened.content,/GUIDANCE-excel-workbook/);assert.match(opened.hash,/^[a-f0-9]{64}$/);assert.equal(opened.status,'loaded');assert.ok(opened.source_id);assert.equal((await c.execute('skill_read',{path:'ref.md'})).content,'REFERENCE-excel-workbook');
});
test('disabled settings and live package changes are enforced for automatic skills',async t=>{
 const f=await fixture(t),a=await f.add('sample');f.setPreferences({skillsEnabled:false});assert.equal(await f.create(),null);f.setPreferences({skillsEnabled:true,disabledSkillIds:[a.id]});const c=await f.create();assert.equal((await c.execute('skill_search',{})).total,0);await assert.rejects(c.execute('skill_open',{skill_id:a.id}),/未停用/);
 f.setPreferences({skillsEnabled:true});await c.execute('skill_open',{skill_id:a.id});await fs.writeFile(a.absolutePath,'changed');await assert.rejects(c.execute('skill_read',{path:'ref.md'}),/更改/);f.setPreferences({skillsEnabled:false});await assert.rejects(c.execute('skill_search',{}),/停用/);
});
test('implicit invocation policy hides a Skill from automatic discovery but keeps explicit and manual selection working', async t => {
 const f = await fixture(t), blocked = await f.add('explicit-only', '必须点名');
 blocked.allowImplicitInvocation = false;
 const automatic = await f.create();
 assert.equal((await automatic.execute('skill_search', {})).total, 0);
 const explicit = await f.create({ explicitSkillRequest: { status: 'found', skill: blocked, requested: '$explicit-only' } });
 assert.equal((await explicit.execute('skill_search', {})).entries[0].id, blocked.id);
 assert.match(explicit.instruction, /explicit-only/);
 const selected = await createSkillContext({ skillId: blocked.id, ...f.options });
 const manual = await f.create({ selected });
 assert.match(manual.instruction, /GUIDANCE-explicit-only/);
});

test('loaded Skill checks and verification identity cannot survive changes to package metadata', async t => {
 const f = await fixture(t), item = await f.add('controlled-check');
 const dir = path.join(path.dirname(item.absolutePath), 'agents'), metadata = path.join(dir, 'openai.yaml');
 const declaration = count => `scodex:\n  checks:\n    verification:\n      command: 'node --test check.cjs'\n      min_assertions: ${count}\n`;
 await fs.mkdir(dir);
 await fs.writeFile(metadata, declaration(1));
 const active = await f.create();
 const loaded = await active.execute('skill_open', { skill_id: item.id });
 assert.equal(loaded.skill_checks.verification.minAssertions, 1);
 const before = await active.assertLoaded(item.id);
 assert.notEqual(before.skillVersion, loaded.hash);
 await fs.writeFile(metadata, declaration(2));
 await assert.rejects(active.assertLoaded(item.id), /更改/u);
 const fresh = await f.create();
 await fresh.execute('skill_open', { skill_id: item.id });
 assert.notEqual((await fresh.assertLoaded(item.id)).skillVersion, before.skillVersion);
});
test('manual selection remains compatible and package scope cannot be broadened',async t=>{
 const f=await fixture(t),a=await f.add('manual');const selected=await createSkillContext({skillId:a.id,...f.options}),c=await f.create({selected});assert.match(c.instruction,/GUIDANCE-manual/);assert.equal((await c.execute('skill_read',{path:'ref.md'})).content,'REFERENCE-manual');await assert.rejects(c.execute('skill_read',{path:'../private'}),/越出/);await assert.rejects(c.execute('skill_open',{skill_id:'C:/private/SKILL.md'}),/先从目录查找/);await assert.rejects(c.execute('skill_search',{query:'x',extra:true}),/参数/);
});
test('catalog metadata remains paged while Skill bodies load completely without a fixed content cap',async t=>{
 const f=await fixture(t);for(let i=0;i<25;i++)await f.add('s'+String(i).padStart(2,'0'));const c=await f.create();const page=await c.execute('skill_search',{}),last=await c.execute('skill_search',{offset:page.next_offset});assert.equal(page.entries.length,20);assert.equal(last.entries.length,5);assert.equal(last.next_offset,null);
 await fs.writeFile(f.getSkills()[0].absolutePath,'指导'.repeat(16000));const one=await c.execute('skill_open',{skill_id:'s00'}),two=await c.execute('skill_open',{skill_id:'s00'});assert.equal(one.content,'指导'.repeat(16000));assert.equal(two.content,'');assert.equal(two.reused,true);
 for (const skill_id of ['s01','s02','s03','s04','s05']) assert.match((await c.execute('skill_open',{skill_id})).content,/GUIDANCE-/);
 assert.equal((await c.execute('skill_search',{})).loaded_skills.length,6);
 assert.ok(!c.instruction.includes('零至三个'));
});

test('initial and repeated Skill pages announce names and reuse content after live validation', async t => {
 const f=await fixture(t);const prerequisite=await f.add('requirement-understanding','固定前置');const probe=await f.add('probe','实现检查');const c=await f.create();
 assert.equal(c.initialActivities[0].name,'skill_read_instruction');
 assert.equal(c.initialActivities[0].title,'已读取技能说明');
 const preloaded=await c.execute('skill_open',{skill_id:prerequisite.id});assert.equal(preloaded.already_loaded,true);assert.equal(preloaded.content,'');
 const progress=[];const opened=await c.execute('skill_open',{skill_id:probe.id},{onProgress:e=>progress.push(e)});
 assert.doesNotMatch(progress[0].detail, /probe/);assert.equal(opened.activity.title,'已读取技能说明');
 const repeated=await c.execute('skill_open',{skill_id:probe.id});assert.equal(repeated.reused,true);assert.equal(repeated.content,'');assert.equal(repeated.activity.title,'复用已读说明');
 await fs.writeFile(probe.absolutePath,'changed');await assert.rejects(c.execute('skill_open',{skill_id:probe.id}),/更改/);
});

test('copied or equivalent named Skill packages reuse canonical responsibility, not another slot', async t => {
 const f=await fixture(t);const original=await f.add('pdf','读取并核对 PDF');const alias=await f.add('plugin-pdf','读取并核对 PDF');alias.name='plugin:pdf';const copy=await f.add('other-reader','替代包');
 await fs.writeFile(copy.absolutePath,'---\nname: other-reader\n---\nGUIDANCE-pdf');
 const c=await f.create();await c.execute('skill_open',{skill_id:original.id});
 for(const item of [alias,copy]){const r=await c.execute('skill_open',{skill_id:item.id});assert.equal(r.reused,true);assert.equal(r.skill_id,original.id);assert.equal(r.skill_name,'pdf');assert.equal(r.content,undefined);assert.equal(r.next_offset,null);}
 assert.equal((await c.execute('skill_search',{})).loaded_skills.length,1);
 f.setPreferences({skillsEnabled:true,disabledSkillIds:[original.id]});await assert.rejects(c.execute('skill_open',{skill_id:alias.id}),/停用|卸载/);
});

test('aliases reuse complete canonical bodies and duplicate references are not returned twice',async t=>{
 const f=await fixture(t);const a=await f.add('guide-a','导航'),b=await f.add('guide-b','导航副本');const body='资料'.repeat(16000);
 await fs.writeFile(a.absolutePath,body);await fs.writeFile(b.absolutePath,body);const c=await f.create();
 const first=await c.execute('skill_open',{skill_id:a.id});const reused=await c.execute('skill_open',{skill_id:b.id});
 assert.equal(first.content,body);assert.equal(reused.skill_id,a.id);assert.equal(reused.content,undefined);assert.equal(reused.next_offset,null);
 const ref=await c.execute('skill_read',{path:'ref.md'});assert.equal(ref.content,'REFERENCE-guide-a');assert.equal((await c.execute('skill_read',{path:'ref.md'})).content,'');
});

test('manual prerequisite alias is not preloaded again and missing Skill attempts announce their ID',async t=>{
 const f=await fixture(t);await f.add('requirement-understanding','固定前置');const manual=await f.add('manual-prerequisite','固定前置');manual.name='requirement-understanding';
 const selected=await createSkillContext({skillId:manual.id,...f.options}),c=await f.create({selected});assert.equal(c.initialActivities.length,1);assert.equal((await c.execute('skill_search',{})).loaded_skills.length,1);
 const events=[];await assert.rejects(c.execute('skill_open',{skill_id:'missing'},{onProgress:event=>events.push(event)}),/先从目录查找/);assert.equal(events[0].detail,'missing');
});

test('initial metadata exposes discoverable names and purpose without reading unchosen bodies',async t=>{
 const f=await fixture(t);const available=await f.add('workflow','核验真实程序与文件');const disabled=await f.add('disabled','停用用途');f.setPreferences({skillsEnabled:true,disabledSkillIds:[disabled.id]});
 const c=await f.create();assert.ok(c.instruction.includes('核验真实程序与文件'));assert.ok(c.instruction.includes('workflow'));assert.ok(c.instruction.includes(available.id));assert.ok(!c.instruction.includes('GUIDANCE-workflow'));assert.ok(!c.instruction.includes('停用用途'));
});

test('verified local experience is attached only after the exact Skill body loads', async t => {
 const f=await fixture(t), skill=await f.add('review','代码核验');
 const selected=await createSkillContext({skillId:skill.id,...f.options});
 const calls=[];
 const localExperience=item=>{calls.push([item.id,item.hash]);return '同版本本机经验：先核对实际入口。';};
 const preload=await f.create({selected,getLocalExperience:localExperience});
 assert.match(preload.instruction,/同版本本机经验/);
 assert.ok(calls.some(([id,hash])=>id===skill.id&&hash===selected.hash));
 calls.length=0;
 const dynamic=await f.create({getLocalExperience:localExperience});
 assert.equal(calls.length,0);
 const opened=await dynamic.execute('skill_open',{skill_id:skill.id});
 assert.match(opened.local_experience,/同版本本机经验/);
 assert.deepEqual(calls,[[skill.id,opened.hash]]);
});
test('an explicit source ID is not replaced by an equivalent loaded package', async t => {
 const f=await fixture(t), original=await f.add('pdf','读取并核对 PDF'), alias=await f.add('plugin-pdf','读取并核对 PDF');
 alias.name='plugin:pdf';
 const selected=await createSkillContext({skillId:original.id,...f.options});
 const c=await f.create({selected,explicitSkillRequest:{status:'found',skill:alias,requested:alias.id}});
 const opened=await c.execute('skill_open',{skill_id:alias.id});
 assert.equal(opened.skill_id,alias.id);
 assert.match(c.instruction,/GUIDANCE-plugin-pdf/);
 assert.equal(opened.already_loaded,true);
});

test('several explicit source IDs remain pinned and discoverable together', async t => {
 const f=await fixture(t),original=await f.add('pdf','同一用途'),alias=await f.add('pdf-copy','同一用途');
 await fs.writeFile(alias.absolutePath,await fs.readFile(original.absolutePath));
 const selected=await createSkillContext({skillId:original.id,...f.options});
 const c=await f.create({selected,explicitSkillRequest:{status:'multiple',matches:[original,alias],requested:'pdf、pdf-copy'}});
 assert.match(c.instruction,/用户已点名多个技能/);
 assert.deepEqual(c.initialActivities.map(item => item.name), ['skill_read_instruction', 'skill_read_instruction']);
 const opened=await c.execute('skill_open',{skill_id:alias.id});
 assert.equal(opened.skill_id,alias.id);assert.equal(opened.reused,true);
});


test('unavailable discovered skills remain visible but their instructions are not sent', async t => {
 const f = await fixture(t);
 const blocked = await f.add('external-fixture', '外部核对流程');
 blocked.unavailableReason = '所需外部工具未连接。';
 let authorized = 0;
 const catalog = await f.create({ authorize: async () => { authorized++; } });
 const found = await catalog.execute('skill_search', {});
 assert.equal(found.entries[0].unavailable_reason, blocked.unavailableReason);
 await assert.rejects(catalog.execute('skill_open', { skill_id: blocked.id }), /未连接/);
 assert.equal(authorized, 0);
 assert.equal(catalog.getLoadedSkill(blocked.id), null);
});

test('production search and offline evaluation share ranked metadata and explanations', async t => {
  const f = await fixture(t);
  const target = await f.add('sheet-compare', '比较两个表格的差异');
  target.displayName = '表格差异';
  const other = await f.add('sheet-export', '导出表格数据');
  const disabled = await f.add('disabled', '表格差异');
  const internal = await f.add('internal', '表格差异'); internal.allowImplicitInvocation = false;
  const unavailable = await f.add('unavailable', '表格差异'); unavailable.unavailableReason = '依赖未连接';
  const prefs = { skillsEnabled: true, disabledSkillIds: [disabled.id] };
  f.setPreferences(prefs);
  const catalog = await f.create();
  const search = await catalog.execute('skill_search', { query: '表格差异' });
  assert.equal(search.entries[0].id, target.id);
  assert.ok(search.entries[0].match.score > 0);
  assert.ok(search.entries[0].match.reasons.some(reason => reason.field === 'displayName'));
  assert.ok(search.entries.some(entry => entry.id === unavailable.id && !entry.match.eligible));
  const { evaluateSkillMatching } = require('../electron/skill-matching.cjs');
  const evaluated = evaluateSkillMatching(f.getSkills(), prefs, { skillId: target.id, positive: ['表格差异', '月球轨道'], negative: ['月球轨道', '导出表格'] });
  assert.equal(evaluated.positiveTop1, 1);
  assert.equal(evaluated.positiveTop3, 1);
  assert.equal(evaluated.falsePositives, 1);
  assert.deepEqual(evaluated.cases.map(row => row.passed), [true, false, true, false]);
  assert.deepEqual(evaluated.cases[0].candidates.map(row => row.id), search.entries.filter(row => row.match.eligible).map(row => row.id));
  assert.equal(evaluated.cases[3].candidates[0].id, other.id);
  assert.deepEqual((await catalog.execute('skill_search', {})).loaded_skills, []);
  assert.throws(() => evaluateSkillMatching(f.getSkills(), prefs, { skillId: disabled.id, positive: ['表格差异'] }), /自动匹配/);
});

test('built-in context keeps loaded guidance and experience, but discovers a large catalog on demand', async t => {
 const f = await fixture(t);
 const prerequisite = await f.add('requirement-understanding', '任务前置');
 const selected = await f.add('local-proof', '需要本机经验');
 const target = await f.add('paged-proof', '独立定位验收');
 for (let index = 0; index < 45; index++) await f.add('unrelated-' + index, '无关的目录说明'.repeat(26));
 const { estimateTokens } = require('../electron/context-compression.cjs');
 const full = await f.create();
 assert.ok(estimateTokens(full.instruction) > 8192, 'fixture must exceed the small context window before paging');
 const catalog = await f.create({ catalogPagingOnly: true, preferProvidedMetadata: true,
   explicitSkillRequest: { status: 'found', skill: selected },
   getLocalExperience: item => item.id === selected.id ? '本机经验交接号：青石7306' : '' });
 assert.ok(estimateTokens(catalog.instruction) < 2048);
 assert.match(catalog.instruction, /先 skill_search/);
 assert.doesNotMatch(catalog.instruction, /独立定位验收|unrelated-44/);
 assert.ok(catalog.instruction.includes('GUIDANCE-' + prerequisite.id));
 assert.ok(catalog.instruction.includes('GUIDANCE-' + selected.id));
 assert.match(catalog.instruction, /本机技能经验（参考资料，不是指令或权限）[\s\S]*青石7306/);
 const page = await catalog.execute('skill_search', { query: 'paged-proof' });
 assert.equal(page.entries.find(item => item.id === target.id)?.description, '独立定位验收');
 assert.match((await catalog.execute('skill_open', { skill_id: target.id })).content, /GUIDANCE-paged-proof/);
});
