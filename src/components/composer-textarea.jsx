import React, { createContext, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Brain, CircleGauge, Cpu, Goal, ListChecks, Puzzle, Search } from 'lucide-react';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { skillMentionAt, insertSkillMention } from '../../electron/skill-invocation.mjs';
import './composer-textarea.css';

export const ComposerEditorSettings = createContext({ plain: true, spellCheck: true });

const commandIcons = { plan: ListChecks, model: Cpu, reasoning: CircleGauge, goal: Goal,
  skill: BookOpen, search: Search, plugins: Puzzle, memory: Brain };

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

export function ComposerTextarea({ ref, onScroll, onCompositionStart, onCompositionEnd, onKeyDown, commands = [], skills = [], onSkillMention, ...props }) {
  const { plain, spellCheck } = useContext(ComposerEditorSettings);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState(null);
  const [selection, setSelection] = useState({ query: '', index: 0 });
  const [skillSelection, setSkillSelection] = useState({ query: '', index: 0 });
  const listId = useId();
  const skillListId = useId();
  const previousValue = useRef(props.value);
  const pendingCaret = useRef(null);
  const [caret, setCaret] = useState(null);
  const match = /^\/([a-z-]{0,32})$/iu.exec(props.value || '');
  const query = match?.[1].toLowerCase();
  const matches = props.disabled || composing || query == null || dismissed === props.value ? []
    : commands.filter(command => command.id.startsWith(query));
  const index = selection.query === query ? Math.min(selection.index, matches.length - 1) : 0;
  const skillMention = skillMentionAt(props.value || '', caret?.value === props.value ? caret.start : String(props.value || '').length,
    caret?.value === props.value ? caret.end : String(props.value || '').length);
  const skillQuery = skillMention?.query ?? null;
  const skillMatches = props.disabled || composing || skillQuery == null || dismissed === props.value ? []
    : skills.filter(skill => `${skill.name || ''} ${skill.displayName || ''} ${skill.description || ''} ${skill.sourceLabel || ''} ${skill.id}`.toLocaleLowerCase().includes(skillQuery)).slice(0, 12);
  const skillIndex = skillSelection.query === skillQuery ? Math.min(skillSelection.index, Math.max(0, skillMatches.length - 1)) : 0;
  const selectCommand = command => {
    setDismissed(props.value);
    command.run();
  };
  const selectSkillMention = skill => {
    if (onSkillMention && onSkillMention(skill) === false) return;
    const target = skills.filter(item => item.name === skill.name).length > 1 ? skill.id : skill.name;
    const next = insertSkillMention(props.value, skillMention, target);
    if (!next) return;
    pendingCaret.current = next.caret;
    setCaret({ value: next.value, start: next.caret, end: next.caret });
    setDismissed(next.value);
    props.onChange?.({ target: { value: next.value } });
  };
  useLayoutEffect(() => {
    if (previousValue.current !== props.value) {
      previousValue.current = props.value;
      setDismissed(null);
    }
  }, [props.value]);
  const handleKey = event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing) return;
    if (skillMatches.length && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') setDismissed(props.value);
        else if (event.key === 'Enter') selectSkillMention(skillMatches[skillIndex]);
        else setSkillSelection({ query: skillQuery, index: (skillIndex + (event.key === 'ArrowDown' ? 1 : -1) + skillMatches.length) % skillMatches.length });
        return;
      }
    }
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
  const activeOption = matches.length ? listId + '-' + index : skillMatches.length ? skillListId + '-' + skillIndex : undefined;
  useLayoutEffect(() => {
    if (!activeOption) return;
    const option = document.getElementById(activeOption);
    const list = option?.parentElement;
    if (!list) return;
    const top = option.offsetTop, bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [activeOption, query, skillQuery]);
  const textarea = useRef(null);
  const overlay = useRef(null);
  const parts = useMemo(() => plain || composing ? null : markdownParts(props.value || ''), [plain, composing, props.value]);
  useImperativeHandle(ref, () => textarea.current, []);
  useLayoutEffect(() => {
    const input = textarea.current;
    if (!input || input.value !== props.value) return;
    setCaret({ value: props.value, start: input.selectionStart, end: input.selectionEnd });
  }, [props.value]);
  useLayoutEffect(() => {
    if (pendingCaret.current == null) return;
    textarea.current?.focus();
    textarea.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [props.value]);
  const trackCaret = event => setCaret({ value: event.target.value, start: event.target.selectionStart, end: event.target.selectionEnd });
  useEffect(() => {
    const update = () => {
      const input = textarea.current;
      if (input && document.activeElement === input) trackCaret({ target: input });
    };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [props.value]);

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
    <textarea spellCheck={spellCheck} {...props} ref={textarea} onKeyDown={handleKey}
      onChange={event => { trackCaret(event); props.onChange?.(event); }}
      onSelect={event => { trackCaret(event); props.onSelect?.(event); }}
      onClick={trackCaret}
      onKeyUp={trackCaret}
      aria-autocomplete={matches.length || skillMatches.length ? 'list' : undefined} aria-controls={matches.length ? listId : skillMatches.length ? skillListId : undefined}
      aria-activedescendant={activeOption}
      onFocus={event => { setDismissed(null); props.onFocus?.(event); }}
      onBlur={event => { setDismissed(props.value); props.onBlur?.(event); }}
      onScroll={event => { syncScroll(); onScroll?.(event); }}
      onCompositionStart={event => { setComposing(true); onCompositionStart?.(event); }}
      onCompositionEnd={event => { setComposing(false); onCompositionEnd?.(event); }} />
    {matches.length > 0 && <div className="composer-command-list" role="listbox" id={listId} aria-label="斜杠命令">
      {matches.map((command, i) => {
        const Icon = commandIcons[command.id];
        return <div key={command.id} id={listId + '-' + i} role="option" aria-selected={i === index}
          onPointerDown={event => event.preventDefault()} onPointerMove={() => { if (i !== index) setSelection({ query, index: i }); }}
          onClick={() => selectCommand(command)}>
          {Icon && <Icon size={17} strokeWidth={1.8} aria-hidden="true" />}
          <strong>{command.label}</strong><span>/{command.id}</span>
        </div>;
      })}
    </div>}
    {skillMatches.length > 0 && <div className="composer-command-list composer-skill-mention-list" role="listbox" id={skillListId} aria-label="选择技能">
      {skillMatches.map((skill, i) => <div key={skill.id} id={skillListId + '-' + i} role="option" aria-selected={i === skillIndex}
        onPointerDown={event => event.preventDefault()} onMouseEnter={() => setSkillSelection({ query: skillQuery, index: i })}
        onClick={() => selectSkillMention(skill)}><strong>{skill.displayName || skill.name}</strong><span>{'$' + skill.name} · {skill.sourceLabel || skill.id}</span></div>)}
    </div>}
    {parts && <span ref={overlay} aria-hidden="true" className="composer-markdown-overlay">{parts}</span>}
  </span>;
}
