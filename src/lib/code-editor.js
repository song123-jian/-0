import { Compartment, EditorSelection, EditorState, Facet, RangeSet, RangeValue, StateEffect, StateField } from '@codemirror/state';
import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { getDefaultExtensions } from '@uiw/react-codemirror';

const eol = Facet.define({ combine: values => values[0] || '\n' });
const originalBreaks = Facet.define({ combine: values => values[0] || null });
const restoreBreaks = StateEffect.define();
const restoreSelection = StateEffect.define();
class LineBreak extends RangeValue {
  constructor(text) { super(); this.text = text; }
  startSide = 1;
  endSide = -1;
}
const mixedBreaks = StateField.define({
  create: state => state.facet(originalBreaks),
  update(value, tr) {
    const restored = tr.effects.findLast(effect => effect.is(restoreBreaks));
    if (restored) return restored.value;
    return tr.docChanged ? value?.map(tr.changes) ?? null : value;
  },
});

const editHistory = [
  invertedEffects.of(tr => {
    const inverse = [];
    const breaks = tr.startState.field(mixedBreaks);
    if (tr.docChanged && breaks) inverse.push(restoreBreaks.of(breaks));
    if (tr.isUserEvent('input.assistant') || tr.isUserEvent('input.chatApply') || tr.effects.some(effect => effect.is(restoreSelection))) {
      inverse.push(restoreSelection.of(tr.startState.selection));
    }
    return inverse;
  }),
  // The default redo cursor is a mapped undo selection, not the acceptance cursor.
  EditorState.transactionFilter.of(tr => {
    const selection = tr.effects.find(effect => effect.is(restoreSelection));
    return selection ? [tr, { selection: selection.value, sequential: true }] : tr;
  }),
];
export const editorAppearance = new Compartment();
export const previewSuggestion = StateEffect.define();
const continueSuggestion = StateEffect.define();
const normalize = value => value.replace(/\r\n?|\n/g, '\n');

class GhostText extends WidgetType {
  constructor(text) { super(); this.text = text; }
  eq(other) { return other.text === this.text; }
  get lineBreaks() { return this.text.split('\n').length - 1; }
  toDOM() {
    const node = document.createElement('span');
    node.className = 'editor-ghost-text';
    node.setAttribute('aria-hidden', 'true');
    node.textContent = this.text;
    return node;
  }
}

export const codeSuggestion = StateField.define({
  create: () => null,
  update(current, tr) {
    const doc = tr.newDoc, selection = tr.newSelection;
    if (tr.docChanged || !tr.startState.selection.eq(selection)) current = null;
    for (const effect of tr.effects) {
      if (effect.is(previewSuggestion)) {
        const p = effect.value;
        current = p && p.snapshot.doc === doc && p.snapshot.selection.eq(selection) ? p : null;
      } else if (effect.is(continueSuggestion)) {
        const from = selection.main.head;
        current = { text: effect.value, snapshot: { kind: 'complete', doc, selection, from, to: from } };
      }
    }
    return current;
  },
  provide: field => EditorView.decorations.from(field, preview => {
    if (!preview) return Decoration.none;
    const { snapshot: { kind, from, to }, text } = preview;
    return kind === 'rewrite' || kind === 'next'
      ? Decoration.set(Decoration.mark({ class: 'editor-rewrite-selection' }).range(from, to))
      : Decoration.set(Decoration.widget({ widget: new GhostText(text), side: 1 }).range(from));
  }),
});

const setup = getDefaultExtensions({ theme: 'none' });
export function createCodeState(text) {
  const endings = /\r\n|\r|\n/g, different = [];
  let preferred = '', removed = 0;
  for (const match of text.matchAll(endings)) {
    preferred ||= match[0];
    if (match[0] !== preferred) {
      const position = match.index - removed;
      different.push(new LineBreak(match[0]).range(position, position + 1));
    }
    removed += match[0].length - 1;
  }
  return EditorState.create({ doc: normalize(text), extensions: [setup, editHistory, codeSuggestion, editorAppearance.of([]),
    eol.of(preferred || '\n'), originalBreaks.of(different.length ? RangeSet.of(different) : null), mixedBreaks] });
}

export function editorText(state) {
  const value = state.doc.toString(), lineBreak = state.facet(eol);
  const different = state.field(mixedBreaks);
  if (different?.size) {
    const cursor = different.iter();
    return value.replace(/\n/g, (_, position) => {
      while (cursor.value && cursor.from < position) cursor.next();
      return cursor.from === position && cursor.value ? cursor.value.text : lineBreak;
    });
  }
  return lineBreak === '\n' ? value : value.replaceAll('\n', lineBreak);
}

