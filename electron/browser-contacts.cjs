const path = require('node:path');
const crypto = require('node:crypto');
const { createJsonStore } = require('./storage.cjs');

const CONTACT_FIELDS = ['name', 'email', 'tel', 'address-line1', 'address-line2', 'address-level2', 'address-level1', 'postal-code', 'country-name'];
const MAX_CONTACTS = 100;
const MAX_VALUE = 256;
const EMPTY = { version: 1, encrypted: '' };

function createBrowserContacts(root, encryption) {
  const store = createJsonStore(path.join(root, 'browser-contacts.json'), EMPTY);
  const available = () => encryption.isEncryptionAvailable() && encryption.getSelectedStorageBackend?.() !== 'basic_text';
  function decode(state) {
    if (state.version !== 1 || typeof state.encrypted !== 'string') throw new Error('联系信息文件格式无效。');
    if (!state.encrypted) return [];
    if (!available()) throw new Error('当前系统加密不可用。');
    try {
      const contacts = JSON.parse(encryption.decryptString(Buffer.from(state.encrypted, 'base64')));
      if (!Array.isArray(contacts) || contacts.length > MAX_CONTACTS) throw new Error();
      return contacts;
    } catch { throw new Error('无法读取已保存的联系信息。'); }
  }
  const summary = contacts => contacts.map(({ id, label }) => ({ id, label }));
  const change = async update => {
    if (!available()) throw new Error('当前系统加密不可用。');
    const state = await store.update(current => {
      const next = update(decode(current));
      const encrypted = next.length ? encryption.encryptString(JSON.stringify(next)).toString('base64') : '';
      return { version: 1, encrypted };
    });
    return summary(decode(state));
  };
  const find = (contacts, id) => {
    const entry = contacts.find(item => item.id === id);
    if (!entry) throw new Error('这条联系信息不存在或已移除。');
    return entry;
  };
  return {
    async list() {
      return available() ? { available: true, entries: summary(decode(await store.read())) } : { available: false, entries: [] };
    },
    async read(id) { return find(decode(await store.read()), id); },
    save(input) {
      const label = (typeof input?.label === 'string' ? input.label.trim() : '');
      if (!label || label.length > 80) throw new Error('请输入 1 到 80 个字符的名称。');
      const fields = {};
      for (const key of CONTACT_FIELDS) {
        const value = typeof input.fields?.[key] === 'string' ? input.fields[key].trim() : '';
        if (value.length > MAX_VALUE) throw new Error('联系信息字段最多 256 个字符。');
        if (value) fields[key] = value;
      }
      if (!Object.keys(fields).length) throw new Error('至少填写一项联系信息。');
      return change(contacts => {
        let id = input.id;
        if (id != null) find(contacts, id);
        else {
          if (contacts.length >= MAX_CONTACTS) throw new Error('最多保存 100 条联系信息。');
          id = crypto.randomUUID();
        }
        const entry = { id, label, fields };
        return input.id != null ? contacts.map(item => item.id === id ? entry : item) : [...contacts, entry];
      });
    },
    remove(id) { return change(contacts => { find(contacts, id); return contacts.filter(item => item.id !== id); }); },
  };
}

function autofillOrigin(input) {
  try {
    const url = new URL(input);
    if (url.username || url.password) return '';
    if (url.protocol === 'https:') return url.origin;
    if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname))) return url.origin;
  } catch {}
  return '';
}

function fillContactFields(expectedUrl, values) {
  if (window.top !== window || location.href !== expectedUrl) return 0;
  function match(element) {
    if (!element?.matches('input, textarea, select') || element.matches(':disabled, [readonly]') || !element.getClientRects().length
      || getComputedStyle(element).visibility !== 'visible' || (element instanceof HTMLInputElement && !['text', 'search', 'email', 'tel'].includes(element.type))) return null;
    const tokens = (element.getAttribute('autocomplete') || '').trim().toLowerCase().split(/\s+/);
    const field = tokens.pop();
    const value = Object.hasOwn(values, field) && values[field];
    return value ? { element, value, form: element.form, section: tokens.join(' ') } : null;
  }
  const candidates = Array.from(document.querySelectorAll('[autocomplete]'), match).filter(Boolean);
  const target = match(document.activeElement) || candidates[0];
  if (!target || (target.form && new URL(target.form.action).origin !== location.origin)) return 0;
  if (!match(document.activeElement) && candidates.some(item => item.form !== target.form || item.section !== target.section)) return 0;
  let filled = 0;
  for (const item of candidates) {
    const { element, value } = item;
    if (item.form !== target.form || item.section !== target.section || element.value || !element.isConnected
      || (element.maxLength >= 0 && value.length > element.maxLength)) continue;
    const select = element instanceof HTMLSelectElement;
    const option = select && Array.from(element.options).find(entry => !entry.disabled && !entry.closest('optgroup:disabled') && (entry.value === value || entry.text === value));
    if (select && !option) continue;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
    if (!setter) continue;
    setter.call(element, select ? option.value : value);
    if (!element.value) continue;
    filled++;
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return filled;
}

function contactScript(url, fields) {
  return '(' + fillContactFields.toString() + ')(' + JSON.stringify(url) + ', ' + JSON.stringify(fields) + ')';
}

module.exports = { createBrowserContacts, autofillOrigin, contactScript };
