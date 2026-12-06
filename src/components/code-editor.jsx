import React, { useLayoutEffect, useRef, useState } from 'react';
import { EditorView, keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { closeCompletion } from '@codemirror/autocomplete';
import { Check, CornerDownRight, LoaderCircle, PencilLine, Sparkles, X } from 'lucide-react';
import { codeLanguage } from '../lib/code-highlighting.js';
import { acceptSuggestion, captureRecentEdit, captureSuggestion, codeSuggestion, editorAppearance, jumpNextEdit, matchesSuggestion, previewSuggestion, showNextEdit } from '../lib/code-editor.js';

const editorSurface = EditorView.theme({ '&': { height: '100%' } });
const cancelRequest = id => { if (id) void window.scodex.cancelEditorSuggestion(id).catch(() => {}); };
const composing = (view, flag) => flag.current || view.composing || view.compositionStarted;

export function CodeEditor({ session, theme, route, allowed, auto, onToggleAuto, onEdit, editorRef }) {
  const host = useRef(null), rewriteInput = useRef(null), viewRef = useRef(null);
  const current = useRef(null), inputMethod = useRef(false), timer = useRef(null), pending = useRef(null), recentEdit = useRef(null);
  const [preview, setPreview] = useState(null);
  const [phase, setPhase] = useState(null);
  const [instruction, setInstruction] = useState('');
  const [range, setRange] = useState(session.editor.state.selection.main.to - session.editor.state.selection.main.from);
  const language = session.path ? session.path.split('.').pop()?.toLowerCase() : session.language;
  current.current = { session, language, route, allowed, auto, onEdit };

  function invalidate() {
    clearTimeout(timer.current);
    const old = pending.current;
    pending.current = null;
    cancelRequest(old?.id);
  }

  function dismiss(focus = true) {
    invalidate();
    const view = viewRef.current;
    if (view?.state.field(codeSuggestion)) view.dispatch({ effects: previewSuggestion.of(null) });
    setPhase(null);
    if (focus) view?.focus();
  }

  function commit(part) {
    const view = viewRef.current;
    if (!view || !current.current.allowed || composing(view, inputMethod)) return false;
    const transaction = (part === 'all' && jumpNextEdit(view.state)) || acceptSuggestion(view.state, part);
    if (!transaction) return false;
    view.dispatch(transaction);
    view.focus();
    return true;
  }

  async function suggest(kind, automatic = false, requested = '') {
    const view = viewRef.current;
    const config = current.current;
    if (!view || !config.allowed || composing(view, inputMethod) || (automatic && (!config.auto || !view.hasFocus))) return;
    if (!config.route.model) {
      if (!automatic) setPhase({ status: 'notice', label: '尚未配置建议模型' });
      return;
    }
    const recent = automatic && recentEdit.current?.at >= performance.now() - 2500 ? recentEdit.current : null;
    const snapshot = captureSuggestion(view.state, kind, recent);
    if (!snapshot) return;
    dismiss(false);
    const request = { id: window.crypto.randomUUID(), snapshot };
    pending.current = request;
    setPhase({ status: 'loading', kind });
    const isCurrent = () => pending.current === request && viewRef.current === view && current.current.route === config.route
      && current.current.session.path === config.session.path && current.current.allowed && (!automatic || current.current.auto)
      && !composing(view, inputMethod) && matchesSuggestion(view.state, snapshot);
    try {
      const result = await window.scodex.requestEditorSuggestion({ id: request.id, auto: automatic, kind, path: config.session.path,
        mode: config.route.mode, model: config.route.model, language: config.language, instruction: requested,
        before: snapshot.before, after: snapshot.after, selected: snapshot.selected, ...(snapshot.nextEdit && { nextEdit: snapshot.nextEdit }) });
      if (!isCurrent()) return;
      const proposal = typeof result.text === 'string' ? { snapshot, text: result.text } : showNextEdit(snapshot, result.next);
      if (proposal) {
        closeCompletion(view);
        view.dispatch({ effects: previewSuggestion.of(proposal) });
        setPhase(null);
      } else setPhase(automatic || result.cancelled ? null : { status: 'notice', label: '没有可用建议' });
    } catch (error) {
      if (isCurrent()) {
        const label = String(error?.message || '').replace(/^.*?Error:\s*/, '');
        setPhase({ status: 'notice', label: label || '未能生成建议' });
      }
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  const bindings = useRef(null);
  if (!bindings.current) bindings.current = Prec.highest([EditorView.domEventHandlers({
    keydown: (event, view) => {
      if (event.key !== 'Tab' || !event.repeat || view.state.field(codeSuggestion)?.snapshot.kind !== 'next') return false;
      event.preventDefault();
      return true;
    },
    compositionstart: () => { inputMethod.current = true; recentEdit.current = null; dismiss(false); },
    compositionend: () => { inputMethod.current = false; },
  }), keymap.of([
    { key: 'Tab', run: () => commit('all') },
    { key: 'Mod-ArrowRight', run: () => commit('word') },
    { key: 'Mod-ArrowDown', run: () => commit('line') },
    { key: 'Escape', run: view => {
      if (composing(view, inputMethod) || (!view.state.field(codeSuggestion) && !pending.current)) return false;
      dismiss();
      return true;
    } },
  ])]);

  useLayoutEffect(() => {
    const initial = session.editor.state.update({ effects: previewSuggestion.of(null) }).state;
    const view = new EditorView({ parent: host.current, state: initial,
      dispatchTransactions(transactions, target) {
        const previous = target.state;
        target.update(transactions);
        const state = target.state, config = current.current;
        const changed = transactions.some(tr => tr.docChanged);
        if (changed || !state.selection.eq(previous.selection)) {
          invalidate();
          setPhase(null);
          setRange(state.selection.main.to - state.selection.main.from);
          if (config.auto && config.allowed && target.hasFocus && !composing(target, inputMethod)) {
            const at = performance.now();
            let recent = recentEdit.current?.at >= at - 2500 ? recentEdit.current : null;
            for (const tr of transactions) {
              const tracked = captureRecentEdit(recent, tr);
              recent = tracked ? { ...tracked, at } : null;
            }
            recentEdit.current = recent?.doc === state.doc ? recent : null;
            if (recentEdit.current || transactions.some(tr => tr.docChanged && tr.isUserEvent('input.type') && !tr.isUserEvent('input.type.compose'))) {
              timer.current = setTimeout(() => { void suggest('complete', true); }, 500);
            }
          } else recentEdit.current = null;
        }
        const before = previous.field(codeSuggestion), after = state.field(codeSuggestion);
        if (before !== after) setPreview(after);
        config.onEdit(config.session.id, state, changed);
      },
    });
    viewRef.current = view;
    editorRef.current = { id: session.id, view };
    return () => {
      invalidate();
      if (editorRef.current?.view === view) editorRef.current = null;
      viewRef.current = null;
      view.destroy();
    };
  }, [session.id, editorRef]);

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: editorAppearance.reconfigure([theme, codeLanguage(language) || [], bindings.current,
      editorSurface, EditorView.contentAttributes.of({ 'aria-label': '代码编辑器', spellcheck: 'false' })]) });
  }, [theme, language]);

  useLayoutEffect(() => { recentEdit.current = null; dismiss(false); }, [route, allowed, auto, session.path]);
  useLayoutEffect(() => { if (phase?.status === 'rewrite') rewriteInput.current?.focus(); }, [phase?.status]);

  const beginRewrite = () => {
    const snapshot = viewRef.current && captureSuggestion(viewRef.current.state, 'rewrite');
    if (!snapshot) return;
    dismiss(false);
    setInstruction('');
    setPhase({ status: 'rewrite', snapshot });
  };
  const submitRewrite = event => {
    event.preventDefault();
    if (viewRef.current && phase?.snapshot && matchesSuggestion(viewRef.current.state, phase.snapshot)) void suggest('rewrite', false, instruction.trim());
  };
  const rewrite = preview?.snapshot.kind === 'rewrite';
  const next = preview?.snapshot.kind === 'next';
  const action = next ? preview.jumped ? '应用修改' : '跳转到建议' : rewrite ? '应用改写' : '接受全部';
  const busy = phase?.status === 'loading';
  return <div className="code-editor-body">
    <div className="editor-assist-toolbar">
      <div className="editor-assist-tools">
        <button type="button" className="icon-button small" aria-label="生成光标补全" title="生成光标补全" disabled={!allowed || range !== 0 || busy} onClick={() => void suggest('complete')}><Sparkles size={15} /></button>
        <button type="button" className="icon-button small" aria-label="改写所选代码" title={range > 4000 ? '选区超过 4000 字符' : '改写所选代码'} disabled={!allowed || !range || range > 4000 || busy} onClick={beginRewrite}><PencilLine size={15} /></button>
        <label className="editor-assist-auto" title={allowed ? '自动生成光标补全或同文件下一处修改建议' : '仅对话模式不发送编辑器内容'}><input type="checkbox" checked={auto} disabled={!allowed} onChange={event => onToggleAuto(event.target.checked)} />自动建议</label>
      </div>
      {!allowed && <span className="editor-assist-status">仅对话</span>}
      {allowed && route.model && <span className="editor-assist-model" title={route.model}>{route.model}</span>}
    </div>
    {phase?.status === 'rewrite' && <form className="editor-assist-action" onSubmit={submitRewrite} onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); dismiss(); }
      if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
    }}>
      <input ref={rewriteInput} aria-label="改写要求" maxLength={500} placeholder="改写要求（可选）" value={instruction} onChange={event => setInstruction(event.target.value)} />
      <button type="submit" className="secondary-button">生成改写</button>
      <button type="button" className="icon-button small" aria-label="取消改写" title="取消改写" onClick={() => dismiss()}><X size={15} /></button>
    </form>}
    {(busy || phase?.status === 'notice') && <div className="editor-assist-action" role="status">
      {busy && <LoaderCircle className="spin" size={14} aria-hidden="true" />}
      <span>{busy ? phase.kind === 'rewrite' ? '正在生成选区改写' : '正在生成光标补全' : phase.label}</span>
      <button type="button" className="icon-button small" aria-label={busy ? '取消生成建议' : '关闭建议提示'} title={busy ? '取消生成建议' : '关闭建议提示'} onClick={() => dismiss()}><X size={15} /></button>
    </div>}
    {preview && <div className="editor-assist-preview">
      <div className="editor-assist-action">
        <span role="status">{next ? '下一处修改 · 第 ' + preview.line + ' 行' : rewrite ? '选区改写预览' : '光标补全预览'}</span>
        <div className="editor-assist-tools">
          <button type="button" className="secondary-button" onMouseDown={event => event.preventDefault()} title={action + '（Tab）'} onClick={() => commit('all')}>{next && !preview.jumped ? <CornerDownRight size={14} /> : <Check size={14} />}{action}</button>
          {!rewrite && !next && <><button type="button" className="secondary-button" onMouseDown={event => event.preventDefault()} title="按词接受（Ctrl+→）" onClick={() => commit('word')}>按词</button><button type="button" className="secondary-button" onMouseDown={event => event.preventDefault()} title="按行接受（Ctrl+↓）" onClick={() => commit('line')}>按行</button></>}
          <button type="button" className="icon-button small" aria-label="取消预览" title="取消预览（Esc）" onClick={() => dismiss()}><X size={15} /></button>
        </div>
      </div>
      {(rewrite || next) && <div className="editor-rewrite-diff">
        <div><span>{next ? '原行' : '原选区'}</span><pre tabIndex={0} aria-label={next ? '原行文本' : '原选区文本'}>{next ? preview.original : preview.snapshot.selected}</pre></div>
        <div><span>建议替换</span><pre tabIndex={0} aria-label="建议替换文本">{preview.text || (next ? '清空该行' : '删除所选内容')}</pre></div>
      </div>}
    </div>}
    <div className="cm-theme editor-document" ref={host} />
  </div>;
}
