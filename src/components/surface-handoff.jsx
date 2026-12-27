import React, { useEffect, useState } from 'react';
import './interaction-controls.css';

export function DesktopHandoffChooser({ conversationId, enabled, disabled, onCommand }) {
  const [windows, setWindows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setWindows(null); setError(''); }, [conversationId, enabled]);
  if (!enabled || !conversationId) return null;
  async function command(type, handle) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const result = await onCommand(type, { handle });
      if (type === 'list') setWindows(result);
      else setWindows(null);
    } catch (value) { setError(String(value?.message || value).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { setBusy(false); }
  }
  return <div className="interaction-source-picker">
    <button type="button" className="text-tool" aria-expanded={windows !== null} disabled={disabled || busy}
      onClick={() => windows === null ? command('list') : setWindows(null)}>交接 Windows 窗口</button>
    {error && <span role="alert">{error}</span>}
    {windows !== null && <div className="interaction-source-list" role="group" aria-label="选择要交给 AI 的窗口">
      {windows.length ? windows.map(row => <button type="button" key={row.handle} className="secondary-button" disabled={disabled || busy}
        onClick={() => command('offer', row.handle)}>{row.name}{row.minimized ? ' · 已最小化' : ''}</button>)
        : <span role="status">当前没有可共享的应用窗口。请在设置中授权应用。</span>}
    </div>}
  </div>;
}

export function BrowserHandoffPairing({ conversationId, onCommand, disabled }) {
  const [pairing, setPairing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setPairing(null), pairing.expiresIn * 1000);
    return () => clearTimeout(timer);
  }, [pairing]);
  if (!conversationId) return null;
  async function pair() {
    if (busy) return;
    setBusy(true); setError('');
    try { setPairing(await onCommand('pair')); }
    catch (value) { setError(String(value?.message || value).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { setBusy(false); }
  }
  return <div className="interaction-source-picker">
    <button type="button" className="text-tool" disabled={disabled || busy} onClick={pair}>交接 Chrome／Edge 标签</button>
    <button type="button" className="text-tool" disabled={disabled} onClick={() => onCommand('reveal').catch(value => setError(value.message))}>打开扩展安装目录</button>
    {pairing && <div className="interaction-pairing" role="group" aria-label="浏览器接力配对">
      <p>在目标页面点开 Scodex 扩展，将配对码填入扩展。此码两分钟内仅可使用一次。</p>
      <output aria-label="浏览器接力配对码">{pairing.code}</output>
      <button type="button" className="text-tool" onClick={() => setPairing(null)}>收起配对码</button>
    </div>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
