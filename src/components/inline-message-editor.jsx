import React, { useEffect, useRef, useState } from 'react';
import { ComposerTextarea } from './composer-textarea.jsx';

export function InlineMessageEditor({ request, disabled, onSubmit, onClose }) {
  const input = useRef(null), submitting = useRef(false);
  const [text, setText] = useState(request.source.content), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const attachmentCount = (request.source.images?.length || 0) + (request.source.attachments?.length || 0);
  const ready = (text.trim() || attachmentCount) && !busy && !disabled;
  useEffect(() => { input.current?.focus(); }, []);
  function cancel() {
    const bubble = input.current?.closest('.user-message');
    onClose();
    requestAnimationFrame(() => bubble?.querySelector('.user-message-edit:not(:disabled)')?.focus());
  }
  async function submit(event) {
    event.preventDefault();
    if (!ready || submitting.current) return;
    submitting.current = true;
    setError(''); setBusy(true);
    try { await onSubmit({ type: 'edit-message', messageId: request.messageId, stamp: request.stamp, text }); onClose(); }
    catch (cause) { setError(String(cause.message || cause).replace(/^Error invoking remote method '[^']+': /, '')); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <form className="user-message-inline-editor" onSubmit={submit} onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && !busy) { event.preventDefault(); cancel(); }
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event);
  }}>
    <ComposerTextarea ref={input} aria-label="在原消息内编辑" value={text} maxLength={64000} rows={3} disabled={busy || disabled} onChange={event => setText(event.target.value)} />
    {attachmentCount > 0 && <small>保留原消息的 {attachmentCount} 个附件。</small>}
    {request.source.fileContext && <small>原消息的临时文件上下文不会重新发送。</small>}
    {error && <span role="alert" className="user-message-inline-error">{error}</span>}
    <div className="user-message-inline-buttons"><button type="button" className="text-tool" disabled={busy} onClick={cancel}>取消</button><button type="submit" className="primary-button" disabled={!ready}>发送</button></div>
  </form>;
}
