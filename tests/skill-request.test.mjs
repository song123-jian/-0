import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { resolveExplicitSkill } = require('../electron/skill-request.cjs');
const skills = [
  { id: 'agents:abc:code-generation/SKILL.md', name: 'code-generation', description: '代码实施' },
  { id: 'local:abc:pdf/SKILL.md', name: 'pdf', description: '读取 PDF' },
];
test('explicit Chinese and dollar skill references resolve only exact available IDs or names', () => {
  assert.equal(resolveExplicitSkill('请使用技能 code-generation 实施', skills).skill.id, skills[0].id);
  assert.equal(resolveExplicitSkill('按 $pdf 读取', skills).skill.id, skills[1].id);
  assert.equal(resolveExplicitSkill('Use Skill: code-generation for this change', skills).skill.id, skills[0].id);
  assert.equal(resolveExplicitSkill('请调用技能 not-installed 完成任务', skills).status, 'missing');
  assert.equal(resolveExplicitSkill('解释这段代码', skills).status, 'none');
});
test('ambiguous explicit aliases are reported rather than selecting an arbitrary Skill', () => {
  const duplicate = [...skills, { id: 'plugin:x:code-generation/SKILL.md', name: 'code-generation', description: '另一来源' }];
  const result = resolveExplicitSkill('使用技能 code-generation', duplicate);
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.skill, null);
});

test('a named Skill request takes precedence over an unrelated dollar reference', () => {
  const result = resolveExplicitSkill('请看 $pdf 示例，但这次使用技能 code-generation', skills);
  assert.equal(result.status, 'found');
  assert.equal(result.skill.id, skills[0].id);
});

test('asking to use an unspecified Skill does not block automatic selection', () => {
  for (const prompt of ['请使用技能检查项目代码', '请使用技能 检查项目代码', '请使用技能 检查 项目代码', '请选择合适的技能检查项目代码', 'Use skill to review the code', 'Call the skill for this analysis', 'Use skills to review the code']) {
    assert.equal(resolveExplicitSkill(prompt, skills).status, 'none', prompt);
  }
});

test('unknown targets require unambiguous syntax; exact Chinese names still work unquoted', () => {
  assert.equal(resolveExplicitSkill('请用 $not-installed 处理', skills).status, 'missing');
  const chinese = [{ id: 'personal:analysis/SKILL.md', name: '数据分析' }];
  assert.equal(resolveExplicitSkill('使用技能 数据分析 核对报表', chinese).skill?.id, chinese[0].id);
  assert.equal(resolveExplicitSkill('使用技能：不存在 核对报表', chinese).status, 'missing');
  assert.equal(resolveExplicitSkill('使用技能「不存在」核对报表', chinese).status, 'missing');
  assert.equal(resolveExplicitSkill('Use skill: "absent skill" to check the project', chinese).status, 'missing');
  assert.equal(resolveExplicitSkill('请使用技能 $不存在 核对报表', chinese).status, 'missing');
});
test('conflicting manual selections are rejected and several exact Skills stay identified', () => {
  assert.equal(resolveExplicitSkill('使用技能 code-generation', skills, { selectedSkillId: skills[1].id }).status, 'conflict');
  assert.equal(resolveExplicitSkill('使用技能 code-generation，再使用技能 pdf', skills).status, 'multiple');
});

test('ordinary variables, prices and quoted code are not Skill requests', () => {
  for (const prompt of ['解释 $HOME 和 $env:PATH 的区别', '$HOME = "C:/work"', '预算 $100，整理报价', '请解释代码 `$pdf`', '```powershell\n使用技能 pdf\n$HOME\n```']) {
    assert.equal(resolveExplicitSkill(prompt, skills).status, 'none', prompt);
  }
});
test('dollar mentions stop before adjacent Chinese task text', () => {
  assert.equal(resolveExplicitSkill('请使用$code-generation处理中文代码', skills).skill?.id, skills[0].id);
  assert.equal(resolveExplicitSkill('请使用$pdf读取中文文件', skills).skill?.id, skills[1].id);
  assert.equal(resolveExplicitSkill('请使用技能$pdf读取中文文件', skills).skill?.id, skills[1].id);
  assert.equal(resolveExplicitSkill('请使用技能 $code-generation处理中文代码', skills).skill?.id, skills[0].id);
});
test('manual source selection disambiguates identical Skill names', () => {
  const duplicate = [...skills, { id: 'plugin:pdf/SKILL.md', name: 'pdf' }];
  assert.equal(resolveExplicitSkill('$pdf 处理', duplicate, { selectedSkillId: duplicate[2].id }).skill?.id, duplicate[2].id);
});
test('escaped mentions, assignments and instructions inside code stay ordinary text', () => {
  for (const prompt of ['\\$pdf', '$pdf = 1', 'foo$pdf', '解释 `使用技能 pdf` 这段文本']) {
    assert.equal(resolveExplicitSkill(prompt, skills).status, 'none', prompt);
  }
  assert.equal(resolveExplicitSkill('使用技能 `pdf` 读取文件', skills).skill?.id, skills[1].id);
});
test('manual selection must agree with every explicit request set', () => {
  const prompt = '使用技能 code-generation，再使用技能 pdf';
  assert.equal(resolveExplicitSkill(prompt, skills, { selectedSkillId: skills[0].id }).status, 'multiple');
  assert.equal(resolveExplicitSkill(prompt, skills, { selectedSkillId: 'other:skill' }).status, 'conflict');
});

test('a full stable identifier takes precedence over another Skill displaying the same text', () => {
  const impostor = { id: 'other:id', name: skills[0].id };
  const result = resolveExplicitSkill('使用技能 ' + skills[0].id, [...skills, impostor]);
  assert.equal(result.skill?.id, skills[0].id);
});
