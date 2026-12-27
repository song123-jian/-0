'use strict';

const DELIVERY_SECTIONS = Object.freeze(['方案交付', '实施总结', '程序验收', '未完成', '验证结果', '实施下一步计划']);
const DELIVERY_LABELS = Object.freeze({ ready: '交付使用', partial: '部分交付', incomplete: '尚未完成交付', pending: '尚未完成交付' });
const REVIEW_PENDING_ISSUE = '必需角色的复核尚未通过。';
const relativePath = value => typeof value === 'string' && value.length > 0 && value.length <= 4096
  && !/^[\\/]|^[a-z]:|[\u0000-\u001f\u007f:<>|?*"]/iu.test(value)
  && !value.split(/[\\/]/u).some(part => !part || part === '.' || part === '..');
const count = value => Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 100000) : 0;

function deliveryKind({ mode, readOnly, implementationRequested, compactOnly } = {}) {
  if (compactOnly) return 'answer';
  if (mode === 'plan') return 'plan';
  if (readOnly) return 'answer';
  if (mode === 'office' && implementationRequested) return 'artifact';
  return implementationRequested ? 'implementation' : 'answer';
}

function deliveryInstruction(kind) {
  if (!['plan', 'implementation', 'artifact'].includes(kind)) return '';
  const planOnly = kind === 'plan';
  return '最终交付依次使用六个二级 Markdown 标题，标题不加编号：'
    + DELIVERY_SECTIONS.join('、') + '。'
    + '方案交付下依次使用三级标题“当前已核实状态”“目标运行链”和具体对象的“目标规则”。现状表使用“范围、当前实现、需要改造”三列表头，目标运行链使用纯文本箭头。'
    + (planOnly ? '开头写明只读方案及尚未实施。已读文件可引用已核实的路径和行号。'
       : '方案交付中用 Markdown 文件链接列出实际成品，链接指向本轮工具生成且回读有效的路径。')
    + '实施总结逐项对应原计划。程序验收说明实际入口、版本、操作及结果。'
    + '未完成项写原因、影响和恢复条件。验证结果只引用已完成的工具记录。'
    + '实施下一步计划用从 1 开始连续编号的 Markdown 有序列表，优先列必做与补验步骤，无事项写暂无。'
    + '普通命令退出为0只能证明该命令结果，启动与截图各自只能证明当时状态。'
    + '最后独立使用二级标题“交付状态”，'
     + (planOnly ? '交付完整的方案写“交付使用（只读方案）”。' : '依实际证据选择交付使用、部分交付或尚未完成交付。')
    + '正式正文从“方案交付”开始。过程播报放在正文之前，工具日志和技术依据留在过程与执行详情中。'
    + '状态图标仅用于实施总结、程序验收、未完成、验证结果的状态条目，先写图标与状态文字。标题、表格、下一步计划和交付状态不加图标。'
    + '末行写“使用 Skill：”及实际名称，未使用写无。不要估计耗时或声称不存在的备份、文件、测试与功能验收。';
}

function normalizeDelivery(value) {
  if (value?.version !== 1 || !['implementation', 'artifact', 'plan', 'answer'].includes(value.kind)
    || !Object.hasOwn(DELIVERY_LABELS, value.status)) return null;
  const artifacts = Array.isArray(value.artifacts) ? value.artifacts.filter(file => relativePath(file?.path)
    && Number.isSafeInteger(file.size) && file.size >= 0 && Number.isFinite(file.mtimeMs) && file.mtimeMs >= 0)
    .slice(0, 100).map(({ path, size, mtimeMs }) => ({ path: path.replaceAll('\\', '/'), size, mtimeMs })) : [];
  const strings = input => Array.isArray(input) ? input.filter(item => typeof item === 'string'
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(item)).slice(0, 30).map(item => item.slice(0, 600)) : [];
  const checks = value.checks || {};
  return { version: 1, kind: value.kind, status: value.status, artifacts, issues: strings(value.issues),
    ...(value.status === 'pending' && Object.hasOwn(DELIVERY_LABELS, value.beforeReview) && { beforeReview: value.beforeReview }),
    checks: { writes: count(checks.writes), verifiedWrites: count(checks.verifiedWrites),
      ...(checks.fileSummary && { fileSummary: { ...Object.fromEntries(['total', 'source', 'test', 'generated', 'temporary', 'documentation', 'other'].map(key => [key, count(checks.fileSummary[key])])), complete: checks.fileSummary.complete === true } }),
      commands: count(checks.commands), reads: count(checks.reads),
      ...((count(checks.reports?.passed) || count(checks.reports?.failed)) > 0 && { reports: {
        passed: count(checks.reports.passed), failed: count(checks.reports.failed), passedChecks: count(checks.reports.passedChecks),
        ...(count(checks.reports.recovered) > 0 && { recovered: count(checks.reports.recovered) }),
        ...(count(checks.reports.superseded) > 0 && { superseded: count(checks.reports.superseded) }),
      } }),
      missing: strings(checks.missing).filter(relativePath), ui: checks.ui === true } };
}

module.exports = { DELIVERY_SECTIONS, DELIVERY_LABELS, REVIEW_PENDING_ISSUE, relativePath, deliveryKind, deliveryInstruction, normalizeDelivery };
