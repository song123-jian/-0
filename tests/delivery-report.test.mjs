import assert from 'node:assert/strict';
import test from 'node:test';
import { answerForCopy, deliveryPresentation, deliveryProgress, formatDeliveryDuration, parseDeliveryReport } from '../src/lib/delivery-report.js';

const metadata = { version: 1, kind: 'implementation', status: 'ready', artifacts: [], issues: [], checks: {} };
const headings = ['方案交付', '实施总结', '程序验收', '未完成', '验证结果', '实施下一步计划'];
const format = (...bodies) => headings.map((heading, index) => '## ' + (index + 1) + '. ' + heading + '\n\n' + (bodies[index] || '正文 ' + index)).join('\n\n');

test('delivery reports preserve a preamble, missing sections, and fenced headings in the body', () => {
  const fenced = '~~~md\n## 3. 程序验收\n~~~';
  const report = parseDeliveryReport('引言\n\n## 1. 方案交付\n简报\n\n' + fenced + '\n\n2. **实施总结**\n第一条\n\n### 5. 验证结果\n最后一条');
  assert.equal(report.preamble, '引言');
  assert.equal(report.sections.length, 6);
  assert.equal(report.sections[0].body, '简报\n\n' + fenced);
  assert.equal(report.sections[1].body, '第一条');
  assert.equal(report.sections[2].body, '');
  assert.equal(report.sections[4].body, '最后一条');
  assert.equal(parseDeliveryReport('## 2. 实施总结\n文案仍保留\n\n## 1. 方案交付'), null);
  assert.equal(parseDeliveryReport(fenced), null);
});

test('the system status replaces a standalone claim, and skill lines keep their own position', () => {
  const report = parseDeliveryReport(format() + '\n\n**交付使用。**\n\n使用 Skill：frontend-implementation\n');
  assert.equal(report.sections.at(-1).body, '正文 5');
  assert.equal(report.footer, '使用 Skill：frontend-implementation');
  assert.ok(parseDeliveryReport(format('交付使用的条件见后文。')).sections[0].body.includes('交付使用的条件'));
});

test('unnumbered reports keep an independent delivery status and protect fenced samples', () => {
  const answer = headings.map(heading => '## ' + heading + '\n正文').join('\n\n')
    + '\n\n## 交付状态\n\n**部分交付** 仅可使用已验收范围。\n\n使用 Skill：无';
  const report = parseDeliveryReport(answer);
  assert.equal(report.sections.at(-1).body, '正文');
  assert.equal(report.statusBody, '**部分交付** 仅可使用已验收范围。');
  assert.equal(report.footer, '使用 Skill：无');
  const fenced = parseDeliveryReport('## 方案交付\n```md\n## 交付状态\n示例\n```');
  assert.equal(fenced.statusBody, '');
  assert.match(fenced.sections[0].body, /## 交付状态/);
});

test('copy respects an actual final boundary and preserves the source in an older or stopped reply', () => {
  const message = { role: 'assistant', content: '开始检查\n\n最终答复', finalContentOffset: 6 };
  assert.equal(answerForCopy(message), '最终答复');
  assert.equal(answerForCopy({ ...message, finalContentOffset: message.content.length }), '');
  assert.equal(answerForCopy({ ...message, cancelled: true }), message.content);
  assert.equal(answerForCopy({ ...message, finalContentOffset: undefined }), message.content);
  assert.equal(answerForCopy({ ...message, role: 'user' }), message.content);
  assert.equal(answerForCopy({ ...message, pending: true }), '');
  assert.equal(formatDeliveryDuration(230_000), '3分 50秒');
  assert.equal(formatDeliveryDuration(3_665_000), '1小时 1分 5秒');
  assert.equal(formatDeliveryDuration(undefined), '');
});

test('failed delivery exposes recorded writes, reads, commands and missing files', () => {
  const evidence = { status: 'incomplete', issues: ['尚缺核对'], checks: { writes: 3, verifiedWrites: 1, reads: 2, commands: 1, missing: ['src/a.txt'] } };
  assert.deepEqual(deliveryProgress(evidence, ''), [
    '已记录写入 3 份，已核对 1 份', '回读 2 次，验证命令 1 条', '缺少验证的文件：src/a.txt', '待处理问题 1 项，详见下方核对提示',
  ]);
  assert.deepEqual(deliveryProgress({ ...evidence, status: 'ready', issues: [], checks: {} }, '最终答复'), []);
});

test('live role updates and undo can qualify the receipt without adopting the model text', () => {
  const message = { delivery: { ...metadata, status: 'pending', beforeReview: 'ready', issues: ['必需角色的复核尚未通过。'] } };
  assert.equal(deliveryPresentation(message).status, 'pending');
  assert.equal(deliveryPresentation({ ...message, turnExecution: { roleCollaboration: { requiredReview: false } } }).status, 'ready');
  assert.equal(deliveryPresentation({ ...message, turnExecution: { roleCollaboration: { requiredReview: false } } }, { undone: true }).status, 'incomplete');
  assert.equal(deliveryPresentation({ delivery: metadata }, { undoPending: true }).status, 'pending');
  assert.equal(deliveryPresentation({ delivery: metadata }, null, true).status, 'pending');
  assert.equal(deliveryPresentation({ ...message, pending: true }), null);
});
