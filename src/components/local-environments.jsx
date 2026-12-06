import React, { useEffect, useState } from 'react';
import { Play, Plus, RefreshCw, Save, Terminal, Trash2 } from 'lucide-react';
import './local-environments.css';

const PLATFORMS = [['default', '默认'], ['win32', 'Windows'], ['darwin', 'macOS'], ['linux', 'Linux']];
const emptyScripts = () => ({ default: '', win32: '', darwin: '', linux: '' });
const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

export function LocalEnvironments({ projects = [], activeProjectId, onSaved }) {
  const available = projects.filter(project => !project.archivedAt);
  const [projectId, setProjectId] = useState(activeProjectId || available[0]?.id || '');
  const [record, setRecord] = useState(null);
  const [draft, setDraft] = useState(null);
  const [platform, setPlatform] = useState('default');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const changed = Boolean(record && draft && JSON.stringify(record.config) !== JSON.stringify(draft));

  const load = async id => {
    if (!id) return;
    setBusy(true); setError(''); setResult(null);
    try { const next = await window.scodex.getLocalEnvironment(id); setRecord(next); setDraft(next.config); }
    catch (caught) { setError(errorText(caught)); setRecord(null); setDraft(null); }
    finally { setBusy(false); }
  };
  useEffect(() => { load(projectId); }, [projectId]);
  const switchProject = id => {
    if (changed && !window.confirm('放弃此项目未保存的环境设置？')) return;
    setProjectId(id);
  };
  const updateScripts = (key, command, index = -1) => setDraft(previous => {
    if (index < 0) return { ...previous, [key]: { ...previous[key], [platform]: command } };
    return { ...previous, actions: previous.actions.map((action, position) => position === index
      ? { ...action, scripts: { ...action.scripts, [platform]: command } } : action) };
  });
  const save = async () => {
    setBusy(true); setError(''); setResult(null);
    try { const next = await window.scodex.saveLocalEnvironment(projectId, record.revision, draft); setRecord({ ...next, platform: record.platform }); setDraft(next.config); setResult({ ok: true, output: '已保存' }); onSaved?.(); }
    catch (caught) { setError(errorText(caught)); }
    finally { setBusy(false); }
  };
  const run = async actionId => {
    setBusy(true); setError(''); setResult(null);
    try { const output = await window.scodex.runEnvironmentAction(projectId, actionId); setResult(output); }
    catch (caught) { setError(errorText(caught)); }
    finally { setBusy(false); }
  };
  return <div className="local-environments">
    <section className="settings-section"><h2>选择项目</h2><div className="settings-row-group"><div className="settings-row"><div className="settings-row-copy"><strong>项目</strong></div><div className="settings-row-control"><select aria-label="环境项目" value={projectId} disabled={busy} onChange={event => switchProject(event.target.value)}>{available.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></div></div></div></section>
    {!available.length && <p>暂无本地项目</p>}
    {draft && <>
      <section className="settings-section"><h2>本地环境</h2><div className="settings-row-group"><div className="settings-row"><div className="settings-row-copy"><strong>名称</strong>{record?.revision && !record.trusted && <p>此项目的脚本文件已变化，保存后才会在本机运行。</p>}</div><div className="settings-row-control"><input aria-label="环境名称" value={draft.name} maxLength={80} onChange={event => setDraft({ ...draft, name: event.target.value })} /></div></div></div></section>
      <div className="environment-platforms" role="tablist" aria-label="脚本平台">{PLATFORMS.map(([id, label]) => <button key={id} role="tab" type="button" aria-selected={platform === id} className={platform === id ? 'active' : ''} onClick={() => setPlatform(id)}>{label}</button>)}</div>
      <section className="settings-section"><h2>工作树脚本</h2><div className="environment-script-list"><label><strong>设置脚本</strong><textarea aria-label={`${PLATFORMS.find(([id]) => id === platform)[1]} 设置脚本`} value={draft.setup[platform]} onChange={event => updateScripts('setup', event.target.value)} rows={4} spellCheck={false} /></label><label><strong>清理脚本</strong><textarea aria-label={`${PLATFORMS.find(([id]) => id === platform)[1]} 清理脚本`} value={draft.cleanup[platform]} onChange={event => updateScripts('cleanup', event.target.value)} rows={4} spellCheck={false} /></label></div></section>
      <section className="settings-section"><div className="environment-section-heading"><h2>操作</h2><button className="icon-button" type="button" aria-label="添加操作" title="添加操作" disabled={busy || draft.actions.length >= 12} onClick={() => setDraft({ ...draft, actions: [...draft.actions, { id: crypto.randomUUID(), name: '', scripts: emptyScripts() }] })}><Plus size={17} /></button></div><div className="environment-actions">{draft.actions.map((action, index) => <div className="environment-action" key={action.id}><div className="environment-action-heading"><input aria-label={`操作 ${index + 1} 名称`} value={action.name} maxLength={80} placeholder="操作名称" onChange={event => setDraft({ ...draft, actions: draft.actions.map((item, position) => position === index ? { ...item, name: event.target.value } : item) })} /><button className="icon-button" type="button" aria-label={`运行 ${action.name || '操作'}`} title="运行当前系统平台的操作" disabled={busy || changed || !record.trusted || projectId !== activeProjectId || !action.name || !(action.scripts[record.platform] || action.scripts.default)} onClick={() => run(action.id)}><Play size={16} /></button><button className="icon-button" type="button" aria-label={`移除 ${action.name || '操作'}`} title="移除操作" disabled={busy} onClick={() => setDraft({ ...draft, actions: draft.actions.filter((_, position) => position !== index) })}><Trash2 size={16} /></button></div><textarea aria-label={`${action.name || `操作 ${index + 1}`} ${platform} 脚本`} value={action.scripts[platform]} onChange={event => updateScripts('scripts', event.target.value, index)} rows={3} spellCheck={false} /></div>)}{!draft.actions.length && <p>暂无操作</p>}</div></section>
      <div className="environment-footer"><button className="secondary-button" type="button" disabled={busy || !changed} onClick={() => load(projectId)}><RefreshCw size={16} />放弃更改</button><button className="primary-button" type="button" disabled={busy || (!changed && record.trusted) || draft.actions.some(action => !action.name.trim())} onClick={save}><Save size={16} />保存环境</button></div>
      {result && <div className={result.ok ? 'environment-result' : 'integration-error'} role="status">{result.skipped ? '此平台没有配置脚本' : result.ok ? '执行成功' : result.error || '执行未通过'}{result.output && <pre>{result.output}</pre>}</div>}
    </>}
    {error && <p className="integration-error" role="alert">{error}</p>}
  </div>;
}

export function useProjectEnvironment(projectId, refreshKey) {
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    let current = true;
    setLoaded(null);
    if (projectId) window.scodex.getLocalEnvironment(projectId)
      .then(record => { if (current) setLoaded({ projectId, record }); })
      .catch(caught => { if (current) setLoaded({ projectId, error: errorText(caught) }); });
    return () => { current = false; };
  }, [projectId, refreshKey]);
  return loaded && loaded.projectId === projectId ? loaded : {};
}
