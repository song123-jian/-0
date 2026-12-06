'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {createModelConnection}=require('../electron/model-connection.cjs');
const evidence=path.resolve(__dirname,'../../tests/regression/app-server-formal-migration/evidence');
const file='C:/Users/Administrator/AppData/Roaming/scodex-workbench/model-connection.json';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function main(){
 if(process.argv[2]!=='--quarantine-failed-saved-route')throw Error('explicit mode required');
 const baseline=await fs.readFile(file);
 if(hash(baseline)!=='0d71f203f0606a3563a99a3f2b97b1cd74c98bf401e8283ceb71f8487636d8c2')throw Error('baseline changed');
 const proof=JSON.parse(await fs.readFile(path.join(evidence,'formal-bound-repaired-saved-119.json'),'utf8'));
 const failed=proof.checks.find(row=>row.role==='mode6');
 if(!proof.sameBuild||!proof.configUnchanged||failed?.model!=='grok-4.6'||!failed.greeting?.passed||failed.toolProbe?.passed!==false)throw Error('failure evidence not confirmed');
 const next=JSON.parse(baseline);if(next.config.mode6RouteEnabled!==true)throw Error('route state changed');next.config.mode6RouteEnabled=false;
 const candidate=file+'.'+randomUUID()+'.tmp';const bytes=Buffer.from(JSON.stringify(next,null,2)+'\n');
 await fs.writeFile(candidate,bytes,{flag:'wx'});if(hash(await fs.readFile(file))!==hash(baseline))throw Error('concurrent edit');await fs.rename(candidate,file);
 const actual=await fs.readFile(file);if(!actual.equals(bytes))throw Error('read-back differs');
 let denied=false;const connection=createModelConnection(file,{encryption:{isEncryptionAvailable:()=>{throw Error('disabled route must not decrypt credentials')}}});
 try{await connection.request('main','','grok-4.6','mode6')}catch(error){denied=/停用|未启用|关闭/.test(error.message)}
 if(!denied)throw Error('disabled route did not fail before credential access');
 const result={status:'成功',scope:'Only mode6RouteEnabled changed from true to false after saved-binding native-tool acceptance failed; correct model and encrypted key retained',beforeSha256:hash(baseline),afterSha256:hash(actual),disabledRoute:'mode6',disabledModel:'grok-4.6',credentialAccessBlocked:true,httpRequests:0,reason:'Latest saved-binding tool probe produced no native tool call and timed out after the original JSON fallback; not accepted as working',recordedAt:new Date().toISOString()};
 await fs.writeFile(path.join(evidence,'binding-repair-quarantine-119.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));
}
main().catch(()=>{console.error('Scoped route quarantine needs read-only state verification before retry.');process.exitCode=1});
