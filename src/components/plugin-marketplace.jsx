import React, { useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, Check, ChevronRight, Download, ExternalLink, LoaderCircle, Plus, RefreshCw, Trash2, X } from 'lucide-react';

const readable = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
const size = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';

export function PluginStatus({ installed, discovered = false, available = false, proof }) {
  return <dl className="plugin-status" aria-label="插件状态">
    <div><dt>已安装</dt><dd>{installed ? '是' : '否'}</dd></div>
    <div><dt>已发现</dt><dd>{discovered ? '是' : '否'}</dd></div>
    <div><dt>当前会话可用</dt><dd>{available ? '是' : '否'}</dd></div>
    <div><dt>已业务验证</dt><dd>{proof ? `${proof.assertions} 项通过` : '无当前项目的同版本记录'}</dd></div>
  </dl>;
}

export function ManagedPluginActions({ plugin, onChanged }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const run = async operation => { setBusy(true); setError(''); try { await operation(); await onChanged(); } catch (caught) { setError(readable(caught)); } finally { setBusy(false); } };
  return <div className="managed-plugin-actions">
    <button className={'settings-switch ' + (plugin.enabled ? 'checked' : '')} role="switch" aria-label={'启用插件 ' + plugin.name} aria-checked={plugin.enabled} disabled={busy} onClick={() => run(() => window.scodex.setPluginEnabled({ id: plugin.managedId, commit: plugin.commit, enabled: !plugin.enabled }))}><span /></button>
    <button className="icon-button" aria-label={'卸载插件 ' + plugin.name} disabled={busy} onClick={() => { if (window.confirm('卸载“' + plugin.name + '”？仅移除由 Scodex 安装的插件文件，项目文件保留。')) run(() => window.scodex.removeManagedPlugin({ id: plugin.managedId, commit: plugin.commit })); }}>{busy ? <LoaderCircle size={16} className="spin" /> : <Trash2 size={16} />}</button>
    {error && <p className="market-inline-error" role="alert">{error}</p>}
  </div>;
}

