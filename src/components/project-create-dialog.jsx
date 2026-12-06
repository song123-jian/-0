import React, { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, FolderClosed, FolderPlus, Laptop, LoaderCircle, X } from 'lucide-react';

export function ProjectCreateDialog({ showPathField = false, onChooseFolder, onClose, onCreate }) {
  const panel = useRef(null), nameInput = useRef(null), pathInput = useRef(null);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  const [locationOpen, setLocationOpen] = useState(false);
  const [editingPath, setEditingPath] = useState(showPathField);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  useLayoutEffect(() => { panel.current?.showModal(); nameInput.current?.focus(); }, []);
  const close = () => { if (!pending.current) onClose(); };
  const run = async (work) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError('');
    try { await work(); }
    catch (error) { setError(String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { pending.current = false; setBusy(false); }
  };
  const addFolder = () => run(async () => {
    const selected = await onChooseFolder();
    if (!selected) return;
    setFolder(selected);
    setName(previous => previous.trim() ? previous : selected.split(/[\\/]/).filter(Boolean).at(-1) || '');
    setLocationOpen(false);
  });
  const submit = (event) => {
    event.preventDefault();
    if (!name.trim() || !folder.trim()) return;
    run(() => onCreate({ name: name.trim(), path: folder.trim() }));
  };

  return <dialog ref={panel} className="project-create-dialog" aria-labelledby="project-editor-title"
    onCancel={event => { event.preventDefault(); if (locationOpen) setLocationOpen(false); else close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <form className="project-editor" onSubmit={submit}>
      <div className="project-editor-heading"><h2 id="project-editor-title">创建项目</h2>
        <button className="icon-button" type="button" title="关闭" aria-label="关闭" disabled={busy} onClick={close}><X size={16} aria-hidden="true" /></button>
      </div>
      <label className="project-name-field"><FolderClosed size={14} aria-hidden="true" /><input ref={nameInput} required maxLength={80} aria-label="项目名称"
        placeholder="项目名称" value={name} onChange={event => setName(event.target.value)} /></label>
      <div className="project-folder-field"><span id="project-source-label">源文件夹</span>
        <div className="project-folder-picker" role="group" aria-labelledby="project-source-label">
          <div className="project-source-location">
            <button className="text-tool" type="button" aria-expanded={locationOpen} disabled={busy} onClick={() => setLocationOpen(value => !value)}>
              在此电脑上添加文件夹<ChevronDown size={13} aria-hidden="true" />
            </button>
            {locationOpen && <div className="draft-scope-popup project-source-options" aria-label="源文件夹位置">
              <button type="button" aria-current="true" onClick={() => setLocationOpen(false)}><Laptop size={14} aria-hidden="true" /><span>此计算机</span></button>
              <button type="button" onClick={() => { setEditingPath(true); setLocationOpen(false); requestAnimationFrame(() => pathInput.current?.focus()); }}><FolderClosed size={14} aria-hidden="true" /><span>输入文件夹路径</span></button>
            </div>}
          </div>
          {(editingPath || folder) && <input ref={pathInput} aria-label="项目文件夹" title={folder || undefined} placeholder="输入本地文件夹路径" value={folder}
            onChange={event => setFolder(event.target.value)} />}
          <button className="project-source-add" type="button" disabled={busy} onClick={addFolder}><FolderPlus size={14} aria-hidden="true" />添加</button>
        </div>
      </div>
      {error && <p className="project-create-error" role="alert">{error}</p>}
      <div className="project-editor-actions"><button className="text-tool" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="primary-button" disabled={busy || !name.trim() || !folder.trim()}>{busy && <LoaderCircle size={15} className="spin" />}创建项目</button>
      </div>
    </form>
  </dialog>;
}
