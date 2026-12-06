import React, { createContext, useContext, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import './composer-textarea.css';

export const PlainTextEditor = createContext(true);

const highlighter = tagHighlighter([
  { tag: [tags.heading, tags.emphasis, tags.strong, tags.processingInstruction], class: 'composer-markdown-markup' },
  { tag: [tags.monospace, tags.special(tags.string)], class: 'composer-markdown-code' },
  { tag: [tags.url, tags.link], class: 'composer-markdown-link' },
]);

const textMetrics = [
  'fontFamily', 'fontSize', 'fontStretch', 'fontStyle', 'fontVariant', 'fontWeight', 'lineHeight',
  'fontKerning', 'fontFeatureSettings', 'fontVariationSettings', 'letterSpacing', 'wordSpacing',
  'whiteSpace', 'overflowWrap', 'wordBreak', 'tabSize', 'textAlign', 'textIndent', 'textTransform', 'direction',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
];

function markdownParts(source) {
  if (!source.trim() || source.length > 64_000) return null;
  const parts = [];
  let offset = 0;
  highlightTree(markdownLanguage.parser.parse(source), highlighter, (from, to, className) => {
    if (parts.length >= 1000) return;
    if (from > offset) parts.push(source.slice(offset, from));
    parts.push(<span className={className} key={from}>{source.slice(from, to)}</span>);
    offset = to;
  });
  if (!parts.length) return null;
  if (offset < source.length) parts.push(source.slice(offset));
  if (source.endsWith('\n')) parts.push('\u200b');
  return parts;
}

export function ComposerTextarea({ ref, onScroll, onCompositionStart, onCompositionEnd, ...props }) {
  const plain = useContext(PlainTextEditor);
  const [composing, setComposing] = useState(false);
  const textarea = useRef(null);
  const overlay = useRef(null);
  const parts = useMemo(() => plain || composing ? null : markdownParts(props.value || ''), [plain, composing, props.value]);
  useImperativeHandle(ref, () => textarea.current, []);

  const syncScroll = () => {
    if (!overlay.current) return;
    overlay.current.scrollTop = textarea.current.scrollTop;
    overlay.current.scrollLeft = textarea.current.scrollLeft;
  };
  const decorated = Boolean(parts);
  useLayoutEffect(() => {
    if (!decorated) return;
    const input = textarea.current;
    const mirror = overlay.current;
    const updateMetrics = () => {
      const style = getComputedStyle(input);
      for (const key of textMetrics) mirror.style[key] = style[key];
      Object.assign(mirror.style, {
        top: `${input.offsetTop + input.clientTop}px`, left: `${input.offsetLeft + input.clientLeft}px`,
        width: `${input.clientWidth}px`, height: `${input.clientHeight}px`,
      });
      syncScroll();
    };
    updateMetrics();
    const observer = new ResizeObserver(updateMetrics);
    observer.observe(input);
    return () => observer.disconnect();
  }, [decorated]);
  useLayoutEffect(syncScroll);

  return <span className={plain ? 'composer-textarea' : 'composer-textarea composer-textarea-rich'} data-editor-style={plain ? 'plain' : 'markdown'}>
    <textarea {...props} ref={textarea} onScroll={event => { syncScroll(); onScroll?.(event); }}
      onCompositionStart={event => { if (!plain) setComposing(true); onCompositionStart?.(event); }}
      onCompositionEnd={event => { setComposing(false); onCompositionEnd?.(event); }} />
    {parts && <span ref={overlay} aria-hidden="true" className="composer-markdown-overlay">{parts}</span>}
  </span>;
}
