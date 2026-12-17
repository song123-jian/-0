import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, CornerDownLeft, Crop, PenLine, Square, X } from 'lucide-react';

const COLORS = ['#D63F3F', '#176C5B', '#2878C7', '#F4C64E', '#FFFFFF'];

function selectionBetween(start, end) {
  const x = Math.ceil(Math.min(start.x, end.x)), y = Math.ceil(Math.min(start.y, end.y));
  const width = Math.floor(Math.max(start.x, end.x)) - x, height = Math.floor(Math.max(start.y, end.y)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function drawScreenshot(context, image, marks) {
  context.drawImage(image, 0, 0);
  for (const mark of marks) {
    context.strokeStyle = mark.color; context.lineWidth = mark.width; context.lineCap = 'round'; context.lineJoin = 'round';
    context.beginPath();
    const first = mark.points[0], last = mark.points.at(-1);
    if (mark.mode === 'box') context.strokeRect(first.x, first.y, last.x - first.x, last.y - first.y);
    else {
      context.moveTo(first.x, first.y);
      for (const point of mark.points.slice(1)) context.lineTo(point.x, point.y);
      if (mark.points.length === 1) context.lineTo(first.x + 0.01, first.y);
      context.stroke();
    }
  }
}

export function BrowserScreenshotEditor({ capture, onClose, onAttach, disabled }) {
  const canvasRef = useRef(null);
  const sourceRef = useRef(null);
  const drawingRef = useRef(null);
  const sketch = capture.kind === 'sketch';
  const title = sketch ? '绘图' : capture.kind === 'window' ? '应用快照' : '批注网页截图';
  const selectionOnly = capture.selectionOnly === true;
  const submitting = useRef(false);
  const [ready, setReady] = useState(false);
  const [width, setWidth] = useState(4);
  const [selection, setSelection] = useState(null);
  const [mode, setMode] = useState(selectionOnly ? 'crop' : 'pen');
  const [color, setColor] = useState(COLORS[0]);
  const [marks, setMarks] = useState([]);
  const [draft, setDraft] = useState(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setReady(false);
    const loaded = image => { sourceRef.current = image; render([], null); setReady(true); };
    if (sketch) {
      const blank = document.createElement('canvas');
      blank.width = 960; blank.height = 540;
      const context = blank.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, blank.width, blank.height);
      loaded(blank);
      return () => { sourceRef.current = null; };
    }
    const image = new window.Image();
    image.onload = () => loaded(image);
    image.onerror = () => setError('无法读取截图。');
    image.src = capture.dataUrl;
    return () => { image.onload = null; image.onerror = null; sourceRef.current = null; };
  }, [capture.dataUrl, sketch]);
  const render = (items, current) => {
    const canvas = canvasRef.current;
    const image = sourceRef.current;
    if (!canvas || !image) return;
    if (canvas.width !== image.width || canvas.height !== image.height) { canvas.width = image.width; canvas.height = image.height; }
    const context = canvas.getContext('2d');
    const isCrop = current?.mode === 'crop';
    drawScreenshot(context, image, [...items, ...(current && !isCrop ? [current] : [])]);
    if (!selectionOnly) return;
    const box = isCrop ? selectionBetween(current.points[0], current.points.at(-1)) : selection;
    context.fillStyle = 'rgba(0, 0, 0, 0.45)';
    if (!box) { context.fillRect(0, 0, canvas.width, canvas.height); return; }
    context.fillRect(0, 0, canvas.width, box.y);
    context.fillRect(0, box.y + box.height, canvas.width, canvas.height - box.y - box.height);
    context.fillRect(0, box.y, box.x, box.height);
    context.fillRect(box.x + box.width, box.y, canvas.width - box.x - box.width, box.height);
    context.strokeStyle = '#fff'; context.lineWidth = 1; context.strokeRect(box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1);
  };
  useEffect(() => { render(marks, draft); }, [marks, draft, selection]);
  const position = event => {
    const canvas = canvasRef.current, bounds = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(canvas.width, (event.clientX - bounds.left - canvas.clientLeft) * canvas.width / canvas.clientWidth)),
      y: Math.max(0, Math.min(canvas.height, (event.clientY - bounds.top - canvas.clientTop) * canvas.height / canvas.clientHeight)) };
  };
  const start = event => {
    if (event.button !== 0 || submitting.current || disabled || drawingRef.current || !sourceRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawingRef.current = { mode, color, width, pointerId: event.pointerId, points: [position(event)] };
    setDraft(drawingRef.current);
  };
  const move = event => {
    const mark = drawingRef.current;
    if (mark?.pointerId !== event.pointerId) return;
    const points = mark.mode === 'crop' ? [mark.points[0], position(event)] : [...mark.points, position(event)];
    drawingRef.current = { ...mark, points };
    setDraft(drawingRef.current);
  };
  const finish = event => {
    const mark = drawingRef.current;
    if (mark?.pointerId !== event.pointerId) return;
    drawingRef.current = null; setDraft(null);
    if (event.type !== 'pointerup') return;
    const end = position(event);
    if (mark.mode === 'crop') setSelection(selectionBetween(mark.points[0], end));
    else setMarks(items => [...items, { ...mark, points: [...mark.points, end] }]);
  };
  const useKeyboard = event => {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    const canvas = canvasRef.current;
    if (!selectionOnly || !delta || working || !sourceRef.current) return;
    event.preventDefault();
    const step = event.altKey ? 1 : 10;
    const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
    const [dx, dy] = delta.map(value => value * step);
    setSelection(current => {
      const start = current || { x: 0, y: 0, width: Math.min(40, canvas.width), height: Math.min(40, canvas.height) };
      return event.shiftKey
        ? { ...start, width: clamp(start.width + dx, 1, canvas.width - start.x), height: clamp(start.height + dy, 1, canvas.height - start.y) }
        : { ...start, x: clamp(start.x + dx, 0, canvas.width - start.width), y: clamp(start.y + dy, 0, canvas.height - start.height) };
    });
  };
  const attach = async () => {
    const image = sourceRef.current;
    if (!image || disabled || submitting.current || drawingRef.current || (selectionOnly && !selection) || (sketch && !marks.length)) return;
    submitting.current = true;
    setWorking(true); setError('');
    try {
      const crop = selectionOnly ? selection : { x: 0, y: 0, width: image.width, height: image.height };
      const output = document.createElement('canvas');
      output.width = crop.width; output.height = crop.height;
      const context = output.getContext('2d');
      context.translate(-crop.x, -crop.y);
      drawScreenshot(context, image, marks);
      const blob = await new Promise(resolve => output.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('无法生成已批注图片。');
      const name = sketch ? '草图.png' : capture.kind === 'window' ? '应用快照.png' : '网页批注.png';
      if (await onAttach(new File([blob], name, { type: 'image/png' })) === false) return;
      onClose();
    } catch (caught) { setError(String(caught.message || caught)); }
    finally { submitting.current = false; setWorking(false); }
  };
  return <div className="browser-screenshot-editor" data-adding={working} role={capture.kind ? undefined : 'dialog'} aria-modal={capture.kind ? undefined : true} aria-label={title}>
    <div className="browser-screenshot-heading"><strong>{title}</strong><button type="button" className="icon-button" aria-label={sketch ? '关闭绘图' : '关闭截图批注'} title="关闭" disabled={working} onClick={onClose}><X size={17} /></button></div>
    <div className="browser-screenshot-tools" role="toolbar" aria-label="批注工具">
      {selectionOnly && <button type="button" className="icon-button" aria-label="选取截图区域" title="选取截图区域" aria-pressed={mode === 'crop'} onClick={() => setMode('crop')}><Crop size={17} /></button>}
      <button type="button" className="icon-button" aria-label="画笔" title="画笔" aria-pressed={mode === 'pen'} onClick={() => setMode('pen')}><PenLine size={17} /></button>
      {sketch && <label className="sketch-width">粗细<select aria-label="画笔粗细" value={width} onChange={event => setWidth(Number(event.target.value))}>
        <option value={2}>细</option><option value={4}>中</option><option value={8}>粗</option><option value={14}>特粗</option>
      </select></label>}
      <button type="button" className="icon-button" aria-label="矩形" title="矩形" aria-pressed={mode === 'box'} onClick={() => setMode('box')}><Square size={17} /></button>
      {(sketch ? ['#202124', ...COLORS.slice(0, -1)] : COLORS).map(value => <button key={value} type="button" className="browser-screenshot-swatch" style={{ background: value }} aria-label={`批注颜色 ${value}`} aria-pressed={color === value} onClick={() => setColor(value)} />)}
      <button type="button" className="icon-button" aria-label="撤销上一笔" title="撤销上一笔" disabled={!marks.length} onClick={() => setMarks(items => items.slice(0, -1))}><CornerDownLeft size={17} /></button>
    </div>
    <div className="browser-screenshot-canvas"><canvas ref={canvasRef} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} tabIndex={selectionOnly ? 0 : undefined} onKeyDown={useKeyboard} aria-label={selectionOnly ? `${capture.kind === 'window' ? '应用快照' : '网页截图'}选区，方向键移动，Shift 加方向键调整大小` : sketch ? '草图画布' : '网页截图批注画布'} /></div>
    <div className="browser-screenshot-footer"><span>{selectionOnly ? (selection ? selection.width + ' × ' + selection.height : '未选中区域') : (capture.title || capture.url)}</span><button type="button" className="primary-button" disabled={disabled || !ready || working || Boolean(draft) || (selectionOnly && !selection) || (sketch && !marks.length) || Boolean(error)} onClick={attach}><Check size={16} />加入聊天</button></div>
    {disabled && <p role="status">当前聊天仅对话，请先更改权限。</p>}
    {error && <p role="alert" className="integration-error">{error}</p>}
  </div>;
}

export function ComposerImageDialog({ capture, onClose, onAttach }) {
  const dialog = useRef(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  const title = capture.kind === 'sketch' ? '绘图' : '应用快照';
  return <dialog ref={dialog} className="composer-image-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); if (!event.currentTarget.querySelector('[data-adding="true"]')) onClose(); }}>
    <BrowserScreenshotEditor capture={capture} onClose={onClose} onAttach={onAttach} />
  </dialog>;
}
