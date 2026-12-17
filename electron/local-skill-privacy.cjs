'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const KEY = /^[0-9a-f]{64}$/;
const MAX_CHATS = 50_000;
const key = id => typeof id === 'string' && id.length > 0 && id.length <= 512
  ? createHash('sha256').update(id).digest('hex') : '';

// Separate from cloud and user preferences. Persist before returning any lesson to a model.
function createLocalSkillPrivacy(file) {
  let invalid = false;
  let keys = new Set();
  try {
    if (fs.statSync(file).size > MAX_CHATS * 70 + 100) throw Error('too large');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value?.version !== 1 || !Array.isArray(value.chats) || value.chats.length > MAX_CHATS
      || value.chats.some(token => typeof token !== 'string' || !KEY.test(token))) throw Error('invalid');
    keys = new Set(value.chats);
  } catch (error) { invalid = error.code !== 'ENOENT'; }
  const assertReadable = () => {
    if (invalid) throw Error('本机技能经验隔离记录不可读取，已停止模型请求或同步，请先恢复本机隔离记录。');
  };
  const has = id => { assertReadable(); return keys.has(key(id)); };
  function seal(id) {
    assertReadable();
    const token = key(id);
    if (!token) throw Error('缺少有效的聊天标识，不能读取本机技能经验。');
    if (keys.has(token)) return;
    if (keys.size >= MAX_CHATS) throw Error('本机经验隔离记录已达上限，未读取本机技能经验。');
    const next = [...keys, token];
    const pending = path.join(path.dirname(file), '.skill-privacy-' + randomUUID() + '.tmp');
    let created = false;
    try {
      const descriptor = fs.openSync(pending, 'wx');
      created = true;
      try { fs.writeFileSync(descriptor, JSON.stringify({ version: 1, chats: next })); fs.fsyncSync(descriptor); }
      finally { fs.closeSync(descriptor); }
      fs.renameSync(pending, file);
      created = false;
      keys.add(token);
    } catch (error) {
      if (created) { try { fs.unlinkSync(pending); } catch {} }
      throw Error('无法保存本机技能经验隔离记录，未读取该经验。', { cause: error });
    }
  }
  function assertShareable(...ids) {
    assertReadable();
    if (ids.some(has)) throw Error('这是仅限本机的经验聊天，不能附加到其他聊天或用于跨任务协作。');
  }
  return { has, seal, assertShareable,
    inherit(source, target) { if (has(source)) seal(target); },
    outboundLibrary(library) {
      assertReadable();
      return { ...library, activeId: has(library.activeId) ? '' : library.activeId,
        conversations: library.conversations.filter(chat => !has(chat.id)) };
    },
    withLocalChats(remote, local) {
      assertReadable();
      return { ...remote, conversations: [...remote.conversations.filter(chat => !has(chat.id)), ...local.conversations.filter(chat => has(chat.id))] };
    },
  };
}

function privateModelFetch(endpoint, stillOwned, fetchImpl = globalThis.fetch) {
  const target = new URL(endpoint);
  const local = target.protocol === 'http:' && target.hostname === '127.0.0.1'
    && target.port && target.pathname === '/v1/chat/completions'
    && !target.search && !target.hash && !target.username && !target.password;
  return async (url, options = {}) => {
    if (!local || !stillOwned() || String(url) !== endpoint || options.proxyUrl || options.dispatcher || options.agent) {
      throw Error('本机模型路线已变化，已阻止发送本机技能经验。请恢复本机路线或新建聊天。');
    }
    return fetchImpl(url, { ...options, redirect: 'error' });
  };
}
module.exports = { createLocalSkillPrivacy, privateModelFetch };
