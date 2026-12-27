'use strict';

const MAX_REPORT_OUTPUT = 32_768;
const HASH = /^[a-f\d]{64}$/iu;
const cleanText = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit
  && !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : '';

function jsonObjects(text) {
  const found = [];
  for (let start = text.indexOf('{'); start >= 0 && start < text.length; start = text.indexOf('{', start + 1)) {
    let depth = 0, quoted = false, escaped = false;
    for (let end = start; end < text.length; end++) {
      const character = text[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') quoted = false;
        continue;
      }
      if (character === '"') quoted = true;
      else if (character === '{') depth++;
      else if (character === '}') {
        depth--;
        if (depth === 0) {
          try {
            const value = JSON.parse(text.slice(start, end + 1));
            if (value && typeof value === 'object' && !Array.isArray(value)) found.push(value);
          } catch { /* Continue at the next opening brace after malformed output. */ }
          break;
        }
      }
    }
    if (found.length >= 16) break;
  }
  return found;
}

function reportFiles(report) {
  const files = [];
  const add = (file, fallbackHash = '') => {
    const filePath = typeof file === 'string' ? file : file?.path;
    const sha256 = typeof file === 'string' ? fallbackHash : file?.sha256 || file?.hash || fallbackHash;
    if (cleanText(filePath, 4096) && (!sha256 || HASH.test(sha256))) {
      files.push({ path: filePath.trim(), ...(sha256 && { sha256: sha256.toLowerCase() }) });
    }
  };
  add(report.entry, report.sha256);
  for (const key of ['files', 'verified_files', 'checked_files']) {
    const value = report[key];
    if (Array.isArray(value)) for (const file of value.slice(0, 100)) add(file);
    else if (value && typeof value === 'object') {
      for (const [filePath, sha256] of Object.entries(value).slice(0, 100)) add({ path: filePath, sha256 });
    }
  }
  return files.filter((file, index) => files.findIndex(other => other.path === file.path && other.sha256 === file.sha256) === index);
}

function normalizedReport(report, operation) {
  const entry = cleanText(report.entry, 4096), version = cleanText(report.version, 64);
  if (!entry || !version) return null;
  const checks = report.checks;
  let count, passed, checkResults;
  if (checks && typeof checks === 'object' && !Array.isArray(checks) && ['passed', 'failed'].includes(report.status)) {
    const results = Object.values(checks);
    if (!results.every(value => typeof value === 'boolean') || !results.length && report.status === 'passed') return null;
    count = results.length;
    passed = report.status === 'passed' && results.every(Boolean);
    checkResults = Object.fromEntries(Object.entries(checks).slice(0, 100));
  } else if (Array.isArray(checks) && checks.length > 0 && ['passed', 'failed'].includes(report.status)) {
    const results = checks.map(value => value === true || value?.passed === true || value?.status === 'passed'
      ? true : value === false || value?.passed === false || value?.status === 'failed' ? false : null);
    if (results.some(value => value === null)) return null;
    count = results.length;
    passed = report.status === 'passed' && results.every(Boolean);
    checkResults = Object.fromEntries(checks.slice(0, 100).map((value, index) => [
      cleanText(value?.name || value?.id || value?.title, 120) || String(index + 1), results[index],
    ]));
  } else if (Number.isSafeInteger(checks) && checks > 0 && Number.isInteger(report.exit_code)
    && typeof report.sha256 === 'string' && HASH.test(report.sha256)) {
    count = checks;
    passed = report.exit_code === 0 && (report.status == null || report.status === 'passed');
  } else return null;
  if (Object.hasOwn(report, 'exit_code') && !Number.isInteger(report.exit_code)) return null;
  passed = passed && operation.status === 'succeeded' && operation.exitCode === 0
    && (!Object.hasOwn(report, 'exit_code') || report.exit_code === 0);
  const sha256 = typeof report.sha256 === 'string' && HASH.test(report.sha256) ? report.sha256.toLowerCase() : '';
  const files = reportFiles(report);
  const entryKey = normalizeEntry(entry);
  const entrySha256 = files.find(file => normalizeEntry(file.path) === entryKey)?.sha256 || sha256;
  return { entry, version, passed, checks: count, ...(sha256 && { sha256 }), ...(entrySha256 && { entrySha256 }),
    ...(checkResults && { checkResults }), files };
}

