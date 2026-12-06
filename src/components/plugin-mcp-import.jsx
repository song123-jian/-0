import React, { useState } from 'react';
import { Download, X } from 'lucide-react';

export function PluginMcpImport({ configPath, onImported, label = '导入插件 MCP' }) {
  const [preview, setPreview] = useState(null), [selected, setSelected] = useState([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true); setError('');
    try {
      const file = configPath || await window.scodex.chooseFile([{ name: 'MCP 配置', extensions: ['json'] }]);
      if (!file) return;
      const next = await window.scodex.previewMcpImport(file);
      setPreview(next); setSelected(next.servers.filter(s => s.importable).map(s => s.name));
    } catch (e) { setError(String(e.message || e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { setBusy(false); }
  };
  const commit = async () => {
    setBusy(true); setError('');
    try { const next = await window.scodex.commitMcpImport({ token: preview.token, names: selected }); await onImported?.(next); setPreview(null); }
    catch (e) { setError(String(e.message || e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { setBusy(false); }
  };
  return <div className="plugin-mcp-import">
    <button className="secondary-button" disabled={busy} onClick={open}><Download size={15} />{label}</button>
    {error && !preview && <p className="inline-error" role="alert">{error}</p>}
    {preview && <div className="modal-backdrop mcp-modal-backdrop"><section className="mcp-editor" role="dialog" aria-modal="true" aria-label="导入插件 MCP">
      <div className="mcp-editor-heading"><div><h2>导入插件 MCP</h2><p>导入后在 MCP 连接页启动服务。</p></div><button className="icon-button" aria-label="关闭导入" disabled={busy} onClick={() => setPreview(null)}><X size={18} /></button></div>
      <div className="mcp-editor-scroll">{preview.servers.map(server => <div className="mcp-import-server" key={server.name}>
        <label><input type="checkbox" disabled={busy || !server.importable} checked={selected.includes(server.name)} onChange={e => setSelected(v => e.target.checked ? [...v, server.name] : v.filter(n => n !== server.name))} /> {server.name}</label>
        <p>{server.importable ? server.transport === 'stdio' ? [server.command, ...(server.args || [])].join(' ') : server.url : server.reason}</p>
      </div>)}{!preview.servers.length && <p>配置中未声明标准 MCP 连接。</p>}{error && <p className="inline-error" role="alert">{error}</p>}</div>
      <div className="mcp-editor-actions"><span>{selected.length} 个连接</span><button className="secondary-button" disabled={busy} onClick={() => setPreview(null)}>取消</button><button className="primary-button" disabled={busy || !selected.length} onClick={commit}>导入所选连接</button></div>
    </section></div>}
  </div>;
}
