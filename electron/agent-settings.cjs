const APPROVAL_POLICIES = ['on-request', 'never'];
const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'];
const WEB_SEARCH_MODES = ['disabled', 'cached', 'indexed', 'live'];
const OUTPUT_DETAILS = ['default', 'low', 'medium', 'high'];
const REASONING_SUMMARIES = ['auto', 'concise', 'detailed', 'none'];
const REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const DEFAULT_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MAX_NETWORK_DOMAINS = 100;

function normalizeNetworkDomain(value) {
  if (typeof value !== 'string') return '';
  const host = value.trim().toLowerCase().replace(/^\*\*?\./, '*.').replace(/\.$/, '');
  if (!host || host.length > 253 || /[^a-z0-9.*:-]/i.test(host)) return '';
  if (host !== '*' && host.includes('*') && !host.startsWith('*.') && !host.startsWith('**.')) return '';
  return host;
}

function normalizeAgentSettings(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) value = {};
  const requestedEfforts = Array.isArray(value.availableReasoningEfforts)
    ? new Set(value.availableReasoningEfforts.filter((effort) => typeof effort === 'string'))
    : new Set(DEFAULT_REASONING_EFFORTS);
  let availableReasoningEfforts = REASONING_EFFORTS.filter((effort) => requestedEfforts.has(effort));
  if (!availableReasoningEfforts.length) availableReasoningEfforts = ['max'];
  const defaultReasoningEffort = availableReasoningEfforts.includes(value.defaultReasoningEffort)
    ? value.defaultReasoningEffort
    : availableReasoningEfforts[availableReasoningEfforts.length - 1];

  const normalized = {
    approvalPolicy: APPROVAL_POLICIES.includes(value.approvalPolicy) ? value.approvalPolicy : 'on-request',
    sandboxMode: SANDBOX_MODES.includes(value.sandboxMode) ? value.sandboxMode : 'workspace-write',
    webSearch: WEB_SEARCH_MODES.includes(value.webSearch) ? value.webSearch : 'disabled',
    outputDetail: OUTPUT_DETAILS.includes(value.outputDetail) ? value.outputDetail : 'default',
    reasoningSummary: REASONING_SUMMARIES.includes(value.reasoningSummary) ? value.reasoningSummary : 'auto',
    availableReasoningEfforts,
    defaultReasoningEffort,
    workspaceDependencies: typeof value.workspaceDependencies === 'boolean' ? value.workspaceDependencies : true,
  };
  if (Object.hasOwn(value, 'networkAccess') || Object.hasOwn(value, 'networkDomains') || Object.hasOwn(value, 'allowLocalBinding')) {
    normalized.networkAccess = Boolean(value.networkAccess);
    normalized.networkDomains = Array.isArray(value.networkDomains)
      ? [...new Set(value.networkDomains.map(normalizeNetworkDomain).filter(Boolean))].slice(0, MAX_NETWORK_DOMAINS)
      : [];
    normalized.allowLocalBinding = Boolean(value.allowLocalBinding);
  }
  return normalized;
}

function toCodexConfigArguments(value) {
  const settings = normalizeAgentSettings(value);
  const args = [
    '--config', `approval_policy="${settings.approvalPolicy}"`,
    '--config', `sandbox_mode="${settings.sandboxMode}"`,
    '--config', `web_search="${settings.webSearch}"`,
    '--config', `model_reasoning_effort="${settings.defaultReasoningEffort}"`,
    '--config', `model_reasoning_summary="${settings.reasoningSummary}"`,
  ];
  if (settings.outputDetail !== 'default') {
    args.push('--config', `model_verbosity="${settings.outputDetail}"`);
  }
  if (settings.networkAccess) args.push('--config', 'sandbox_workspace_write.network_access=true');
  const networkDomains = Array.isArray(settings.networkDomains) ? settings.networkDomains : [];
  if (networkDomains.length) {
    const table = networkDomains.map((domain) => `${JSON.stringify(domain)} = "allow"`).join(', ');
    args.push('--config', 'features.network_proxy.enabled=true', '--config', `features.network_proxy.domains={ ${table} }`);
  }
  if (settings.allowLocalBinding) args.push('--config', 'features.network_proxy.allow_local_binding=true');
  args.push(settings.workspaceDependencies ? '--enable' : '--disable', 'workspace_dependencies');
  return args;
}

function modelResponsePreferences(value) {
  const { webSearch, outputDetail, reasoningSummary } = normalizeAgentSettings(value);
  return { webSearch, outputDetail, reasoningSummary };
}

function outputDetailInstruction(detail) {
  return {
    low: '最终回复保持简洁，优先给出结论和必要信息。',
    medium: '最终回复兼顾细节与简洁，补充理解结论所需的信息。',
    high: '最终回复提供较完整的解释、相关边界和必要示例。',
  }[detail] || '';
}

module.exports = {
  APPROVAL_POLICIES,
  DEFAULT_REASONING_EFFORTS,
  OUTPUT_DETAILS,
  REASONING_EFFORTS,
  REASONING_SUMMARIES,
  SANDBOX_MODES,
  WEB_SEARCH_MODES,
  MAX_NETWORK_DOMAINS,
  normalizeNetworkDomain,
  normalizeAgentSettings,
  modelResponsePreferences,
  outputDetailInstruction,
  toCodexConfigArguments,
};
