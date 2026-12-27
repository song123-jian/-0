import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { insertSteeringMessage, updateSteeringStatus, settleSteeringMessages, steeringLabel, includesModelHistory, continuationSource } from '../src/lib/conversation-steering.js';
const { normalizeLibrary, recoverQueuedSteering } = createRequire(import.meta.url)('../electron/conversations.cjs');
const requestId = 'c48b5d76-15c2-4e25-9edb-275cd85c3ba2';
const id = '34436172-5ca0-44cd-aeca-7321f5c9bfd6';
const second = '847c089a-5fe3-4d19-a1a7-cf6b2d8e6d5b';
const initial = () => [{ id: 'original-user', role: 'user', content: '原任务' }, { id: requestId, role: 'assistant', content: '正在处理', pending: true }];
const insert = (messages = initial(), steeringId = id, text = '补充：保留原数据') => insertSteeringMessage(messages, { requestId, steeringId, text });

test('running supplements remain visible exactly once above the original continuing answer', () => {
  const before = initial(), messages = insert(before);
  assert.deepEqual(messages.map(m => m.id), ['original-user', id, requestId]);
  assert.equal(messages[1].content, '补充：保留原数据');
  assert.equal(messages[2], before[1]);
  assert.equal(insert(messages), messages);
  assert.deepEqual(before, initial());
  assert.throws(() => insert([]), /引导未发送/);
});

test('running supplement context metadata survives display insertion and history normalization', () => {
  const fileContextMeta = { kind: 'chat', sourceResolved: true, truncated: false };
  const messages = insertSteeringMessage(initial(), { requestId, steeringId: second, text: '总结原文',
    followUp: { fileContext: '完整原文', fileContextMeta } });
  assert.deepEqual(messages[1].fileContextMeta, fileContextMeta);
  const saved = normalizeLibrary({ conversations: [{ id: 'chat', messages }] }).conversations[0].messages[1];
  assert.deepEqual(saved.fileContextMeta, fileContextMeta);
});

test('an accepted event arriving before the queued event and IPC reply cannot regress receipt state', () => {
  let messages = insert();
  messages = updateSteeringStatus(messages, requestId, id, 'accepted');
  messages = updateSteeringStatus(messages, requestId, id, 'queued');
  messages = updateSteeringStatus(messages, requestId, id, 'failed');
  assert.equal(messages[1].steering.status, 'accepted');
  assert.match(steeringLabel(messages[1]), /模型已接收/);
  assert.equal(includesModelHistory(messages[1]), true);
});

test('multiple supplements preserve user order, isolate requests, and settle only unreceived entries', () => {
  let messages = insert(insert(), second, '再补充一条');
  messages = updateSteeringStatus(messages, 'other-request', id, 'accepted');
  assert.equal(messages[1].steering.status, 'submitting');
  messages = updateSteeringStatus(messages, requestId, id, 'accepted');
  messages = updateSteeringStatus(messages, requestId, second, 'queued');
  messages = settleSteeringMessages(messages, requestId);
  assert.deepEqual(messages.filter(m => m.steering).map(m => [m.id, m.steering.status]), [[id, 'accepted'], [second, 'expired']]);
  assert.match(steeringLabel(messages[2]), /本次未采用/);
  assert.equal(updateSteeringStatus(messages, requestId, second, 'accepted')[2].steering.status, 'expired');
});

test('rejected and expired supplements remain readable but do not silently enter later requests', () => {
  let messages = updateSteeringStatus(insert(), requestId, id, 'failed');
  assert.match(steeringLabel(messages[1]), /未发送/);
  assert.equal(messages[1].content, '补充：保留原数据');
  assert.deepEqual(messages.filter(includesModelHistory).map(m => m.id), ['original-user', requestId]);
  messages = settleSteeringMessages(messages, requestId);
  assert.equal(messages[1].steering.status, 'failed');
});

test('history retains accepted supplements and never replays a submission with unknown delivery', () => {
  const messages = updateSteeringStatus(insert(insert(), second, '稍后补充'), requestId, id, 'accepted');
  const saved = normalizeLibrary({ conversations: [{ id: 'chat', messages }], activeId: 'chat' });
  const chat = saved.conversations[0];
  assert.equal(chat.messages[1].steering.status, 'accepted');
  assert.equal(chat.messages[2].steering.status, 'unknown');
  assert.equal(chat.messages[2].content, '稍后补充');
  assert.match(steeringLabel(chat.messages[2]), /送达未确认.*不会自动重发/);
  assert.equal(chat.messages[3].cancelled, true);
  assert.deepEqual(chat.messages.filter(includesModelHistory).map(m => m.id), ['original-user', id, requestId]);
  assert.deepEqual(recoverQueuedSteering(saved), saved);
});

