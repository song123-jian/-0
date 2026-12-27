'use strict';

const { canUseSkill } = require('./skill-context.cjs');

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const normalize = value => String(value || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
const words = value => [...new Set([...segmenter.segment(value)].filter(part => part.isWordLike).map(part => part.segment))];
const weakTerms = new Set(['请', '帮', '一下', '的', '了', '和', '与', '或', '用', '需要', 'the', 'a', 'an', 'for', 'to', 'and']);
const metadataFields = [['name', 5], ['displayName', 5], ['description', 2], ['shortDescription', 2]];

function rankSkillMatches(skills, query) {
  const needle = normalize(query);
  const terms = words(needle).filter(term => !weakTerms.has(term)).slice(0, 32);
  return skills.map(skill => {
    const eligible = !skill.unavailableReason;
    const reasons = [];
    if (needle && normalize(skill.id) === needle) reasons.push({ field: 'id', exact: true, terms: [], points: 50 });
    for (const [field, weight] of metadataFields) {
      if (!needle) break;
      const value = normalize(skill[field]);
      if (!value) continue;
      const exact = needle === value;
      const phrase = !exact && terms.length > 1 && value.includes(needle);
      const valueWords = new Set(words(value));
      const hits = terms.filter(term => valueWords.has(term) || /\p{Script=Han}/u.test(term) && value.includes(term));
      const points = (exact ? weight * 4 : phrase ? weight * 2 : 0) + hits.length * weight;
      if (points) reasons.push({ field, exact, phrase, terms: hits, points });
    }
    const score = reasons.reduce((total, reason) => total + reason.points, 0);
    return { skill, eligible, score, reasons };
  }).filter(row => !needle || row.score > 0)
    .sort((a, b) => (needle ? Number(b.eligible) - Number(a.eligible) : 0) || b.score - a.score
      || a.skill.name.localeCompare(b.skill.name) || a.skill.id.localeCompare(b.skill.id));
}

function evaluateSkillMatching(skills, preferences, input) {
  const { skillId, positive = [], negative = [] } = input || {};
  const valid = cases => Array.isArray(cases) && cases.length <= 20
    && cases.every(text => typeof text === 'string' && text.trim() && text.length <= 200 && !/[\x00-\x1f\x7f]/u.test(text));
  if (typeof skillId !== 'string' || skillId.length > 1024 || !valid(positive) || !valid(negative) || positive.length + negative.length === 0) {
    throw Error('请选择技能并填写匹配用例。正例和反例各最多 20 条，每条 1–200 字。');
  }
  const available = skills.filter(skill => skill.absolutePath && canUseSkill(preferences, skill)
    && skill.allowImplicitInvocation !== false && !skill.unavailableReason);
  if (!available.some(skill => skill.id === skillId)) throw Error('此技能当前不可自动匹配，请检查停用、显式调用和依赖状态。');
  const cases = [...positive.map(query => ({ query, shouldMatch: true })), ...negative.map(query => ({ query, shouldMatch: false }))].map(item => {
    const candidates = rankSkillMatches(available, item.query).slice(0, 3).map(({ skill, score, reasons }) => ({
      id: skill.id, name: skill.displayName || skill.name, source: skill.sourceLabel || '', score, reasons,
    }));
    const rank = candidates.findIndex(row => row.id === skillId) + 1;
    return { ...item, rank, passed: item.shouldMatch ? rank > 0 : rank === 0, candidates };
  });
  return {
    cases, positiveTotal: positive.length, negativeTotal: negative.length,
    positiveTop1: cases.filter(item => item.shouldMatch && item.rank === 1).length,
    positiveTop3: cases.filter(item => item.shouldMatch && item.rank > 0).length,
    falsePositives: cases.filter(item => !item.shouldMatch && item.rank > 0).length,
  };
}

module.exports = { rankSkillMatches, evaluateSkillMatching };
