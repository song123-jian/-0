import React, { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import './message-timeline.css';

export function MessageTimeline({ conversationId, messages, positions, children, ref }) {
  const scroll = useRef(null), content = useRef(null), following = useRef(true);
  const [atBottom, setAtBottom] = useState(true), [activeId, setActiveId] = useState('');
  const [preview, setPreview] = useState(null);
  const requests = messages.filter(message => message.role === 'user');
  const measure = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    const bottom = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    following.current = bottom; setAtBottom(bottom);
    const viewport = element.getBoundingClientRect();
    const top = viewport.top + 32;
    let current = '';
    let anchor;
    for (const message of element.querySelectorAll('[data-message-id]')) {
      const box = message.getBoundingClientRect();
      if (!anchor && box.bottom > viewport.top) {
        anchor = { id: message.dataset.messageId, offset: box.top - viewport.top };
      }
      if (box.top > top && current) break;
      if (message.classList.contains('user-message')) current = message.dataset.messageId;
    }
    if (positions && conversationId) {
      positions.delete(conversationId);
      positions.set(conversationId, { bottom, top: element.scrollTop, anchor });
      if (positions.size > 100) positions.delete(positions.keys().next().value);
    }
    setActiveId(current);
  }, [conversationId, positions]);
  const latest = useCallback(() => {
    following.current = true;
    const element = scroll.current;
    if (element) element.scrollTop = element.scrollHeight;
    measure();
  }, [measure]);
  useLayoutEffect(() => {
    setPreview(null);
    const previous = positions?.get(conversationId);
    if (!previous || previous.bottom) {
      latest();
      return;
    }
    const element = scroll.current;
    if (!element) return;
    const target = previous.anchor && element.querySelector(`[data-message-id="${CSS.escape(previous.anchor.id)}"]`);
    element.scrollTop = target
      ? element.scrollTop + target.getBoundingClientRect().top - element.getBoundingClientRect().top - previous.anchor.offset
      : previous.top;
    measure();
  }, [conversationId, positions, latest, measure]);
  const followUpdates = useCallback(() => {
    const reading = content.current?.contains(document.activeElement);
    if (following.current && !reading) latest();
    else measure();
  }, [latest, measure]);
  useLayoutEffect(() => { followUpdates(); }, [messages, followUpdates]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(followUpdates);
    if (content.current) observer.observe(content.current);
    if (scroll.current) observer.observe(scroll.current);
    return () => observer.disconnect();
  }, [followUpdates]);
  const locate = useCallback(id => {
    const element = scroll.current;
    if (!element) return false;
    const target = [...element.querySelectorAll('[data-message-id]')].find(item => item.dataset.messageId === id);
    if (!target) return false;
    following.current = false;
    element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - 20;
    measure(); setActiveId(id);
    return true;
  }, [measure]);
  useImperativeHandle(ref, () => ({
    locateMessage(id) {
      if (locate(id)) scroll.current?.focus({ preventScroll: true });
    },
    revealFollowUp(id) {
      const element = scroll.current;
      if (!element || !following.current) return;
      const target = element.querySelector(`[data-message-id="${CSS.escape(id)}"], [data-queue-id="${CSS.escape(id)}"]`);
      if (!target) return;
      const viewport = element.getBoundingClientRect();
      const row = target.getBoundingClientRect();
      if (row.top < viewport.top + 8 || row.height >= viewport.height - 16) {
        element.scrollTop += row.top - viewport.top - 8;
      } else if (row.bottom > viewport.bottom - 8) {
        element.scrollTop += row.bottom - viewport.bottom + 8;
      }
      measure();
    },
  }), [locate, measure]);
  const showPreview = (event, id) => {
    const button = event.currentTarget, rail = button.closest('nav').getBoundingClientRect();
    const bounds = scroll.current.parentElement.getBoundingClientRect();
    const top = Math.max(bounds.top - rail.top + 8, Math.min(button.getBoundingClientRect().top - rail.top - 8, bounds.bottom - rail.top - 200));
    setPreview({ id, top });
  };
  const previewIndex = preview ? requests.findIndex(message => message.id === preview.id) : -1;
  const previewMessage = requests[previewIndex];
  return <div className={'message-timeline' + (requests.length ? ' has-requests' : '')}>
    <div className="conversation-scroll" ref={scroll} onScroll={measure} tabIndex={0} aria-label="聊天消息"><div className="timeline-content" ref={content}>{children}</div></div>
    {requests.length > 0 && <nav className="request-timeline" aria-label="历史需求记录" onMouseLeave={() => setPreview(null)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPreview(null); }} onKeyDown={event => { if (event.key === 'Escape' && preview) { event.preventDefault(); event.stopPropagation(); setPreview(null); } }}>
      <div className="request-ticks">{requests.map((message, index) => {
      const summary = (message.content?.trim() || message.attachments?.[0]?.name || message.images?.[0]?.name || '附件需求').replace(/\s+/g, ' ').slice(0, 100);
      return <button key={message.id} type="button" aria-label={'需求 ' + (index + 1) + '：' + summary} aria-current={activeId === message.id ? 'step' : undefined} aria-describedby={preview?.id === message.id ? 'request-preview-' + conversationId : undefined} onMouseEnter={event => showPreview(event, message.id)} onFocus={event => showPreview(event, message.id)} onClick={event => { locate(message.id); showPreview(event, message.id); }}><span className="request-tick" /></button>;
    })}</div>
      {previewMessage && <div className="request-preview" id={'request-preview-' + conversationId} role="tooltip" style={{ top: preview.top }}><strong>需求 {previewIndex + 1}</strong><div>{previewMessage.content?.trim() || previewMessage.attachments?.map(item => item.name).join('、') || previewMessage.images?.map(item => item.name).join('、') || '附件需求'}</div></div>}
    </nav>}
    {!atBottom && messages.length > 0 && <button type="button" className="jump-to-latest" aria-label="回到最新消息" title="回到最新消息" onClick={() => { scroll.current?.focus({ preventScroll: true }); latest(); }}><ArrowDown size={18} aria-hidden="true" /></button>}
  </div>;
}
