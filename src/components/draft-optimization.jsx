import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Sparkles, Undo2, X } from 'lucide-react';

const commandDraft = /^\/(?:plan|compact)$/i;
const maxUndoDrafts = 16;

function remember(history, scope, entry) {
  if (!entry && !history.has(scope)) return history;
  const next = new Map(history);
  next.delete(scope);
  if (entry) next.set(scope, entry);
  if (next.size > maxUndoDrafts) next.delete(next.keys().next().value);
  return next;
}

function inputSelection(input, draft) {
  if (!input || input.value !== draft) return null;
  return { start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection,
    top: input.scrollTop, left: input.scrollLeft };
}

export function useDraftOptimization({ scope, draft, mode, model, blocked, inputRef, apply, notify }) {
  const [pending, setPending] = useState(null);
  const [candidateState, setCandidateState] = useState(null);
  const [undoByScope, setUndoByScope] = useState(() => new Map());
  const job = useRef(null);
  const live = useRef(null);
  const restoreSelection = useRef(null);
  const cancel = useCallback(() => {
    if (!job.current) return false;
    const { id } = job.current;
    job.current = null;
    window.scodex.cancelDraftOptimization(id).catch(() => {});
    return true;
  }, []);
  const cancelVisible = () => {
    const cancelledRequest = cancel();
    const discardedCandidate = Boolean(candidateState);
    if (!cancelledRequest && !discardedCandidate) return false;
    if (cancelledRequest) setPending(null);
    if (discardedCandidate) setCandidateState(null);
    return true;
  };
  const matches = (request, state) => state && request.scope === state.scope && request.original === state.draft
    && request.mode === state.mode && request.model === state.model && !state.blocked;
  useLayoutEffect(() => {
    live.current = { scope, draft, mode, model, blocked };
    if (job.current && !matches(job.current, live.current)) { cancel(); setPending(null); }
    if (candidateState && !matches(candidateState, live.current)) setCandidateState(null);
    // An unchanged draft can be revisited. Editing it replaces this undo step with native typing history.
    setUndoByScope(history => history.get(scope)?.optimized === draft ? history : remember(history, scope, null));
    const restore = restoreSelection.current;
    restoreSelection.current = null;
    const input = inputRef.current;
    if (restore?.scope === scope && restore.original === draft && input?.value === draft) {
      input.focus({ preventScroll: true });
      const { start, end, direction, top, left } = restore.selection;
      input.setSelectionRange(start, end, direction);
      input.scrollTop = top;
      input.scrollLeft = left;
    }
  }, [scope, draft, mode, model, blocked, inputRef, cancel, candidateState]);
  useLayoutEffect(() => () => { live.current = null; cancel(); }, [cancel]);

  const working = pending?.scope === scope;
  const entry = undoByScope.get(scope);
  const before = entry?.optimized === draft ? entry : null;
  const shown = Boolean(draft.trim()) && !commandDraft.test(draft.trim());
  const candidate = candidateState?.scope === scope && matches(candidateState, live.current) ? candidateState : null;
  const enabled = !blocked && !candidate && (Boolean(before) || Boolean(model));
  const undo = () => {
    if (!before || blocked || job.current || live.current?.scope !== scope || live.current.draft !== draft) return false;
    if (apply(draft, before.original) === false) return false;
    if (before.selection) restoreSelection.current = { ...before, scope };
    setUndoByScope(history => remember(history, scope, null));
    return true;
  };
  const acceptCandidate = () => {
    const current = candidate;
    if (!current || job.current || !matches(current, live.current)) { setCandidateState(null); return false; }
    if (apply(current.original, current.optimized) === false) { setCandidateState(null); return false; }
    setUndoByScope(history => remember(history, scope, { original: current.original, optimized: current.optimized, selection: current.selection }));
    setCandidateState(null);
    return true;
  };
  const keepOriginal = () => {
    if (!candidate) return false;
    setCandidateState(null);
    return true;
  };
  const activate = async () => {
    if (working) { cancelVisible(); return; }
    if (!shown || !enabled || job.current) return;
    if (before) { undo(); return; }
    const request = { id: crypto.randomUUID(), scope, original: draft, model, mode, selection: inputSelection(inputRef.current, draft) };
    job.current = request;
    setPending(request);
    const isCurrent = () => job.current === request && matches(request, live.current);
    try {
      const result = await window.scodex.optimizeDraft({ id: request.id, mode, model, text: draft });
      if (!isCurrent() || result.cancelled) return;
      if (!result.text) { notify('当前输入无需优化。'); return; }
      setCandidateState({ ...request, optimized: result.text });
    } catch (error) {
      if (isCurrent()) notify(error);
    } finally {
      if (job.current === request) job.current = null;
      setPending(value => value === request ? null : value);
    }
  };
  return {
    shown, working, undo: Boolean(before), candidate, enabled, activate, cancel: cancelVisible,
    acceptCandidate, keepOriginal,
    isWorking: () => Boolean(job.current),
    onKeyDown(event) {
      if (event.defaultPrevented || event.nativeEvent?.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        if (!cancelVisible()) return;
      } else if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey)
        || event.altKey || event.shiftKey || event.repeat || !undo()) return;
      event.preventDefault(); event.stopPropagation();
    },
  };
}

export function DraftOptimizationButton({ optimization }) {
  const { shown, working, undo, candidate, enabled, activate } = optimization;
  if (!shown) return null;
  const label = working ? '取消输入优化' : undo ? '撤销优化' : candidate ? '请先处理优化建议' : '优化您的输入';
  return <>
    <button type="button" className="composer-draft-action" aria-label={label} aria-disabled={!enabled && !working} disabled={!enabled && !working}
      aria-busy={working || undefined} aria-keyshortcuts={undo ? 'Control+Z Meta+Z' : undefined}
      data-phase={working ? 'working' : undo ? 'undo' : candidate ? 'preview' : 'ready'} onClick={activate}>
      {working ? <X size={15} aria-hidden="true" /> : undo ? <Undo2 size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
      <span className="composer-draft-tip" aria-hidden="true">{working ? '正在优化 · 点击取消' : candidate ? '请先采用或保留建议' : label}</span>
    </button>
    <span className="visually-hidden" role="status">{working ? '正在优化您的输入。按 Escape 取消。' : candidate ? '优化候选已生成，原文未更改。请选择采用或保留原文。' : undo ? '输入已优化，可以撤销。' : ''}</span>
  </>;
}

export function DraftOptimizationPreview({ optimization }) {
  const { candidate, acceptCandidate, keepOriginal } = optimization;
  if (!candidate) return null;
  return <section className="composer-draft-preview" aria-label="优化建议预览">
    <div className="composer-draft-preview-heading"><Sparkles size={16} aria-hidden="true" /><div><strong>优化建议</strong><span>原输入保持不变，请选择是否采用。</span></div></div>
    <pre>{candidate.optimized}</pre>
    <div className="composer-draft-preview-actions">
      <button type="button" className="secondary-button" aria-label="保留原文" onClick={keepOriginal}>保留原文</button>
      <button type="button" className="primary-button" aria-label="采用优化内容" onClick={acceptCandidate}>采用优化内容</button>
    </div>
  </section>;
}
