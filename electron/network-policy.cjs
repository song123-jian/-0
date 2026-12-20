'use strict';

const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'];
const APPROVAL_POLICIES = ['on-request', 'never'];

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

module.exports = { SANDBOX_MODES, APPROVAL_POLICIES, normalizeDomain, normalizePermissionSettings, isLocalHost, domainMatches, networkAllowed };
