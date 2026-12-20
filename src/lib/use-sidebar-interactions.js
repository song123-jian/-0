import { useEffect, useRef, useState } from 'react';

export function useSidebarInteractions(onMove, onError) {
  const [drag, setDrag] = useState(null);
  const [preview, setPreview] = useState(null);
  const gesture = useRef(null);
  const timer = useRef(null);
  const suppressClick = useRef(false);
  const callbacks = useRef({ onMove, onError });
  callbacks.current = { onMove, onError };

  const hidePreview = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPreview(null), 100);
  };
  const showPreview = (event, data) => {
    if (gesture.current) return;
    clearTimeout(timer.current);
    const box = event.currentTarget.getBoundingClientRect();
    timer.current = setTimeout(() => setPreview({ ...data,
      left: Math.max(8, Math.min(box.right + 12, window.innerWidth - 320)),
      top: Math.max(8, Math.min(box.top, window.innerHeight - 220)) }), 400);
  };

  useEffect(() => {
    let frame;
    const targetAt = point => document.elementFromPoint(point.x, point.y)?.closest('[data-sidebar-drop]');
    const update = current => {
      const zone = targetAt(current);
      const target = zone?.getAttribute('data-sidebar-drop');
      const valid = Boolean(zone && zone.getAttribute('data-drop-disabled') !== 'true');
      current.target = valid ? target : null;
      setDrag({ id: current.id, title: current.title, x: current.x, y: current.y,
        target: current.target, invalid: !valid });
    };
    const scroll = () => {
      const current = gesture.current;
      if (!current?.active) return;
      const rail = document.querySelector('#workbench-sidebar');
      const box = rail?.getBoundingClientRect();
      if (box && current.x >= box.left && current.x <= box.right) {
        const offset = current.y < box.top + 40 ? -10 : current.y > box.bottom - 40 ? 10 : 0;
        if (offset) { rail.scrollTop += offset; update(current); }
      }
      frame = requestAnimationFrame(scroll);
    };
    const move = event => {
      const current = gesture.current;
      if (!current || event.pointerId !== current.pointerId) return;
      current.x = event.clientX;
      current.y = event.clientY;
      if (!current.active && Math.hypot(current.x - current.startX, current.y - current.startY) < 6) return;
      if (!current.active) {
        current.active = true;
        clearTimeout(timer.current);
        setPreview(null);
        window.getSelection()?.removeAllRanges();
        current.element.setPointerCapture?.(event.pointerId);
        frame = requestAnimationFrame(scroll);
      }
      event.preventDefault();
      update(current);
    };
    const finish = cancelled => {
      const current = gesture.current;
      if (!current) return;
      gesture.current = null;
      cancelAnimationFrame(frame);
      setDrag(null);
      if (!current.active) return;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      if (current.element.hasPointerCapture?.(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
      current.element.focus({ preventScroll: true });
      if (!cancelled && current.target !== null) {
        Promise.resolve(callbacks.current.onMove(current.id, current.target)).catch(callbacks.current.onError);
      }
    };
    const up = () => finish(false);
    const cancel = () => finish(true);
    const key = event => { if (event.key === 'Escape' && gesture.current) { event.preventDefault(); cancel(); } };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer.current);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key);
    };
  }, []);

  return { drag, preview, showPreview, hidePreview,
    keepPreview: () => clearTimeout(timer.current),
    startDrag: (event, chat, enabled) => {
      if (!enabled || event.button !== 0 || event.pointerType === 'touch') return;
      gesture.current = { id: chat.id, title: chat.title, element: event.currentTarget, pointerId: event.pointerId,
        startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, target: null, active: false };
    },
    captureClick: event => {
      if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); }
    },
  };
}
