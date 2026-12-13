import assert from 'node:assert/strict';
import { test } from 'node:test';
import taskIntent from '../electron/task-intent.cjs';
import evidence from '../electron/task-intent-evidence.cjs';

const { findIntentEvidence, preparePeriodEvidence, applyPeriodEvidence } = evidence;

const sample = { status: 'ready', goal: '整理库存', scope: ['本月'], deliverables: ['库存.xlsx'],
  constraints: ['保留原件'], sourceIds: ['A1'], assumptions: [], acceptanceCriteria: ['合计可对账'], questions: [] };
const sources = [{ id: 'A1', label: '库存.csv' }];
function complete(value = sample, finish_reason = 'stop', extras = {}) {
  return { choices: [{ finish_reason, message: { role: 'assistant', content: JSON.stringify(value), ...extras } }] };
}

test('versioned specification preserves exact scope, field and source values', () => {
  assert.deepEqual(taskIntent.parseTaskIntent(complete(), sources), { schemaVersion: 1, ...sample });
});

test('a clarification presents one actionable question and makes room for missing fields', () => {
  const value = { ...sample, status: 'clarify', goal: '', deliverables: [], acceptanceCriteria: [], questions: ['需要整理哪一期？'] };
  assert.equal(taskIntent.parseTaskIntent(complete(value), sources).status, 'clarify');
  assert.throws(() => taskIntent.parseTaskIntent(complete({ ...value, questions: [] }), sources), /字段约定/);
  assert.throws(() => taskIntent.parseTaskIntent(complete({ ...value, questions: ['哪月？', '哪年？'] }), sources), /字段约定/);
});

test('wrong field sets, empty required values and invented sources fail closed', () => {
  for (const value of [{ ...sample, approval: true }, { ...sample, scope: '本月' }, { ...sample, goal: '' },
    { ...sample, acceptanceCriteria: [] }, { ...sample, goal: '双行\n文字' }]) {
    assert.throws(() => taskIntent.parseTaskIntent(complete(value), sources), /字段约定/);
  }
  for (const ids of [['A2'], ['A1', 'A1']]) {
    assert.throws(() => taskIntent.parseTaskIntent(complete({ ...sample, sourceIds: ids }), sources), /资料编号/);
  }
});

test('truncation, refusal, invalid JSON and tool calls never yield a specification', () => {
  assert.throws(() => taskIntent.parseTaskIntent(complete(sample, 'length'), sources), /不完整/);
  assert.throws(() => taskIntent.parseTaskIntent(complete(sample, 'stop', { refusal: 'no' }), sources), /拒绝/);
  assert.throws(() => taskIntent.parseTaskIntent(complete(sample, 'stop', { content: '{' }), sources), /JSON/);
  assert.throws(() => taskIntent.parseTaskIntent(complete(sample, 'stop', { tool_calls: [{ id: 'fixture' }] }), sources), /工具调用/);
  assert.throws(() => taskIntent.parseTaskIntent(complete(sample, 'tool_calls'), sources), /完整/);
});

test('isolated preview accepts loopback and requires opt-in HTTPS GPT Chat Completions for an online route', () => {
  const { taskIntentModelRoute } = taskIntent;
  const endpoint = 'https://models.example.test/v1/chat/completions';
  const online = { endpoint, apiProtocol: 'chat', model: 'gpt-6.2-sol' };
  assert.equal(taskIntentModelRoute(online), null);
  assert.equal(taskIntentModelRoute(online, true), 'online');
  for (const change of [
    { endpoint: '%%%' }, { endpoint: endpoint.replace('https:', 'http:') },
    { endpoint: endpoint.replace('models', 'user:password@models') }, { endpoint: endpoint + '?extra=1' },
    { endpoint: endpoint + '#fragment' }, { endpoint: endpoint.replace('/chat/completions', '/responses') },
    { apiProtocol: 'responses' }, { model: 'other-model' }, { localModel: true },
  ]) assert.equal(taskIntentModelRoute({ ...online, ...change }, true), null);
  for (const host of ['127.0.0.1', '[::1]']) {
    assert.equal(taskIntentModelRoute({ endpoint: 'http://' + host + ':4000/v1/chat/completions', apiProtocol: 'chat' }), 'loopback');
  }
});

