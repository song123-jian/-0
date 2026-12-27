'use strict';

const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fileCategory, summarizeTaskFiles } = require('./task-file-summary.cjs');
const { isVerificationCommand, verificationCommandCoversPath } = require('./agent-runtime.cjs');
const { normalizeDelivery, REVIEW_PENDING_ISSUE } = require('./delivery-policy.cjs');
const { successfulWrite, classifyOperationEffect } = require('./tool-effects.cjs');
const { commandVerificationReports, commandReportCoversPath, reportRecoveryKind } = require('./verification-report.cjs');

const writeReaders = new Map([
  ['write_file', ''], ['edit_file', ''], ['artifact_write', 'artifact_read'], ['artifact_patch', 'artifact_read'],
  ['artifact_image', 'image_read'], ['spreadsheet_edit', 'spreadsheet_read'], ['image_edit', 'image_read'],
]);
const readTools = new Set(['read_file', 'read_files', 'artifact_read', 'spreadsheet_read', 'image_read']);
const nameOf = name => String(name || '').replace(/^(?:subagent\.|takeover_|independent_)+/u, '');
const keyOf = value => process.platform === 'win32' ? value.toLowerCase() : value;
const slash = value => value.split(path.sep).join('/');
const within = (root, file) => {
  const relative = path.relative(root, file);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
const hasPath = value => typeof value === 'string' && value && !/[\u0000-\u001f\u007f]/u.test(value);
const readMethod = target => /\.(?:md|mdx|txt|rst|adoc|csv|tsv)$/iu.test(target) ? 'read_file'
  : /\.(?:docx|pptx|pdf)$/iu.test(target) ? 'artifact_read'
  : /\.xlsx$/iu.test(target) ? 'spreadsheet_read' : /\.(?:png|jpe?g|webp|bmp)$/iu.test(target) ? 'image_read' : '';
const interfaceFile = target => /\.(?:jsx|tsx|css|html?|vue|svelte|exe)$/iu.test(target);
const quoteMarker = /^ {0,3}(\x60{3,}|~{3,})/u;

function linkedPaths(answer, root) {
  const linked = new Set();
  let fence = '';
  for (const line of answer.split(/\r?\n/u)) {
    const marker = line.match(quoteMarker)?.[1];
    if (marker && (!fence || marker[0] === fence[0] && marker.length >= fence.length)) {
      fence = fence ? '' : marker;
      continue;
    }
    if (fence || /^ {4}|\t/u.test(line)) continue;
    for (const match of line.replace(/\x60+[^\x60]*\x60+/gu, '').matchAll(/(?<![!\\])\[[^\]\n]{1,500}\]\((?:<([^>\n]{1,4096})>|([^\n)]{1,4096}))\)/gu)) {
      let destination = (match[1] || match[2]).trim();
      if (/^file:\/\/\/(?!\/)/iu.test(destination)) destination = destination.slice(7);
      try { destination = decodeURIComponent(destination); } catch { continue; }
      if (process.platform === 'win32') destination = destination.replace(/^\/([a-z]:[\\/])/iu, '$1');
      if (hasPath(destination) && !/^[\\/]{2}|:/u.test(destination.replace(/^[a-z]:(?=[\\/])/iu, ''))) {
        const target = path.resolve(root, destination);
        if (within(root, target)) linked.add(keyOf(target));
      }
    }
  }
  return linked;
}

const commandOf = operation => String(operation.command || operation.detail || '').trim();
const commandOk = operation => operation.name === 'run_command' && operation.status === 'succeeded' && operation.exitCode === 0;
const verificationCommand = operation => commandOk(operation) && !/[;&|<>\r\n\x60]/u.test(commandOf(operation))
  && isVerificationCommand(commandOf(operation));
