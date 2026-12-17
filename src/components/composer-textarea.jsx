import React, { createContext, useContext, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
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

export function ComposerTextarea({ ref, onScroll, onCompositionStart, onCompositionEnd, onKeyDown, commands = [], ...props }) {
  const plain = useContext(PlainTextEditor);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState(null);
  const [selection, setSelection] = useState({ query: '', index: 0 });
  const listId = useId();
  const previousValue = useRef(props.value);
  const match = /^\/([a-z-]{0,32})$/iu.exec(props.value || '');
  const query = match?.[1].toLowerCase();
  const matches = props.disabled || composing || query == null || dismissed === props.value ? []
    : commands.filter(command => command.id.startsWith(query));
  const index = selection.query === query ? Math.min(selection.index, matches.length - 1) : 0;
  const selectCommand = command => {
    setDismissed(props.value);
    command.run();
  };
  useLayoutEffect(() => {
    if (previousValue.current !== props.value) {
      previousValue.current = props.value;
      setDismissed(null);
    }
  }, [props.value]);
  const handleKey = event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing) return;
    if (matches.length && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') setDismissed(props.value);
        else if (event.key === 'Enter') selectCommand(matches[index]);
        else setSelection({ query, index: (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length });
        return;
      }
    }
    onKeyDown?.(event);
  };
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
    <textarea {...props} ref={textarea} onKeyDown={handleKey}
      aria-autocomplete={matches.length ? 'list' : undefined} aria-controls={matches.length ? listId : undefined}
      aria-activedescendant={matches.length ? listId + '-' + index : undefined}
      onFocus={event => { setDismissed(null); props.onFocus?.(event); }}
      onBlur={event => { setDismissed(props.value); props.onBlur?.(event); }}
      onScroll={event => { syncScroll(); onScroll?.(event); }}
      onCompositionStart={event => { setComposing(true); onCompositionStart?.(event); }}
      onCompositionEnd={event => { setComposing(false); onCompositionEnd?.(event); }} />
    {matches.length > 0 && <div className="composer-command-list" role="listbox" id={listId} aria-label="斜杠命令">
      {matches.map((command, i) => <div key={command.id} id={listId + '-' + i} role="option" aria-selected={i === index}
        onPointerDown={event => event.preventDefault()} onMouseEnter={() => setSelection({ query, index: i })}
        onClick={() => selectCommand(command)}><strong>{command.label}</strong><span>/{command.id}</span></div>)}
    </div>}
    {parts && <span ref={overlay} aria-hidden="true" className="composer-markdown-overlay">{parts}</span>}
  </span>;
}
