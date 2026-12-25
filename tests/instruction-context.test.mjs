import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {createInstructionContext}=require('../electron/instruction-context.cjs');
const {createAgentTools}=require('../electron/agent-tools.cjs');
async function fixture(t){const base=await fs.mkdtemp(path.join(os.tmpdir(),'scodex-instructions-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));const root=path.join(base,'project'),global=path.join(base,'personal');await fs.mkdir(root);await fs.mkdir(global);return{base,root,global};}
test('personal, ancestor and project instructions preserve full text, order and provenance',async t=>{
 const f=await fixture(t),long='中文规则。'.repeat(6500)+'TAIL-RULE';
 await fs.writeFile(path.join(f.global,'AGENTS.md'),'PERSONAL');await fs.writeFile(path.join(f.base,'AGENTS.md'),'ANCESTOR');await fs.writeFile(path.join(f.root,'AGENTS.md'),long);
 await fs.writeFile(path.join(f.base,'.git'),'gitdir: example');
 const c=await createInstructionContext({workspaceRoot:f.root,scodexRoot:f.global});
 assert.deepEqual(c.entries.map(e=>e.scope),['personal','ancestor','project']);assert.equal(c.entries[2].content,long);assert.ok(c.content.endsWith('TAIL-RULE'));assert.ok(c.entries.every(e=>/^[a-f0-9]{64}$/.test(e.hash)));await c.assertCurrent();
});
test('changed, removed and newly created effective rules stop an active request',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'AGENTS.md'),'original');let c=await createInstructionContext({workspaceRoot:f.root});
 await fs.writeFile(path.join(f.root,'AGENTS.md'),'changed');await assert.rejects(c.assertCurrent(),/已变化/);
 c=await createInstructionContext({workspaceRoot:f.root});await fs.unlink(path.join(f.root,'AGENTS.md'));await assert.rejects(c.assertCurrent(),/已变化/);
 await fs.writeFile(path.join(f.base,'.git'),'gitdir: example');
 c=await createInstructionContext({workspaceRoot:f.root});await fs.writeFile(path.join(f.base,'AGENTS.md'),'new ancestor');await assert.rejects(c.assertCurrent(),/已变化/);
});
test('invalid or junction instructions fail clearly while long rules remain intact',async t=>{
 const f=await fixture(t),file=path.join(f.root,'AGENTS.md');
 for(const bytes of [Buffer.from([255]),Buffer.from([0])]){await fs.writeFile(file,bytes);await assert.rejects(createInstructionContext({workspaceRoot:f.root}),/UTF-8|二进制/);}
 const long='规则'.repeat(70000);await fs.writeFile(file,long);const loaded=await createInstructionContext({workspaceRoot:f.root});assert.equal(loaded.entries[0].content,long);
 await fs.unlink(file);await fs.writeFile(path.join(f.global,'AGENTS.md'),'outside');await fs.symlink(path.join(f.global,'AGENTS.md'),file,'file').catch(async()=>{await fs.symlink(f.global,path.join(f.root,'linked'),'junction');});
 if(await fs.lstat(file).catch(()=>null))await assert.rejects(createInstructionContext({workspaceRoot:f.root}),/链接|联接/);else await assert.rejects(createInstructionContext({workspaceRoot:path.join(f.root,'linked')}),/链接|联接/);
});
test('preloaded rules are not repeated and new scoped rules precede effects',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'AGENTS.md'),'ROOT');await fs.mkdir(path.join(f.root,'nested'));await fs.writeFile(path.join(f.root,'nested','AGENTS.md'),'SCOPED');await fs.writeFile(path.join(f.root,'nested','a.txt'),'before');
 const c=await createInstructionContext({workspaceRoot:f.root}),tools=createAgentTools({workspaceRoot:f.root,instructionsPreloaded:c.entries});
 const read=await tools.execute('read_file',{path:'nested/a.txt'});assert.deepEqual(read.instructions.map(r=>r.content),['SCOPED']);
 assert.equal((await tools.execute('read_file',{path:'nested/a.txt'})).instructions.length,0);
 await fs.writeFile(path.join(f.root,'nested','AGENTS.md'),'NEW-SCOPED');const args={path:'nested/a.txt',content:'after',expected_hash:read.hash};
 const blocked=await tools.execute('write_file',args);assert.equal(blocked.ok,false);assert.equal(blocked.instructions[0].content,'NEW-SCOPED');assert.equal(await fs.readFile(path.join(f.root,'nested/a.txt'),'utf8'),'before');
 assert.equal((await tools.execute('write_file',args)).ok,true);
});
test('new-file writes and nested commands load undisclosed rules without invoking authorization or shell',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.root,'nested'));await fs.writeFile(path.join(f.root,'nested','AGENTS.md'),'FIRST');let authorized=0,launched=0;
 const tools=createAgentTools({workspaceRoot:f.root,fullAccess:true,authorize:async()=>{authorized++;},commandCapture:async()=>{launched++;return {exitCode:0};}});
 const first=await tools.execute('write_file',{path:'nested/new.txt',content:'ok',expected_hash:'new'});assert.equal(first.ok,false);assert.equal(authorized,0);
 await fs.writeFile(path.join(f.root,'nested','AGENTS.md'),'SECOND');const command=await tools.execute('run_command',{cwd:'nested',command:'Write-Output ok'});assert.equal(command.ok,false);assert.equal(launched,0);assert.equal(authorized,0);
});
test('assigned-file agents inherit only applicable rules and keep other file reads denied',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'AGENTS.md'),'INHERITED');await fs.writeFile(path.join(f.root,'assigned.txt'),'allowed');await fs.writeFile(path.join(f.root,'other.txt'),'private');
 const tools=createAgentTools({workspaceRoot:f.root,allowedPaths:['assigned.txt']});const read=await tools.execute('read_file',{path:'assigned.txt'});assert.equal(read.instructions[0].content,'INHERITED');await assert.rejects(tools.execute('read_file',{path:'other.txt'}),/分配范围/);
});

