import assert from 'node:assert/strict';
import test from 'node:test';
import { skillMentionAt, insertSkillMention } from '../electron/skill-invocation.mjs';

test('empty dollar and at-sign queries are valid Skill selectors', () => {
  assert.equal(skillMentionAt('$').query, '');
  assert.equal(skillMentionAt('@').marker, '@');
  assert.equal(skillMentionAt('请检查\n$pd').query, 'pd');
});
test('mentions use the real caret and preserve the following draft', () => {
  const text = '前文\n$pd 后文保持';
  const mention = skillMentionAt(text, 6, 6);
  assert.deepEqual(mention, { start: 3, end: 6, marker: '$', query: 'pd' });
  assert.deepEqual(insertSkillMention(text, mention, 'pdf'), { value: '前文\n$pdf  后文保持', caret: 8 });
  assert.equal(skillMentionAt(text, 4, 6), null);
});
test('code, escaped variables and email addresses do not open a selector', () => {
  for (const input of ['`$pdf', '``$pdf', '```\n$pdf', '~~~md\n@pdf', '\\$pdf', 'user@pdf', 'foo$pdf']) {
    assert.equal(skillMentionAt(input), null, input);
  }
  assert.equal(skillMentionAt('```\ntext\n```\n$pdf').query, 'pdf');
  assert.equal(skillMentionAt('`text` $pdf').query, 'pdf');
});
test('source-qualified identifiers and Chinese queries stay intact', () => {
  assert.equal(skillMentionAt('$plugin:abc:pdf/SKILL.md').query, 'plugin:abc:pdf/skill.md');
  assert.equal(skillMentionAt('@中文技能').query, '中文技能');
});
