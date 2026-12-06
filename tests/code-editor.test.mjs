import assert from 'node:assert/strict';
import test from 'node:test';
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { createCodeState, editorText, captureSuggestion, matchesSuggestion, acceptSuggestion, previewSuggestion, codeSuggestion, replaceCode } from '../src/lib/code-editor.js';
import * as nextEditFunctions from '../src/lib/code-editor.js';
const { captureRecentEdit, showNextEdit, jumpNextEdit } = nextEditFunctions;

function editor(text, selection) {
  let state = createCodeState(text);
  if (selection) state = state.update({ selection }).state;
  return { get state() { return state; }, dispatch: (...specs) => { state = state.update(...specs).state; } };
}

test('preview and cancellation change neither the text, selection, nor undo/redo history', () => {
  const view = editor('left right\r\nline', { anchor: 4 });
  const snapshot = captureSuggestion(view.state, 'complete');
  view.dispatch({ effects: previewSuggestion.of({ snapshot, text: ' inserted' }) });
  assert.equal(view.state.field(codeSuggestion).text, ' inserted');
  view.dispatch({ effects: previewSuggestion.of(null) });
  assert.equal(editorText(view.state), 'left right\r\nline');
  assert.equal(view.state.selection.main.anchor, 4);
  assert.equal(undoDepth(view.state), 0);
  assert.equal(redoDepth(view.state), 0);
});

test('accept by word, line and all makes three independently reversible edits', () => {
  const view = editor('x\r\nlast', { anchor: 1 });
  view.dispatch({ effects: previewSuggestion.of({ snapshot: captureSuggestion(view.state, 'complete'), text: ' foo bar\nnext\nlastSuggestion' }) });
  for (const [part, expected] of [['word', 'x foo\r\nlast'], ['line', 'x foo bar\r\n\r\nlast'], ['all', 'x foo bar\r\nnext\r\nlastSuggestion\r\nlast']]) {
    const transaction = acceptSuggestion(view.state, part);
    assert.ok(transaction);
    view.dispatch(transaction);
    assert.equal(editorText(view.state), expected);
  }
  assert.equal(undoDepth(view.state), 3);
  for (let i = 0; i < 3; i++) assert.equal(undo(view), true);
  assert.equal(editorText(view.state), 'x\r\nlast');
  assert.equal(view.state.selection.main.head, 1);
  for (let i = 0; i < 3; i++) assert.equal(redo(view), true);
  assert.equal(editorText(view.state), 'x foo bar\r\nnext\r\nlastSuggestion\r\nlast');
});

test('rewrite restores the backward selection on undo and does not merge with typing', () => {
  const view = editor('first\r\nsecond', { anchor: 12, head: 6 });
  const snapshot = captureSuggestion(view.state, 'rewrite');
  assert.equal(snapshot.selected, 'second');
  view.dispatch({ effects: previewSuggestion.of({ snapshot, text: 'replacement\nrow' }) });
  assert.equal(acceptSuggestion(view.state, 'word'), null);
  view.dispatch(acceptSuggestion(view.state));
  const end = view.state.selection.main.head;
  view.dispatch({ changes: { from: end, insert: '!' }, userEvent: 'input.type' });
  undo(view);
  assert.equal(editorText(view.state), 'first\r\nreplacement\r\nrow');
  undo(view);
  assert.equal(editorText(view.state), 'first\r\nsecond');
  assert.deepEqual([view.state.selection.main.anchor, view.state.selection.main.head], [12, 6]);
  redo(view);
  assert.equal(view.state.selection.main.head, 21);
});

test('file or cursor switches and document edits reject stale snapshots', () => {
  const view = editor('shared text', { anchor: 6 });
  const captured = captureSuggestion(view.state, 'complete');
  assert.equal(matchesSuggestion(view.state, captured), true);
  assert.equal(matchesSuggestion(editor('shared text', { anchor: 6 }).state, captured), false);
  view.dispatch({ selection: { anchor: 7 } });
  assert.equal(matchesSuggestion(view.state, captured), false);
  view.dispatch({ selection: { anchor: 6 }, changes: { from: 2, to: 3, insert: 'o' } });
  assert.equal(matchesSuggestion(view.state, captured), false);
  view.dispatch({ effects: previewSuggestion.of({ snapshot: captured, text: ' ignored' }) });
  assert.equal(acceptSuggestion(view.state), null);
});

test('capture bounds context and does not slice a surrogate pair at the limit', () => {
  const view = editor('x\u{1f642}' + 'a'.repeat(2047) + 'b'.repeat(1023) + '\u{1f642}y', { anchor: 2050 });
  const snapshot = captureSuggestion(view.state, 'complete');
  assert.equal(snapshot.before, 'a'.repeat(2047));
  assert.equal(snapshot.after, 'b'.repeat(1023));
  assert.equal(captureSuggestion(view.state, 'rewrite'), null);
  const large = editor('x'.repeat(4001), { anchor: 0, head: 4001 });
  assert.equal(captureSuggestion(large.state, 'rewrite'), null);
  assert.equal(captureSuggestion(large.state, 'complete'), null);
});

