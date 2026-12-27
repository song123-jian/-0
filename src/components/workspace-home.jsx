import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronRight, Files, FolderOpen, Globe, LoaderCircle, Paperclip, Terminal, X } from 'lucide-react';
import { workspaceWebAddress } from '../lib/workspace-home.js';
import { clipboardFiles } from '../lib/clipboard-files.js';
import { TaskResultsPanel } from './task-results.jsx';
import workbenchLogo from '../../build/icon.svg';
import './workspace-home.css';

const examples = [
  ['整理资料', '阅读我提供的资料，整理重点、待办事项和需要确认的问题。'],
  ['分析数据', '分析我提供的表格，检查异常并总结主要发现。'],
  ['制作页面', '根据我的需求制作一个页面，完成后运行并提供预览。'],
];
const readable = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

export function WorkspaceHome({ home, results, active, onNavigate, onTool }) {
  const [mode, setMode] = useState('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [previewId, setPreviewId] = useState('');
  const [showExamples, setShowExamples] = useState(() => {
    try { return localStorage.getItem('scodex.workspace-home.examples') !== 'hidden'; } catch { return true; }
  });
  const inputRef = useRef(null);
  const filesRef = useRef(null);
  const submitting = useRef(false);
  const scope = useRef(home.scope);
  scope.current = home.scope;
  useEffect(() => { setError(''); setMode('auto'); setPreviewId(''); }, [home.scope]);
  useEffect(() => { setError(''); }, [home.draftId]);
  const materials = home.materials || [];
  const address = workspaceWebAddress(home.draft);
  const webMode = !materials.length && (mode === 'web' || mode === 'auto' && Boolean(address));
  const locked = busy || home.disabled;
  const toggleExamples = () => setShowExamples(value => {
    try { localStorage.setItem('scodex.workspace-home.examples', value ? 'hidden' : 'shown'); } catch {}
    return !value;
  });
  const run = async action => {
    const startedScope = home.scope;
    setError('');
    try { await action(); } catch (failure) { if (scope.current === startedScope) setError(readable(failure)); }
  };
  const submit = async event => {
    event?.preventDefault();
    if (submitting.current || locked || (!home.draft.trim() && !materials.length)) return;
    if (webMode && !address) { setError('请输入完整的 http 或 https 网址，或切换为开始任务。'); inputRef.current?.focus(); return; }
    const startedScope = home.scope;
    submitting.current = true; setBusy(true); setError('');
    try {
      if (webMode) await onNavigate(address);
      else if (!await home.onSubmit(home.draftId)) {
        if (scope.current === startedScope) setError('任务尚未提交，草稿已保留。请完成主对话中的提示后重试。');
      }
    } catch (failure) { if (scope.current === startedScope) setError(readable(failure)); }
    finally { submitting.current = false; setBusy(false); }
  };
  const addFiles = files => run(async () => {
    if (!await home.onFiles(files)) throw Error('未加入材料。请核对权限、附件限制和当前草稿。');
  });
  const progress = home.progress;
  const preview = previewId ? home.resultPreview(previewId) : null;
  return <section className="browser-workspace-home" aria-label="AI 工作空间">
    <header className="workspace-home-header"><span className="workspace-home-brand"><img src={workbenchLogo} width={24} height={24} alt="" aria-hidden="true" />工作空间</span>
      <span className="workspace-home-project" title={home.projectName}><span aria-hidden="true" />{home.projectName || '当前工作区'}</span></header>
    <div className="workspace-home-grid">
      <div className="workspace-home-main">
        <div className="workspace-home-intro"><span className="workspace-home-eyebrow">从一个目标开始</span><h1>把想法交给 Scodex</h1><p>带上资料，描述目标，在这里接着完成。</p></div>
        <form className="workspace-home-composer" onSubmit={submit} aria-label="新任务">
          <label className="visually-hidden" htmlFor="workspace-task-input">描述任务或粘贴网址</label>
          <textarea id="workspace-task-input" ref={inputRef} value={home.draft} maxLength={64000} rows={4}
            placeholder={'想完成什么？\n可以加入文件，也可以粘贴一个网址。'} disabled={locked}
            onChange={event => run(() => home.onChange(event.target.value))}
            onPaste={event => { const files = clipboardFiles(event.clipboardData); if (files.length) { event.preventDefault(); addFiles(files); } }}
            onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
          {materials.length > 0 && <ul className="workspace-home-materials" aria-label="任务材料">{materials.map(item => <li key={item.id}>
            {item.pending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Paperclip size={14} aria-hidden="true" />}<span title={item.name}>{item.name}</span>
            <button type="button" aria-label={'移除任务材料 ' + item.name} disabled={busy} onClick={item.onRemove}><X size={13} /></button></li>)}</ul>}
          {materials.length > 0 && <p className="workspace-home-material-note">未发送的材料仅在本次运行中保留，重启后需要重新加入。</p>}
          <div className="workspace-home-composer-footer">
            <button type="button" className="workspace-home-add" disabled={locked || !home.canAttach} title={home.canAttach ? '添加文件或图片' : '当前权限不能加入本机材料'}
              onClick={() => filesRef.current?.click()}><Paperclip size={16} aria-hidden="true" /><span>加入材料</span></button>
            <input ref={filesRef} type="file" multiple className="visually-hidden" aria-label="选择任务材料" disabled={locked || !home.canAttach}
              onChange={event => { const files = [...event.target.files]; event.target.value = ''; if (files.length) addFiles(files); }} />
            <button type="submit" className="workspace-home-submit" disabled={locked || (!home.draft.trim() && !materials.length)}>
              {busy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : webMode ? <Globe size={16} aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
              {busy ? '正在提交' : webMode ? '打开网页' : '开始任务'}</button>
          </div>
        </form>
        <div className="workspace-home-mode" role="group" aria-label="提交方式">
          <button type="button" aria-pressed={!webMode} disabled={locked} onClick={() => setMode('task')}>开始任务</button>
          <button type="button" aria-pressed={webMode} disabled={locked || materials.length > 0} title={materials.length ? '移除材料后可打开网页' : undefined} onClick={() => setMode('web')}>打开网页</button>
          <span>{webMode ? '直接在内置浏览器打开' : '沿用当前模型与权限'} · Ctrl + Enter</span>
        </div>
        {error && <p className="workspace-home-error" role="alert">{error}</p>}
        <div className="workspace-home-examples"><div className="workspace-home-section-heading"><h2>试着开始</h2><button type="button" onClick={toggleExamples}>{showExamples ? '收起示例' : '显示示例'}</button></div>
          {showExamples && <div className="workspace-home-example-list">{examples.map(([title, text]) => <button key={title} type="button" disabled={locked}
            onClick={() => run(async () => { setMode('task'); await home.onChange(home.draft.trim() ? home.draft + '\n' + text : text); inputRef.current?.focus(); })}>{title}<ArrowRight size={13} aria-hidden="true" /></button>)}</div>}</div>
        <section className="workspace-home-section" aria-labelledby="workspace-continuing-title"><div className="workspace-home-section-heading"><h2 id="workspace-continuing-title">继续进行</h2>
          <button type="button" onClick={home.onAllTasks}>全部任务<ChevronRight size={13} aria-hidden="true" /></button></div>
          {home.continuing.length ? <div className="workspace-home-task-list">{home.continuing.map(({ chat, status, projectName }) => <button type="button" key={chat.id} disabled={locked} className="workspace-home-task"
            onClick={() => run(() => home.onOpenTask(chat.id))}><span className={'workspace-home-status-dot is-' + status.id} aria-hidden="true" /><span className="workspace-home-task-text"><strong>{chat.title || '未命名任务'}</strong><small>{projectName}</small></span><span className={'workspace-home-status is-' + status.id}>{status.label}</span><ChevronRight size={14} aria-hidden="true" /></button>)}</div>
            : <p className="workspace-home-empty">还没有待继续的任务。开始后会在这里保留上下文。</p>}</section>
        <section className="workspace-home-section" aria-labelledby="workspace-results-title"><div className="workspace-home-section-heading"><h2 id="workspace-results-title">最近成果</h2></div>
          {home.results.length ? <div className="workspace-home-result-list">{home.results.map(({ chat }) => <button type="button" key={chat.id} disabled={locked} onClick={() => run(async () => {
            const result = await home.onOpenTask(chat.id, 'results');
            if (scope.current === home.scope && result?.previewId) setPreviewId(result.previewId);
          })}>
            <span className="workspace-home-file-icon"><Files size={19} aria-hidden="true" /></span><span><strong>{chat.title || '任务成果'}</strong><small>查看实际产物</small></span><ArrowRight size={15} aria-hidden="true" /></button>)}</div>
            : <p className="workspace-home-empty">生成的文件会出现在这里，打开即可查看和预览。</p>}</section>
        {preview && <section className="workspace-home-result-preview" aria-label="最近成果预览">
          <div className="workspace-home-section-heading"><h2>{preview.title}</h2><button type="button" onClick={() => setPreviewId('')}>关闭预览</button></div>
          <p className="workspace-home-material-note">当前草稿和材料保持不变，此处仅预览原任务成果。</p>
          <TaskResultsPanel key={preview.conversationId} {...preview} active={active} onOpenFile={home.onOpenFile} />
        </section>}
        <footer className="workspace-home-tools"><span>需要工具时</span>{[['files', '文件', FolderOpen], ['terminal', '终端', Terminal], ['services', '运行与预览', Globe]].map(([kind, title, Icon]) =>
          <button type="button" key={kind} onClick={() => onTool(kind)}><Icon size={14} aria-hidden="true" />{title}</button>)}</footer>
      </div>
      {progress && <section className="workspace-home-progress" aria-label="当前任务进展"><div className="workspace-home-section-heading"><h2>当前任务</h2><span className={'workspace-home-status is-' + progress.status.id}>{progress.status.label}</span></div>
        <h3>{progress.title}</h3><p className={'workspace-home-progress-summary' + (progress.error ? ' has-error' : '')}>{progress.summary}</p>
        {progress.operations.length > 0 && <ul className="workspace-home-operations" aria-label="最近操作">{progress.operations.map((operation, index) => <li key={operation.id || index}>
          {operation.status === 'succeeded' ? <Check size={14} aria-hidden="true" /> : operation.status === 'running' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <span aria-hidden="true">·</span>}
          <span>{operation.label}</span><small>{({ succeeded: '已完成', failed: '失败', running: '进行中', pending: '等待中' })[operation.status] || operation.status}</small></li>)}</ul>}
        <button type="button" className="workspace-home-open-task" onClick={() => run(() => home.onOpenTask(progress.chatId))}>{progress.decision ? '处理待办' : progress.error ? '查看错误并继续' : '回到原任务'}<ArrowRight size={14} aria-hidden="true" /></button>
        {results?.conversationId === progress.chatId && <div className="workspace-home-live-results"><TaskResultsPanel {...results} workspaceRoot={home.workspaceRoot} active={active} onOpenFile={home.onOpenFile} /></div>}
      </section>}
    </div>
  </section>;
}
