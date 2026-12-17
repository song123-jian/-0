import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';

export function AppSnapshotDialog({ onPreview, onClose }) {
  const dialog = useRef(null);
  const [revision, setRevision] = useState(0);
  const [windows, setWindows] = useState(null);
  const [selected, setSelected] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState('');
  const describe = failure => String(failure.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  useLayoutEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    let current = true;
    window.scodex.listSnapshotWindows().then(result => {
      if (current) setWindows(result);
    }).catch(failure => {
      if (current) { setWindows([]); setError(describe(failure)); }
    });
    return () => { current = false; };
  }, [revision]);
  const refresh = () => { setSelected(''); setWindows(null); setError(''); setRevision(value => value + 1); };
  const capture = async event => {
    event.preventDefault();
    if (capturing || !selected) return;
    setCapturing(true);
    setError('');
    try { onPreview(await window.scodex.captureAppWindow(selected)); }
    catch (failure) { setError(describe(failure)); }
    finally { setCapturing(false); }
  };
  return <dialog ref={dialog} className="project-create-dialog project-sources-dialog" aria-labelledby="app-snapshot-title"
    onCancel={event => { event.preventDefault(); if (!capturing) onClose(); }}>
    <form className="project-editor" onSubmit={capture}>
      <div className="project-editor-heading"><h2 id="app-snapshot-title">选择应用窗口</h2>
        <button type="button" className="icon-button" aria-label="关闭窗口选择" disabled={capturing} onClick={onClose}><X size={17} /></button>
      </div>
      {!windows && <p role="status">正在读取窗口…</p>}
      {windows?.length === 0 && !error && <p>未发现可选择的应用窗口。</p>}
      {windows?.length > 0 && <label className="task-field"><span>窗口</span>
        <select aria-label="应用窗口" value={selected} disabled={capturing} onChange={event => setSelected(event.target.value)}>
          <option value="" disabled>请选择</option>
          {windows.map(item => <option key={item.id} value={item.id}>{item.name} · {item.app}{item.minimized ? '（已最小化）' : ''}</option>)}
        </select>
      </label>}
      {error && <p className="project-create-error" role="alert">{error}</p>}
      <div className="project-editor-actions">
        <button type="button" className="secondary-button" disabled={capturing || !windows} onClick={refresh}><RefreshCw size={15} />刷新列表</button>
        <button type="submit" className="primary-button" disabled={capturing || !selected}>{capturing ? '正在捕获…' : '预览并裁剪'}</button>
      </div>
    </form>
  </dialog>;
}