test('model-returned markup is escaped in chat text', () => {
  const spec = { ...sample, goal: '![摘要](https://example.test/demo.png)' };
  assert.match(taskIntent.taskIntentPreviewText({ spec, sources }), /\\!\\\[摘要\\\]/u);
});

test('recognized month conflicts produce a single question and accept equivalent month names', () => {
  const conflict = findIntentEvidence({
    latest: '整理盘点.xlsx。数据仅纳入３月记录；并且务必统计四月数据。',
    history: [],
  }, false);
  assert.match(conflict.question, /3.*四.*确认/u);
  assert.deepEqual(conflict.constraints, []);
  for (const latest of [
    '只统计 03 月数据，同时必须汇总三月数据。',
    '只统计三月至四月的记录，同时必须列出四月汇总。',
    '封面只统计三月，附录必须统计四月。',
    '要求复制「只统计三月，同时必须统计四月」，放到答复末尾。',
    '仅统计三月，若要作趋势对照还必须纳入四月。',
    '只统计三月，如果符合条件，再纳入四月。',
  ]) {
    assert.equal(findIntentEvidence({ latest, history: [] }, false).question, '', latest);
  }
});

test('same receipt without a selection rule elicits clarification for one requested period', () => {
  const latest = '整理最近收到的那份盘点。四月与 5 月的两份材料同一天收到。';
  assert.match(findIntentEvidence({ latest, history: [] }, false).question, /四月还是5 月/u);
  for (const suffix of ['按期次选最晚。', '只用 5 月。', '只统计五月。']) {
    assert.equal(findIntentEvidence({ latest: latest + suffix, history: [] }, false).question, '', suffix);
  }
  assert.equal(findIntentEvidence({ latest: '比较最近那期与上一期。四月与 5 月同时收到。', history: [] }, false).question, '');
  assert.equal(findIntentEvidence({ latest: '整理最近那份盘点。三月和 4 月的材料陆续收到。', history: [] }, false).question, '');
});

test('direct hard constraints keep quoted arguments and formatted numbers but omit citations and conditions', () => {
  const latest = '硬约束：保留“原始表”。结果只列数量小于 1,000 的商品；仅统计周一至周五。附注引用「禁止发送；不列成本」。';
  assert.deepEqual(findIntentEvidence({ latest, history: [] }, false).constraints,
    ['保留“原始表”', '结果只列数量小于 1,000 的商品', '仅统计周一至周五']);
  for (const value of [
    '只统计三月，如果三月缺失则统计四月。',
    '例如：保留甲组；不列价格。',
    '附注如下\n> 不列成本\n> 只统计东区',
  ]) assert.deepEqual(findIntentEvidence({ latest: value, history: [] }, false).constraints, [], value);
});

test('an explicit carry-forward uses only the referenced or nearest eligible user clause', () => {
  const latest = '改成材料.pptx。其他要求沿用。';
  const history = [{ role: 'user', content: '不列收入', repliedTo: true },
    { role: 'user', content: '不列成本' }, { role: 'assistant', content: '不得列人员信息' }];
  assert.deepEqual(findIntentEvidence({ latest, history }, true).constraints, ['不列收入']);
  assert.deepEqual(findIntentEvidence({ latest, history }, false).constraints, []);
  assert.deepEqual(findIntentEvidence({ latest, history: history.slice(1) }, true).constraints, ['不列成本']);
  assert.deepEqual(findIntentEvidence({ latest, history: [{ ...history[0], excerptOnly: true }] }, true).constraints, []);
  assert.deepEqual(findIntentEvidence({ latest, history: [{ ...history[2], repliedTo: true }, history[1]] }, true).constraints, []);
});

const receiptText = '把最近那期库存盘点整理成版次.docx。4 月与 5 月的材料同一天收到。';
const noHistory = latest => ({ latest, history: [], sources: [] });

