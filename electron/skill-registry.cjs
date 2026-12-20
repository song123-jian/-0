'use strict';

const crypto = require('node:crypto');

const SKILL_STATUSES = Object.freeze({
  discovered: 'discovered',
  available: 'available',
  blocked: 'blocked',
  loaded: 'loaded',
  applied: 'applied',
  verified: 'verified',
});

const hash = value => crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, 16);

function sourceIdFor(skill) {
  if (skill?.sourceId) return String(skill.sourceId);
  if (skill?.sourceRoot) return 'path:' + hash(skill.sourceRoot);
  if (skill?.sourceLabel) return 'label:' + hash(skill.sourceLabel);
  return 'skill:' + hash(skill?.id);
}

function normalizeSkill(skill, status = SKILL_STATUSES.discovered, reason = '') {
  return {
    ...skill,
    sourceId: sourceIdFor(skill),
    sourceScope: skill?.originScope || skill?.scope || 'unknown',
    status,
    statusReason: reason || skill?.unavailableReason || '',
  };
}

function createSkillRegistry(initial = [], { isAvailable = () => true } = {}) {
  const records = new Map();

  function refresh(skills = []) {
    const current = new Set();
    for (const skill of Array.isArray(skills) ? skills : []) {
      if (!skill?.id) continue;
      current.add(skill.id);
      const previous = records.get(skill.id);
      const available = isAvailable(skill);
      const status = available && previous && [SKILL_STATUSES.loaded, SKILL_STATUSES.applied, SKILL_STATUSES.verified].includes(previous.status)
        ? previous.status
        : available ? SKILL_STATUSES.available : SKILL_STATUSES.blocked;
      records.set(skill.id, normalizeSkill(skill, status, available ? '' : skill.unavailableReason));
    }
    for (const id of records.keys()) if (!current.has(id)) records.delete(id);
    return list();
  }

  function list(status) {
    return [...records.values()].filter(record => !status || record.status === status);
  }

  function get(id) {
    return records.get(id) || null;
  }

  function mark(id, status, fields = {}) {
    const current = records.get(id);
    if (!current) return null;
    const next = { ...current, ...fields, status };
    records.set(id, next);
    return next;
  }

  refresh(initial);
  return { statuses: SKILL_STATUSES, refresh, list, get, mark, snapshot: () => list().map(record => ({ ...record })) };
}

module.exports = { SKILL_STATUSES, createSkillRegistry, normalizeSkill, sourceIdFor };
