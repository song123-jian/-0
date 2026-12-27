'use strict';
const net = require('node:net');
const { randomBytes, randomUUID } = require('node:crypto');

const MAX_PACKET = 256 * 1024;
const HOST_PREFIX = String.raw`\\.\pipe\scodex-browser-handoff-`;
const allowedOrigin = value => {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.origin === value ? value : '';
  } catch { return ''; }
};
const str = (maxLength = 120) => ({ type: 'string', maxLength });
const page = { tab_id: str() };
const ref = { ...page, snapshot_id: str(), ref: { ...str(4), pattern: '^e[1-9][0-9]{0,2}$' } };
const specs = [
  ['tabs', '返回此任务唯一获授权的当前浏览器标签。', {}],
  ['snapshot', '读取原标签的可见内容和控件。操作后使用新快照。', page],
  ['click', '点击当前快照的控件。点击可能提交页面内容。', ref],
  ['fill', '填写当前快照的可编辑文本。密码和受保护输入由用户处理。', { ...ref, text: str(8000) }],
  ['scroll', '在此标签向上或向下滚动。', { ...page, y: { type: 'integer', minimum: -2000, maximum: 2000 } }],
  ['request_takeover', '暂停外部标签观察和操作，让用户在同一标签处理登录或输入。', page],
];
const definitions = specs.map(([name, description, properties]) => ({ type: 'function',
  function: { name: 'external_browser_' + name, description, parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } } }));
const fail = () => Error('浏览器扩展连接或原标签已关闭，请重新分享。');

