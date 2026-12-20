const LIMITS = { requests: '请求限流余量', tokens: 'Token 限流余量' };
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const isoTime = value => Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? new Date(value).toISOString() : null;

function resetTime(value, now) {
  if (!value || value.length > 100) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) return now + Number(value) * 1000;
  if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(value)) {
    let delay = 0;
    for (const part of value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) {
      delay += Number(part[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[part[2]];
    }
    return now + delay;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function normalizeServiceLimits(value) {
  if (!value || !Number.isFinite(Date.parse(value.observedAt)) || !Number.isFinite(Date.parse(value.expiresAt))) return null;
  const windows = Object.keys(LIMITS).flatMap(id => {
    const row = Array.isArray(value.windows) ? value.windows.find(row => row?.id === id) : null;
    if (!row || count(row.limit) === null || row.limit === 0 || count(row.remaining) === null || row.remaining > row.limit) return [];
    return [{ id, label: LIMITS[id], limit: row.limit, remaining: row.remaining,
      resetAt: Number.isFinite(Date.parse(row.resetAt)) ? new Date(row.resetAt).toISOString() : null }];
  });
  return windows.length ? { observedAt: new Date(value.observedAt).toISOString(), expiresAt: new Date(value.expiresAt).toISOString(), windows } : null;
}

function serviceLimitsFromHeaders(headers, now = Date.now()) {
  const windows = Object.keys(LIMITS).flatMap(id => {
    const limitHeader = headers.get('x-ratelimit-limit-' + id);
    const remainingHeader = headers.get('x-ratelimit-remaining-' + id);
    if (!limitHeader || remainingHeader === null) return [];
    const reset = resetTime(headers.get('x-ratelimit-reset-' + id), now);
    return [{ id, limit: Number(limitHeader), remaining: Number(remainingHeader),
      resetAt: isoTime(reset) }];
  });
  const resets = windows.map(row => Date.parse(row.resetAt)).filter(Number.isFinite);
  return normalizeServiceLimits({ observedAt: new Date(now).toISOString(),
    expiresAt: new Date(Math.min(now + 300000, ...resets)).toISOString(), windows });
}

module.exports = { normalizeServiceLimits, serviceLimitsFromHeaders };
