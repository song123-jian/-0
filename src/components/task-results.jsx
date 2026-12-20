import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Download, ExternalLink, FileText, FolderOpen, Paperclip, RotateCw } from 'lucide-react';
import { checkDeliveryFile, collectTaskResults, taskChangeIds, taskFile } from '../lib/task-results.js';
import { MessageFilePreviewBody } from './message-files-panel.jsx';
import { TaskFileChanges } from './task-file-changes.jsx';
import './task-results.css';

const noSummaries = new Map();
const fileLabels = { added: '新增', modified: '修改', written: '已写入' };
const readable = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

function useChangeSummaries(ids, conversationId, workspaceRoot, revision, active) {
  const cache = useRef({ revision, entries: new Map() });
  const [loaded, setLoaded] = useState({ revision, entries: noSummaries });
  const signature = ids.join(',');
  useEffect(() => {
    if (cache.current.revision !== revision) cache.current = { revision, entries: new Map() };
    const entries = cache.current.entries;
    const requested = new Set(signature ? signature.split(',').reverse() : []);
    for (const id of entries.keys()) if (!requested.has(id)) entries.delete(id);
    if (!active || !requested.size) return;
    let cancelled = false;
    async function load() {
      for (const id of requested) {
        if (entries.has(id)) continue;
        const summary = await window.scodex.taskChangeDetails(id, conversationId, { summaryOnly: true, workspaceRoot }).catch(() => null);
        if (cancelled) return;
        entries.set(id, summary);
      }
      if (!cancelled) setLoaded({ revision, entries: new Map(entries) });
    }
    load();
    return () => { cancelled = true; };
  }, [signature, conversationId, workspaceRoot, revision, active]);
  return loaded.revision === revision ? loaded.entries : noSummaries;
}

function ResultPreview({ file, workspaceRoot, onBack, onOpenFile, onAttach, onSaveSource, attachDisabled, onArtifactValidity }) {
  const [state, setState] = useState({ grant: null, preview: null, error: '' });
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState('');
  const [sourceState, setSourceState] = useState('');
  const { path, key, receipt } = file;
  const office = /\.(?:docx|pptx|pdf)$/i.test(file.name);
  const table = /\.(?:xlsx|csv|tsv)$/i.test(file.name);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const grant = await window.scodex.locateMessagePath(path, false, workspaceRoot);
        if (cancelled) return;
        checkDeliveryFile(grant, { key, receipt }, workspaceRoot);
        const preview = await window.scodex.previewMessageFile(grant.id, grant.selectedPath);
        if (receipt) checkDeliveryFile(preview, { key, receipt }, workspaceRoot);
        if (!cancelled) {
          setState({ grant, preview, error: '' });
          if (receipt) onArtifactValidity?.(true);
        }
      } catch (error) {
        if (!cancelled) {
          setState({ grant: null, preview: null, error: readable(error) });
          if (receipt) onArtifactValidity?.(false);
        }
      }
    }
    load();
    return () => { cancelled = true; };
  }, [path, key, receipt?.size, receipt?.mtimeMs, workspaceRoot]);
  const act = async action => {
    setActionError('');
    if (receipt) {
      try { checkDeliveryFile(await window.scodex.locateMessagePath(path, false, workspaceRoot), { key, receipt }, workspaceRoot); }
      catch (error) { onArtifactValidity?.(false); setState({ grant: null, preview: null, error: readable(error) }); return; }
    }
    try { await action(); } catch (error) { setActionError(readable(error)); }
  };
  const { grant, preview, error } = state;
  const saveCopy = () => act(async () => {
    setSaving(true);
    setSavedPath('');
    try {
      const saved = await window.scodex.saveTaskResultCopy(grant.id, grant.selectedPath, workspaceRoot);
      if (saved) setSavedPath(saved.path);
    } finally { setSaving(false); }
  });
  return <div className="task-result-detail" aria-label="产物预览" aria-busy={!preview && !error}>
    <button type="button" className="text-tool task-result-back" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />返回产物</button>
    <h3>{file.name}</h3>
    <p className="task-result-path">{file.relative}</p>
    {grant && <div className="task-result-actions">
      <button type="button" className="secondary-button" onClick={() => act(() => office || table
        ? onOpenFile(grant.selectedPath) : window.scodex.openMessageFile(grant.id, grant.selectedPath))}>{office ? '预览文档' : table ? '在表格中查看' : '打开文件'}</button>
      <button type="button" className="secondary-button" disabled={attachDisabled} onClick={() => act(() => onAttach([file]))}>
        <Paperclip size={14} aria-hidden="true" />加入当前对话
      </button>
      {onSaveSource && file.changeId && <button type="button" className="secondary-button" disabled={attachDisabled || Boolean(sourceState)} onClick={() => act(async () => {
        setSourceState('正在核对…');
        try { await onSaveSource(file); setSourceState('已加入项目资料'); }
        catch (error) { setSourceState(''); throw error; }
      })}>{sourceState || '加入项目资料'}</button>}
      <button type="button" className="secondary-button" disabled={saving} onClick={saveCopy}>
        <Download size={14} aria-hidden="true" />{saving ? '正在另存…' : '另存为'}
      </button>
      <button type="button" className="secondary-button" onClick={() => act(() => window.scodex.revealMessageFile(grant.id, grant.selectedPath))}><ExternalLink size={14} aria-hidden="true" />打开所在位置</button>
    </div>}
    {savedPath && <p className="task-results-status task-result-path" role="status" title={savedPath}>已保存副本 {savedPath}</p>}
    {(error || actionError) && <p className="task-results-status" role="alert">{error || actionError}</p>}
    {!preview && !error && <p className="task-results-status" role="status">正在读取文件…</p>}
    {preview && !(office || table && preview.kind === 'unsupported') && <MessageFilePreviewBody preview={preview} name={file.name} />}
  </div>;
}

