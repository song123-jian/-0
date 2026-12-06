import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { syntaxHighlighting } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { EditorView } from '@uiw/react-codemirror';

const highlighter = tagHighlighter([
  { tag: [tags.keyword, tags.tagName, tags.typeName], class: 'scodex-syntax-keyword' },
  { tag: [tags.string, tags.regexp, tags.attributeValue], class: 'scodex-syntax-string' },
  { tag: [tags.literal, tags.bool, tags.atom], class: 'scodex-syntax-literal' },
  { tag: tags.comment, class: 'scodex-syntax-comment' },
]);
const languages = {
  js: () => javascript({ jsx: true }),
  jsx: () => javascript({ jsx: true }),
  ts: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  mjs: javascript,
  cjs: javascript,
  py: python,
  json,
  html,
  htm: html,
  css,
  scss: css,
  md: markdown,
  markdown,
};
const aliases = { javascript: 'js', typescript: 'ts', python: 'py' };
const languageCache = new Map();

export function codeLanguage(name) {
  const lower = String(name || '').toLowerCase();
  const id = Object.hasOwn(aliases, lower) ? aliases[lower] : lower;
  if (!Object.hasOwn(languages, id)) return undefined;
  if (!languageCache.has(id)) languageCache.set(id, languages[id]());
  return languageCache.get(id);
}

export function highlightedSegments(text, name) {
  // Large or streaming snippets stay readable as plain text.
  if (text.length > 40_000) return [];
  const parser = codeLanguage(name)?.language.parser;
  if (!parser) return [];
  const segments = [];
  let cursor = 0;
  highlightTree(parser.parse(text), highlighter, (from, to, className) => {
    if (from > cursor) segments.push({ from: cursor, text: text.slice(cursor, from) });
    segments.push({ from, text: text.slice(from, to), className });
    cursor = to;
  });
  if (segments.length && cursor < text.length) segments.push({ from: cursor, text: text.slice(cursor) });
  return segments;
}

const editorColors = {
  '&': { color: 'var(--code-theme-foreground)', backgroundColor: 'var(--code-theme-background)' },
  '.cm-content': { caretColor: 'var(--code-theme-foreground)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--code-theme-foreground)' },
  '.cm-gutters': {
    color: 'var(--code-theme-comment)',
    backgroundColor: 'var(--code-theme-background)',
    borderRightColor: 'color-mix(in srgb, var(--code-theme-comment) 35%, transparent)',
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--code-theme-foreground) 8%, transparent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--code-theme-keyword) 34%, var(--code-theme-background))',
  },
};
export const codeEditorThemes = {
  light: [EditorView.theme(editorColors), syntaxHighlighting(highlighter)],
  dark: [EditorView.theme(editorColors, { dark: true }), syntaxHighlighting(highlighter)],
};
