import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, ShieldOff } from 'lucide-react';
import './local-environments.css';

const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

export function HookSettings({ workspaceRoot }) {
  const [catalog, setCatalog] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [confirming, setConfirming] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setError('');
    setConfirming('');
    window.scodex.listHooks(workspaceRoot).then((result) => {
      if (current) setCatalog({ ...result, workspaceRoot });
    }, (caught) => {
      if (current) { setCatalog(null); setError(errorText(caught)); }
    }).finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [workspaceRoot, revision]);
  const current = catalog?.workspaceRoot === workspaceRoot ? catalog : null;
  async function updateTrust(hook, trusted) {
    setError('');
    setSaving(true);
    try {
      await window.scodex.setHookTrust(workspaceRoot, { id: hook.id, projectId: current.projectId, revision: hook.trust.revision, trusted });
      setBusy(true);
      setRevision(value => value + 1);
    } catch (caught) { setError(errorText(caught)); }
    finally { setConfirming(''); setSaving(false); }
  }
  return <section className="settings-section" aria-label="已配置的钩子" aria-busy={busy || saving}><div className="environment-section-heading"><h2>已配置的钩子</h2><button className="icon-button" type="button" title="重新加载钩子" aria-label="重新加载钩子" disabled={busy || saving} onClick={() => setRevision(value => value + 1)}><RefreshCw size={17} /></button></div>
    {error && <p className="integration-error" role="alert">{error}</p>}
    {current?.warnings.map((warning, index) => <p className="integration-error" role="status" key={index}>{warning}</p>)}
    <div className="settings-row-group">{current?.entries.map(hook => {
      const action = hook.trust?.enabled ? '撤销信任' : '信任此钩子';
      return <div className="settings-row" key={hook.id} data-hook-id={hook.id}><div className="settings-row-copy"><strong>{hook.event}</strong><p>{hook.scope}{hook.pluginName ? ` · ${hook.pluginName}` : ''} · {hook.matcher || '所有匹配项'} · {hook.source}</p>
        {hook.command && <pre className="environment-hook-command">{hook.command}</pre>}
        {hook.trust && confirming === hook.id && <div className="environment-hook-confirm" role="group" aria-label="确认钩子信任"><p>在此项目中信任上方命令？命令将以当前账号运行。</p><div className="environment-footer"><button className="secondary-button" type="button" disabled={saving} onClick={() => setConfirming('')}>取消</button><button className="secondary-button" type="button" disabled={busy || saving} onClick={() => updateTrust(hook, true)}>确认信任</button></div></div>}
      </div><div className="settings-row-control environment-hook-actions"><span className="settings-value">{hook.type}</span>{hook.trust && <><span className="settings-value" role="status">{hook.trust.enabled ? '已信任' : '未信任'}</span><button className="icon-button" type="button" title={action} aria-label={action} aria-expanded={hook.trust.enabled ? undefined : confirming === hook.id} disabled={busy || saving} onClick={() => hook.trust.enabled ? updateTrust(hook, false) : setConfirming(hook.id)}>{hook.trust.enabled ? <ShieldOff size={17} /> : <ShieldCheck size={17} />}</button></>}</div></div>;
    })}
      {current && !current.entries.length && <div className="settings-row"><div className="settings-row-copy"><strong>未找到钩子</strong><p>已配置的钩子将显示在此处</p></div></div>}
    </div>
  </section>;
}
