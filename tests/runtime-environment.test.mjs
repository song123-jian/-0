import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { CATALOG, createWorkspaceTools } = createRequire(import.meta.url)('../electron/workspace-tools.cjs');
const { createRuntimeEnvironment, detectRuntimeEnvironment, findExecutable, probe, DEFINITIONS } = createRequire(import.meta.url)('../electron/runtime-environment.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-environment-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const active = { runtime: root, nodeDirectory: path.join(root, 'node'), pythonDirectory: path.join(root, 'python'), gitDirectory: path.join(root, 'git') };
  for (const file of ['node/node.exe', 'node/node_modules/npm/bin/npm-cli.js', 'python/python.exe', 'git/git.exe', 'system/node.exe', 'system/node_modules/npm/bin/npm-cli.js', 'system/python.exe', 'system/git.exe', 'windows/System32/WindowsPowerShell/v1.0/powershell.exe', 'windows/System32/cmd.exe']) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), '');
  }
  const environment = { PATH: path.join(root, 'system'), SystemRoot: path.join(root, 'windows') };
  const runCommand = async (file, args, options) => {
    assert.equal(options.timeoutMs, 10_000);
    if (args.includes('ver')) return 'Microsoft Windows [Version 10.0.26300.0]';
    if (file.endsWith('powershell.exe')) return '5.1.26100.1';
    if (args.includes('pip')) return `pip ${CATALOG.pip.version} from local`;
    if (args[0]?.endsWith('npm-cli.js')) return '11.6.1';
    if (file.endsWith('node.exe')) return 'v' + CATALOG.node.version;
    if (file.endsWith('python.exe')) return 'Python ' + CATALOG.python.version;
    if (file.endsWith('git.exe')) return 'git version ' + CATALOG.git.version;
    throw Error('Unexpected command');
  };
  const context = { tools: { diagnosticPaths: async () => active }, environment, runCommand };
  return { root, active, environment, runCommand, context };
}

test('actual command probes produce individual paths, versions and active source', async t => {
  const { context, active } = await fixture(t);
  const report = await detectRuntimeEnvironment(context);
  assert.equal(report.ok, true); assert.equal(report.items.length, 6); assert.equal(report.repairableCount, 0);
  assert.equal(report.managedDirectory, active.runtime);
  for (const item of report.items.slice(0,5)) { assert.equal(item.source, 'scodex'); assert.equal(item.status, 'ready'); assert.ok(item.version); }
  const system = await detectRuntimeEnvironment({ ...context, enabled: false, terminalShell: 'cmd' });
  assert.equal(system.ok, true); assert.equal(system.items[0].source, 'system'); assert.equal(system.items[5].name, '命令提示符');
});

test('missing npm, Python and Git do not hide healthy managed Node or system tools', async t => {
  const { context, active } = await fixture(t);
  await fs.unlink(path.join(active.nodeDirectory, 'node_modules/npm/bin/npm-cli.js'));
  await fs.unlink(path.join(active.pythonDirectory, 'python.exe')); await fs.unlink(path.join(active.gitDirectory, 'git.exe'));
  const report = await detectRuntimeEnvironment(context);
  assert.equal(report.items[0].status, 'ready');
  assert.deepEqual(report.items.slice(1,5).map(x => x.status), ['missing','missing','missing','missing']);
  assert.equal(report.repairableCount, 4); assert.equal(report.missing, 4);
  assert.equal((await detectRuntimeEnvironment({ ...context, enabled: false })).ok, true);
});

test('old versions, invalid version output and failed commands remain distinct', async t => {
  const { context, runCommand } = await fixture(t);
  const report = await detectRuntimeEnvironment({ ...context, runCommand: async (file,args,options) => {
    if (file.endsWith('git.exe')) return 'git version 2.20.0';
    if (file.endsWith('python.exe') && !args.includes('pip')) return 'Python 3.12.0';
    if (args[0]?.endsWith('npm-cli.js')) return 'unrecognized';
    if (args.includes('pip')) throw Error('controlled probe failure');
    return runCommand(file,args,options);
  }});
  assert.deepEqual(report.items.slice(0,5).map(x=>x.status), ['ready','error','incompatible','error','incompatible']);
  assert.match(report.items[3].detail, /controlled probe/);
  assert.equal(report.items[2].system.status, 'ready');
});

test('store aliases and relative PATH entries never launch during read-only discovery', async t => {
  const { root, environment } = await fixture(t);
  const aliases = path.join(root, 'Microsoft', 'WindowsApps'); await fs.mkdir(aliases,{recursive:true}); await fs.writeFile(path.join(aliases, 'node.exe'), '');
  assert.equal(await findExecutable(['node.exe'], {PATH: ['.',aliases,environment.PATH].join(path.delimiter)}), path.join(environment.PATH,'node.exe'));
  assert.equal(await findExecutable(['missing.exe'], environment), null);
});

