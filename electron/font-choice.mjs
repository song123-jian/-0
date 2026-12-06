const reserved = new Set(['system', 'default', 'inherit', 'preset']);
const fallbackNames = { fontFamily: 'system', contentFontFamily: 'inherit', codeFontFamily: 'default' };

export function normalizeFontFamily(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  // A single named family, suitable for a quoted CSS font-family value.
  return name.length > 0 && name.length <= 160 && !reserved.has(name.toLowerCase())
    && !/^[a-z][a-z0-9-]*\(/i.test(name)
    && !/[\p{C}"\\,;{}<>]/u.test(name) ? name : null;
}

export function normalizeFontChoice(role, value) {
  if (typeof value !== 'string') return null;
  if (value === fallbackNames[role] || (role === 'contentFontFamily' && value === 'system')) return value;
  return normalizeFontFamily(value);
}
