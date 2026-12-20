'use strict';

const normalize = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
const TOKEN = '[\\p{L}\\p{N}][\\p{L}\\p{N}._/:+\\-]{0,1023}';
const MENTION_TOKEN = '[A-Za-z0-9][A-Za-z0-9._/:+\\-]{0,1023}';

function explicitReferences(prompt, skills) {
  const text = String(prompt || '').replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, ' ');
  const references = [];
  const knownNames = new Set(skills.flatMap(skill => [...aliases(skill)]));
  const clean = value => String(value || '').trim().replace(/^\$/, '').replace(/[.,;!?，。；！？]+$/u, '');
  const add = (value, { direct = true, marked = false } = {}) => {
    const requested = clean(value);
    // An unmarked phrase after “使用技能” is often the task, not the name.
    const identifier = /^[\p{L}\p{N}]+(?:[._/:-]+[\p{L}\p{N}]+)+$/u.test(normalize(requested));
    if (requested && (marked || knownNames.has(normalize(requested)) || identifier)) references.push({ requested, explicit: direct });
  };
  const prose = text.replace(/\x60[^\x60\n]*\x60/gu, ' ');
  for (const match of prose.matchAll(new RegExp(`\\$(${MENTION_TOKEN})`, 'giu'))) {
    if (/[\\A-Za-z0-9_]/u.test(prose[match.index - 1] || '') || /^\s*(?:=|\+=|-=)/u.test(prose.slice(match.index + match[0].length))) continue;
    const known = knownNames.has(normalize(clean(match[1])));
    const requested = /(?:使用|调用|启用|选择|请按|按|用|\buse|\bcall)\s*(?:(?:技能|skill)\s*[:：]?\s*)?$/iu.test(prose.slice(0, match.index));
    if (known || requested) add(match[1], { direct: false, marked: true });
  }
  const verbs = '(?:使用|调用|启用|选择|请按|按|用)';
  const marker = '(?:技能|skill(?![a-z0-9_]))';
  const names = `(?:[「“"'\\x60]([^」”"'\\x60]{1,1024})[」”"'\\x60]|(\\$)?(${TOKEN}))`;
  const prefix = `(?:${verbs}\\s*${marker}|\\b(?:use|call)\\s+(?:the\\s+)?skill(?![a-z0-9_]))`;
  for (const match of text.matchAll(new RegExp(`${prefix}\\s*([:：])?\\s*${names}`, 'giu'))) {
    if (text.slice(0, match.index).split('`').length % 2 === 0) continue;
    const name = match[3] && /^[A-Za-z0-9]/u.test(match[4]) ? match[4].match(new RegExp(`^${MENTION_TOKEN}`, 'u'))?.[0] : match[4];
    add(match[2] || name, { marked: Boolean(match[1] || match[2] || match[3]) });
  }
  for (const match of text.matchAll(new RegExp(`${verbs}\\s+(${TOKEN})\\s*${marker}`, 'giu'))) add(match[1]);
  return references;
}

function aliases(skill) {
  const id = String(skill?.id || '').replaceAll('\\', '/');
  const withoutMarker = id.replace(/\/?SKILL\.md$/iu, '');
  return new Set([skill?.name, id, withoutMarker, withoutMarker.split('/').at(-1)].map(normalize).filter(Boolean));
}

function resolveExplicitSkill(prompt, skills = [], { selectedSkillId = '' } = {}) {
  const references = explicitReferences(prompt, Array.isArray(skills) ? skills : []);
  const empty = { skill: null, requested: '', matches: [] };
  if (!references.length) return { status: 'none', ...empty };
  // A direct instruction takes priority over dollar references quoted as context.
  const direct = references.filter(reference => reference.explicit);
  const requested = [...new Map((direct.length ? direct : references).map(reference => [normalize(reference.requested), reference])).values()];
  const results = requested.map(reference => {
    const needle = normalize(reference.requested);
    const available = Array.isArray(skills) ? skills : [];
    const exactIds = available.filter(skill => normalize(skill.id) === needle);
    let matches = exactIds.length ? exactIds : available.filter(skill => aliases(skill).has(needle));
    if (matches.length > 1 && selectedSkillId) {
      const selected = matches.find(skill => skill.id === selectedSkillId);
      if (selected) matches = [selected];
    }
    return { status: matches.length === 1 ? 'found' : matches.length ? 'ambiguous' : 'missing',
      skill: matches.length === 1 ? matches[0] : null, requested: reference.requested, matches };
  });
  const unresolved = results.find(result => result.status !== 'found');
  if (unresolved) return unresolved;
  const distinct = [...new Map(results.map(result => [result.skill.id, result])).values()];
  if (selectedSkillId && !distinct.some(result => result.skill.id === selectedSkillId)) return { status: 'conflict', ...empty, requested: distinct.map(result => result.requested).join('、'), matches: distinct.map(result => result.skill) };
  if (distinct.length > 1) return { status: 'multiple', ...empty, requested: distinct.map(result => result.requested).join('、'), matches: distinct.map(result => result.skill) };
  return distinct[0];
}

module.exports = { resolveExplicitSkill };