function createExtensionHandoff({ control, allowed, urlAllowed, isCurrent, canShare = () => true, listen = name => net.createServer().listen(name) }) {
  let pairing, client, legacy = 0;
  const engaged = () => Boolean(client?.grant || client?.pending.size);
  async function outsideHandoff(work) {
    if (engaged()) throw Error('外部浏览器正在接力，请在原任务中归还或取消共享。');
    legacy++;
    try { return await work(); }
    finally { legacy--; }
  }
  const state = () => ({ connected: Boolean(client && !client.socket.destroyed), target: client?.grant?.key || null });
  function revoke(connection) {
    const grant = connection.grant;
    connection.grant = null;
    if (grant) {
      control.release(grant.key);
      try { send(connection, { type: 'mode', token: grant.token, phase: 'closed' }); } catch {}
    }
  }
  function send(connection, value) {
    if (!connection || connection.socket.destroyed) throw fail();
    const data = Buffer.from(JSON.stringify({ v: 1, ...value }));
    if (data.length > MAX_PACKET) throw Error('浏览器交接消息过大。');
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32LE(data.length, 0);
    connection.socket.write(Buffer.concat([prefix, data]));
  }
  function disconnect(connection) {
    if (client === connection) client = undefined;
    revoke(connection);
    connection.socket.destroy();
    for (const pending of connection.pending.values()) pending.reject(fail());
    connection.pending.clear();
  }
  function publish() {
    if (!client?.grant) return;
    const row = control.get(client.grant.key);
    if (!row || row.phase === 'closed') {
      const token = client.grant.token;
      client.grant = null;
      send(client, { type: 'mode', token, phase: 'closed' });
    } else send(client, { type: 'mode', token: client.grant.token, phase: row.phase, epoch: row.epoch });
  }
  function rpc(connection, grant, op, args, row) {
    if (client !== connection || connection.grant !== grant) throw fail();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { disconnect(connection); reject(fail()); }, 8000);
      timeout.unref();
      connection.pending.set(id, {
        resolve: value => { clearTimeout(timeout); resolve(value); },
        reject: error => { clearTimeout(timeout); reject(error); },
      });
      try { send(connection, { type: 'operation', id, token: grant.token, op, args, epoch: row.epoch, phase: row.phase }); }
      catch (error) { connection.pending.get(id)?.reject(error); connection.pending.delete(id); }
    });
  }
  async function command(type, key, owner) {
    const connection = client, grant = connection?.grant, row = control.get(key), task = control.task(key);
    if (!row || row.owner !== owner || key !== grant?.key) throw fail();
    if (type === 'clear' && row.phase === 'ready') { revoke(connection); return; }
    if (!task) throw Error('请在当前聊天发送任务以开始接力。');
    if (type === 'take') return control.take(key, task);
    if (type === 'resume') return control.resume(key, task, async () => {
      if (!allowed() || !isCurrent(task.owner) || !urlAllowed(grant.origin, task.owner)) throw Error('当前网站或项目权限已关闭。');
      const result = await rpc(connection, grant, 'privacy', {}, control.get(key));
      if (result.restricted !== false) throw Error('请在原标签完成登录或敏感输入，然后归还。');
    });
    throw Error('未知浏览器交接操作。');
  }
  function accept(socket, pairingFor) {
    const connection = { socket, owner: pairingFor.owner, pending: new Map() };
    let buffer = Buffer.alloc(0), handshaken = false, pendingFrames = 0, processing = Promise.resolve();
    const deadline = setTimeout(() => socket.destroy(), 3000);
    deadline.unref();
    socket.on('error', () => disconnect(connection));
    socket.on('close', () => { clearTimeout(deadline); disconnect(connection); });
    function onMessage(value) {
      if (value?.v !== 1) throw fail();
      if (!handshaken) {
        if (value.type !== 'hello' || value.code !== pairingFor.code || pairing !== pairingFor || !allowed() || !isCurrent(pairingFor.owner)) throw fail();
        pairing = null;
        clearTimeout(pairingFor.timeout);
        pairingFor.server.close();
        if (client) disconnect(client);
        client = connection; handshaken = true; clearTimeout(deadline);
        send(connection, { type: 'connected' });
        return;
      }
      if (connection !== client) throw fail();
      if (value.type === 'result') {
        const action = connection.pending.get(value.id);
        if (!action) return;
        connection.pending.delete(value.id);
        if (value.result && typeof value.result === 'object') action.resolve(value.result);
        else action.reject(Error('浏览器未确认此操作。请重新观察结果。'));
        return;
      }
      if (value.type === 'revoked' && value.token === connection.grant?.token) return revoke(connection);
      if (value.type === 'share') {
        if (!allowed() || !isCurrent(connection.owner) || !allowedOrigin(value.origin) || !/^[a-z0-9-]{36}$/i.test(value.token || '')) throw fail();
        const occupied = legacy || !canShare();
        if (occupied || !urlAllowed(value.origin, connection.owner)) {
          send(connection, { type: 'mode', token: value.token, phase: 'closed' });
          send(connection, { type: 'notice', text: occupied ? '浏览器窗口已有操作或交接，请等它结束后重新共享。' : '当前网站或项目权限不允许共享此标签。' });
          return;
        }
        if (connection.grant) {
          if (control.get(connection.grant.key)?.requestId) throw Error('请先停止或结束当前共享任务。');
          revoke(connection);
        }
        const grant = { token: value.token, key: 'extension:' + randomUUID(), origin: value.origin };
        connection.grant = grant;
        control.offer({ key: grant.key, surface: 'extension', owner: connection.owner, label: grant.origin, identity: grant.token });
        return;
      }
      if (value.type === 'control' && connection.grant && value.token === connection.grant.token) {
        // A handback requests a fresh privacy probe. Its reply must be received while that request is pending.
        command(value.action, connection.grant.key, connection.owner).catch(error => {
          if (client === connection && !socket.destroyed) send(connection, { type: 'notice', text: error.message });
        });
        return;
      }
      throw fail();
    }
    socket.on('data', chunk => {
      if (chunk.length + buffer.length > MAX_PACKET * 2) return disconnect(connection);
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const size = buffer.readUInt32LE(0);
        if (!size || size > MAX_PACKET || pendingFrames > 32) return disconnect(connection);
        if (buffer.length < size + 4) return;
        const packet = buffer.subarray(4, size + 4);
        buffer = buffer.subarray(size + 4);
        pendingFrames++;
        processing = processing.then(() => onMessage(JSON.parse(packet.toString('utf8')))).catch(() => disconnect(connection)).finally(() => pendingFrames--);
      }
    });
  }
  async function pair(owner) {
    if (!allowed() || !isCurrent(owner)) throw Error('请启用浏览器操作并打开要续办的聊天。');
    if (client?.grant && control.get(client.grant.key)?.requestId) throw Error('请先结束当前共享任务。');
    if (pairing) { pairing.server.close(); clearTimeout(pairing.timeout); pairing = null; }
    const code = randomBytes(16).toString('hex');
    const server = listen(HOST_PREFIX + code);
    // Avoid an open endpoint if the window exits before the handshake.
    server.unref();
    const item = { owner, code, server };
    pairing = item;
    server.on('connection', socket => accept(socket, item));
    server.on('error', () => { if (pairing === item) pairing = null; });
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    item.timeout = setTimeout(() => { if (pairing === item) { pairing = null; server.close(); } }, 120000);
    item.timeout.unref();
    return { code, expiresIn: 120 };
  }
  function tools(key, task, { readOnly, approve, guard }) {
    const connection = client, grant = connection?.grant;
    if (!grant || grant.key !== key || !allowed() || !urlAllowed(grant.origin, task.owner)) throw fail();
    control.claim(key, task, grant.token);
    const names = definitions.filter(tool => !readOnly || !/_(click|fill)$/.test(tool.function.name));
    return {
      definitions: names,
      async execute(name, args, context) {
        const def = names.find(item => item.function.name === name)?.function.parameters;
        if (!def || !args || Array.isArray(args) || Object.keys(args).length !== def.required.length ||
          Object.keys(args).some(field => {
            const schema = def.properties[field], value = args[field];
            return !schema || (schema.type === 'string' ? typeof value !== 'string' || value.length > schema.maxLength || (schema.pattern && !new RegExp(schema.pattern).test(value))
              : !Number.isInteger(value) || value < schema.minimum || value > schema.maximum);
          })) throw Error('浏览器交接参数无效。');
        const op = name.slice('external_browser_'.length);
        if (op !== 'tabs' && args.tab_id !== key) throw Error('只允许操作当前共享标签。');
        if (op === 'request_takeover') {
          await command('take', key, task.owner);
          await control.wait(key, task, context.signal);
          return { ok: true, tab_id: key, needs_snapshot: true };
        }
        try {
          return await control.run(key, task, context.signal, async lease => {
            const check = async () => {
              await guard(lease.signal); lease.assert();
              if (!allowed() || !isCurrent(task.owner) || !urlAllowed(grant.origin, task.owner)) throw Error('网站或项目权限已关闭。');
            };
            await check();
            if (op === 'tabs') return { ok: true, tabs: [{ id: key, url: grant.origin }] };
            if (op === 'click' || op === 'fill') {
              const target = await rpc(connection, grant, 'inspect', args, control.get(key));
              if (target.restricted) throw Object.assign(Error('需要人工处理敏感输入。'), { code: 'EXTENSION_PRIVATE' });
              if (!target.fingerprint) throw Error('网页元素已变化，请重新读取。');
              await approve({ kind: 'browser', title: op === 'click' ? '点击外部网页元素' : '填入外部网页内容',
                path: grant.origin, allowLabel: '允许本次网页操作', command: JSON.stringify({ ...args, element: target.name }),
                note: '此操作可能保存或提交网页内容，仅允许当前这次操作。' }, lease.signal);
              args = { ...args, fingerprint: target.fingerprint };
            }
            await check();
            const result = await rpc(connection, grant, op, args, control.get(key));
            await check();
            if (result.restricted) throw Object.assign(Error('需要人工处理敏感输入。'), { code: 'EXTENSION_PRIVATE' });
            if (result.error) throw Error('网页没有确认此操作，请重新观察。');
            return { ...result, ok: true, tab_id: key, activity: { title: '已操作共享浏览器标签', path: grant.origin } };
          });
        } catch (error) {
          if (error.code === 'EXTENSION_PRIVATE' && control.get(key)?.phase === 'ai') await command('take', key, task.owner);
          if (['pausing','human','checking'].includes(control.get(key)?.phase)) {
            await control.wait(key, task, context.signal);
            throw Error('用户已归还原标签。此前操作没有重发，请先重新观察并检查结果。');
          }
          throw error;
        }
      },
    };
  }
  return { state, pair, command, tools, publish() { try { publish(); } catch { if (client) disconnect(client); } },
    engaged, outsideHandoff,
    close() { if (client) disconnect(client); if (pairing) { clearTimeout(pairing.timeout); pairing.server.close(); pairing = null; } },
  };
}
module.exports = { createExtensionHandoff, HOST_PREFIX };
