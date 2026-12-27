import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {operationCaption} from '../src/lib/message-presentation.js';
const require=createRequire(import.meta.url);
const {runModelTask}=require('../electron/agent-runtime.cjs');
const {normalizeLibrary}=require('../electron/conversations.cjs');
const { createInstructionContext } = require('../electron/instruction-context.cjs');
const { createAgentTools } = require('../electron/agent-tools.cjs');

test('rule disclosure stays deferred, persists and never reports an unperformed write as success or failure',async()=>{
  let request=0,effects=0;const events=[];
  const tools=[{type:'function',function:{name:'write_file',parameters:{type:'object'}}}];
  const result=await runModelTask({connection:{endpoint:'http://fixture/v1/chat/completions',model:'fixture',apiKey:'synthetic'},messages:[],tools,emit:e=>events.push(e),
    executeTool:async()=>effects++ ? {ok:true} : {ok:false,requires_instruction_review:true,instructions:[{path:'AGENTS.md',content:'RULE'}],error:'规则已加载，原操作尚未执行。',activity:{title:'已加载目录规则 · 原操作未执行'}},
    fetchImpl:async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(request===1){const previous=JSON.parse(body.messages.at(-1).content);assert.equal(previous.ok,false);assert.equal(previous.requires_instruction_review,true);assert.equal(previous.instructions[0].content,'RULE');}
      const message=request++<2 ? {content:null,tool_calls:[{id:'write-'+request,type:'function',function:{name:'write_file',arguments:'{}'}}]} : {content:'完成'};
      return new Response(JSON.stringify({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}),{headers:{'content-type':'application/json'}});
    }});
  assert.equal(result.text,'完成');assert.equal(effects,2);
  const operations=events.filter(e=>e.type==='operation'&&e.operation.status!=='running').map(e=>e.operation);
  assert.deepEqual(operations.map(o=>o.status),['deferred','succeeded']);
  const normalized=normalizeLibrary([{role:'assistant',content:'完成',operations}]);
  const persisted=normalizeLibrary(JSON.parse(JSON.stringify(normalized))).conversations[0].messages[0].operations;
  assert.equal(persisted[0].status,'deferred');assert.equal(operationCaption(persisted[0]),'已加载目录规则 · 原操作未执行');
  assert.equal(operationCaption(persisted[1]),'已写入');
});

test('a write waits for the model to receive matching path rules from its tool results', async t => {
  const temporaryRoot = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporaryRoot, 'scodex-rule-disclosure-'));
  t.after(async () => {
    const actual = await fs.realpath(root);
    assert.equal(path.dirname(actual), temporaryRoot);
    assert.ok(path.basename(actual).startsWith('scodex-rule-disclosure-'));
    await fs.rm(actual, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, '.scodex', 'rules'), { recursive: true });
  await fs.mkdir(path.join(root, 'app', 'generated'), { recursive: true });
  await fs.writeFile(path.join(root, '.scodex', 'rules', 'app.md'),
    "---\npaths: ['app/**', 'app']\nexclude: ['app/generated/**']\n---\n核对应用目录规则。\n");
  await fs.writeFile(path.join(root, 'app', 'readme.txt'), '读取规则对应文件');
  const rules = await createInstructionContext({ workspaceRoot: root });
  const { definitions, execute } = createAgentTools({ workspaceRoot: root, pathRulesFor: rules.pathRulesFor });
  const selected = 'app/result.txt';
  const independent = 'app/generated/independent.txt';
  const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const write = (id, file) => call(id, 'write_file', { path: file, expected_hash: 'new', content: '已回读' });
  const firstCalls = [call('read', 'read_file', { path: 'app/readme.txt' }),
    write('write-initial', selected), write('write-independent', independent)];
  let requests = 0, results, beforeReview;
  const run = await runModelTask({
    connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture', apiKey: 'synthetic', retryLimit: 0 },
    messages: [], tools: definitions, workspaceRoot: root, executeTool: execute,
    fetchImpl: async (_url, init) => {
      const input = JSON.parse(init.body);
      const step = requests++;
      if (step === 1) {
        results = input.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
        beforeReview = await fs.stat(path.join(root, selected)).then(() => 'exists', error => error.code);
      }
      const toolCalls = step === 0 ? firstCalls : step === 1 ? [write('write-confirmed', selected)] : null;
      const message = toolCalls ? { content: null, tool_calls: toolCalls } : { content: '完成' };
      return Response.json({ choices: [{ message, finish_reason: toolCalls ? 'tool_calls' : 'stop' }] });
    },
  });
  assert.equal(run.text, '完成');
  assert.deepEqual(results[0].instructions.map(rule => rule.path), ['.scodex/rules/app.md']);
  assert.equal(results[1].requires_instruction_review, true);
  assert.equal(beforeReview, 'ENOENT');
  assert.equal(results[2].ok, true);
  assert.equal(await fs.readFile(path.join(root, selected), 'utf8'), '已回读');
  assert.equal(await fs.readFile(path.join(root, independent), 'utf8'), '已回读');
});