test('non-empty overrides shadow ordinary guidance at personal and project scopes',async t=>{
 const f=await fixture(t);
 for(const dir of [f.global,f.root]){await fs.writeFile(path.join(dir,'AGENTS.md'),'SHADOWED');await fs.writeFile(path.join(dir,'AGENTS.override.md'),'OVERRIDE-'+path.basename(dir));}
 const c=await createInstructionContext({workspaceRoot:f.root,scodexRoot:f.global});
 assert.deepEqual(c.entries.map(e=>path.basename(e.path)),['AGENTS.override.md','AGENTS.override.md']);assert.ok(!c.content.includes('SHADOWED'));await c.assertCurrent();
 await fs.writeFile(path.join(f.root,'AGENTS.override.md'),'CHANGED');await assert.rejects(c.assertCurrent(),/已变化/);
});
test('empty override falls back and appearance of a new override invalidates an active request',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'AGENTS.md'),'BASE');await fs.writeFile(path.join(f.root,'AGENTS.override.md'),'  \n');
 let c=await createInstructionContext({workspaceRoot:f.root});assert.equal(c.entries.at(-1).content,'BASE');
 await fs.writeFile(path.join(f.root,'AGENTS.override.md'),'NEW');await assert.rejects(c.assertCurrent(),/已变化/);
 await fs.unlink(path.join(f.root,'AGENTS.override.md'));c=await createInstructionContext({workspaceRoot:f.root});await fs.writeFile(path.join(f.root,'AGENTS.override.md'),'ADDED');await assert.rejects(c.assertCurrent(),/已变化/);
});
test('nested override disclosure blocks effects and repeats only when effective rules change',async t=>{
 const f=await fixture(t);const dir=path.join(f.root,'nested');await fs.mkdir(dir);await fs.writeFile(path.join(dir,'AGENTS.md'),'IGNORED');await fs.writeFile(path.join(dir,'AGENTS.override.md'),'SCOPED-OVERRIDE');
 const tools=createAgentTools({workspaceRoot:f.root});const args={path:'nested/new.txt',content:'verified',expected_hash:'new'};
 const first=await tools.execute('write_file',args);assert.equal(first.requires_instruction_review,true);assert.deepEqual(first.instructions.map(r=>r.content),['SCOPED-OVERRIDE']);await assert.rejects(fs.stat(path.join(dir,'new.txt')),/ENOENT/);
 assert.equal((await tools.execute('write_file',args)).ok,true);
 await fs.unlink(path.join(dir,'AGENTS.override.md'));const command=await tools.execute('run_command',{cwd:'nested',command:'Write-Output ok'});assert.equal(command.requires_instruction_review,true);assert.equal(command.instructions[0].content,'IGNORED');
});


test('instruction context reports whether rules actually entered the context', async t => {
  const { root: workspaceRoot, global: scodexRoot } = await fixture(t);
  assert.equal((await createInstructionContext({ workspaceRoot, scodexRoot })).ruleStatus, 'empty');
  await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'WORKSPACE RULE');
  assert.equal((await createInstructionContext({ workspaceRoot, scodexRoot })).ruleStatus, 'loaded');
});