test('damaged managed manifest keeps per-tool system observations and repair advice', async t => {
  const { context, root } = await fixture(t);
  const tools = createWorkspaceTools(root); await fs.mkdir(path.join(root,'workspace-tools')); await fs.writeFile(path.join(root,'workspace-tools/active.json'),'{');
  const report = await detectRuntimeEnvironment({...context,tools});
  assert.match(report.managedError,/清单损坏/); assert.equal(report.repairableCount,5);
  assert.ok(report.items.slice(0,5).every(x=>x.system.status==='ready' && x.managed.status==='missing'));
});

test('partial manifest diagnosis tolerates a missing component but execution remains strict', async t => {
  const { root } = await fixture(t); const directory='runtime-11111111-1111-4111-8111-111111111111';
  const runtime=path.join(root,'workspace-tools',directory); await fs.mkdir(path.join(runtime,CATALOG.node.directory),{recursive:true});
  await fs.writeFile(path.join(runtime,CATALOG.node.directory,'node.exe'),'');
  await fs.writeFile(path.join(root,'workspace-tools/active.json'),JSON.stringify({version:1,directory}));
  const tools=createWorkspaceTools(root); assert.equal((await tools.diagnosticPaths()).runtime,runtime);
  await assert.rejects(tools.environment(),{code:'ENOENT'});
});

test('system shell failure and absent optional CLI carry explicit manual guidance', async t=>{
  const { context, environment, root }=await fixture(t); await fs.unlink(path.join(environment.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'));
  const report=await detectRuntimeEnvironment({...context,cliPath:path.join(root,'absent-cli.exe')});
  assert.equal(report.ok,false); assert.equal(report.items[5].repairable,false); assert.match(report.items[5].advice,/系统组件/);
  assert.equal(report.items[6].required,false); assert.equal(report.items[6].status,'missing'); assert.match(report.items[6].advice,/CLI 更新/);
});

test('healthy managed tools skip installation and emit a terminal progress event',async t=>{
  const {context}=await fixture(t); let installs=0; const events=[];
  const tools={...context.tools,status:async()=>({installed:true}),repair:async()=>{installs++;}};
  const service=createRuntimeEnvironment({tools,getContext:()=>context,onProgress:e=>events.push(e)});
  const result=await service.repair(); assert.equal(result.unchanged,true); assert.equal(installs,0); assert.equal(events.at(-1).stage,'complete'); assert.equal(service.busy,false);
});

test('concurrent repairs share one installation and recheck the activated tools',async t=>{
  const {context,active}=await fixture(t); let current=null,installs=0,release;const gate=new Promise(r=>release=r);const events=[];
  const tools={diagnosticPaths:async()=>current,status:async()=>({installed:!!current}),repair:async options=>{installs++;assert.ok(options.operationId);await gate;current=active;return {ok:true};}};
  const {tools:unused,...settings}=context;
  const service=createRuntimeEnvironment({tools,getContext:()=>settings,onProgress:e=>events.push(e)});
  const first=service.repair(),second=service.repair();assert.equal(first,second); assert.equal(service.busy,true);
  release();const result=await first;assert.equal(installs,1);assert.equal(result.report.ok,true);assert.equal(result.report.repairableCount,0);assert.equal(service.busy,false);assert.equal(events.at(-1).stage,'complete');
});

test('failed installation reports failure without activating an unusable runtime',async t=>{
  const {context}=await fixture(t);const events=[];const {tools:unused,...settings}=context;
  const tools={diagnosticPaths:async()=>null,status:async()=>({installed:false}),repair:async()=>({ok:false,output:'download integrity failed'})};
  const service=createRuntimeEnvironment({tools,getContext:()=>settings,onProgress:e=>events.push(e)});
  const result=await service.repair();assert.equal(result.ok,false);assert.equal(result.report.repairableCount,5);assert.equal(events.at(-1).stage,'error');assert.equal(service.busy,false);
});

test('probe exceptions and absent files never claim an installed runtime', async t=>{
  const {root}=await fixture(t); const def=DEFINITIONS[0];
  assert.equal((await probe(def,path.join(root,'absent.exe'),[],'system')).status,'missing');
  const result=await probe(def,path.join(root,'node/node.exe'),[],'system',{runCommand:async()=>{throw Error('timeout');}});
  assert.equal(result.status,'error');assert.match(result.detail,/timeout/);
});