const nextLineRadius = 6;
const nextLineLimit = 300;
const oneLine = value => typeof value === 'string' && value.length <= nextLineLimit && !/[\r\n\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);

export function captureRecentEdit(previous, tr) {
  if (!tr.docChanged || tr.isUserEvent('input.type.compose') || !['input.type', 'input.paste', 'delete'].some(kind => tr.isUserEvent(kind))) return null;
  let origin, target, count = 0;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    count++;
    origin = tr.startState.doc.lineAt(fromA);
    target = tr.newDoc.lineAt(fromB);
    if (toA > origin.to || toB > target.to) target = null;
  });
  if (count !== 1 || !target || !oneLine(origin.text) || !oneLine(target.text)) return null;
  const original = previous?.doc === tr.startState.doc && previous.line === origin.number ? previous.original : origin.text;
  return { doc: tr.newDoc, line: target.number, original };
}

export function captureSuggestion(state, kind, recent) {
  const { doc, selection } = state;
  const { from, to, empty } = selection.main;
  if (selection.ranges.length !== 1 || empty !== (kind === 'complete') || to - from > 4000) return null;
  const snapshot = { kind, doc, selection, from, to,
    before: doc.sliceString(Math.max(0, from - 2048), from).replace(/^[\uDC00-\uDFFF]/, ''),
    after: doc.sliceString(to, Math.min(doc.length, to + 1024)).replace(/[\uD800-\uDBFF]$/, ''),
    selected: doc.sliceString(from, to),
  };
  if (kind === 'complete' && recent?.doc === doc && recent.line === doc.lineAt(from).number) {
    const current = doc.line(recent.line).text;
    const candidates = [];
    for (let n = Math.max(1, recent.line - nextLineRadius); n <= Math.min(doc.lines, recent.line + nextLineRadius); n++) {
      if (n === recent.line) continue;
      const line = doc.line(n);
      if (line.text.trim() && oneLine(line.text)) candidates.push({ line: n, text: line.text });
    }
    if (candidates.length && recent.original !== current) snapshot.nextEdit = { line: recent.line, original: recent.original, current, candidates };
  }
  return snapshot;
}

export function showNextEdit(snapshot, next) {
  const target = snapshot.nextEdit?.candidates.find(candidate => candidate.line === next?.line);
  if (!target || !oneLine(next.text) || target.text === next.text) return null;
  const { from, to } = snapshot.doc.line(target.line);
  return { text: next.text, line: target.line, original: target.text, jumped: false,
    snapshot: { kind: 'next', doc: snapshot.doc, selection: snapshot.selection, from, to } };
}

export function jumpNextEdit(state) {
  const preview = state.field(codeSuggestion);
  if (state.readOnly || preview?.snapshot.kind !== 'next' || preview.jumped || !matchesSuggestion(state, preview.snapshot)) return null;
  const selection = EditorSelection.single(preview.snapshot.from);
  return { selection, effects: [previewSuggestion.of({ ...preview, jumped: true, snapshot: { ...preview.snapshot, selection } }),
    EditorView.scrollIntoView(preview.snapshot.from, { y: 'center' })] };
}

export function matchesSuggestion(state, snapshot) {
  return state.doc === snapshot.doc && state.selection.eq(snapshot.selection);
}

function edit(from, to, text, kind) {
  return { changes: { from, to, insert: text }, selection: { anchor: from + text.length },
    annotations: isolateHistory.of('full'), userEvent: `input.${kind}`, scrollIntoView: true };
}

export function acceptSuggestion(state, part = 'all') {
  const preview = state.field(codeSuggestion);
  if (!preview || state.readOnly || !matchesSuggestion(state, preview.snapshot)) return null;
  const { from, to, kind } = preview.snapshot;
  if ((kind === 'next' && !preview.jumped) || (kind !== 'complete' && part !== 'all')) return null;
  const text = normalize(preview.text);
  let accepted = text;
  if (part === 'word') accepted = text.match(/^\s*(?:[\p{ID_Continue}$]+|[^\s])/u)?.[0] || text;
  if (part === 'line' && text.includes('\n')) accepted = text.slice(0, text.indexOf('\n') + 1);
  if (accepted === state.doc.sliceString(from, to)) return null;
  const tail = text.slice(accepted.length);
  return { ...edit(from, to, accepted, 'assistant'), ...(tail ? { effects: continueSuggestion.of(tail) } : {}) };
}

export function replaceCode(state, code) {
  return edit(0, state.doc.length, normalize(code), 'chatApply');
}