const uiCommand = operation => /(?:(?:[/-]ui|[.-]e2e)\.[cm]?[jt]s\b|^(?:npx\s+)?(?:playwright|cypress)\s+(?:test|run)\b)/iu.test(commandOf(operation));
const interaction = new Set(['desktop_click', 'desktop_drag', 'desktop_element', 'desktop_key', 'desktop_type',
  'browser_click', 'browser_fill', 'browser_press_key', 'external_browser_click', 'external_browser_fill']);
const observation = new Set(['desktop_inspect', 'desktop_element', 'browser_snapshot', 'external_browser_snapshot']);
const reportMentionsTarget = (report, target, root) => (report.files || []).some(file => {
  const resolved = path.resolve(root, file.path);
  return within(root, resolved) && keyOf(resolved) === keyOf(target);
});

async function hashStableFile(target, before) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  const after = await fs.lstat(target);
  if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    throw Error('核验期间文件发生变化');
  }
  return hash.digest('hex');
}

function targetOf(operation) {
  if (operation.name.startsWith('desktop_')) {
    try { return String(JSON.parse(operation.output || '{}').window?.handle || ''); } catch { return ''; }
  }
  return operation.path || '';
}

async function buildDelivery({ workspaceRoot, kind, operations = [], terminal, execution }) {
  if (!['implementation', 'artifact', 'plan'].includes(kind)) return null;
  const root = await fs.realpath(workspaceRoot);
  const absolute = value => path.resolve(root, value);
  const normalized = operations.filter(operation => !operation.replayed).map((operation, index) =>
    ({ ...operation, name: nameOf(operation.name), order: index, time: Date.parse(operation.endedAt) }));
  const later = (event, write) => Number.isFinite(event.time) && Number.isFinite(write.time)
    ? event.time > write.time || event.time === write.time && event.order > write.order
    : event.order > write.order;
  const successful = normalized.filter(operation => operation.status === 'succeeded');
  const written = successful.filter(operation => writeReaders.has(operation.name) && hasPath(operation.path));
  const readbacks = successful.filter(operation => readTools.has(operation.name));
  const reportEvents = [];
  for (const operation of normalized) {
    for (const report of commandVerificationReports(operation)) reportEvents.push({ operation, report });
  }
  const reportRecovery = new Map();
  for (let index = 0; index < reportEvents.length; index++) {
    const failure = reportEvents[index];
    if (failure.report.passed) continue;
    for (const candidate of reportEvents) {
      if (candidate === failure || !later(candidate.operation, failure.operation)) continue;
      const kind = reportRecoveryKind(failure.report, candidate.report);
      if (kind) { reportRecovery.set(index, { kind, operation: candidate.operation }); break; }
    }
  }
  const reports = { passed: 0, failed: 0, passedChecks: 0, recovered: 0, superseded: 0 };
  const reportedOperations = new Set(reportEvents.map(item => item.operation));
  reportEvents.forEach(({ operation, report }, index) => {
    if (report.passed) { reports.passed++; reports.passedChecks += report.checks; return; }
    const recovery = reportRecovery.get(index);
    if (recovery?.kind === 'recovered') reports.recovered++;
    else if (recovery?.kind === 'superseded') reports.superseded++;
    else reports.failed++;
  });
  const commandChecks = successful.filter(operation => !reportedOperations.has(operation) && verificationCommand(operation));
  const interactions = successful.filter(operation => interaction.has(operation.name));
  const record = terminal.fileChanges;
  const issues = [];
  if (record?.undone || record?.undoPending) issues.push('本轮文件修改已撤销或尚未完成撤销。');
  if (record?.warning || record?.unavailable || record?.coverage?.complete === false) issues.push('部分文件变更尚未完整核对。');
  if (terminal.type !== 'complete') issues.push(terminal.type === 'cancelled' ? '任务已中断。' : '本轮执行未成功结束。');
  const content = String(terminal.text || '');
  const offset = Number.isInteger(terminal.finalContentOffset) ? terminal.finalContentOffset : 0;
  const answer = content.slice(offset).trim();
  if (!answer && terminal.type === 'complete') issues.push('本轮尚未生成可交付的最终答复。');
  if (terminal.goalStatus === 'blocked') issues.push('持续目标仍有阻塞。');
  const lastPlan = successful.findLast(operation => Array.isArray(operation.plan))?.plan;
  if (kind !== 'plan' && lastPlan?.some(step => step.status !== 'completed')) issues.push('任务计划仍有未完成步骤。');

  const candidates = new Map();
  for (const operation of written) {
    const target = absolute(operation.path);
    const key = keyOf(target);
    if (!candidates.has(key) || later(operation, candidates.get(key))) {
      candidates.set(key, { target, time: operation.time, order: operation.order,
        reader: writeReaders.get(operation.name) || readMethod(target), hash: operation.hash || '' });
    }
  }
  for (const file of record?.files || []) {
    if (!hasPath(file.path)) continue;
    const target = absolute(file.path), key = keyOf(target);
    const current = candidates.get(key);
    const timestamp = Number.isFinite(file.lastWriteAt) ? file.lastWriteAt : NaN;
    if (!current || Number.isFinite(timestamp) && timestamp > current.time) {
      candidates.set(key, { target, time: timestamp, order: current?.order ?? Infinity,
        reader: readMethod(target), hash: file.hash || '' });
    }
    if (file.kind === 'deleted') candidates.get(key).deleted = true;
  }
  const latestUiChange = [...candidates.values()].filter(file => interfaceFile(file.target));
  const afterUiChange = event => latestUiChange.every(change => later(event, change));
  const confirmedInteraction = interactions.some(action => {
    const target = targetOf(action);
    return target && afterUiChange(action) && successful.some(check => observation.has(check.name)
      && targetOf(check) === target && later(check, action));
  });
  const ui = commandChecks.some(event => uiCommand(event) && afterUiChange(event)
    && latestUiChange.every(change => verificationCommandCoversPath(commandOf(event), change.target, root))) || confirmedInteraction;
  if ((latestUiChange.length || interactions.length) && !ui) issues.push('界面功能验收尚未形成记录。');

  const links = linkedPaths(answer, root);
  const artifacts = [], missing = [];
  let verifiedWrites = 0;
  const verifiedTargets = new Set();
  if (!record?.undone && !record?.undoPending) for (const entry of candidates.values()) {
    const { target, reader } = entry;
    if (!within(root, target)) { issues.push('有文件位于本轮项目范围外，尚未核验。'); continue; }
    const relative = slash(path.relative(root, target));
    if (fileCategory(relative) === 'temporary' && !links.has(keyOf(target))) { verifiedTargets.add(keyOf(target)); continue; }
    try {
      const info = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      if (entry.deleted) {
        if (info || !commandChecks.some(check => later(check, entry))) missing.push(relative);
        else { verifiedWrites++; verifiedTargets.add(keyOf(target)); }
        continue;
      }
      const real = await fs.realpath(target);
      if (!info?.isFile() || !within(root, real) || keyOf(real) !== keyOf(target)) throw Error('not a regular project file');
      const reportCandidates = reportEvents.filter(item => item.report.passed && later(item.operation, entry)
        && reportMentionsTarget(item.report, target, root));
      const reportHash = reportCandidates.length ? await hashStableFile(target, info) : '';
      const verified = (reader
        ? readbacks.some(read => later(read, entry) && (read.name === reader && hasPath(read.path) && keyOf(absolute(read.path)) === keyOf(target)
          || reader === 'read_file' && read.name === 'read_files' && read.readPaths?.some(value => hasPath(value) && keyOf(absolute(value)) === keyOf(target))))
        : commandChecks.some(check => later(check, entry) && verificationCommandCoversPath(commandOf(check), target, root))
          || reportCandidates.some(item => commandReportCoversPath(item.report, target, root, reportHash))
          || interfaceFile(target) && ui);
      if (!verified) { missing.push(relative); continue; }
      verifiedWrites++;
      verifiedTargets.add(keyOf(target));
      const deliverable = /\.(?:docx|pptx|xlsx|pdf|csv|tsv|png|jpe?g|webp|md|txt|zip|exe)$/iu.test(relative);
      const excluded = /(?:^|\/)(?:node_modules|\.git|\.cache|cache|tmp|temp|__pycache__)(?:\/|$)/iu.test(relative);
      const internal = /^(?:src|electron|scripts|build|tests?)\//iu.test(relative)
        || /(?:^|\/)(?:AGENTS|HANDOFF|TEST_HANDOFF|README|LICENSE)\.md$/iu.test(relative);
      if (deliverable && !excluded && (links.has(keyOf(target)) || !internal)) artifacts.push({ path: relative, size: info.size, mtimeMs: info.mtimeMs });
    } catch {
      missing.push(relative);
      issues.push('部分文件已移走、变更类型或无法读取。');
    }
  }
  if (reports.failed) issues.push('有验收报告未通过，且没有匹配的后续通过报告。');
  if (missing.length) issues.push('写入后验证尚未完成，请查看缺少验证的文件。');

  const applied = successful.filter(successfulWrite);
  const noAction = !candidates.size && !applied.length;
  if (kind === 'plan' && !noAction) issues.push('本轮只读方案含有实际写入，需要核对影响范围。');
  if (kind !== 'plan' && noAction) issues.push('尚未记录到实施成果。');
  const unverifiedEffects = successful.some(operation => classifyOperationEffect(operation) === 'unknown'
    && !(operation.name === 'run_command' && operation.exitCode === 0 && operation.trackedWritePaths?.length > 0
      && operation.trackedWritePaths.every(value => hasPath(value) && verifiedTargets.has(keyOf(absolute(value))))));
  if (unverifiedEffects) issues.push('部分操作的实际影响尚未核实。');
  if (kind !== 'plan' && !candidates.size && applied.length && !ui && !commandChecks.some(check => applied.some(action => later(check, action)))) {
    issues.push('已记录操作结果，尚缺独立验证。');
  }
  const failures = normalized.filter(operation => !reportedOperations.has(operation) && ['failed', 'cancelled', 'interrupted'].includes(operation.status));
  if (failures.some(operation => !successful.some(check => !reportedOperations.has(check) && later(check, operation) && check.name === operation.name
    && (operation.name === 'run_command' ? commandOf(check) === commandOf(operation)
      : Boolean(operation.path) && check.path === operation.path)))) issues.push('执行记录中仍有未核实的异常。');
  const requiredReview = execution?.roleCollaboration?.requiredReview;
  let status = issues.length ? artifacts.length ? 'partial' : 'pending' : 'ready';
  if (kind !== 'plan' && noAction || terminal.type !== 'complete' && !artifacts.length || record?.undone) status = 'incomplete';
  const beforeReview = requiredReview ? status : undefined;
  if (requiredReview) { issues.push(REVIEW_PENDING_ISSUE); status = 'pending'; }
  const fileSummary = summarizeTaskFiles([...candidates.values()].map(entry => ({ path: slash(path.relative(root, entry.target)) })), !record?.warning && record?.coverage?.complete !== false);
  const temporaryWrites = [...candidates.values()].filter(entry => fileCategory(slash(path.relative(root, entry.target))) === 'temporary'
    && !links.has(keyOf(entry.target))).length;
  return normalizeDelivery({ version: 1, kind, status, beforeReview, artifacts, issues: [...new Set(issues)],
    checks: { fileSummary, writes: Math.max(0, candidates.size - temporaryWrites), verifiedWrites, commands: commandChecks.length, reads: readbacks.length, missing, ui, reports } });
}

module.exports = { buildDelivery, commandVerificationReports };
