import React, { useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import './model-connection.css';
import { ModelConnectionPanel } from './model-connection-panel.jsx';

export function ModelConnectionDialog({ connection, onSaved, busy, onClose, initialIntent, onUse, permission, projectId }) {
  const dialog = useRef(null);
  const dirty = useRef(false);
  const working = useRef(false);
  const close = () => { if (!working.current && (!dirty.current || window.confirm('放弃未保存的模型配置？'))) onClose(); };
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    element.querySelector('.mc-setup input[aria-invalid=true], .mc-setup input[type=url], .mc-image-id')?.focus();
    return () => { if (element.open) element.close(); };
  }, []);
  return <dialog ref={dialog} className="model-connection-dialog" aria-labelledby="workspace-model-title" onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><h2 id="workspace-model-title">模型与连接</h2></div><button type="button" className="icon-button" aria-label="关闭模型与连接" onClick={close}><X size={20} /></button></header>
    <div className="model-dialog-body"><ModelConnectionPanel {...{ connection, onSaved, busy, initialIntent, onUse, permission, projectId }}
      onReturn={onClose} onWorking={value => { working.current = value; }} onDirty={value => { dirty.current = value; }} /></div>
  </dialog>;
}
