const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeConfig } = require('./mcp-store.cjs');

async function previewPluginMcp(file) {
  const target = path.resolve(file), root = path.dirname(target);
  if ((await fs.stat(target)).size > 1024 * 1024) throw Error('插件MCP配置超过1MB。');
  const bytes = await fs.readFile(target), raw = JSON.parse(bytes.toString('utf8'));
  const definitions = raw.mcpServers || raw.servers || raw;
  if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions) || Object.keys(definitions).length > 32) throw Error('MCP配置必须是最多32项的连接对象。');
  const configs = [], servers = [];
  for (const [name, value] of Object.entries(definitions)) {
    try {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('连接定义无效。');
      if (value.env && Object.keys(value.env).length || value.headers && Object.keys(value.headers).length || value.token) throw Error('包含认证或专用环境配置，请在连接设置中手动填写；不复制这些值。');
      const expand = text => {
        if (typeof text !== 'string') return text;
        const expanded = text.replace(/\$\{(?:CLAUDE_PLUGIN_ROOT|CODEX_PLUGIN_ROOT|PLUGIN_ROOT)\}/g, root.replaceAll('\\', '/'));
        if (/\$\{|\$[A-Z_]{2,}|%[A-Z_]+%|codex-app-mcp|native-mcp|mcp-launcher/i.test(expanded)) throw Error('依赖原版宿主或未提供的运行环境，无法直接连接。');
        return expanded;
      };
      const transport = value.type === 'sse' || value.transport === 'sse' ? 'sse' : value.url ? 'http' : 'stdio';
      let command = expand(value.command);
      if (command && /^\.[/\\]/.test(command)) command = path.resolve(root, command);
      const input = { name, transport, command, args: (value.args || []).map(expand), cwd: value.cwd ? path.resolve(root, expand(value.cwd)) : root, url: expand(value.url), readOnlyTools: [] };
      const { id, ...config } = normalizeConfig(input);
      configs.push(config);
      servers.push({ name, importable: true, transport, command: config.command, args: config.args, url: config.url, reason: '' });
    } catch (error) { servers.push({ name, importable: false, reason: String(error.message || '无法导入') }); }
  }
  return { sha256: crypto.createHash('sha256').update(bytes).digest('hex'), configs, servers };
}
module.exports = { previewPluginMcp };