test('an explicit selection removes receipt metadata and preserves the chosen month', () => {
  const latest = receiptText + '按期次选日期靠后的 5 月材料。保留原表。';
  const context = noHistory(latest);
  const evidence = preparePeriodEvidence(context);
  assert.equal(context.latest, latest);
  assert.match(evidence.context.latest, /5月的库存盘点.*版次\.docx.*选定5月材料.*保留原表/u);
  assert.doesNotMatch(evidence.context.latest, /最近|日期靠后|4 月|同一天/u);
  const value = { ...sample, scope: ['4月与5月的库存盘点材料同一天收到', '第二仓'] };
  assert.deepEqual(applyPeriodEvidence(value, evidence).scope, ['第二仓', '5月']);
  assert.deepEqual(applyPeriodEvidence({ ...value, acceptanceCriteria: [] }, evidence).acceptanceCriteria, ['所用材料属于已选定的5月']);
  assert.throws(() => applyPeriodEvidence({ ...value, scope: ['第二仓4月与5月'] }, evidence), /未选期次/u);
  assert.throws(() => applyPeriodEvidence({ ...value, constraints: ['也统计四月'] }, evidence), /未选期次/u);
  assert.throws(() => applyPeriodEvidence({ ...value, scope: ['五月和六月'] }, evidence), /未选期次/u);
});

test('an answer to a displayed period question preserves prior requirements and source bindings', () => {
  const lastUser = { role: 'user', content: receiptText + '不列成本。', sourceIds: ['A1'] };
  const question = '两期材料的收件时间不足以决定要用哪期。请确认要整理四月还是5 月的材料？';
  const assistant = { role: 'assistant', content: '需求预检 · 待补充\n\n**请补充** ' + question, sourceIds: [] };
  const context = { ...noHistory('选 5 月的盘点材料，仍要提交版次.docx。'), history: [lastUser, assistant] };
  const evidence = preparePeriodEvidence(context);
  assert(evidence.answered);
  assert.deepEqual(evidence.context.history, [{ ...lastUser, content: '把5月的库存盘点整理成版次.docx。不列成本。' }]);
  assert.equal(context.history.length, 2);
  assert.equal(findIntentEvidence(evidence.context, evidence.answered).constraints[0], '不列成本');
  const separate = { ...context, history: [lastUser, { ...assistant, content: '请确认需要整理四月还是五月的材料，以及收件人？' }] };
  assert.equal(preparePeriodEvidence(separate).context, separate);
});

test('conditional or contradictory choices leave their original context intact', () => {
  for (const latest of [
    receiptText + '示例是「选 5 月材料」。',
    receiptText + '选 5 月材料，四月另做对比。',
    receiptText + '选五月材料，如果缺档则改用四月。',
    receiptText + '选6月作为计划。',
    receiptText + '选5月和6月的记录。',
    receiptText + '选5月以前的记录。',
    receiptText + '选五月之外的记录。',
    receiptText.replace('把最近那期', '不要最近那期') + '选5月材料。',
    receiptText.replace('把最近那期', '把「最近那期」与最近那期') + '选5月材料。',
    receiptText + '按期次选日期靠后的 4 月材料。',
  ]) {
    const context = noHistory(latest);
    assert.equal(preparePeriodEvidence(context).context, context, latest);
  }
});

test('a chosen period leaves independent authorization questions intact', () => {
  const context = noHistory(receiptText + '选 5 月材料，发给合作方。未确定收件人和允许发送的字段。');
  const evidence = preparePeriodEvidence(context);
  assert.doesNotMatch(evidence.context.latest, /同一天/u);
  assert.match(evidence.context.latest, /未确定收件人和允许发送的字段/u);
  const missing = { ...sample, acceptanceCriteria: [], status: 'clarify', questions: ['发给谁，允许外发哪些字段？'] };
  assert.equal(applyPeriodEvidence(missing, evidence), missing);
});

test('an explicit month endpoint criterion fills a structurally empty acceptance list', () => {
  const latest = '汇总西区出货数量，只统计三月至四月记录，起止月份均计入。输出 出货.xlsx。';
  const empty = { ...sample, scope: ['西区', '三月至四月'], acceptanceCriteria: [] };
  const evidence = preparePeriodEvidence(noHistory(latest));
  assert.deepEqual(applyPeriodEvidence(empty, evidence), { ...empty, acceptanceCriteria: ['起止月份均计入'] });
  assert.equal(applyPeriodEvidence(sample, evidence), sample);
  for (const input of [latest.replace('起止月份均计入', '例如，起止月份均计入'), latest.replace('三月', '十二月'),
    latest.replace('起止月份均计入', '输出表格即可')]) {
    assert.equal(applyPeriodEvidence(empty, preparePeriodEvidence(noHistory(input))), empty);
  }
});
