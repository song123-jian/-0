const path = require('node:path');
const crypto = require('node:crypto');
const { createJsonStore } = require('./storage.cjs');
const { autofillOrigin } = require('./browser-contacts.cjs');

const EMPTY = { version: 1, encrypted: '' };
const MAX_ENTRIES = 100;
const MAX_PASSWORD = 1024;

function createBrowserLogins(root, encryption) {
  const store = createJsonStore(path.join(root, 'browser-logins.json'), EMPTY);
  const available = () => encryption.isEncryptionAvailable() && encryption.getSelectedStorageBackend?.() !== 'basic_text';
  const summary = entries => entries.map(({ id, origin, username }) => ({ id, origin, username }));
  function decode(state) {
    if (state?.version !== 1 || typeof state.encrypted !== 'string') throw new Error('密码管理器文件格式无效。');
    if (!state.encrypted) return [];
    if (!available()) throw new Error('当前系统加密不可用。');
    try {
      const entries = JSON.parse(encryption.decryptString(Buffer.from(state.encrypted, 'base64')));
      if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) throw new Error();
      return entries;
    } catch { throw new Error('无法读取已保存的登录记录。'); }
  }
  const change = async update => {
    if (!available()) throw new Error('当前系统加密不可用。');
    const state = await store.update(current => {
      const next = update(decode(current));
      return { version: 1, encrypted: next.length ? encryption.encryptString(JSON.stringify(next)).toString('base64') : '' };
    });
    return summary(decode(state));
  };
  function find(entries, id) {
    const entry = entries.find(item => item.id === id);
    if (!entry) throw new Error('这条登录记录不存在或已移除。');
    return entry;
  }
  return {
    async list(origin) {
      if (!available()) return { available: false, entries: [] };
      const entries = decode(await store.read());
      return { available: true, entries: summary(origin ? entries.filter(entry => entry.origin === origin) : entries) };
    },
    save(input) {
      const origin = typeof input?.site === 'string' && input.site.length <= 4096 ? autofillOrigin(input.site.trim()) : '';
      const username = typeof input?.username === 'string' ? input.username.trim() : '';
      const password = typeof input?.password === 'string' ? input.password : '';
      if (!origin) throw new Error('请输入 HTTPS 网站地址。本机回环地址可使用 HTTP。');
      if (!username || username.length > 256) throw new Error('请输入 1 到 256 个字符的用户名。');
      if (password.length > MAX_PASSWORD) throw new Error('密码最多 1024 个字符。');
      return change(entries => {
        const previous = input.id == null ? null : find(entries, input.id);
        if ((!previous || previous.origin !== origin) && !password) throw new Error('新增登录记录或更改网站时，请输入密码。');
        if (!previous && entries.length >= MAX_ENTRIES) throw new Error('最多保存 100 条登录记录。');
        const entry = { id: previous?.id || crypto.randomUUID(), origin, username, password: password || previous.password };
        return previous ? entries.map(item => item.id === entry.id ? entry : item) : [...entries, entry];
      });
    },
    remove(id) { return change(entries => { find(entries, id); return entries.filter(item => item.id !== id); }); },
    async forPage(id, origin) {
      if (!available()) throw new Error('当前系统加密不可用。');
      const entry = find(decode(await store.read()), id);
      if (entry.origin !== origin) throw new Error('此登录记录不属于当前网站。');
      return entry;
    },
  };
}

function fillLoginFields(expectedUrl, expectedOrigin, username, password) {
  if (window.top !== window || location.href !== expectedUrl || location.origin !== expectedOrigin) return false;
  const visible = element => !element.matches(':disabled, [readonly]') && !element.closest('[hidden], [inert]')
    && getComputedStyle(element).visibility === 'visible' && [...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0);
  const autocomplete = element => (element.autocomplete || '').toLowerCase().trim().split(/\s+/);
  const eligibleForm = form => {
    if (!form || form.method !== 'post') return false;
    try {
      if (new URL(form.action).origin !== expectedOrigin) return false;
      return [...form.elements].every(element => (!element.hasAttribute('formaction') || new URL(element.formAction).origin === expectedOrigin)
        && (!element.hasAttribute('formmethod') || element.formMethod === 'post'));
    } catch { return false; }
  };
  const passwords = [...document.querySelectorAll('input[type="password"]')].filter(visible);
  if (passwords.length !== 1) return false;
  const target = passwords[0];
  const tokens = autocomplete(target);
  if (target.value || !tokens.includes('current-password') || !eligibleForm(target.form)) return false;
  const accountFields = [...target.form.elements].filter(element => element instanceof HTMLInputElement
    && ['text', 'email', 'tel'].includes(element.type) && visible(element));
  const explicitUsers = accountFields.filter(element => autocomplete(element).includes('username'));
  const users = explicitUsers.length ? explicitUsers
    : accountFields.filter(element => element.type === 'email' && autocomplete(element).includes('email'));
  if (users.length !== 1) return false;
  const user = users[0];
  if ((user.value && user.value !== username) || (user.maxLength >= 0 && username.length > user.maxLength)
    || (target.maxLength >= 0 && password.length > target.maxLength)) return false;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const fillUser = !user.value;
  if (fillUser) set.call(user, username);
  set.call(target, password);
  for (const element of fillUser ? [user, target] : [target]) {
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return true;
}

function loginScript(url, { origin, username, password }) {
  return '(' + fillLoginFields.toString() + ')(...' + JSON.stringify([url, origin, username, password]) + ')';
}

module.exports = { createBrowserLogins, loginScript };
