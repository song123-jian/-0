import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const { sendModelRequest }=require('../electron/model-api-channel.cjs');
const { createModelConnection, DEFAULT_CONNECTION, normalizeConnection }=require('../electron/model-connection.cjs');
const { MODEL_MODES, modeField }=require('../electron/model-modes.cjs');
const connection={endpoint:'https://gateway.example/v1/chat/completions',apiKey:'fixture-credential',model:'fixture-model'};
const body={model:connection.model,stream:true,messages:[{role:'system',content:'Synthetic system'},{role:'user',content:'probe'}],max_tokens:256,tools:[{type:'function',function:{name:'probe',description:'Synthetic only',parameters:{type:'object',properties:{},additionalProperties:false}}}],tool_choice:'auto',parallel_tool_calls:false};
const json=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
async function completion(response){let text=await response.text();const value=JSON.parse(text.includes('data:')?text.split('data: ').find(part=>part.trim().startsWith('{')).split('\n')[0]:text);for(const choice of value.choices||[])if(choice.delta&&!choice.message)choice.message=choice.delta;return value;}
test('default chat channel preserves existing request and streaming response',async()=>{let got;const response=json({choices:[{message:{content:'ok'}}]});const result=await sendModelRequest(connection,body,{fetchImpl:async(url,init)=>{got={url,init};return response;}});assert.equal(result,response);assert.equal(got.url,connection.endpoint);assert.deepEqual(JSON.parse(got.init.body),body);assert.equal(got.init.redirect,'error');});
test('Responses channel maps the selected reasoning effort to reasoning.effort', async () => {
  let got;
  await sendModelRequest({ ...connection, apiProtocol: 'responses' }, { ...body, reasoning_effort: 'xhigh' }, {
    fetchImpl: async (_url, init) => { got = JSON.parse(init.body); return json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }); },
  });
  assert.equal(got.reasoning.effort, 'xhigh');
  assert.equal(got.reasoning_effort, undefined);
});

