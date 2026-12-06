import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Image as ImageIcon, X } from 'lucide-react';
import './message-image-gallery.css';

export function MessageImageGallery({ images = [], label = '已附加', inline = false }) {
  const validImages = images.filter((image) => typeof image?.dataUrl === 'string'
    && /^data:image\/(?:jpeg|png|webp);base64,/.test(image.dataUrl));
  const [expanded, setExpanded] = useState(true);
  const [selected, setSelected] = useState(null);
  const [failedImages, setFailedImages] = useState(() => new Set());
  const closeButton = useRef(null);

  const markImageFailed = (dataUrl) => setFailedImages((current) => {
    if (current.has(dataUrl)) return current;
    const next = new Set(current);
    next.add(dataUrl);
    return next;
  });

  useEffect(() => {
    if (!selected) return undefined;
    const previousFocus = document.activeElement;
    closeButton.current?.focus();
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); setSelected(null); }
      if (event.key === 'Tab') { event.preventDefault(); closeButton.current?.focus(); }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [selected]);

  if (!validImages.length) return null;
  const summary = `${label} ${validImages.length} 张图像`;
  const list = <div className="message-image-list" role="group" aria-label={summary}>
    {validImages.map((image, index) => {
      const name = image.name || `图像 ${index + 1}`;
      const failed = failedImages.has(image.dataUrl);
      return <button key={`${name}-${index}`} type="button"
        aria-label={failed ? `图片无法显示：${name}` : `${inline ? '放大图像' : '双击放大图像'}：${name}`}
        title={failed ? name : `${inline ? '放大' : '双击放大'}：${name}`}
        onClick={(event) => { if (inline || event.detail === 0) setSelected(image); }}
        onDoubleClick={inline ? undefined : () => setSelected(image)}
        onPointerUp={inline ? undefined : (event) => { if (event.pointerType === 'touch') setSelected(image); }}>
        {failed
          ? <span className="message-image-unavailable" role="img" aria-label={`图片无法显示：${name}`}>
            <ImageIcon size={24} aria-hidden="true" /><span>图片无法显示</span><small>请重新添加</small>
          </span>
          : <img src={image.dataUrl} alt={name} onError={() => markImageFailed(image.dataUrl)} />}
      </button>;
    })}
  </div>;
  return <>
    {inline ? <div className="message-image-gallery message-image-gallery-inline">{list}</div>
      : <details className="message-image-gallery" open={expanded} onToggle={(event) => {
        if (event.target === event.currentTarget) setExpanded(event.currentTarget.open);
      }}>
        <summary aria-label={summary}>
          <ImageIcon size={15} aria-hidden="true" />
          <span>{summary}</span>
          <ChevronDown size={15} className="message-image-gallery-chevron" aria-hidden="true" />
        </summary>
        {list}
      </details>}
    {selected && <div className="message-image-lightbox" role="dialog" aria-modal="true"
      aria-label={`图像预览：${selected.name || '图像'}`} onClick={() => setSelected(null)}>
      <button ref={closeButton} type="button" className="message-image-lightbox-close" aria-label="关闭图像预览"
        onClick={() => setSelected(null)}><X size={20} /></button>
      {failedImages.has(selected.dataUrl)
        ? <div className="message-image-lightbox-failure" role="img" aria-label="图片无法解码">
          <ImageIcon size={32} aria-hidden="true" /><strong>图片无法显示</strong><span>请重新添加这张图片</span>
        </div>
        : <img src={selected.dataUrl} alt={selected.name || '图像预览'}
          onError={() => markImageFailed(selected.dataUrl)} onClick={(event) => event.stopPropagation()} />}
      {selected.name && <span>{selected.name}</span>}
    </div>}
  </>;
}
