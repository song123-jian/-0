import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, FileText, X } from 'lucide-react';
import { MessageContent } from './message-content.jsx';
import './agents-settings.css';

function AgentsEditor({ busy, onClose, onSaved }) {
  const dialog = useRef(null);
  const [document, setDocument] = useState(null);
  const [draft, setDraft] = useState('');
  const [source, setSource] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const dirty = Boolean(document && draft !== document.content);

  useEffect(() => {
    dialog.current.showModal();
    let current = true;
    window.scodex.readAgentsDocument().then(value => {
      if (current) { setDocument(value); setDraft(value.content); }
    }).catch(value => { if (current) setError(String(value.message || value)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, []);

  const reload = async () => {
    if (dirty) { setError('草稿已保留。请先复制需要保留的内容，或取消编辑后重新打开最新文件。'); return; }
    setLoading(true); setError('');
    try { const value = await window.scodex.readAgentsDocument(); setDocument(value); setDraft(value.content); }
    catch (value) { setError(String(value.message || value)); }
    finally { setLoading(false); }
  };
  const close = () => { if (saving) return; if (dirty) setDiscard(true); else onClose(); };
  const save = async () => {
    if (!document || !dirty || saving || loading || busy) return;
    setSaving(true); setError('');
    try {
      const saved = await window.scodex.saveAgentsDocument({ content: draft, revision: document.revision });
      onSaved(saved.hasOverride ? '说明已保存；当前仍由 AGENTS.override.md 覆盖。' : '说明更新成功；后续任务将读取最新规范。');
      onClose();
    } catch (value) { setError(String(value.message || value)); }
    finally { setSaving(false); }
  };

  return <dialog ref={dialog} className="agents-editor-dialog" aria-labelledby="agents-editor-title" aria-describedby="agents-editor-description" onCancel={event => { event.preventDefault(); close(); }} onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); save(); }
  }}>
    <header className="agents-editor-heading"><div><h2 id="agents-editor-title">AGENTS.md</h2><p id="agents-editor-description">编辑 Scodex 独立的个人规则。项目目录的 AGENTS.md 可补充更具体的规则；交接文件仅记录工作状态。</p></div><button type="button" className="icon-button" aria-label="关闭 AGENTS.md 编辑器" disabled={saving} onClick={close}><X size={20} /></button></header>
    <div className="agents-editor-toolbar"><span title={document?.path}>{document?.path || '本机规则'}</span><button type="button" className="text-tool" disabled={!document || loading} onClick={() => setSource(value => !value)}>{source ? '显示预览' : '查看源代码'}</button></div>
    {document?.hasOverride && <p className="agents-editor-warning" role="status">这些说明已被 AGENTS.override.md 覆盖<span>{document.overridePath}</span></p>}
    {document && !document.exists && <p className="agents-editor-note">尚未创建规范文件。添加指令并保存后生效。</p>}
    <div className="agents-editor-content" aria-busy={loading}>
      {loading ? <p role="status">说明加载中…</p> : document ? source ? <textarea aria-label="AGENTS.md 规范内容" autoFocus spellCheck={false} disabled={saving} placeholder="添加自定义指令…" value={draft} onChange={event => setDraft(event.target.value)} /> : <div className="agents-editor-preview" aria-label="AGENTS.md 规范预览" tabIndex={0}>{draft ? <MessageContent content={draft} /> : <p className="agents-editor-placeholder">添加自定义指令…</p>}</div> : null}
    </div>
    {error && <div className="agents-editor-error" role="alert"><p>{error}</p><button type="button" className="text-tool" disabled={loading || saving} onClick={reload}>重新加载</button></div>}
    {busy && <p className="agents-editor-note" role="status">任务正在运行，可查看和编辑草稿；任务停止后才能保存规范。</p>}
    <footer className="agents-editor-footer">{discard ? <><span role="status">放弃未保存的更改？</span><button type="button" className="secondary-button" onClick={() => setDiscard(false)}>继续编辑</button><button type="button" className="primary-button" onClick={onClose}>放弃更改</button></> : <><span>{dirty ? '有未保存的更改' : '本机规范'}</span><button type="button" className="secondary-button" disabled={saving} onClick={close}>取消</button><button type="button" className="primary-button" disabled={!dirty || saving || loading || busy} onClick={save}>{saving ? '保存中…' : '保存'}</button></>}</footer>
  </dialog>;
}

export function AgentsSettings({ busy, onModalChange }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => { onModalChange?.(open); return () => onModalChange?.(false); }, [open, onModalChange]);
  return <section className="settings-section agents-settings-section"><h2>自定义指令</h2>
    <button type="button" className="agents-settings-entry" aria-label="编辑 AGENTS.md" onClick={() => { setNotice(''); setOpen(true); }}><FileText size={19} aria-hidden="true" /><span><strong>AGENTS.md</strong><small>编辑 Scodex 独立的个人规则。项目目录的 AGENTS.md 可补充更具体的规则；交接文件仅记录工作状态。</small></span><ChevronRight size={17} aria-hidden="true" /></button>
    {notice && <p className="agents-settings-notice" role="status">{notice}</p>}
    {open && <AgentsEditor busy={busy} onClose={() => setOpen(false)} onSaved={setNotice} />}
  </section>;
}
