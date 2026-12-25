import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');
const connection = { endpoint: 'http://localhost/fixture/v1/chat/completions', model: 'fixture', apiKey: 'fixture' };
const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n';
function timedResponse(chunks, gap = 25, close = true) {
  let timer;
  return new Response(new ReadableStream({ start(controller) {
    let index = 0;
    timer = setInterval(() => {
      if (index < chunks.length) controller.enqueue(Buffer.from(chunks[index++]));
      else if (close) { clearInterval(timer); controller.close(); }
    }, gap);
  }, cancel() { clearInterval(timer); } }), { headers: { 'content-type': 'text/event-stream' } });
}
test('meaningful reasoning continues beyond the idle window without exposing its body', async () => {
  const events = [], chunks = Array.from({ length: 8 }, () => frame({ reasoning_content: 'private-progress' }));
  chunks.push(frame({ content: '完成' }, 'stop'));
  const started = performance.now();
  const result = await runModelTask({ connection, messages: [], requestTimeouts: { sseIdleMs: 110, totalMs: 2000 }, emit: e => events.push(e), fetchImpl: async () => timedResponse(chunks) });
  assert.equal(result.text, '完成'); assert.ok(performance.now() - started > 200);
  assert.ok(!JSON.stringify(events).includes('private-progress'));
});
test('progressive complete tool arguments execute exactly once beyond the old-style cutoff', async () => {
  let requests = 0, executed = 0;
  const chunks = [frame({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'write_file', arguments: '{' } }] }),
    ...['"path"', ':', '"x.txt"', ',', '"content"', ':', '"ok"', '}'].map(arguments_ => frame({ tool_calls: [{ index: 0, function: { arguments: arguments_ } }] })), frame({}, 'tool_calls')];
  const result = await runModelTask({ connection, messages: [], requestTimeouts: { sseIdleMs: 110, totalMs: 2000 },
    tools: [{ type: 'function', function: { name: 'write_file' } }], executeTool: async (_name,args) => { executed++; assert.deepEqual(args,{path:'x.txt',content:'ok'}); return {ok:true}; },
    fetchImpl: async () => ++requests === 1 ? timedResponse(chunks) : timedResponse([frame({content:'完成'},'stop')]) });
  assert.equal(result.operations,1); assert.equal(executed,1); assert.equal(requests,2);
});
test('heartbeats and empty frames do not replay completed effects', async () => {
  let requests=0,executed=0;
  await assert.rejects(runModelTask({ connection, messages: [], requestTimeouts: {initialSseIdleMs:100,sseIdleMs:100,totalMs:2000},
    tools:[{type:'function',function:{name:'write_file'}}],executeTool:async()=>{executed++;return {ok:true};},
    fetchImpl:async()=>++requests===1?timedResponse([frame({tool_calls:[{index:0,id:'done_1',function:{name:'write_file',arguments:'{}'}}]},'tool_calls')]):timedResponse(Array.from({length:30},()=>': keepalive\n\n'+frame({})),10) }), { code: 'MODEL_SSE_IDLE' });
  assert.equal(executed,1);assert.equal(requests,2);
});
test('a configured total request bound still stops continuous meaningful progress', async () => {
  let executed=0;
  await assert.rejects(runModelTask({ connection,messages:[],requestTimeouts:{sseIdleMs:110,totalMs:180},executeTool:async()=>{executed++;},
    fetchImpl:async()=>timedResponse(Array.from({length:30},()=>frame({reasoning_content:'working'})),20) }), { code: 'MODEL_REQUEST_TOTAL_TIMEOUT' });
  assert.equal(executed,0);
});
test('manually stopping before the header deadline remains distinguishable', async () => {
  const fetchImpl=async(_url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  const controller=new AbortController();setTimeout(()=>controller.abort(),25);
  await assert.rejects(runModelTask({connection,messages:[],signal:controller.signal,fetchImpl}),error=>/停止|abort|aborted/i.test(error.message));
});
test('a first-output allowance covers prefill but does not extend later idle periods', async () => {
  const local = { ...connection, requestTimeouts: { initialSseIdleMs: 1200, sseIdleMs: 180, totalMs: 2200 } };
  const keepalives = Array.from({ length: 7 }, () => ': keepalive\n\n' + frame({}));
  const result = await runModelTask({ connection: local, messages: [],
    fetchImpl: async () => timedResponse([...keepalives, frame({ content: '就绪' }, 'stop')], 40) });
  assert.equal(result.text, '就绪');
  await assert.rejects(runModelTask({ connection: local, messages: [],
    fetchImpl: async () => timedResponse([frame({ content: '开始' }), ...keepalives, frame({ content: '不应收到' }, 'stop')], 40) }),
  { code: 'MODEL_SSE_IDLE' });
});
test('the first-output allowance is bounded even when the stream sends heartbeats', async () => {
  await assert.rejects(runModelTask({ connection: { ...connection, requestTimeouts: { initialSseIdleMs: 300, totalMs: 1600 } }, messages: [],
    fetchImpl: async () => timedResponse(Array.from({ length: 30 }, () => ': keepalive\n\n' + frame({})), 40) }),
  { code: 'MODEL_SSE_IDLE' });
});
