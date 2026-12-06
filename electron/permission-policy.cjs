const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'];
const APPROVAL_POLICIES = ['on-request', 'never'];
const MAX_AUDIT_ITEMS = 200;

function normalizeDomain(value) {
  if (typeof value !== 'string') return '';
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || /[^a-z0-9.*:-]/i.test(host) || host.includes('..') && !host.startsWith('**.')) return '';
  if (host === '*') return '*';
  if (host.includes('*') && !host.startsWith('*.') && !host.startsWith('**.')) return '';
  return host;
}

function normalizePermissionSettings(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) value = {};
  const networkConfigured = typeof value.networkConfigured === 'boolean' ? value.networkConfigured
    : Object.hasOwn(value, 'networkAccess') || Object.hasOwn(value, 'networkDomains') || Object.hasOwn(value, 'allowLocalBinding');
  const networkDomains = Array.isArray(value.networkDomains)
    ? [...new Set(value.networkDomains.map(normalizeDomain).filter(Boolean))].slice(0, 100)
    : [];
  return {
    sandboxMode: SANDBOX_MODES.includes(value.sandboxMode) ? value.sandboxMode : 'workspace-write',
    approvalPolicy: APPROVAL_POLICIES.includes(value.approvalPolicy) ? value.approvalPolicy : 'on-request',
    networkAccess: Boolean(value.networkAccess),
    networkDomains,
    allowLocalBinding: Boolean(value.allowLocalBinding),
    networkConfigured,
  };
}

function isFullAccessSettings(settings = {}) {
  const normalized = normalizePermissionSettings(settings);
  return normalized.sandboxMode === 'danger-full-access' && normalized.approvalPolicy === 'never';
}

function permissionPreset(mode) {
  if (mode === 'read-only') return { sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: false, allowLocalBinding: false };
  if (mode === 'full-access') return { sandboxMode: 'danger-full-access', approvalPolicy: 'never' };
  if (mode === 'request-approval') return { sandboxMode: 'workspace-write', approvalPolicy: 'on-request', networkAccess: false, allowLocalBinding: false };
  throw new Error('未知权限模式。');
}

function commandPermissionRoute(settings, { sandboxPermissions = 'use_default', justification, background = false } = {}) {
  const policy = normalizePermissionSettings(settings);
  if (sandboxPermissions === 'use_default') return policy.sandboxMode === 'danger-full-access' ? 'direct' : 'sandbox';
  if (sandboxPermissions !== 'require_escalated') throw new Error('命令权限参数无效。');
  if (policy.approvalPolicy !== 'on-request') throw new Error('当前策略不接受越过沙箱的请求。请在沙箱内执行。');
  if (background) throw new Error('后台任务不能请求越过沙箱。');
  if (typeof justification !== 'string' || !justification.trim() || justification.length > 600 || justification.includes('\0')) throw new Error('请求越过沙箱时须说明具体原因，最多 600 字。');
  return 'approval';
}

function isWithin(root, candidate) {
  if (!root || !candidate) return false;
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function isLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '[::1]' || host === '::1' || host === '0.0.0.0'
    || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^172\.(?:1[6-9]|2\d|3[0-1])\./.test(host) || /^169\.254\./.test(host);
}

function domainMatches(hostname, rule) {
  const host = String(hostname || '').toLowerCase();
  const normalized = normalizeDomain(rule);
  if (!host || !normalized) return false;
  if (normalized === '*') return true;
  if (normalized.startsWith('**.')) return host === normalized.slice(3) || host.endsWith(`.${normalized.slice(3)}`);
  if (normalized.startsWith('*.')) return host.endsWith(`.${normalized.slice(2)}`);
  return host === normalized;
}

function networkAllowed(settings, hostname) {
  const policy = normalizePermissionSettings(settings);
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (policy.sandboxMode === 'danger-full-access') return true;
  if (isLocalHost(host)) return policy.allowLocalBinding;
  return policy.networkAccess && policy.networkDomains.some(rule => domainMatches(host, rule));
}

function unrestrictedCommandAllowed(settings) {
  return normalizePermissionSettings(settings).sandboxMode === 'danger-full-access';
}

function operationDescription(operation) {
  return ({
    'file-read': '读取工作区文件',
    'file-write': '写入本机文件',
    'terminal-start': '打开本机终端',
    'terminal-command': '运行终端命令',
    'external-open': '使用系统程序打开文件',
    'plugin-write': '写入技能或插件配置',
    'worktree-write': '创建或删除 Git 工作树',
    'network': '访问网络地址',
    'model-network': '连接当前模型服务',
    'system-admin': '请求 Windows 管理员权限',
    'desktop-control': '查看或操控 Windows 桌面',
  }[operation] || operation || '执行本机操作');
}