test('malformed persisted receipt metadata never creates a false received badge', () => {
  const library = normalizeLibrary({ conversations: [{ id: 'chat', messages: [{ id, role: 'user', content: '旧消息', steering: { id: 'bad', requestId, status: 'accepted' } }] }] });
  assert.equal(library.conversations[0].messages[0].steering, undefined);
  assert.equal(steeringLabel(library.conversations[0].messages[0]), '');
});

test('continue uses only the latest stopped answer and its original user request', () => {
  const fileContextMeta = { kind: 'file', sourceResolved: true, truncated: false };
  const messages = [{ role: 'user', content: '修复程序', mode: 'code', fileContext: '完整文件原文', fileContextMeta },
    { role: 'user', content: '补充限制', steering: { status: 'accepted' } },
    { role: 'assistant', content: '已检查文件', cancelled: true }];
  const continuation = continuationSource('继续', messages);
  assert.equal(continuation?.source.content, '修复程序');
  assert.equal(continuation?.source.mode, 'code');
  assert.deepEqual(continuation?.source.fileContextMeta, fileContextMeta);
  assert.equal(continuationSource('继续', [...messages, { role: 'user', content: '继续' }, { role: 'assistant', content: '继续检查', cancelled: true }])?.source.content, '修复程序');
  assert.equal(continuationSource('继续', messages.slice(0, -1)), null);
  assert.equal(continuationSource('重新开始', messages), null);
});

test('a supplement at the completion boundary moves into the same chat queue once and retains attachments', async () => {
  const { settleSteeringChat } = await import('../src/lib/conversation-steering.js');
  const attachments = [{ name: 'ref.txt', text: 'FILE_MARKER_195', parsed: true, format: 'text', size: 15 }];
  const messages = updateSteeringStatus(insert(insert(), second, '临近结束'), requestId, id, 'accepted');
  const fallback = { id: second, text: '临近结束', mode: 'answer', model: 'fixture', modelMode: 'main', attachments };
  const base = { id: 'chat', messages };
  const step = settleSteeringChat(base, requestId, [fallback], true);
  assert.deepEqual(step.messages.map(message => message.id), ['original-user', id, requestId]);
  assert.deepEqual(step.queuedMessages, [fallback]);
  assert.equal(step.queuePaused, false);
  assert.equal(settleSteeringChat(base, requestId, [fallback], false).queuePaused, true);
  assert.equal(settleSteeringChat({ ...base, queuedMessages: [fallback], queuePaused: true }, requestId, [fallback], true).queuedMessages.length, 1);
  assert.equal(normalizeLibrary({ activeId: 'chat', conversations: [{ ...base, ...step }] }).conversations[0].queuedMessages[0].attachments[0].text, 'FILE_MARKER_195');
});

test('reopening recovers only a persisted pending supplement as a paused attachment queue', () => {
  const images = [{ name: 'evidence.png', dataUrl: 'data:image/png;base64,AAEC' }];
  const followUp = { id, images, mode: 'code', model: 'fixture', modelMode: 'main', workspaceRoot: 'E:\\project', scopeProjectId: 'project' };
  const messages = insertSteeringMessage(initial(), { requestId, steeringId: id, text: '', followUp });
  const waiting = updateSteeringStatus(messages, requestId, id, 'queued');
  const data = entries => normalizeLibrary({ activeId: 'chat', conversations: [{ id: 'chat', messages: entries }] });
  const disk = data(waiting);
  assert.deepEqual(disk, normalizeLibrary(JSON.parse(JSON.stringify(disk))));
  const chat = recoverQueuedSteering(disk).conversations[0];
  assert.deepEqual(chat.messages.map(message => message.id), ['original-user', requestId]);
  assert.equal(chat.queuePaused, true);
  assert.equal(chat.queuedMessages[0].id, id);
  assert.equal(chat.queuedMessages[0].text, '');
  assert.equal(chat.queuedMessages[0].images[0].dataUrl, images[0].dataUrl);
  const accepted = data(updateSteeringStatus(waiting, requestId, id, 'accepted'));
  assert.deepEqual(recoverQueuedSteering(accepted), accepted);
});

