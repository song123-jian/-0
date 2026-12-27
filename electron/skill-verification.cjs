'use strict';

const { createHash } = require('node:crypto');
const path = require('node:path');
const { independentVerificationCommand, matchesVerificationDirectory } = require('./skill-checks.cjs');

const hash = value => createHash('sha256').update(value).digest('hex');
const canonicalCommand = command => command.trim().replace(/\s+/gu, ' ').replace(/(^| )\.[\\/]/gu, '$1');

function actualAssertions(result) {
  if (result?.ok !== true || result.exitCode !== 0 || result.truncated || result.cancelled || result.requires_instruction_review) return null;
  const output = typeof result.output === 'string' ? result.output.replace(/\x1b\[[0-9;]*m/gu, '').trim() : '';
  if (!output) return null;
  const reported = [...output.matchAll(/^(?:#|ℹ)\s+pass\s+([1-9]\d*)\s*$/gmu)].at(-1);
  const failed = [...output.matchAll(/^(?:#|ℹ)\s+fail\s+(\d+)\s*$/gmu)].at(-1);
  const pytestSummary = output.split(/\r?\n/u).at(-1).match(/^(?:=+\s*)?([1-9]\d*) passed(?:, \d+ (?:skipped|deselected|warnings?))* in [0-9.]+s(?:\s*=+)?$/u);
  const assertions = reported && failed?.[1] === '0' ? Number(reported[1]) : Number(pytestSummary?.[1]);
  return Number.isSafeInteger(assertions) && assertions > 0 ? { assertions, outputHash: hash(output) } : null;
}

function createSkillVerification(getLoadedSkill, { workspaceRoot } = {}) {
  const checks = new Map();
  let generation = 0;
  function invalidate() {
    generation++;
    checks.clear();
  }
  function prepare(args) {
    const attributed = Object.hasOwn(args, 'skill_id');
    const skill = attributed && typeof args.skill_id === 'string' ? getLoadedSkill(args.skill_id) : null;
    if (attributed && !skill) throw new Error('请用本轮已读取的精确技能标识关联验证，或不填技能标识。');
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    // A compound shell expression could mask the failed check's exit code.
    const verifiable = independentVerificationCommand(command);
    if (!verifiable) {
      if (skill) throw new Error('技能经验只接受可独立核对退出码的验证命令，请单独运行验证。');
      invalidate();
      return null;
    }
    const declared = skill?.skillChecks?.verification;
    if (declared && command !== declared.command) return null;
    const current = generation;
    return (result) => {
      if (current !== generation) return;
      const verified = result?.ok === true && result.exitCode === 0;
      if (!skill) {
        if (!verified) invalidate();
        return;
      }
      const evidence = actualAssertions(result);
      if (!verified || !evidence || declared && (evidence.assertions < declared.minAssertions
        || !matchesVerificationDirectory(workspaceRoot, result.activity?.path || '', declared))) {
        for (const [key, previous] of checks) if (previous?.skillId === skill.skillId) checks.delete(key);
        return;
      }
      // Use the command runner's resolved directory, not a model-supplied alias for it.
      if (typeof result.activity?.path !== 'string' || !path.isAbsolute(result.activity.path)) return;
      const directory = path.normalize(result.activity.path);
      const key = (process.platform === 'win32' ? directory.toLowerCase() : directory) + '\0' + canonicalCommand(command);
      if (checks.has(key) && checks.get(key)?.skillId !== skill.skillId) {
        checks.set(key, null); // The same check in the same directory is not independent evidence for two skills.
        return;
      }
      checks.set(key, { ...skill, verification: { type: 'command', exitCode: 0,
        commandHash: hash(key), proofVersion: 2, ...evidence } });
    };
  }
  function records() {
    const verified = new Map();
    for (const check of checks.values()) {
      if (check && getLoadedSkill(check.skillId)?.skillVersion === check.skillVersion) verified.set(check.skillId, check);
    }
    return [...verified.values()];
  }
  return { invalidate, prepare, records };
}

module.exports = { createSkillVerification };
