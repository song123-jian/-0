import policy from '../../electron/delivery-policy.cjs';
import { hasFinalAnswerBoundary, messageContentParts } from './message-presentation.js';

const { DELIVERY_SECTIONS, DELIVERY_LABELS, REVIEW_PENDING_ISSUE, normalizeDelivery } = policy;
const numberPrefix = /^([1-6])[.．、)]\s*/u;
const markdownFence = /^ {0,3}(\x60{3,}|~{3,})(.*)$/u;
const sectionIndex = new Map(DELIVERY_SECTIONS.map((title, index) => [title, index]));
sectionIndex.set('下一步建议实施', 5);
sectionIndex.set('实施下一步', 5);
const clean = line => line.trim().replace(/^[*_\s]+|[*_\s]+$/gu, '').replace(/[。！!：:]$/u, '').trim();
const declaredStatus = new Set(Object.values(DELIVERY_LABELS));
declaredStatus.add('交付使用（只读方案）');
declaredStatus.add('待验收');

export function answerForCopy(message) {
  if (message.role !== 'assistant') return message.content || '';
  return hasFinalAnswerBoundary(message) || message.pending ? messageContentParts(message).answer : message.content || '';
}

export function formatDeliveryDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours > 0 && hours + '小时', (hours > 0 || minutes > 0) && minutes + '分', seconds % 60 + '秒'].filter(Boolean).join(' ');
}

export function parseDeliveryReport(answer) {
  const lines = answer.split(/\r\n?|\n/u);
  const recognized = [];
  let statusIndex = -1;
  let fence = '';
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const marker = line.match(markdownFence);
    if (marker && (!fence || marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim())) {
      fence = fence ? '' : marker[1];
      continue;
    }
    if (fence || /^[\t ]{4}|^\t/u.test(line)) continue;
    const title = clean(line.replace(/^ {0,3}#{1,6}\s+/u, '').replace(/\s+#+\s*$/u, ''));
    if (title === '交付状态' && /^\s*(?:#|\*\*|__)/u.test(line) && recognized.length) {
      statusIndex = index;
      continue;
    }
    const number = numberPrefix.exec(title);
    const ordinal = sectionIndex.get(clean(title.slice(number?.[0].length || 0)));
    if (ordinal === undefined || !number && !/^\s*(?:#|\*\*|__)/u.test(line)) continue;
    if (statusIndex >= 0 || number && Number(number[1]) !== ordinal + 1 || (recognized.at(-1)?.ordinal ?? -1) >= ordinal) return null;
    recognized.push({ index, ordinal });
  }
  if (!recognized.length) return null;
  let end = lines.length;
  let footer = '';
  // Only a standalone footer outside a fenced block is presentation metadata.
  if (!fence) {
    while (end && !lines[end - 1].trim()) end--;
    if (/^使用\s*Skill\s*[:：]/iu.test(clean(lines[end - 1] || ''))) footer = lines[--end].trim();
    while (end && !lines[end - 1].trim()) end--;
    if (declaredStatus.has(clean(lines[end - 1] || ''))) end--;
  }
  const sections = DELIVERY_SECTIONS.map((title, ordinal) => {
    const location = recognized.findIndex(item => item.ordinal === ordinal);
    return { title, present: location >= 0, body: location < 0 ? '' : lines.slice(recognized[location].index + 1,
      recognized[location + 1]?.index ?? (statusIndex >= 0 ? statusIndex : end)).join('\n').trim() };
  });
  return { preamble: lines.slice(0, recognized[0].index).join('\n').trim(), sections, footer,
    statusBody: statusIndex >= 0 ? lines.slice(statusIndex + 1, end).join('\n').trim() : '' };
}

export function deliveryProgress(evidence, answer = '') {
  if (!evidence) return [];
  const checks = evidence.checks || {};
  const reports = checks.reports;
  const reported = reports ? [[`命令验收报告 ${reports.passed} 份通过（${reports.passedChecks} 个检查项）`,
    reports.failed > 0 && `${reports.failed} 份未通过`, reports.recovered > 0 && `${reports.recovered} 份已恢复`,
    reports.superseded > 0 && `${reports.superseded} 份由新版替代`].filter(Boolean).join(' · ')] : [];
  if (answer && evidence.status === 'ready') return reported;
  const lines = [
    ...reported,
    `已记录写入 ${Number.isFinite(checks.writes) ? checks.writes : 0} 份，已核对 ${Number.isFinite(checks.verifiedWrites) ? checks.verifiedWrites : 0} 份`,
    `回读 ${Number.isFinite(checks.reads) ? checks.reads : 0} 次，验证命令 ${Number.isFinite(checks.commands) ? checks.commands : 0} 条`,
  ];
  if (checks.fileSummary) lines.push('文件分类：源码 ' + checks.fileSummary.source + ' · 测试 ' + checks.fileSummary.test + ' · 生成物 ' + checks.fileSummary.generated + ' · 临时项 ' + checks.fileSummary.temporary + ' · 文档 ' + checks.fileSummary.documentation + ' · 其他 ' + checks.fileSummary.other + (checks.fileSummary.complete ? '' : '（仅已确认范围）'));
  if (Array.isArray(checks.missing) && checks.missing.length) lines.push('缺少验证的文件：' + checks.missing.join('、'));
  if (Array.isArray(evidence.issues) && evidence.issues.length) lines.push(`待处理问题 ${evidence.issues.length} 项，详见下方核对提示`);
  return lines;
}

export function deliveryPresentation(message, change, invalid = false) {
  if (message.pending) return null;
  const value = normalizeDelivery(message.delivery);
  if (!value || !['implementation', 'artifact', 'plan'].includes(value.kind)) return null;
  const role = message.turnExecution?.roleCollaboration;
  let { status, issues, artifacts } = value;
  if (role?.requiredReview === false && value.beforeReview) {
    status = value.beforeReview;
    issues = issues.filter(issue => issue !== REVIEW_PENDING_ISSUE);
  } else if (role?.requiredReview) {
    status = 'pending';
    issues = [...new Set([...issues, REVIEW_PENDING_ISSUE])];
  }
  if (change?.undone || change?.undoPending) {
    return { ...value, status: change.undone ? 'incomplete' : 'pending', artifacts: [],
      label: DELIVERY_LABELS[change.undone ? 'incomplete' : 'pending'], issues: ['本轮文件修改已撤销或尚未完成撤销。'] };
  }
  if (invalid || change?.unavailable) {
    if (status === 'ready') status = 'pending';
    issues = [...issues, change?.unavailable ? '无法读取本轮文件变更记录，请重新打开任务结果。' : '部分交付文件已变化或无法访问，请核对当前版本。'];
  }
  return { ...value, status, issues, artifacts, label: value.kind === 'plan' && status === 'ready' ? '交付使用（只读方案）' : DELIVERY_LABELS[status] };
}
