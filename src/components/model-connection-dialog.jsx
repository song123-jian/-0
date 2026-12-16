import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { ModelConnectionPanel } from './model-connection-panel.jsx';

export function ModelConnectionDialog({ connection, onSaved, busy, onClose }) {
  const dialog = useRef(null);
  const dirty = useRef(false);
  const close = () => { if (!dirty.current || window.confirm('放弃未保存的模型配置？')) onClose(); };
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);
  return <dialog ref={dialog} className="model-connection-dialog" aria-labelledby="workspace-model-title" onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><h2 id="workspace-model-title">模型与连接</h2></div><button type="button" className="icon-button" aria-label="关闭模型与连接" onClick={close}><X size={20} /></button></header>
    <div className="model-dialog-body"><ModelConnectionPanel connection={connection} onSaved={onSaved} busy={busy} onDirty={value => { dirty.current = value; }} /></div>
  </dialog>;
}
