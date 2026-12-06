import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// Execute the actual initialization effect with React's Object.is dependency semantics.
// The packaged new-chat and live-control UI tests remain the full lifecycle gate.
const source = (await fs.readFile(new URL('../src/workbench.jsx', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const effect = source.match(/  useEffect\(\(\) => \{\n    if \(!library \|\| !appState \|\| library\.activeId \|\| chatDraftRef\.current\) return;[\s\S]*?\n  \}, \[[^\n]+\]\);/)?.[0];
assert.ok(effect, 'The empty-history draft initializer must be found');
const execute = new Function('useEffect', 'library', 'appState', 'chatDraftRef', 'newChatRecord', 'preferences', 'agentSettings', 'setChatDraft', 'chatDraft', effect);
function fixture(activeId = null) {
  const library = { activeId, conversations: [] }, appState = { activeProjectId: 'alpha' };
  const chatDraftRef = { current: null }, preferences = { defaultMode: 'answer' }, agentSettings = { defaultReasoningEffort: '' };
  let deps, draft = null, created = 0;
  const setChatDraft = value => { draft = value; chatDraftRef.current = value; };
  const newChatRecord = (projectId, mode) => ({ id: 'draft-' + ++created, projectId, mode, draft: '', messages: [] });
  const render = () => execute((callback, next) => {
    const changed = !deps || deps.length !== next.length || next.some((value, index) => !Object.is(value, deps[index]));
    deps = next;
    if (changed) callback();
  }, library, appState, chatDraftRef, newChatRecord, preferences, agentSettings, setChatDraft, draft);
  return { library, appState, render, clear: () => setChatDraft(null), current: () => draft, created: () => created };
}

test('cold empty history creates a transient project draft without adding history', () => {
  const state = fixture(); state.render();
  assert.equal(state.current().projectId, 'alpha');
  assert.equal(state.library.activeId, null); assert.deepEqual(state.library.conversations, []);
});

test('reselecting the same empty project restores a cleared draft even when project and history IDs stay unchanged', () => {
  const state = fixture(); state.render(); const previous = state.current().id; state.render();
  state.clear(); state.render();
  assert.ok(state.current(), 'The composer must regain an editable draft after project selection clears it');
  assert.notEqual(state.current().id, previous); assert.equal(state.current().projectId, 'alpha');
  assert.equal(state.created(), 2); assert.deepEqual(state.library.conversations, []);
});

test('changing to a different empty project uses its project binding', () => {
  const state = fixture(); state.render(); state.clear(); state.appState.activeProjectId = 'beta'; state.render();
  assert.equal(state.current().projectId, 'beta');
});

test('existing drafts retain unsent input and a selected persisted chat never gains an unsolicited draft', () => {
  const state = fixture(); state.render(); state.current().draft = 'keep unsent input'; const original = state.current(); state.render();
  assert.equal(state.current(), original); assert.equal(state.current().draft, 'keep unsent input');
  state.clear(); state.library.activeId = 'submitted-chat'; state.render();
  assert.equal(state.current(), null); assert.equal(state.created(), 1);
});
