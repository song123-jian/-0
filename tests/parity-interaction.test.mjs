import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {createDesktopTools}=require('../electron/desktop-tools.cjs');
const {normalizeEndpoint,createExternalBrowserTools}=require('../electron/external-browser-tools.cjs');
const {normalizePreferences}=require('../electron/preferences.cjs');
test('structured controls expire after actions and cannot cross task instances or planning boundary',async()=>{
  const calls=[];const native=async input=>{calls.push(input);return {window:{process_id:42,handle:7,name:'fixture',executable:'C:/Fixture/fixture.exe'},elements:[{name:'保存',control_type:'ControlType.Button',runtime_id:[1,2],enabled:true}]};};
  const opts={enabled:()=>true,fullAccess:()=>true,authorizedExecutablePaths:()=>['C:/Fixture/fixture.exe'],native};const tools=createDesktopTools(opts);
  const tree=await tools.execute('desktop_inspect',{});assert.equal(tree.elements[0].ref,'e1');
  await assert.rejects(createDesktopTools(opts).execute('desktop_element',{snapshot_id:tree.snapshot_id,ref:'e1',operation:'invoke'}),/失效/);
  const next=await tools.execute('desktop_element',{snapshot_id:tree.snapshot_id,ref:'e1',operation:'invoke'});assert.equal(calls.at(-1).expected.process_id,42);assert.notEqual(next.snapshot_id,tree.snapshot_id);
  await assert.rejects(tools.execute('desktop_element',{snapshot_id:tree.snapshot_id,ref:'e1',operation:'invoke'}),/失效/);
  const plan=createDesktopTools({...opts,readOnly:true});assert.equal(plan.definitions.some(d=>d.function.name==='desktop_inspect'),true);await assert.rejects(plan.execute('desktop_element',{}),/只读/);
});
test('external endpoints require exact local HTTP port and reject credentials, paths and remote hosts',()=>{
  assert.equal(normalizeEndpoint('http://127.0.0.1:9222'),'http://127.0.0.1:9222');assert.equal(normalizeEndpoint(''),'');
  for(const url of ['https://127.0.0.1:9222','http://evil.test:9222','http://127.0.0.1:9222/json','http://x:y@127.0.0.1:9222','http://localhost:9222/?token=secret'])assert.throws(()=>normalizeEndpoint(url));
  const plan=createExternalBrowserTools({enabled:()=>true,endpoint:()=> 'http://127.0.0.1:9222',fullAccess:()=>true,readOnly:true,cdpEnabled:()=>true});
  assert.equal(plan.definitions.some(t=>t.function.name==='external_browser_cdp'),false);assert.equal(plan.definitions.some(t=>t.function.name==='external_browser_snapshot'),true);
});
test('typography v2 migrates legacy size choices once and preserves later user choices',()=>{
  const p=normalizePreferences({fontSize:20,chatInputFontSize:12,chatOutputFontSize:18,codeFontSize:22});
  assert.equal(p.fontSize,16);assert.equal(p.chatInputFontSize,16);assert.equal(p.chatOutputFontSize,16);assert.equal(p.codeFontSize,null);assert.equal(p.typographyVersion,2);
  assert.equal(normalizePreferences({...p,fontSize:18}).fontSize,18);assert.equal(normalizePreferences({typographyVersion:2,fontSize:20}).fontSize,20);
  assert.equal(normalizePreferences({browserExternalEndpoint:'http://127.0.0.1:9222'}).browserExternalEndpoint,'http://127.0.0.1:9222');
});