test('chat code insertion is a draft transaction, isolated from another file', () => {
  const a = editor('old content\n', { anchor: 4 });
  const b = editor('unrelated\n');
  a.dispatch(replaceCode(a.state, 'new code\r\n'));
  assert.equal(editorText(a.state), 'new code\n');
  assert.equal(undo(b), false);
  assert.equal(undo(a), true);
  assert.equal(editorText(a.state), 'old content\n');
  assert.equal(a.state.selection.main.anchor, 4);
});

test('mixed line endings survive nearby edits, deletion and undo/redo', () => {
  const view = editor('a\r\nb\nc\rd', { anchor: 2, head: 5 });
  assert.equal(editorText(view.state), 'a\r\nb\nc\rd');
  const snapshot = captureSuggestion(view.state, 'rewrite');
  view.dispatch({ effects: previewSuggestion.of({ snapshot, text: 'B\nC' }) });
  view.dispatch(acceptSuggestion(view.state));
  assert.equal(editorText(view.state), 'a\r\nB\r\nC\rd');
  undo(view);
  assert.equal(editorText(view.state), 'a\r\nb\nc\rd');
  redo(view);
  assert.equal(editorText(view.state), 'a\r\nB\r\nC\rd');
});


test('next edit uses same-file candidates, jumps without an undo step, and separately applies and undoes', () => {
  const initial = createCodeState('const total = price;\r\nconsole.log(total);\r\n');
  const typed = initial.update({ changes: { from: 6, to: 11, insert: 'amount' }, selection: { anchor: 12 }, userEvent: 'input.type' });
  let state = typed.state;
  const recent = captureRecentEdit(null, typed);
  const snapshot = captureSuggestion(state, 'complete', recent);
  assert.deepEqual(snapshot.nextEdit, { line: 1, original: 'const total = price;', current: 'const amount = price;', candidates: [{ line: 2, text: 'console.log(total);' }] });
  for (const bad of [{ line: 1, text: 'edit source line' }, { line: 99, text: 'outside' }, { line: 2, text: 'console.log(total);' }, { line: 2, text: 'new\nline' }]) {
    assert.equal(showNextEdit(snapshot, bad), null);
  }
  state = state.update({ effects: previewSuggestion.of(showNextEdit(snapshot, { line: 2, text: 'console.log(amount);' })) }).state;
  assert.equal(acceptSuggestion(state), null, 'A queued edit is not applied by the first Tab');
  const jump = jumpNextEdit(state);
  assert.ok(jump);
  const jumped = state.update(jump).state;
  assert.equal(jumped.selection.main.head, jumped.doc.line(2).from);
  assert.equal(undoDepth(jumped), undoDepth(state));
  assert.equal(editorText(jumped), 'const amount = price;\r\nconsole.log(total);\r\n');
  assert.equal(acceptSuggestion(jumped, 'word'), null);
  assert.equal(jumpNextEdit(jumped), null);
  assert.equal(acceptSuggestion(jumped.update({ selection: { anchor: 0 } }).state), null);
  const changed = jumped.update(acceptSuggestion(jumped)).state;
  assert.equal(editorText(changed), 'const amount = price;\r\nconsole.log(amount);\r\n');
  let restored;
  assert.ok(undo({ state: changed, dispatch: tr => { restored = tr.state; } }));
  assert.equal(editorText(restored), editorText(jumped));
});

test('recent typing is grouped on one line but unrelated selection, multiline and stale files cannot reuse it', () => {
  const initial = createCodeState('abc\nsecond\nthird');
  const a = initial.update({ changes: { from: 0, to: 1, insert: 'x' }, selection: { anchor: 1 }, userEvent: 'input.type' });
  const b = a.state.update({ changes: { from: 1, insert: 'y' }, selection: { anchor: 2 }, userEvent: 'input.type' });
  const recent = captureRecentEdit(captureRecentEdit(null, a), b);
  assert.equal(captureSuggestion(b.state, 'complete', recent).nextEdit.original, 'abc');
  assert.equal(captureSuggestion(b.state.update({ changes: { from: 0, insert: 'z' } }).state, 'complete', recent).nextEdit, undefined);
  assert.equal(captureRecentEdit(recent, b.state.update({ changes: { from: 0, insert: '\n' }, userEvent: 'input.type' })), null);
  assert.equal(captureRecentEdit(recent, b.state.update({ selection: { anchor: 1 } })), null);
});