test('reading history during an active task does not move its queued supplement', () => {
  const followUp = { id, mode: 'answer', model: 'fixture', modelMode: 'main', workspaceRoot: 'E:\\project' };
  const messages = insertSteeringMessage(initial(), { requestId, steeringId: id, text: '仍在处理中', followUp });
  const waiting = updateSteeringStatus(messages, requestId, id, 'queued');
  const disk = normalizeLibrary({ activeId: 'chat', conversations: [{ id: 'chat', messages: waiting }] });
  assert.deepEqual(recoverQueuedSteering(disk, activeId => activeId === requestId), disk);
});

function stoppedGoal(goal='只执行一次写入', prefix='开始此目标：') {
  return {goal,goalRun:{status:'paused',rounds:2},messages:[
    {id:'goal-user',role:'user',mode:'code',content:prefix+goal+'\n先核对已有结果，保留已完成的修改。'},
    {id:requestId,role:'assistant',mode:'code',content:'已完成命令',cancelled:true}]};
}
test('goal menu restores the exact paused or resumable goal answer',async()=>{
  const {goalResumeMessageId}=await import('../src/lib/conversation-steering.js');
  for(const prefix of ['开始此目标：','继续此目标：']){const chat=stoppedGoal('第一步\n第二步',prefix);assert.equal(goalResumeMessageId(chat,chat.goal),requestId);}
  const blocked=stoppedGoal();blocked.goalRun.status='blocked';blocked.messages.at(-1).cancelled=false;blocked.messages.at(-1).resumable=true;
  assert.equal(goalResumeMessageId(blocked,blocked.goal),requestId);
});
test('goal menu never resumes a different, completed, running or missing goal',async()=>{
  const {goalResumeMessageId}=await import('../src/lib/conversation-steering.js');const chat=stoppedGoal();
  assert.equal(goalResumeMessageId(chat,'another goal'),undefined);assert.equal(goalResumeMessageId(null,chat.goal),undefined);
  for(const status of ['completed','running',undefined])assert.equal(goalResumeMessageId({...chat,goalRun:{status}},chat.goal),undefined);
  assert.equal(goalResumeMessageId({...chat,goalRun:undefined},chat.goal),undefined);assert.equal(goalResumeMessageId(stoppedGoal(''),''),undefined);
});
test('goal menu cannot attach an unrelated conversation or an active answer',async()=>{
  const {goalResumeMessageId}=await import('../src/lib/conversation-steering.js');
  for(const content of ['无关请求','开始此目标：只执行一次写入但改变条件\n说明','开始此目标：另一个目标\n说明']){const chat=stoppedGoal();chat.messages[0].content=content;assert.equal(goalResumeMessageId(chat,chat.goal),undefined);}
  for(const patch of [{pending:true},{cancelled:false},{id:''}]){const chat=stoppedGoal();Object.assign(chat.messages.at(-1),patch);assert.equal(goalResumeMessageId(chat,chat.goal),undefined);}
  const chat=stoppedGoal();chat.messages.push({role:'user',content:'新的需求'});assert.equal(goalResumeMessageId(chat,chat.goal),undefined);
});
test('goal resume preserves accepted supplements without treating them as a new goal',async()=>{
  const {goalResumeMessageId}=await import('../src/lib/conversation-steering.js');const chat=stoppedGoal();
  chat.messages.splice(1,0,{role:'user',content:'不覆盖已有数据',steering:{status:'accepted'}});
  const before=structuredClone(chat);assert.equal(goalResumeMessageId(chat,chat.goal),requestId);assert.deepEqual(chat,before);
});

test('two typed resumes remain visible after reopening but never replace the task', () => {
  const { turnActions } = createRequire(import.meta.url)('../electron/conversation-turns.cjs');
  const [source, answer] = initial();
  const messages = [source, ...[id, second].map(key => ({ id: key, role: 'user', content: '继续', resumeCommand: true })),
    { ...answer, pending: false, cancelled: true }];
  const saved = normalizeLibrary({ conversations: [{ id: 'chat', messages }], activeId: 'chat' });
  const chat = normalizeLibrary(JSON.parse(JSON.stringify(saved))).conversations[0];
  assert.deepEqual(chat.messages.filter(m => m.resumeCommand).map(m => m.id), [id, second]);
  assert.deepEqual(chat.messages.filter(includesModelHistory).map(m => m.id), [source.id, requestId]);
  assert.equal(turnActions(chat).editMessageId, source.id);
  assert.equal(continuationSource('继续', chat.messages).source.id, source.id);
});