export function PluginMarketplace({ search = '', onChanged, getStatus }) {
  const [state, setState] = useState({ sources: [], plugins: [], installed: [], progress: null });
  const [selectedSource, setSelectedSource] = useState(''), [error, setError] = useState(''), [detail, setDetail] = useState(null);
  const [working, setWorking] = useState(false), [adding, setAdding] = useState(false), [feedback, setFeedback] = useState('');
  const [source, setSource] = useState({ repository: '', directory: 'skills/.curated', ref: '', name: '' });
  const reload = async () => { const next = await window.scodex.listPluginCatalog(); setState(next); setSelectedSource(current => next.sources.some(s => s.id === current) ? current : next.sources[0]?.id || ''); return next; };
  useEffect(() => {
    let mounted = true;
    window.scodex.listPluginCatalog().then(next => { if (mounted) { setState(next); setSelectedSource(next.sources[0]?.id || ''); } }).catch(caught => mounted && setError(readable(caught)));
    const off = window.scodex.onPluginCatalogProgress(progress => { if (!mounted) return; setState(current => ({ ...current, progress })); if (!progress) reload().catch(caught => mounted && setError(readable(caught))); });
    return () => { mounted = false; off(); };
  }, []);
  const run = async operation => { setWorking(true); setError(''); setFeedback(''); try { return await operation(); } catch (caught) { setError(readable(caught)); return null; } finally { setWorking(false); } };
  const active = state.sources.find(s => s.id === selectedSource), busy = working || Boolean(state.progress);
  const items = state.plugins.filter(p => p.sourceId === selectedSource && p.name.toLowerCase().includes(search.toLowerCase()));
  const installed = detail && state.installed.find(p => p.id === detail.id);
  const catalogStatus = item => installed?.commit === item.commit || item.installed?.commit === item.commit
    ? { installed: true, ...getStatus?.(item.id, item.commit) } : { installed: false };
  const refresh = () => run(async () => { const next = await window.scodex.refreshPluginCatalog(selectedSource); setState(next); setDetail(null); setFeedback('目录已更新，安装使用当前固定提交。'); });
  const open = item => run(async () => setDetail(await window.scodex.getPluginDetail({ id: item.id, commit: item.commit })));
  const install = () => run(async () => { const next = await window.scodex.installCatalogPlugin({ id: detail.id, commit: detail.commit }); setState(next); await onChanged(); setFeedback('插件已安装，已启用时可在技能列表中使用。'); });
  const add = event => { event.preventDefault(); run(async () => { const next = await window.scodex.addPluginCatalogSource(source); setState(next); setSelectedSource(next.sources.at(-1).id); setAdding(false); setSource({ repository: '', directory: 'skills/.curated', ref: '', name: '' }); setDetail(null); setFeedback('来源已添加，点击“读取目录”获取插件。'); }); };
  return <div className="marketplace-panel">
    <div className="marketplace-intro"><div><h2>公开技能插件</h2><p>浏览 GitHub 技能库，把任务指引与配套文件安装到本机。</p></div><button className="secondary-button" disabled={busy} onClick={() => setAdding(true)}><Plus size={16} />添加来源</button></div>
    <div className="market-source-toolbar"><label><span>目录来源</span><select aria-label="插件目录来源" value={selectedSource} disabled={busy} onChange={e => { setSelectedSource(e.target.value); setDetail(null); setError(''); setFeedback(''); }}>{state.sources.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}{!state.sources.length && <option value="">请添加来源</option>}</select></label><button className="primary-button" disabled={busy || !active} onClick={refresh}><RefreshCw size={16} />{active?.updatedAt ? '刷新目录' : '读取目录'}</button><button className="icon-button" aria-label="移除插件目录来源" disabled={busy || !active} onClick={() => { if (window.confirm('移除此目录来源？需先卸载该来源已安装的插件。')) run(async () => { await window.scodex.removePluginCatalogSource(selectedSource); await reload(); setDetail(null); }); }}><Trash2 size={16} /></button></div>
    {active && <p className="market-source-meta"><code>{active.repository}/{active.directory}</code><span>{active.commit ? '提交 ' + active.commit.slice(0, 10) + ' · ' + new Date(active.updatedAt).toLocaleString('zh-CN') : '尚未读取；打开此页面不会自动联网。'}</span></p>}
    {state.progress && <div className="market-progress" role="status"><LoaderCircle size={17} className="spin" /><span>{state.progress.operation}{state.progress.total ? ' · ' + state.progress.done + '/' + state.progress.total : '…'}</span><button className="text-tool" onClick={() => window.scodex.cancelPluginCatalogOperation().catch(caught => setError(readable(caught)))}>取消操作</button></div>}
    {error && <p className="market-inline-error" role="alert"><AlertTriangle size={16} />{error}</p>}
    {feedback && <p className="market-feedback" role="status"><Check size={16} />{feedback}</p>}
    {items.length ? <div className="market-plugin-grid">{items.map(item => <article className="market-plugin-card" data-catalog-id={item.id} key={item.id}><span className="market-plugin-icon"><BookOpen size={22} /></span><div><h3>{item.name}</h3><p>{item.fileCount} 个文件 · {size(item.totalBytes)}</p><span className="market-plugin-type">SKILL 插件{item.installed ? item.installed.commit !== item.commit ? ' · 可更新' : item.installed.enabled ? ' · 已启用' : ' · 已停用' : ''}</span><PluginStatus {...catalogStatus(item)} /></div><button className="secondary-button" disabled={busy} onClick={() => open(item)}>查看详情<ChevronRight size={15} /></button></article>)}</div> : <div className="extension-empty"><BookOpen size={28} /><strong>{active?.updatedAt ? search ? '没有匹配的插件' : '此目录没有可安装的技能插件' : '读取公开目录'}</strong><p>{active?.updatedAt ? '目录需要每项包含 SKILL.md，且配套文件符合本机安装要求。' : '选择来源后读取目录，查看说明与文件，再决定安装。'}</p>{active && !active.updatedAt && <button className="primary-button" disabled={busy} onClick={refresh}>读取目录</button>}</div>}
    <p className="marketplace-note">安装包含 SKILL.md、脚本和资源文件；不运行安装脚本，也不会自动登录或连接第三方服务。所需 MCP 服务可从相邻“ MCP 连接”页配置。</p>
    {adding && <div className="modal-backdrop"><form className="market-source-dialog" role="dialog" aria-modal="true" aria-labelledby="market-source-title" onSubmit={add}><div className="market-dialog-heading"><h2 id="market-source-title">添加 GitHub 技能来源</h2><button className="icon-button" type="button" aria-label="关闭来源编辑" disabled={busy} onClick={() => setAdding(false)}><X size={18} /></button></div><label className="task-field"><span>GitHub 仓库</span><input required aria-label="插件来源仓库" placeholder="owner/repository" value={source.repository} onChange={e => setSource({ ...source, repository: e.target.value })} /></label><label className="task-field"><span>技能集合目录</span><input aria-label="插件来源目录" placeholder="skills/.curated" value={source.directory} onChange={e => setSource({ ...source, directory: e.target.value })} /></label><label className="task-field"><span>分支、标签或提交（可留空）</span><input aria-label="插件来源分支" placeholder="仓库默认分支" value={source.ref} onChange={e => setSource({ ...source, ref: e.target.value })} /></label><label className="task-field"><span>显示名称（可留空）</span><input aria-label="插件来源名称" value={source.name} onChange={e => setSource({ ...source, name: e.target.value })} /></label><p>当前支持公开 GitHub 仓库。目录下每个子文件夹作为一项技能插件。</p>{error && <p className="market-inline-error" role="alert">{error}</p>}<div className="market-dialog-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => setAdding(false)}>取消</button><button className="primary-button" disabled={busy}>添加来源</button></div></form></div>}
    {detail && <div className="modal-backdrop"><section className="market-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="market-detail-title"><div className="market-dialog-heading"><div><h2 id="market-detail-title">{detail.name}</h2><p>{detail.repository} · 提交 {detail.commit.slice(0, 10)}</p></div><button className="icon-button" aria-label="关闭插件详情" disabled={busy} onClick={() => setDetail(null)}><X size={18} /></button></div><div className="market-detail-scroll"><p className="market-detail-description">{detail.description}</p><div className="market-detail-info"><span>{detail.fileCount} 个文件 · {size(detail.totalBytes)}</span><span>{installed ? installed.enabled ? '已启用' : '已停用' : '尚未安装'}</span></div><details className="market-file-list"><summary>随包文件</summary>{detail.files.map(f => <div key={f.path}><code>{f.path}</code><span>{size(f.size)}</span></div>)}</details><h3>技能说明</h3><pre className="market-skill-content">{detail.content}</pre></div><div className="market-detail-footer">{error && <p className="market-inline-error" role="alert">{error}</p>}{feedback && <p role="status">{feedback}</p>}<p>将按此提交校验并保存文件。安装不会执行脚本；后续使用遵循任务权限与审批。</p><div className="market-dialog-actions"><button className="secondary-button" disabled={busy} onClick={() => setDetail(null)}>关闭</button><button className="primary-button" disabled={busy || installed?.commit === detail.commit} onClick={install}>{busy ? <LoaderCircle size={16} className="spin" /> : <Download size={16} />}{installed?.commit === detail.commit ? '已安装此版本' : installed ? '更新插件' : '安装插件'}</button></div></div></section></div>}
  </div>;
}