test('Responses channel translates tools, messages, call IDs and native reply',async()=>{let got;const request={...body,messages:[...body.messages,{role:'assistant',content:null,tool_calls:[{id:'call-old',type:'function',function:{name:'probe',arguments:'{}'}}]},{role:'tool',tool_call_id:'call-old',content:'verified'}]};const result=await sendModelRequest({...connection,apiProtocol:'responses'},request,{fetchImpl:async(url,init)=>{got={url,init};return json({status:'completed',output:[{type:'function_call',call_id:'call-new',name:'probe',arguments:'{}'}],usage:{input_tokens:9,output_tokens:4}});}});assert.equal(got.url,'https://gateway.example/v1/responses');const wire=JSON.parse(got.init.body);assert.equal(wire.store,false);assert.equal(wire.stream,false);assert.equal(wire.max_output_tokens,256);assert.equal(wire.tools[0].name,'probe');assert.equal(wire.parallel_tool_calls,false);assert.ok(wire.input.some(item=>item.type==='function_call_output'&&item.call_id==='call-old'&&item.output==='verified'));const parsed=await completion(result);assert.equal(parsed.choices[0].message.tool_calls[0].id,'call-new');assert.equal(parsed.choices[0].finish_reason,'tool_calls');});
test('Responses native web search keeps cached, indexed, live and disabled modes distinct from local tools', async () => {
  for (const [mode, expected] of [['disabled', undefined], ['cached', false], ['indexed', false], ['live', true]]) {
    let wire;
    await sendModelRequest({ ...connection, apiProtocol: 'responses' }, body, {
      presentation: { webSearch: mode },
      fetchImpl: async (_url, init) => {
        wire = JSON.parse(init.body);
        return json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }] });
      },
    });
    const search = wire.tools?.find(tool => tool.type === 'web_search');
    if (expected === undefined) assert.equal(search, undefined, mode);
    else assert.equal(search?.external_web_access, expected, mode);
    assert.ok(wire.tools?.some(tool => tool.type === 'function' && tool.name === 'probe'));
  }
});
test('Responses web citations are rendered as safe source links and replay accepts native search items', async () => {
  const { completion: parseCompletion, normalizeCompactedWindow } = require('../electron/model-api-channel.cjs');
  const value = { status: 'completed', output: [
    { type: 'web_search_call', id: 'search_fixture', status: 'completed' },
    { type: 'message', content: [{ type: 'output_text', text: '结果已核对。', annotations: [
      { type: 'url_citation', title: '来源甲', url: 'https://example.com/article' },
      { type: 'url_citation', title: '不安全链接', url: 'javascript:alert(1)' },
    ] }] },
  ] };
  const parsed = parseCompletion(value, 'responses', connection.model);
  assert.match(parsed.choices[0].message.content, /\[来源甲\]\(<https:\/\/example\.com\/article>\)/);
  assert.doesNotMatch(parsed.choices[0].message.content, /javascript:/);
  assert.ok(normalizeCompactedWindow([{ type: 'compaction', encrypted_content: 'fixture' }, value.output[0]]));
});
test('Messages channel translates tool results, uses API-key header and preserves text',async()=>{let got;const request={...body,messages:[...body.messages,{role:'assistant',content:null,tool_calls:[{id:'call-old',type:'function',function:{name:'probe',arguments:'{}'}}]},{role:'tool',tool_call_id:'call-old',content:'verified'}]};const result=await sendModelRequest({...connection,apiProtocol:'anthropic'},request,{fetchImpl:async(url,init)=>{got={url,init};return json({type:'message',stop_reason:'end_turn',content:[{type:'text',text:'done'}],usage:{input_tokens:8,output_tokens:2}});}});assert.equal(got.url,'https://gateway.example/v1/messages');assert.equal(got.init.headers['x-api-key'],connection.apiKey);assert.equal(got.init.headers.authorization,undefined);const wire=JSON.parse(got.init.body);assert.equal(wire.system,'Synthetic system');assert.equal(wire.messages.at(-1).content[0].type,'tool_result');assert.equal(wire.messages.at(-1).content[0].tool_use_id,'call-old');assert.equal(wire.tool_choice.disable_parallel_tool_use,true);assert.equal((await completion(result)).choices[0].message.content,'done');});
test('API-channel limits and incomplete finish never become a successful final reply',async()=>{const result=await sendModelRequest({...connection,apiProtocol:'responses'},body,{fetchImpl:async()=>json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[{type:'message',content:[{type:'output_text',text:'partial'}]}]})});assert.equal((await completion(result)).choices[0].finish_reason,'length');await assert.rejects(sendModelRequest({...connection,apiProtocol:'guessed-provider'},body,{fetchImpl:()=>{throw Error('Must not send')}}),/通道/);});
test('failed channel HTTP is not hidden or retried; abort signal propagates',async()=>{let calls=0;const controller=new AbortController();const error=new Response('rejected',{status:401});const result=await sendModelRequest({...connection,apiProtocol:'responses'},body,{signal:controller.signal,fetchImpl:async(url,init)=>{calls++;assert.equal(init.signal,controller.signal);return error;}});assert.equal(result,error);assert.equal(calls,1);});
const encryption={isEncryptionAvailable:()=>true,encryptString:text=>Buffer.from('fixture:'+text),decryptString:value=>value.toString().slice(8)};
async function fixture(t,options={}){const root=await fs.mkdtemp(path.join(os.tmpdir(),'scodex-channel-unit-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return createModelConnection(path.join(root,'connection.json'),{encryption,...options});}
for(const mode of MODEL_MODES){test(mode.label+' can select any API channel and source another mode credential',async t=>{const service=await fixture(t);const source=mode.id==='mode5'?'mode4':'mode5';const config={...DEFAULT_CONNECTION,apiKey:mode.id==='main'?'':'shared-fixture',models:['fixture-model'],model:'fixture-model',advisorEnabled:false};for(const slot of MODEL_MODES){config[modeField(slot.id,'baseUrl')]=connection.endpoint.replace('/chat/completions','');config[modeField(slot.id,'routeEnabled')]=slot.id==='main'||slot.id===mode.id;}if(mode.id==='subagent'){config.subagentModels=['fixture-model'];config.subagentModel='fixture-model';}else if(mode.id==='advisor'){config.advisorModels=['fixture-model'];config.advisorModel='fixture-model';}else if(mode.id!=='main'){config[modeField(mode.id,'models')]=['fixture-model'];config[modeField(mode.id,'model')]='fixture-model';}config[modeField(mode.id,'apiProtocol')]='responses';config[modeField(mode.id,'credentialMode')]=source;if(source==='main')config.apiKey='shared-fixture';else config[source+'ApiKey']='shared-fixture';if(mode.id==='main')config.apiKey='';await service.save(config);const saved=await service.get();assert.equal(saved[modeField(mode.id,'apiProtocol')],'responses');const result=await service.request(mode.id,'',undefined,mode.id);assert.equal(result.apiProtocol,'responses');assert.equal(result.apiKey,'shared-fixture');});}
test('credential source is explicit and cannot leak across endpoints',async t=>{const service=await fixture(t);await service.save({...DEFAULT_CONNECTION,apiKey:'main-fixture',mode5ApiKey:'other-fixture',mode5BaseUrl:'https://other.example/v1',mode5Model:'other-model',mode5Models:['other-model']});await assert.rejects(service.save({...await service.get(),credentialMode:'mode5'}),/凭据|地址/);});
test('unknown API protocol or credential source is rejected, while legacy defaults remain chat',()=>{assert.throws(()=>normalizeConnection({...DEFAULT_CONNECTION,apiProtocol:'unknown'}),/通道/);assert.throws(()=>normalizeConnection({...DEFAULT_CONNECTION,credentialMode:'invented'}),/凭据/);assert.equal(normalizeConnection(DEFAULT_CONNECTION).apiProtocol,'chat');});

test('new API responses pass the actual product SSE parser with native call IDs',async()=>{const {readCompletion}=require('../electron/agent-runtime.cjs');for(const protocol of ['responses','anthropic']){const raw=protocol==='responses'?{status:'completed',output:[{type:'function_call',call_id:'call-real',name:'probe',arguments:'{}'}]}:{stop_reason:'tool_use',content:[{type:'tool_use',id:'call-real',name:'probe',input:{}}]};const reply=await sendModelRequest({...connection,apiProtocol:protocol},body,{fetchImpl:async()=>json(raw)});const parsed=await readCompletion(reply,{signal:AbortSignal.timeout(2000)});assert.equal(parsed.tool_calls?.[0].id,'call-real');assert.equal(parsed.tool_calls?.[0].function.arguments,'{}');}});
test('main can reuse a saved extra-mode key without storing a separate main key',async t=>{const service=await fixture(t);const config={...DEFAULT_CONNECTION,baseUrl:'https://gateway.example/v1',models:['fixture-model'],model:'fixture-model',credentialMode:'mode5',mode5BaseUrl:'https://gateway.example/v1',mode5ApiKey:'only-extra-fixture',mode5Model:'',mode5Models:[]};await service.save(config);const saved=await service.get();assert.equal(saved.hasCredential,true);assert.equal((await service.request('main','',undefined,'main')).apiKey,'only-extra-fixture');});
test('selecting a nonexistent own key never silently follows a different shared source',async t=>{const service=await fixture(t);await service.save({...DEFAULT_CONNECTION,apiKey:'only-main-fixture'});await assert.rejects(service.save({...await service.get(),credentialMode:'mode5'}),/凭据|Key/);});
test('malformed new response never yields executable calls or partial successful output',async()=>{const {readCompletion}=require('../electron/agent-runtime.cjs');for(const raw of [{status:'queued',output:[]},{status:'incomplete',incomplete_details:{reason:'content_filter'},output:[]},{status:'completed',output:[{type:'function_call',call_id:'bad call',name:'probe',arguments:'{}'}]}]){await assert.rejects(async()=>readCompletion(await sendModelRequest({...connection,apiProtocol:'responses'},body,{fetchImpl:async()=>json(raw)}),{signal:AbortSignal.timeout(2000)}));}});

test('all six modes carry selected API protocol and source key into connection verification without migration to a vendor slot',async t=>{for(const mode of MODEL_MODES){let captured;const service=await fixture(t,{runConnectionTask:async options=>{captured={...options.connection};const tool=options.tools[0];const result=await options.executeTool(tool.function.name,{});assert.equal(result.content,'你好');return{text:'你好'};}});const source=mode.id==='main'?'mode5':'main';const config={...DEFAULT_CONNECTION,apiKey:mode.id==='main'?'':'shared-fixture',models:['fixture-model'],model:'fixture-model',advisorEnabled:false};for(const slot of MODEL_MODES)config[modeField(slot.id,'routeEnabled')]=slot.id==='main'||slot.id===mode.id;if(mode.id==='subagent'){config.subagentModels=['fixture-model'];config.subagentModel='fixture-model';}else if(mode.id==='advisor'){config.advisorModels=['fixture-model'];config.advisorModel='fixture-model';}else if(mode.id!=='main'){config[modeField(mode.id,'models')]=['fixture-model'];config[modeField(mode.id,'model')]='fixture-model';}config[modeField(mode.id,'apiProtocol')]='anthropic';config[modeField(mode.id,'credentialMode')]=source;if(source==='main')config.apiKey='shared-fixture';else config[source+'ApiKey']='shared-fixture';if(mode.id==='main')config.apiKey='';await service.save(config);const saved=await service.get();const request=await service.request(mode.id,'',undefined,mode.id);assert.equal(request.apiProtocol,'anthropic',mode.label);assert.equal(request.apiKey,'shared-fixture',mode.label);const result=await service.test({...saved,verifyTools:true},mode.id);assert.equal(result.toolVerified,true,mode.label);assert.equal(result.reply,'你好',mode.label);assert.equal(captured.apiProtocol,'anthropic',mode.label);assert.equal(captured.apiKey,'shared-fixture',mode.label);}});
test('service bindings preserve each model protocol and account across all six modes', async t => {
  const service = await fixture(t);
  const baseUrl = 'https://gateway.example/v1';
  const protocols = ['chat', 'responses', 'anthropic'];
  const services = ['svc-first', 'svc-second'].map(id => ({ id, name: id, baseUrl, models: ['fixture-model'] }));
  const directory = { services, bindings: {} };
  const keys = { 'svc-first': 'first-fixture', 'svc-second': 'second-fixture' };
  const { revision } = await service.get();
  const input = { ...DEFAULT_CONNECTION, revision, directory, serviceKeys: keys };

  for (const [index, { id }] of MODEL_MODES.entries()) {
    directory.bindings[id] = services[index % services.length].id;
    input[modeField(id, 'baseUrl')] = baseUrl;
    input[modeField(id, 'models')] = ['fixture-model'];
    input[modeField(id, 'model')] = 'fixture-model';
    input[modeField(id, 'routeEnabled')] = true;
    input[modeField(id, 'apiProtocol')] = protocols[index % protocols.length];
  }
  const saved = await service.save(input);
  for (const { id } of MODEL_MODES) {
    const request = await service.request(undefined, undefined, undefined, id);
    assert.equal(request.apiProtocol, input[modeField(id, 'apiProtocol')], id);
    assert.equal(request.apiKey, keys[directory.bindings[id]], id);
  }
  assert.deepEqual(saved.directory.bindings, directory.bindings);
});

test('model listing uses the selected API authentication scheme without changing its catalog contract',async t=>{let observed;const service=await fixture(t,{fetchImpl:async(url,init)=>{observed={url,headers:init.headers};return json({data:[{id:'fixture-model'}]});}});const input={...DEFAULT_CONNECTION,baseUrl:'https://gateway.example/v1',apiKey:'listing-fixture',models:['fixture-model'],model:'fixture-model',apiProtocol:'anthropic'};await service.save(input);const result=await service.models({...input,apiKey:''});assert.deepEqual(result.models,['fixture-model']);assert.equal(observed.url,'https://gateway.example/v1/models');assert.equal(observed.headers['x-api-key'],'listing-fixture');assert.equal(observed.headers['anthropic-version'],'2023-06-01');});
test('plain greeting connection test routes through selected Responses API adapter',async t=>{let observed;const service=await fixture(t,{fetchImpl:async(url,init)=>{observed={url,body:JSON.parse(init.body)};return json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'你好'}]}]});}});const input={...DEFAULT_CONNECTION,apiKey:'sample-fixture',apiProtocol:'responses'};await service.save(input);const result=await service.test({...input,apiKey:'',verifyTools:false,probeReasoning:false},'main');assert.equal(observed.url,'https://catbee.online/v1/responses');assert.equal(observed.body.stream,false);assert.equal(observed.body.max_output_tokens,256);assert.equal(result.reply,'你好');});
test('three-sample benchmark routes each trial through the selected Messages API channel',async t=>{let calls=0;const service=await fixture(t,{fetchImpl:async(url,init)=>{calls++;assert.equal(url,'https://catbee.online/v1/messages');assert.equal(init.headers['anthropic-version'],'2023-06-01');return json({stop_reason:'end_turn',model:'fixture-model',content:[{type:'text',text:'你好'}],usage:{input_tokens:2,output_tokens:1}});}});const input={...DEFAULT_CONNECTION,apiKey:'bench-fixture',apiProtocol:'anthropic'};await service.save(input);const result=await service.benchmark({address:input.baseUrl,baseUrl:input.baseUrl,model:input.model,reasoningEffort:'',apiProtocol:'anthropic'});assert.equal(calls,3);assert.equal(result.succeeded,3);});
