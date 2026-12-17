import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export function ProjectSourcesDialog({ project, allowAttach, onAttach, onClose }) {
  const dialog = useRef(null);
  const pending = useRef(false);
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const projectId = project.id;
  useLayoutEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    let current = true;
    window.scodex.listProjectSources(projectId).then(result => {
      if (current) setItems(result);
    }).catch(failure => {
      if (current) setError(String(failure.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    });
    return () => { current = false; };
  }, [projectId]);

  const run = async action => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (failure) { setError(String(failure.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { pending.current = false; setBusy(false); }
  };
  const add = () => run(async () => {
    const target = await window.scodex.chooseFile();
    if (!target) return;
    setItems(await window.scodex.addProjectSource({ projectId, target }));
    setNotice('文件已加入项目资料。');
  });
  const update = (id, change, message) => run(async () => {
    setItems(await window.scodex.updateProjectSource({ projectId, id, ...change }));
    setNotice(message);
  });
  const attach = entry => run(async () => {
    if (await onAttach(entry)) onClose();
  });

  return <dialog ref={dialog} className="project-create-dialog project-sources-dialog" aria-labelledby="project-sources-title"
    onCancel={event => { event.preventDefault(); if (!pending.current) onClose(); }}>
    <div className="project-editor">
      <div className="project-editor-heading">
        <div><h2 id="project-sources-title">项目资料</h2><p>{project.name}</p></div>
        <button type="button" className="icon-button" aria-label="关闭项目资料" onClick={onClose} disabled={busy}><X size={17} /></button>
      </div>
      {!items && !error && <p role="status">正在读取项目资料…</p>}
      {items?.length === 0 && <p>还没有项目资料。</p>}
      {items?.length > 0 && <ul className="project-sources-list" aria-label="已登记资料">
        {items.map(entry => <li key={entry.id}>
          <div className="project-source-name"><strong>{entry.relative}</strong>
            <small>{entry.kind === 'result' ? '已核对的任务产物' : '本地文件'} · {entry.enabled ? '已启用' : '已停用'}</small></div>
          <div className="project-source-actions">
            {allowAttach && <button type="button" className="secondary-button compact" disabled={busy || !entry.enabled} onClick={() => attach(entry)}>加入对话</button>}
            <button type="button" className="secondary-button compact" disabled={busy} onClick={() => update(entry.id, { enabled: !entry.enabled }, entry.enabled ? '已停用。' : '已启用。')}>{entry.enabled ? '停用' : '启用'}</button>
            <button type="button" className="text-tool" disabled={busy} onClick={() => update(entry.id, { remove: true }, '已从项目资料移除。')}>移除</button>
          </div>
        </li>)}
      </ul>}
      {notice && <p role="status">{notice}</p>}
      {error && <p className="project-create-error" role="alert">{error}</p>}
      <div className="project-editor-actions"><button type="button" className="primary-button" onClick={add} disabled={busy}>添加文件</button></div>
    </div>
  </dialog>;
}