export function TaskResultsPanel({ conversationId, workspaceRoot, messages, revision, active, onRefresh, onBrowse, onOpenFile,
  canAttach, attachmentBusy, onAttach, onSaveSource, onFocusComposer, resultRequest, onArtifactValidity }) {
  const requestedTurn = messages.some(message => message.id === resultRequest?.turnId && message.delivery) ? resultRequest.turnId : '';
  const [scope, setScope] = useState(requestedTurn ? 'turn' : 'all');
  const turnId = scope === 'turn' ? requestedTurn : '';
  const ids = useMemo(() => taskChangeIds(turnId ? messages.filter(message => message.id === turnId) : messages), [messages, turnId]);
  const summaries = useChangeSummaries(ids, conversationId, workspaceRoot, revision, active);
  const files = useMemo(() => collectTaskResults(messages, summaries, workspaceRoot, { turnId }), [messages, summaries, workspaceRoot, turnId]);
  const [view, setView] = useState('files');
  const [selectedKey, setSelectedKey] = useState(() => taskFile(workspaceRoot, resultRequest?.path)?.key || '');
  const [changeId, setChangeId] = useState('');
  const [checkedKeys, setCheckedKeys] = useState(new Set());
  const [outcome, setOutcome] = useState(null);
  const [attaching, setAttaching] = useState(false);
  const selected = files.find(item => item.key === selectedKey);
  const loading = ids.some(id => !summaries.has(id));
  const selectedUnavailable = view === 'files' && Boolean(turnId && selectedKey && !selected && !loading);
  useLayoutEffect(() => {
    if (resultRequest && selectedKey) {
      const frame = requestAnimationFrame(() => document.querySelector('.task-results:not([hidden]) .task-result-back')?.focus());
      return () => cancelAnimationFrame(frame);
    }
  }, [resultRequest?.id, selected?.key]);
  const checked = files.filter(file => checkedKeys.has(file.key));
  const attachDisabled = !canAttach || attachmentBusy || attaching;
  const toggleFile = (key) => setCheckedKeys(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const addFiles = async (picked) => {
    if (attachDisabled || !picked.length) return;
    setAttaching(true);
    setOutcome(null);
    try {
      for (const file of picked) if (file.receipt) {
        try { checkDeliveryFile(await window.scodex.locateMessagePath(file.path, false, workspaceRoot), file, workspaceRoot); }
        catch (error) { onArtifactValidity?.(turnId, file.relative, false); throw error; }
      }
      const result = await onAttach(picked);
      if (!result) return;
      setCheckedKeys(current => {
        const next = new Set(current);
        for (const key of result.added) next.delete(key);
        return next;
      });
      setOutcome(result);
    } catch (error) {
      setOutcome({ added: [], issues: [{ key: 'batch', label: '', text: readable(error) }] });
    } finally {
      setAttaching(false);
    }
  };
  const change = ids.includes(changeId) ? summaries.get(changeId) : null;
  const incomplete = ids.some(id => {
    if (!summaries.has(id)) return false;
    const record = summaries.get(id);
    return !record || !record.undone && (record.warning || record.coverage?.complete === false);
  });
  const changes = useMemo(() => {
    const latestById = new Map();
    let request = '';
    for (const message of messages) {
      if (message.role === 'user') request = message.content?.replace(/\s+/g, ' ').trim().slice(0, 120) || '';
      if (message.role !== 'assistant' || message.pending || !ids.includes(message.fileChanges?.id)) continue;
      latestById.set(message.fileChanges.id, { id: message.fileChanges.id, title: request || '文件变更' });
    }
    return [...latestById.values()].reverse();
  }, [messages, ids]);
  const pickView = next => { setView(next); setSelectedKey(''); setChangeId(''); };
  const pickScope = next => { setScope(next); pickView('files'); setCheckedKeys(new Set()); setOutcome(null); };
  const refresh = () => {
    setCheckedKeys(new Set());
    setOutcome(null);
    onRefresh();
  };
  return <section className="task-results" aria-label="任务结果">
    {requestedTurn && <div className="task-results-scope" role="group" aria-label="结果范围">
      <button type="button" className="task-results-view" aria-pressed={scope === 'turn'} onClick={() => pickScope('turn')}>本轮交付</button>
      <button type="button" className="task-results-view" aria-pressed={scope === 'all'} onClick={() => pickScope('all')}>全部结果</button>
    </div>}
    <header className="task-results-header">
      <div role="group" aria-label="结果视图">
        <button type="button" className="task-results-view" aria-pressed={view === 'files'} onClick={() => pickView('files')}>产物{files.length > 0 && <span>{files.length}</span>}</button>
        <button type="button" className="task-results-view" aria-pressed={view === 'changes'} onClick={() => pickView('changes')}>变更{ids.length > 0 && <span>{ids.length}</span>}</button>
      </div>
      <button type="button" className="icon-button" aria-label="刷新任务结果" title="刷新任务结果" onClick={refresh}><RotateCw size={16} aria-hidden="true" /></button>
      <button type="button" className="text-tool task-results-browse" onClick={onBrowse}><FolderOpen size={15} aria-hidden="true" />全部文件</button>
    </header>
    <div className="task-results-body">
      {loading && <p className="task-results-status" role="status">正在核对文件变更…</p>}
      {!loading && incomplete && <p className="task-results-status" role="status">部分变更未能核对。可刷新结果或回到对话查看操作记录。</p>}
      {selectedUnavailable && <p className="task-results-status" role="alert">该产物已撤销或无法从本轮的结果记录中核对。</p>}
      {view === 'files' && <>
        {!canAttach && files.length > 0 && <p className="task-results-status">仅对话权限下无法添加产物。</p>}
        {(attaching || outcome) && <div className="task-result-feedback">
          {attaching && <p role="status">正在准备产物附件…</p>}
          {outcome?.added.length > 0 && <div className="task-result-reuse-actions">
            <p role="status">已向当前对话添加 {outcome.added.length} 项</p>
            <button type="button" className="text-tool" onClick={onFocusComposer}>返回对话</button>
          </div>}
          {outcome?.issues.length > 0 && <ul role="alert" aria-label="产物添加提示">{outcome.issues.map(issue => <li key={issue.key}>
            {issue.label && <strong>{issue.label} · </strong>}{issue.text}
          </li>)}</ul>}
        </div>}
        {selected
          ? <ResultPreview key={JSON.stringify([selected.path, selected.stamp, revision])} file={selected} workspaceRoot={workspaceRoot}
            onBack={() => setSelectedKey('')} onOpenFile={onOpenFile} onAttach={addFiles} onSaveSource={onSaveSource} attachDisabled={attachDisabled}
            onArtifactValidity={valid => onArtifactValidity?.(turnId, selected.relative, valid)} />
          : files.length ? <>
            <div className="task-result-reuse-actions task-result-selection" role="group" aria-label="添加选中的产物">
              <button type="button" className="secondary-button" disabled={attachDisabled || !checked.length} onClick={() => addFiles(checked)}>
                <Paperclip size={14} aria-hidden="true" />加入当前对话{checked.length > 0 && ` (${checked.length})`}
              </button>
              {checked.length > 0 && <button type="button" className="text-tool" disabled={attaching} onClick={() => setCheckedKeys(new Set())}>清空选择</button>}
            </div>
            <ul className="task-result-list" aria-label="任务产物">{files.map(file => <li className="task-result-file-row" key={file.key}>
              <label className="task-result-pick">
                <input type="checkbox" aria-label={'选择产物 ' + file.relative} checked={checkedKeys.has(file.key)} disabled={attachDisabled} onChange={() => toggleFile(file.key)} />
              </label>
              <button type="button" onClick={() => setSelectedKey(file.key)} title={file.relative}>
                <FileText size={18} aria-hidden="true" /><span><strong>{file.name}</strong>{file.relative !== file.name && <small>{file.relative}</small>}</span>
                <small className="task-result-kind">{fileLabels[file.kind]}</small><ChevronRight size={15} aria-hidden="true" />
              </button>
            </li>)}</ul>
          </> : !loading && <p className="task-results-empty">当前任务还没有记录到交付文件。</p>}
      </>}
      {view === 'changes' && (change ? <div className="task-result-detail" aria-label="任务变更详情">
        <button type="button" className="text-tool task-result-back" onClick={() => setChangeId('')}><ArrowLeft size={15} aria-hidden="true" />返回变更</button>
        <TaskFileChanges key={change.id + ':' + revision} record={change} conversationId={conversationId} workspaceRoot={workspaceRoot} readOnly />
      </div> : changes.length ? <ul className="task-result-list" aria-label="任务变更">{changes.map(({ id, title }) => {
        const summary = summaries.get(id);
        return <li key={id}><button type="button" disabled={!summary} title={title} onClick={() => setChangeId(id)}>
          <FileText size={18} aria-hidden="true" /><strong>{title}</strong>
          <small className="task-result-kind">{summary?.undone ? '已撤销' : summary ? summary.files.length + ' 个文件' : summaries.has(id) ? '记录不可用' : '正在读取'}</small>
          <ChevronRight size={15} aria-hidden="true" />
        </button></li>;
      })}</ul> : <p className="task-results-empty">当前任务还没有文件变更记录。</p>)}
    </div>
  </section>;
}
