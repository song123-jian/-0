import { baseOperationName } from './activity-model.js';
import { safeMessageUrl, safePathLabel } from './message-presentation.js';

const readSubjects = new Map([
  ['read_file', '文件'], ['read_files', '文件'], ['artifact_read', '文件'], ['spreadsheet_read', '文件'],
  ['list_directory', '目录'], ['inspect_path', '路径'],
  ['image_read', '图片'], ['skill_read', '技能资料'], ['service_logs', '服务日志'],
  ['browser_read', '网页'], ['browser_snapshot', '网页'], ['external_browser_snapshot', '网页'], ['browser_history', '浏览历史'],
]);

function readSubject(name) {
  const kind = baseOperationName(name);
  return readSubjects.get(kind) || (/^mcp_context_[a-f0-9]+_(?:read|prompt)$/.test(kind) ? '资料' : '');
}

function readTargets(operation, subject) {
  const detail = operation.detail || '';
  if (subject === '网页') {
    const address = safeMessageUrl(operation.path) || safeMessageUrl(detail);
    if (!address) return [];
    const { host, pathname } = new URL(address);
    return [{ text: host + (pathname === '/' ? '' : pathname) }];
  }
  if (subject === '浏览历史') return [];
  if (subject === '服务日志' || subject === '资料') return detail.trim() ? [{ text: detail.trim().slice(0, 120) }] : [];
  const recordedFile = /^(\S[^\r\n]*?) · 从第 \d+ 行$/u.exec(detail)?.[1];
  const confirmedName = operation.progressTarget;
  const paths = Array.isArray(operation.readPaths) && operation.readPaths.length ? operation.readPaths : operation.path ? [operation.path] : [];
  const openable = paths.length && operation.status === 'succeeded' && ['文件', '图片'].includes(subject);
  const labels = paths.length ? paths : [confirmedName || recordedFile];
  return labels.filter(path => typeof path === 'string' && !/[\u0000-\u001f\u007f]/u.test(path))
    .map(path => ({ text: safePathLabel(path), ...(openable && { path }) }))
    .filter(part => part.text);
}

function readCaption(subject, status, hasTarget = false) {
  const verb = { 目录: '查看', 图片: '查看', 路径: '检查' }[subject] || '读取';
  const prefix = {
    running: '正在', succeeded: '已', failed: '未能', cancelled: '已停止', deferred: '暂未',
  }[status];
  const object = subject === '文件' && hasTarget ? '' : subject;
  return prefix ? prefix + verb + object : verb + object + '中断';
}

export function readActivity(operation) {
  const subject = readSubject(operation.name);
  if (!subject) return null;
  const targets = readTargets(operation, subject);
  return { caption: readCaption(subject, operation.status, targets.length > 0), targets, subject };
}

const groupLabels = {
  command: '运行了命令', search: '搜索了内容', web: '搜索了网页',
  edit: '已修改文件', plan: '更新了计划', skill: '技能活动', model: '模型协作', other: '工具操作',
};
const lifecycleLabels = {
  command: { running: '正在运行命令', failed: '命令未成功', cancelled: '命令已停止', interrupted: '命令已中断', deferred: '命令暂未执行' },
  edit: { running: '正在修改文件', failed: '文件修改未成功', cancelled: '文件修改已停止', interrupted: '文件修改已中断', deferred: '文件修改暂未执行' },
};
const headingStatus = ['succeeded', 'running', 'failed', 'cancelled', 'interrupted', 'deferred'];

function category(operation) {
  const name = baseOperationName(operation.name);
  if (name === 'run_command') return 'command';
  if (name === 'search_text') return 'search';
  if (name === 'browser_search') return 'web';
  if (name === 'write_file' || name === 'edit_file') return 'edit';
  if (name === 'update_plan') return 'plan';
  if (name?.startsWith('skill_')) return 'skill';
  if (/^(model|candidate|synthesis)/.test(name)) return 'model';
  return 'other';
}

const readUnits = { 文件: '个文件', 目录: '个目录', 路径: '个路径', 图片: '张图片', '技能资料': '项技能资料', '服务日志': '份服务日志', 网页: '个网页', '浏览历史': '项浏览历史', 资料: '项资料' };
const readVerbs = { 目录: '查看', 图片: '查看', 路径: '检查', '浏览历史': '查看' };
const readPrefixes = { running: '正在', succeeded: '已', failed: '未能', cancelled: '已停止', interrupted: '已中断', deferred: '暂未' };

export function groupHeading(entries) {
  const reads = new Map();
  const kinds = new Map();
  const issues = new Set();
  for (const { operation } of entries) {
    const read = readActivity(operation);
    if (read) {
      const key = read.subject + '\0' + operation.status;
      const existing = reads.get(key);
      reads.set(key, { subject: read.subject, status: operation.status,
        count: (existing?.count || 0) + Math.max(read.targets.length, 1) });
    } else {
      const kind = category(operation);
      if (!kinds.has(kind)) kinds.set(kind, new Set());
      kinds.get(kind).add(operation.status);
    }
    const issue = { failed: '失败', cancelled: '已停止', interrupted: '已中断', deferred: '未执行' }[operation.status];
    if (issue) issues.add(issue);
    if (operation.incompleteRead) issues.add('部分读取未完成');
  }
  const types = Object.keys(groupLabels).filter(kind => kinds.has(kind));
  const readCaptions = [...reads.values()].map(({ subject, status, count }) => {
    const verb = readVerbs[subject] || '读取';
    return (readPrefixes[status] || '') + verb + ' ' + count + ' ' + (readUnits[subject] || '项资料');
  });
  const captions = [...readCaptions, ...types.slice(0, 2).map(kind => {
    const status = headingStatus.find(value => kinds.get(kind).has(value));
    return lifecycleLabels[kind]?.[status] || groupLabels[kind];
  })];
  const caption = captions.join('，');
  return { primary: reads.size ? 'read' : types[0], caption, issues: [...issues].join('、') };
}
