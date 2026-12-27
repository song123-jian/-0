'use strict';

const path = require('node:path');
const { createHash } = require('node:crypto');
const { commandEffect } = require('./tool-effects.cjs');

const supportedTools = new Set(['write_file', 'edit_file', 'run_command']);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fields = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const containsProtectedPath = value => value.split('/').some(part => /^(?:\.git|\.agents|\.scodex|\.codex|\.ssh|\.aws|\.azure|secrets|\.env(?:\..*)?|auth\.json|credentials(?:\..*)?|.*\.(?:dpapi|pem|pfx|p12|key))$/iu.test(part));
const validPath = value => typeof value === 'string' && value.length <= 512 && value.trim() === value && !/[\\:<>"|?*\x00-\x1f\x7f]/u.test(value)
  && value.split('/').every(part => part && !/[ .]$/u.test(part) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part))
  && !containsProtectedPath(value);

function independentVerificationCommand(command) {
  return typeof command === 'string' && commandEffect(command) === 'verify' && !/[;&|<>\r\n\x60$]/u.test(command)
    && !/(?:^|\s)(?:-e|-p|-c|--eval|--print)(?:\s|=|$)/u.test(command);
}

function parseSkillChecks(value) {
  if (value === undefined) return undefined;
  const invalid = () => new Error('agents/openai.yaml 的 Scodex 技能事件检查配置无效。');
  if (!fields(value, ['before_tool', 'verification'])) throw invalid();
  const before = value.before_tool === undefined ? [] : value.before_tool;
  if (!Array.isArray(before) || before.length > 8) throw invalid();
  const beforeTool = before.map(item => {
    if (!fields(item, ['tools', 'require_files']) || !Array.isArray(item.tools) || !item.tools.length || item.tools.length > supportedTools.size
      || !item.tools.every(name => supportedTools.has(name)) || !Array.isArray(item.require_files) || !item.require_files.length
      || item.require_files.length > 8 || !item.require_files.every(validPath)) throw invalid();
    return { tools: [...new Set(item.tools)], requireFiles: [...new Set(item.require_files)] };
  });
  let verification;
  if (value.verification !== undefined) {
    const item = value.verification;
    if (!fields(item, ['command', 'cwd', 'min_assertions']) || typeof item.command !== 'string' || item.command.length > 512
      || /[\x00-\x1f\x7f]/u.test(item.command) || !independentVerificationCommand(item.command.trim())) throw invalid();
    const cwd = item.cwd ?? '.', minAssertions = item.min_assertions ?? 1;
    if (cwd !== '.' && !validPath(cwd) || !Number.isSafeInteger(minAssertions) || minAssertions < 1 || minAssertions > 100000) throw invalid();
    verification = { command: item.command.trim(), cwd, minAssertions };
  }
  return beforeTool.length || verification ? { beforeTool, ...(verification && { verification }) } : undefined;
}

const beforeToolFiles = (checks, name) => [...new Set((checks?.beforeTool || []).filter(item => item.tools.includes(name)).flatMap(item => item.requireFiles))];
function skillProofVersion(bodyHash, metadataHash, checks) {
  return checks ? createHash('sha256').update(JSON.stringify([bodyHash, metadataHash])).digest('hex') : bodyHash;
}

function matchesVerificationDirectory(workspaceRoot, workingDirectory, requirement) {
  if (!workspaceRoot || !path.isAbsolute(workingDirectory)) return false;
  const relative = path.relative(path.resolve(workspaceRoot, requirement.cwd), workingDirectory);
  return relative === '';
}

module.exports = { parseSkillChecks, independentVerificationCommand, beforeToolFiles, skillProofVersion, matchesVerificationDirectory };