test('uses Scodex home alone without workspace and does not promote handoffs or reference rules', async t => {
  const f = await fixture(t), reference = path.join(f.base, 'codex-reference');
  await fs.mkdir(reference);
  await fs.writeFile(path.join(reference, 'AGENTS.override.md'), 'CODEX-ONLY');
  await fs.writeFile(path.join(f.global, 'AGENTS.md'), 'SCODEX-ONLY');
  await fs.writeFile(path.join(f.root, 'AGENTS.md'), 'WORKSPACE');
  await fs.writeFile(path.join(f.global, 'HANDOFF.md'), 'HANDOFF-DATA');
  const context = await createInstructionContext({ scodexRoot: f.global, referenceHome: reference });
  assert.deepEqual(context.entries.map(entry => entry.content), ['SCODEX-ONLY']);
  assert.doesNotMatch(context.content, /\bCODEX-ONLY\b|WORKSPACE|HANDOFF-DATA/);
  await fs.writeFile(path.join(f.global, 'HANDOFF.md'), 'changed handoff');
  await context.assertCurrent();
});

test('nearest repository boundary stops unrelated parent rules; non-repositories use their selected folder', async t => {
  const f = await fixture(t), inner = path.join(f.root, 'inner');
  await fs.mkdir(inner);
  for (const [dir, text] of [[f.base, 'OUTER'], [f.root, 'ROOT'], [inner, 'INNER']]) await fs.writeFile(path.join(dir, 'AGENTS.md'), text);
  const read = async () => (await createInstructionContext({ workspaceRoot: inner })).entries.map(entry => entry.content);
  assert.deepEqual(await read(), ['INNER']);
  await fs.mkdir(path.join(f.root, '.git'));
  assert.deepEqual(await read(), ['ROOT', 'INNER']);
  await fs.writeFile(path.join(inner, '.git'), 'gitdir: another-worktree');
  assert.deepEqual(await read(), ['INNER']);
});


test('explicit personal rule source is read-only, lowest priority, and changes invalidate the turn', async t => {
  const { base, root: workspaceRoot, global: scodexRoot } = await fixture(t);
  const file = path.join(base, 'AGENTS.md');
  await fs.writeFile(file, '明示个人规则');
  await fs.writeFile(path.join(scodexRoot, 'AGENTS.md'), '唯一工作台正文');
  await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), '唯一项目正文');
  let enabled = file;
  const disabled = await createInstructionContext({ workspaceRoot, scodexRoot });
  assert.equal(disabled.content.includes('明示个人规则'), false);
  const context = await createInstructionContext({ workspaceRoot, scodexRoot, personalRulesFile: file, getPersonalRulesFile: () => enabled });
  assert.deepEqual(context.entries.map(entry => entry.scope), ['codex-personal', 'personal', 'project']);
  assert.ok(context.content.indexOf('明示个人规则') < context.content.indexOf('唯一工作台正文'));
  assert.ok(context.content.indexOf('唯一工作台正文') < context.content.indexOf('唯一项目正文'));
  enabled = '';
  await assert.rejects(context.assertCurrent(), /个人规则.*变化/);
  enabled = file;
  await fs.writeFile(file, '修改后的个人规则');
  await assert.rejects(context.assertCurrent(), /生效 AGENTS\.md 已变化.*已暂停/);
});

test('a Scodex home that equals the workspace is classified as the project rule source', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, 'AGENTS.md'), 'PROJECT-ROOT');
  const context = await createInstructionContext({ workspaceRoot: f.root, scodexRoot: f.root });
  assert.deepEqual(context.entries.map(entry => entry.scope), ['project']);
  assert.equal(context.registry.describe()[0].scopeLabel, '当前项目规则');
  assert.match(context.fingerprint, /^[a-f0-9]{64}$/);
});

test('identical rule bodies load once at their last scope while every source stays guarded', async t => {
  const f = await fixture(t);
  const personal = path.join(f.base, 'AGENTS.md');
  const project = path.join(f.root, 'AGENTS.md');
  await fs.writeFile(personal, '同文唯一正文');
  await fs.writeFile(project, '同文唯一正文');
  await fs.writeFile(path.join(f.global, 'AGENTS.md'), '中间作用域');
  const context = await createInstructionContext({ workspaceRoot: f.root, scodexRoot: f.global, personalRulesFile: personal });
  assert.equal(context.entries.length, 3);
  assert.equal(context.content.split('同文唯一正文').length - 1, 1);
  assert.ok(context.content.indexOf('中间作用域') < context.content.indexOf('同文唯一正文'));
  assert.equal(context.registry.describe()[0].bodySource, project);
  assert.equal(context.registry.describe()[0].sharedBody, true);
  await fs.writeFile(personal, '变化后的个人正文');
  await assert.rejects(context.assertCurrent(), /已变化/);
  const reloaded = await createInstructionContext({ workspaceRoot: f.root, personalRulesFile: personal });
  assert.match(reloaded.content, /变化后的个人正文/);
  assert.match(reloaded.content, /同文唯一正文/);
});