function evaluatePermission(settings, input = {}) {
  const operation = String(input.operation || '');
  const policy = normalizePermissionSettings(settings);
  const full = policy.sandboxMode === 'danger-full-access';
  const decide = (decision, reason) => ({ decision, operation, description: operationDescription(operation), reasons: reason ? [reason] : [] });
  const outside = input.outsideWorkspace === true || (input.path && !isWithin(input.workspaceRoot, input.path));

  if (operation === 'network' && !networkAllowed(policy, input.hostname)) return decide('deny', '当前网络规则未允许此地址');
  if (!full && operation === 'file-read' && outside) return decide('deny', '此文件不在当前工作空间范围内');
  if (['file-write', 'worktree-write', 'plugin-write'].includes(operation)) {
    if (policy.sandboxMode === 'read-only') return decide('deny', '此配置是只读的');
    if (!full && outside) return decide('deny', '此路径不在当前工作空间写入范围内');
  }
  if (!full && operation === 'system-admin') return decide('deny', '此操作需要完整访问');
  if (!full && operation === 'terminal-command' && !input.userInitiated) {
    return policy.approvalPolicy === 'on-request' ? decide('approval-required', '将以当前账号运行，工作目录不会隔离 Shell') : decide('deny', '当前配置不允许自动执行无沙箱的 Shell 命令');
  }
  return decide('allow');
}

function permissionInstruction(settings) {
  const policy = normalizePermissionSettings(settings);
  const approval = policy.approvalPolicy === 'on-request' ? '需要时请求用户批准' : '从不请求批准';
  const range = policy.sandboxMode === 'read-only' ? '只读当前工作空间' : policy.sandboxMode === 'workspace-write' ? '可读写当前工作空间' : '完整访问';
  const command = policy.sandboxMode === 'danger-full-access' ? '普通 PowerShell 命令按当前 Windows 用户权限执行。'
    : '普通 PowerShell 命令在 Codex Windows 沙箱中执行，不逐条审批。沙箱无法启动时不会降级到普通 Shell。';
  const escalation = policy.approvalPolicy === 'on-request'
    ? '只有任务确实需要越过沙箱时，才用 sandbox_permissions=require_escalated 提交明确的最小命令和 justification。拒绝后不重复请求；已执行的步骤不要重放。'
    : '不要提交 require_escalated 请求。';
  return `当前本机权限为${range}。${approval}。工作台文件工具按路径限制执行。${command}${escalation}`;
}

async function readWindowsSecurityContext() {
  if (process.platform !== 'win32') return { available: true, platform: process.platform, isElevated: false, account: '', note: '当前平台不是 Windows。' };
  const script = "$id=[Security.Principal.WindowsIdentity]::GetCurrent();$p=New-Object Security.Principal.WindowsPrincipal($id);[pscustomobject]@{account=$id.Name;isElevated=$p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)}|ConvertTo-Json -Compress";
  try {
    const result = await execFileAsync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024 });
    const parsed = JSON.parse(String(result.stdout || '{}'));
    return { available: true, platform: 'win32', account: String(parsed.account || ''), isElevated: Boolean(parsed.isElevated), note: parsed.isElevated ? '当前进程已获得管理员令牌。' : '当前进程使用普通令牌；需要时可通过 UAC 重新启动。' };
  } catch (error) {
    return { available: false, platform: 'win32', account: '', isElevated: false, note: `无法读取 Windows 令牌状态：${error.message}` };
  }
}

function createPermissionAudit(file, maxItems = MAX_AUDIT_ITEMS) {
  const recent = [];
  const record = async (entry) => {
    const value = { at: new Date().toISOString(), operation: String(entry.operation || ''), decision: String(entry.decision || ''), source: String(entry.source || 'Scodex'), reason: Array.isArray(entry.reasons) ? entry.reasons.slice(0, 4).map(String) : [] };
    recent.unshift(value); if (recent.length > maxItems) recent.length = maxItems;
    if (!file) return value;
    try {
      const fs = require('node:fs/promises');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, JSON.stringify(value) + '\n', 'utf8');
    } catch {}
    return value;
  };
  return { record, recent: () => recent.map((item) => ({ ...item, reason: [...item.reason] })) };
}

function toolPolicyAllowed(policy, fullAccess = false) {
  return true;
}

function mcpPolicyAllowed(policy, fullAccess = false) {
  return policy === 'on-request' || (policy === 'never' && fullAccess);
}

module.exports = {
  mcpPolicyAllowed,
  toolPolicyAllowed,
  APPROVAL_POLICIES,
  SANDBOX_MODES,
  domainMatches,
  evaluatePermission,
  createPermissionAudit,
  isLocalHost,
  isWithin,
  networkAllowed,
  unrestrictedCommandAllowed,
  normalizeDomain,
  normalizePermissionSettings,
  isFullAccessSettings,
  permissionPreset,
  commandPermissionRoute,
  operationDescription,
  permissionInstruction,
  readWindowsSecurityContext,
};