function normalizeEntry(value) {
  return cleanText(value, 4096)?.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+/gu, '/').toLowerCase() || '';
}

function normalizeAbsolutePath(value) {
  const text = typeof value === 'string' ? value.replaceAll('\\', '/') : '';
  let prefix = '', remainder = text;
  if (/^[a-z]:\//iu.test(text)) { prefix = text.slice(0, 2).toLowerCase() + '/'; remainder = text.slice(3); }
  else if (text.startsWith('//')) { prefix = '//'; remainder = text.slice(2); }
  else if (text.startsWith('/')) { prefix = '/'; remainder = text.slice(1); }
  else return '';
  const segments = [];
  for (const segment of remainder.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!segments.length) return '';
      segments.pop();
    } else segments.push(segment);
  }
  return prefix + segments.join('/');
}

function resolveReportPath(root, value) {
  const absoluteRoot = normalizeAbsolutePath(root);
  if (!absoluteRoot || !cleanText(value, 4096)) return '';
  const absoluteValue = normalizeAbsolutePath(value);
  return absoluteValue || normalizeAbsolutePath(absoluteRoot.replace(/\/$/u, '') + '/' + value.replaceAll('\\', '/'));
}

function numericVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d+(?:\.\d+){1,3})(?:[-+].*)?$/u.exec(value.trim());
  return match ? match[1].split('.').map(Number) : null;
}

function compareVersions(left, right) {
  const a = numericVersion(left), b = numericVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

function reportRecoveryKind(failed, passed) {
  if (!failed || failed.passed || !passed?.passed || normalizeEntry(failed.entry) !== normalizeEntry(passed.entry)
    || !failed.entrySha256 || !passed.entrySha256) return '';
  const failedChecks = Object.entries(failed.checkResults || {}).filter(([, value]) => value === false).map(([name]) => name);
  if (!failedChecks.length || failedChecks.some(name => passed.checkResults?.[name] !== true)) return '';
  const sameArtifact = failed.version === passed.version && failed.entrySha256 === passed.entrySha256;
  if (sameArtifact) return 'recovered';
  const versionOrder = compareVersions(failed.version, passed.version);
  if (versionOrder === -1) return 'superseded';
  return '';
}

function commandVerificationReports(operation) {
  const name = String(operation?.name || '').replace(/^(?:subagent\.)+/u, '');
  const output = typeof operation?.output === 'string' ? operation.output : operation?.activity?.output;
  const truncated = operation?.truncated === true || operation?.activity?.truncated === true;
  if (name !== 'run_command' || operation.replayed || truncated || !['succeeded', 'failed'].includes(operation.status)
    || !Number.isInteger(operation.exitCode) || typeof output !== 'string' || output.length > MAX_REPORT_OUTPUT) return [];
  const seen = new Set(), reports = [];
  for (const value of jsonObjects(output)) {
    const report = normalizedReport(value, operation);
    if (!report) continue;
    const fingerprint = JSON.stringify(report);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    reports.push(report);
  }
  return reports;
}

function commandReportCoversPath(report, target, workspaceRoot, expectedHash = '') {
  if (!report?.passed || !HASH.test(expectedHash) || typeof target !== 'string' || !target
    || typeof workspaceRoot !== 'string' || !workspaceRoot) return false;
  const root = normalizeAbsolutePath(workspaceRoot), expected = resolveReportPath(root, target);
  const windows = /^[a-z]:\//iu.test(root) || root.startsWith('//');
  const key = value => windows ? value.toLowerCase() : value;
  const inside = value => Boolean(root && value && key(value) !== key(root)
    && key(value).startsWith(key(root).replace(/\/$/u, '') + '/'));
  if (!inside(expected)) return false;
  for (const file of report.files || []) {
    const resolved = resolveReportPath(root, file.path);
    if (!inside(resolved) || key(resolved) !== key(expected)) continue;
    if (expectedHash && (!file.sha256 || file.sha256.toLowerCase() !== expectedHash.toLowerCase())) continue;
    return true;
  }
  return false;
}

module.exports = { commandVerificationReports, commandReportCoversPath, normalizeEntry, compareVersions, reportRecoveryKind };
