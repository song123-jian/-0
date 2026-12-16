import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlarmClock, Clock3, ArrowLeft, ArrowRight, Camera, Check, ChevronLeft, ChevronRight, CircleAlert, ContactRound, Ellipsis, ExternalLink, FileCode2, FileSpreadsheet, FileText, Files, FolderOpen, GitBranch, Globe, House, Image, KeyRound, LoaderCircle, Maximize2, MessageSquare, Minimize2, PanelRightClose, PanelRightOpen, Paperclip, Plus, RotateCw, Search, Send, Settings, ShieldAlert, ShieldCheck, Sparkles, StopCircle, Terminal, X } from 'lucide-react';
import { MAX_CHAT_IMAGES, prepareChatImages } from '../lib/chat-images.js';
import { applyChatItemEvent, isChatItemEvent, settleChatItemTurn } from '../lib/chat-item-projection.js';
import { clipboardFiles } from '../lib/clipboard-files.js';
import { DevServicesPanel } from './dev-services-panel.jsx';
import { MessageFilesPanel } from './message-files-panel.jsx';
import { TaskResultsPanel } from './task-results.jsx';
import { BrowserScreenshotEditor } from './browser-screenshot-editor.jsx';
import { BrowserContactPicker } from './browser-contact-settings.jsx';
import { BrowserLoginPicker } from './browser-login-settings.jsx';
import { ComposerTextarea } from './composer-textarea.jsx';

const errorText = (error) => String(error?.message || error || '操作失败').replace(/^Error invoking remote method '[^']+': /, '');

const activityMenuGroups = [
  { label: '协作', views: ['team'] },
  { label: '文件与创作', views: ['files', 'git', 'tables', 'images'] },
  { label: '扩展与工具', views: ['plugins', 'skills', 'tools'] },
];

export function ActivityRail({ onCommand, activeView, onView, browserOpen, onBrowser, onReveal, entries = [] }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const menuRef = useRef(null), moreButton = useRef(null);
  useEffect(() => {
    if (!moreOpen) return;
    const dismiss = event => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
        if (menuRef.current?.contains(document.activeElement)) moreButton.current?.focus({ preventScroll: true });
      } else if (['pointerdown', 'focusin'].includes(event.type) && !menuRef.current?.contains(event.target)) setMoreOpen(false);
    };
    for (const type of ['pointerdown', 'keydown', 'focusin']) document.addEventListener(type, dismiss);
    return () => { for (const type of ['pointerdown', 'keydown', 'focusin']) document.removeEventListener(type, dismiss); };
  }, [moreOpen]);
  useEffect(() => { setMoreOpen(false); }, [activeView]);
  const view = id => { setMoreOpen(false); onView(id); };
  const runFromMore = action => {
    setMoreOpen(false);
    moreButton.current?.focus({ preventScroll: true });
    action();
  };
  const groups = activityMenuGroups.map(({ label, views }) => ({
    label,
    items: entries.filter(({ id }) => views.includes(id)),
  })).filter(({ items }) => items.length);
  const current = groups.flatMap(({ items }) => items).find(({ id }) => id === activeView);
  return <aside className="activity-rail" aria-label="快捷导航">
    <button type="button" className={'activity-button ' + (activeView === 'assistant' ? 'active' : '')} aria-label="主页" title="主页" aria-current={activeView === 'assistant' ? 'page' : undefined} onClick={() => view('assistant')}><House size={19} fill={activeView === 'assistant' ? 'currentColor' : 'none'}/></button>
    <button type="button" className={'activity-button ' + (activeView === 'recent' ? 'active' : '')} aria-label="最近" title="最近" aria-current={activeView === 'recent' ? 'page' : undefined} onClick={() => view('recent')}><Clock3 size={18}/></button>
    <button type="button" className={'activity-button ' + (activeView === 'tasks' ? 'active' : '')} aria-label="定时任务" title="定时任务" aria-current={activeView === 'tasks' ? 'page' : undefined} onClick={() => view('tasks')}><AlarmClock size={18}/></button>
    {entries.filter(({ id }) => id === 'desktop').map(({ id, label, icon: Icon }) => <button key={id} type="button" className={'activity-button ' + (activeView === id ? 'active' : '')} aria-label={label} title={label} aria-current={activeView === id ? 'page' : undefined} onClick={() => view(id)}><Icon size={18}/></button>)}
    <div className="activity-more" ref={menuRef}>
      <button ref={moreButton} type="button" className={'activity-button ' + (moreOpen || current ? 'active' : '')}
        aria-label="更多" title={current ? '更多 · ' + current.label : '更多'} aria-expanded={moreOpen}
        aria-controls={moreOpen ? 'activity-more-menu' : undefined} aria-describedby={current ? 'activity-current-view' : undefined}
        onClick={() => setMoreOpen(value => !value)}><Ellipsis size={20}/></button>
      {current && <span id="activity-current-view" className="visually-hidden">当前页面：{current.label}</span>}
      {moreOpen && <nav id="activity-more-menu" className="activity-menu" aria-label="更多工作台功能">
        {groups.map(({ label, items }) => <div key={label} className="activity-menu-group" role="group" aria-label={label}>
          <div className="activity-menu-heading" aria-hidden="true">{label}</div>
          {items.map(({ id, label, icon: Icon }) => <button key={id} type="button" data-view={id}
            aria-current={activeView === id ? 'page' : undefined} onClick={() => runFromMore(() => onView(id))}>
            <Icon size={17} aria-hidden="true"/><span>{label}</span>
            {activeView === id && <Check size={15} className="activity-menu-current" aria-hidden="true"/>}
          </button>)}
        </div>)}
        <div className="activity-menu-group" role="group" aria-label="快捷操作">
          <div className="activity-menu-heading" aria-hidden="true">快捷操作</div>
          <button type="button" onClick={() => runFromMore(onCommand)}><Search size={17} aria-hidden="true"/><span>搜索工具与聊天</span></button>
          <button type="button" onClick={() => runFromMore(onBrowser)}><Globe size={17} aria-hidden="true"/><span>{browserOpen ? '关闭标签工作台' : '标签工作台'}</span></button>
          <button type="button" onClick={() => runFromMore(onReveal)}><FolderOpen size={17} aria-hidden="true"/><span>打开项目文件夹</span></button>
        </div>
      </nav>}
    </div>
    <div className="activity-spacer"/>
    <button type="button" className={'activity-button settings-activity ' + (activeView === 'settings' ? 'active' : '')} aria-label="设置" title="设置" aria-current={activeView === 'settings' ? 'page' : undefined} onClick={() => view('settings')}><Settings size={18}/></button>
  </aside>;
}

function SideChatPanel({ model, reasoningOptions, defaultReasoningEffort, contextAccess, onContextPermission, draftRequest, temporary = false }) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [images, setImages] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const [attaching, setAttaching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reasoningEffort, setReasoningEffort] = useState(defaultReasoningEffort);
  useEffect(() => { if (!reasoningOptions.some(item => item.value === reasoningEffort)) setReasoningEffort(''); }, [reasoningOptions, reasoningEffort]);
  const [error, setError] = useState('');
  const requestRef = useRef(null);
  const imagesRef = useRef(images);
  const attachmentsRef = useRef(attachments);
  const attachingRef = useRef(false);
  const attachmentGeneration = useRef(0);
  const imageInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const scrollRef = useRef(null);
  const draftInput = useRef(null);
  const canShareImages = contextAccess !== 'chat-only';
  const updateImages = (next) => { imagesRef.current = next; setImages(next); };
  const updateAttachments = (next) => { attachmentsRef.current = next; setAttachments(next); };
  useEffect(() => {
    if (!draftRequest?.text) return;
    const next = [draft.trimEnd(), draftRequest.text].filter(Boolean).join('\n\n');
    if (next.length > 64000) {
      setError('选中文字加入后超出草稿长度，请缩短选区或草稿。');
      return;
    }
    setDraft(next);
    setError('');
    requestAnimationFrame(() => draftInput.current?.focus());
  }, [draftRequest?.id]);
  useEffect(() => {
    if (!temporary) return undefined;
    draftInput.current?.focus();
    return () => {
      const running = requestRef.current;
      if (running) window.scodex.cancelMessage(running.id).catch(() => {});
    };
  }, [temporary]);

  useEffect(() => window.scodex.onChatItemEvent((event) => {
    if (event.requestId !== requestRef.current?.id || !isChatItemEvent(event)) return;
    setMessages(current => current.map(item => applyChatItemEvent(item, event)));
    if (event.type === 'turn/completed') { setBusy(false); requestRef.current = null; }
  }), []);
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [messages]);
  useEffect(() => { if (!canShareImages) { attachmentGeneration.current++; updateImages([]); updateAttachments([]); } }, [canShareImages]);

  const attachFiles = async (files) => {
    if (!canShareImages) { setError('当前为仅对话权限，请先更改权限'); return; }
    if (busy || attachingRef.current) { setError('请等待当前操作完成后再添加文件'); return; }
    const selected = Array.from(files || []);
    if (!selected.length) return;
    const imageFiles = selected.filter((file) => ['image/jpeg', 'image/png', 'image/webp'].includes(file.type));
    const otherFiles = selected.filter((file) => !imageFiles.includes(file));
    const generation = attachmentGeneration.current;
    attachingRef.current = true; setAttaching(true);
    try {
      if (attachmentsRef.current.length + otherFiles.length > 10) throw new Error(`每条消息最多附加 10 个文件和 ${MAX_CHAT_IMAGES} 张图片。`);
      if (otherFiles.some((file) => file.size > 8 * 1024 * 1024)) throw new Error('单个文件不能超过 8 MB。');
      if (attachmentsRef.current.reduce((sum, file) => sum + file.size, 0) + otherFiles.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) throw new Error('本条消息的附件总量不能超过 20 MB。');
      const preparedImages = await prepareChatImages(imageFiles, imagesRef.current);
      const buffers = await Promise.all(otherFiles.map(async (file) => ({ name: file.name, mimeType: file.type, data: new Uint8Array(await file.arrayBuffer()) })));
      const preparedFiles = buffers.length ? await window.scodex.prepareChatAttachments(buffers, attachmentsRef.current) : [];
      if (generation !== attachmentGeneration.current) return;
      updateImages([...imagesRef.current, ...preparedImages]);
      updateAttachments([...attachmentsRef.current, ...preparedFiles]);
      const unparsed = preparedFiles.find((file) => !file.parsed);
      setError(unparsed ? `附件未能提取正文：${unparsed.parseMessage || '请查看附件提示'}` : '');
    } catch (caught) { setError(errorText(caught)); }
    finally { attachingRef.current = false; setAttaching(false); }
  };
  const send = async (text = draft, retry = null) => {
    const content = String(text || '').trim();
    const outgoingImages = retry?.images || imagesRef.current;
    const outgoingAttachments = retry?.attachments || attachmentsRef.current;
    if ((!content && !outgoingImages.length && !outgoingAttachments.length) || requestRef.current || attachingRef.current) return;
    const requestId = window.crypto.randomUUID();
    const userEntry = { id: `${requestId}-user`, role: 'user', content, ...(outgoingImages.length ? { images: outgoingImages } : {}), ...(outgoingAttachments.length ? { attachments: outgoingAttachments } : {}) };
    const assistantEntry = { id: requestId, role: 'assistant', content: '', pending: true, startedAt: Date.now(), model };
    const retryIndex = retry ? messages.findIndex((item) => item.id === retry.userId) : messages.length;
    const history = messages.slice(0, retryIndex).filter((item) => ['user', 'assistant'].includes(item.role) && (item.content || item.images?.length || item.attachments?.length) && !item.error && !item.cancelled)
      .map((item) => ({ role: item.role, content: item.content, images: item.images, attachments: item.attachments }));
    setMessages((current) => retry ? [...current.filter((item) => item.id !== retry.userId && item.id !== retry.assistantId), userEntry, assistantEntry] : [...current, userEntry, assistantEntry]);
    setDraft(''); updateImages([]); updateAttachments([]); setBusy(true); setError(''); requestRef.current = { id: requestId };
    try { await window.scodex.sendMessage({ requestId, mode: 'answer', reasoningEffort, prompt: content || (outgoingImages.length ? '请描述这些图片。' : '请查看这些附件。'), messages: history, images: outgoingImages, attachments: outgoingAttachments }); }
    catch (caught) {
      if (requestRef.current?.id !== requestId) return;
      requestRef.current = null; setBusy(false);
      setMessages((current) => current.map((item) => item.id === requestId ? settleChatItemTurn(item, { outcome: 'error', message: errorText(caught) }) : item));
    }
  };
  const retry = (assistant) => {
    const index = messages.findIndex((item) => item.id === assistant.id);
    const user = messages[index - 1];
    if (user?.role === 'user') send(user.content, { userId: user.id, assistantId: assistant.id, images: user.images || [], attachments: user.attachments || [] });
  };

  return <section className="side-chat-view" aria-label={temporary ? '临时聊天' : '临时侧边聊天'}>
    {messages.length === 0 ? <div className="side-chat-empty"><span className="side-chat-empty-icon"><Plus size={28} /></span><strong>{temporary ? '临时聊天' : '侧边聊天'}</strong><p>{temporary ? '关闭标签或应用后，聊天和草稿会清空。' : '侧边聊天是临时聊天，关闭应用后会消失。'}</p></div> : <div className="side-chat-messages" ref={scrollRef} aria-live="polite">
      {messages.map((item) => item.role === 'user'
        ? <article className="side-chat-user" key={item.id}>{item.images?.length > 0 && <div className="message-image-list" aria-label="已发送图片">{item.images.map((image, index) => <img key={`${image.name}-${index}`} src={image.dataUrl} alt={image.name} title={image.name} />)}</div>}{item.attachments?.length > 0 && <div className="side-chat-sent-files" aria-label="已发送文件"><Paperclip size={14} />{item.attachments.map((file, index) => <span key={`${file.name}-${index}`} title={file.name}>{file.name}</span>)}</div>}{item.content && <div className="side-chat-user-content">{item.content}</div>}</article>
        : <article className="side-chat-reply" key={item.id}><div className="side-chat-reply-mark"><Sparkles size={14} /></div><div className="side-chat-reply-content"><span className="side-chat-model">{item.model || model}</span>{item.pending && !item.content && <span className="thinking-indicator"><LoaderCircle size={15} className="spin" />正在生成</span>}{item.content && <p>{item.content}</p>}{item.cancelled && <span className="cancelled-label">{Number.isFinite(item.elapsedMs) ? `你在 ${Math.floor(item.elapsedMs / 1000)} 秒后停止了` : '已停止生成'}</span>}{item.error && <div className="side-chat-error"><CircleAlert size={15} />{item.error}<button type="button" className="text-tool retry-message" onClick={() => retry(item)}>重试</button></div>}</div></article>)}
      <div />
    </div>}
    <div className="side-chat-composer">
      {images.length > 0 && <div className="chat-image-preview-list" aria-label="待发送图片">{images.map((image, index) => <div className="chat-image-preview" key={`${image.name}-${index}`}><img src={image.dataUrl} alt={image.name} /><button type="button" aria-label={`移除图片 ${image.name}`} title="移除图片" onClick={() => updateImages(images.filter((_, imageIndex) => index !== imageIndex))}><X size={13} /></button><span title={image.name}>{image.name}</span></div>)}</div>}
      {attachments.length > 0 && <div className="side-chat-attachment-list" aria-label="待发送文件">{attachments.map((file, index) => <div className="chat-file-card" key={`${file.name}-${index}`} title={file.parseMessage}><div className="chat-file-icon"><Files size={17} /></div><div><strong>{file.name}</strong><small>{file.parsed ? '正文已提取' : '正文未提取'}</small></div><button type="button" aria-label={`移除附件 ${file.name}`} title="移除附件" onClick={() => updateAttachments(attachments.filter((_, fileIndex) => index !== fileIndex))}><X size={14} /></button></div>)}</div>}
      {attaching && <div className="attachment-loading" role="status"><LoaderCircle size={14} className="spin" />正在添加附件…</div>}
      <ComposerTextarea ref={draftInput} aria-label={temporary ? '输入临时聊天内容' : '输入侧边聊天内容'} placeholder="和 Codex 一起工作" rows={2} value={draft} disabled={busy} onChange={(event) => setDraft(event.target.value)} onPaste={(event) => { const files = clipboardFiles(event.clipboardData); if (!files.length) return; event.preventDefault(); attachFiles(files); }} onKeyDown={(event) => { if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey) return; if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); send(); } }} />
      {error && <div className="side-chat-error" role="alert"><CircleAlert size={15} />{error}</div>}
      <div className="side-chat-toolbar">
        <div className="side-chat-tools"><button type="button" className="icon-button" aria-label="添加图片" title={canShareImages ? '添加图片' : '当前为仅对话权限'} disabled={!canShareImages || busy || attaching || images.length >= MAX_CHAT_IMAGES} onClick={() => imageInputRef.current?.click()}><Plus size={18} /></button><button type="button" className="icon-button" aria-label="添加文件" title={canShareImages ? '添加文件' : '当前为仅对话权限'} disabled={!canShareImages || busy || attaching || attachments.length >= 10} onClick={() => fileInputRef.current?.click()}><Paperclip size={17} /></button><button type="button" className={'icon-button side-chat-permission ' + (canShareImages ? '' : 'restricted')} aria-label={canShareImages ? '切换为仅对话权限' : '允许完全访问'} title={canShareImages ? '切换为仅对话权限' : '当前仅对话，点击允许完全访问'} onClick={() => onContextPermission?.(canShareImages ? 'chat-only' : 'manual')}>{canShareImages ? <ShieldCheck size={17} /> : <ShieldAlert size={17} />}</button><input ref={imageInputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="visually-hidden" aria-label="选择侧边聊天图片" disabled={!canShareImages || busy || attaching || images.length >= MAX_CHAT_IMAGES} onChange={(event) => { attachFiles(event.target.files); event.target.value = ''; }} /><input ref={fileInputRef} type="file" multiple className="visually-hidden" aria-label="选择侧边聊天文件" disabled={!canShareImages || busy || attaching || attachments.length >= 10} onChange={(event) => { attachFiles(event.target.files); event.target.value = ''; }} /></div>
        <div className="side-chat-model-controls"><span title="当前模型">{model}</span><label hidden={!reasoningOptions.length}><span className="visually-hidden">侧边聊天回答深度</span><select aria-label="侧边聊天回答深度" value={reasoningEffort} disabled={busy} onChange={(event) => setReasoningEffort(event.target.value)}>{reasoningOptions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>{busy ? <button type="button" className="side-chat-send stop-button" aria-label="停止侧边聊天生成" title="停止生成" onClick={() => requestRef.current && window.scodex.cancelMessage(requestRef.current.id).catch(() => {})}><StopCircle size={17} /></button> : <button type="button" className="side-chat-send" aria-label="发送侧边聊天消息" title="发送消息" disabled={attaching || !draft.trim() && images.length === 0 && attachments.length === 0} onClick={() => send()}><Send size={16} /></button>}</div>
      </div>
    </div>
  </section>;
}

export function TerminalPanel({ workspaceRoot, active = true }) {
  const [output, setOutput] = useState('Windows PowerShell\r\nCopyright (C) Microsoft Corporation. All rights reserved.\r\n\r\n');
  const [promptPath, setPromptPath] = useState('');
  const [command, setCommand] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const scrollRef = useRef(null);
  const commandHistory = useRef([]);
  const historyIndex = useRef(0);
  const sessionRef = useRef(null);
  const terminalInstance = useRef(window.crypto.randomUUID());
  const commandRef = useRef(null);

  useEffect(() => {
    let mounted = true;
    let pendingEvents = [];
    const consume = (event) => {
      if (!mounted || event.sessionId !== sessionRef.current) return;
      if (event.type === 'output') setOutput((current) => (current + event.text).slice(-180_000));
      else if (event.type === 'prompt') { setPromptPath(event.directory); setReady(true); }
      else if (event.type === 'error') { setError(event.message); setReady(false); }
      else if (event.type === 'exit') { setError(`PowerShell 已退出（${event.code ?? '未知'}）。`); setReady(false); }
    };
    const unsubscribe = window.scodex.onTerminalEvent((event) => {
      if (!sessionRef.current) pendingEvents.push(event);
      else consume(event);
    });
    window.scodex.startTerminalSession(workspaceRoot, terminalInstance.current).then((result) => {
      if (!mounted) { window.scodex.closeTerminalSession(result.sessionId).catch(() => {}); return; }
      sessionRef.current = result.sessionId; setSessionId(result.sessionId); setPromptPath(result.directory);
      for (const event of pendingEvents) consume(event);
      pendingEvents = [];
    }).catch((caught) => { if (mounted) { setError(errorText(caught)); setReady(false); } });
    return () => {
      mounted = false; unsubscribe();
      if (sessionRef.current) window.scodex.closeTerminalSession(sessionRef.current).catch(() => {});
    };
  }, []);
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [output]);
  useEffect(() => { if (active && ready) commandRef.current?.focus(); }, [active, ready]);

  const submit = async (event) => {
    event.preventDefault();
    const value = command.trim();
    if (!value || !sessionId || !ready) return;
    setOutput((current) => (current + `PS ${promptPath}> ${value}\r\n`).slice(-180_000));
    commandHistory.current.push(value); historyIndex.current = commandHistory.current.length;
    setCommand(''); setReady(false); setError('');
    try { await window.scodex.writeTerminalCommand(sessionId, value); }
    catch (caught) { setError(errorText(caught)); setReady(true); }
  };
  const browseHistory = (event) => {
    if (event.key === 'ArrowUp' && commandHistory.current.length) { event.preventDefault(); historyIndex.current = Math.max(0, historyIndex.current - 1); setCommand(commandHistory.current[historyIndex.current] || ''); }
    if (event.key === 'ArrowDown' && commandHistory.current.length) { event.preventDefault(); historyIndex.current = Math.min(commandHistory.current.length, historyIndex.current + 1); setCommand(commandHistory.current[historyIndex.current] || ''); }
  };

  return <section className="terminal-panel" aria-label="PowerShell 终端">
    <div className="terminal-output" ref={scrollRef} role="log" aria-label="终端输出" aria-live="off"><pre>{output}</pre>{error && <div className="terminal-error" role="alert">{error}</div>}</div>
    <form className="terminal-prompt" onSubmit={submit}><span>{promptPath ? `PS ${promptPath}>` : 'PS …>'}</span><input ref={commandRef} aria-label="PowerShell 命令" autoComplete="off" spellCheck="false" value={command} disabled={!ready} onKeyDown={browseHistory} onChange={(event) => setCommand(event.target.value)} /><button type="submit" aria-label="执行命令" disabled={!ready || !command.trim()}><Send size={15} /></button></form>
  </section>;
}

export function EnvironmentOutput({ run }) {
  if (!run) return <p className="environment-output-empty">当前项目没有操作输出。</p>;
  return <section className="terminal-panel environment-output" aria-label="环境操作输出">
    <div className="terminal-output" role="status"><strong>{run.name}</strong>
      <p>{run.busy ? '正在执行…' : run.ok ? '执行成功' : '执行未完成'}</p>
      {run.error && <p className="terminal-error">{run.error}</p>}
      {run.output && <pre>{run.output}</pre>}
    </div>
  </section>;
}

export function BrowserPanel({ requestedTool, summaryPage, taskResults, environmentRun, panelWidth = 400, onWidthChange, onWidthCommit, open, expanded, suspended = false, desktopMenuOpen = false, preferences, workspaceRoot, model = 'grok-4.7', reasoningOptions = [], defaultReasoningEffort = 'max', contextAccess, onContextPermission, onOpenFile, onReveal, onToggle, onExpand, onView, onTerminal, onError, onAiOpen, screenshotDraft, onAttachScreenshot, onSupabaseConnected }) {
  const [state, setState] = useState({ tabs: [], activeId: null });
  const [contactScope, setContactScope] = useState(null);
  const [loginScope, setLoginScope] = useState(null);
  const contactContext = useRef(null);
  const [address, setAddress] = useState('');
  const [addressFocused, setAddressFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionError, setActionError] = useState('');
  const [supabaseConnecting, setSupabaseConnecting] = useState(false);
  const [supabaseError, setSupabaseError] = useState(null);
  const [toolTabs, setToolTabs] = useState([]);
  const [activeToolId, setActiveToolId] = useState(null);
  const [fileRequest, setFileRequest] = useState(null);
  const [browserHistory, setBrowserHistory] = useState([]);
  const [capturedPage, setCapturedPage] = useState(null);
  const [captureWorking, setCaptureWorking] = useState(false);
  const screenshotDraftRef = useRef(null);
  const captureRequestRef = useRef(null);
  const capture = capturedPage?.draft === screenshotDraft ? capturedPage : null;
  useLayoutEffect(() => {
    screenshotDraftRef.current = screenshotDraft;
    return () => { screenshotDraftRef.current = null; };
  }, [screenshotDraft]);
  useEffect(() => {
    setCapturedPage(current => current?.draft === screenshotDraft ? current : null);
  }, [screenshotDraft]);
  const contentRef = useRef(null);
  const summaryPageRef = useRef(null);
  const resultsTabRef = useRef(null);
  const focusedResultsRequest = useRef(null);
  const tab = state.tabs.find((item) => item.id === state.activeId);
  const connectSupabase = async () => {
    setSupabaseConnecting(true);
    setSupabaseError(null);
    try {
      const settings = await window.scodex.connectSupabaseProject(tab.id);
      onSupabaseConnected?.(settings);
    } catch (error) {
      setSupabaseError({ tabId: tab.id, text: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') });
    } finally { setSupabaseConnecting(false); }
  };
  const contactPageScope = JSON.stringify([workspaceRoot, tab?.id, tab?.url]);
  const choosingContact = contactScope === contactPageScope;
  useLayoutEffect(() => { contactContext.current = contactPageScope; }, [contactPageScope]);
  useEffect(() => { setContactScope(null); setLoginScope(null); }, [contactPageScope, menuOpen, suspended]);
  const visibleToolTabs = toolTabs.filter(item => {
    if (item.kind === 'results') return Boolean(taskResults);
    if (item.kind === 'temporary-chat') return item.workspaceRoot === workspaceRoot;
    return true;
  });
  if (summaryPage) visibleToolTabs.push({ id: summaryPage.id, kind: 'summary-page', title: '页面' });
  const activeTool = visibleToolTabs.find((item) => item.id === activeToolId);
  useEffect(() => {
    if (summaryPage?.id) setActiveToolId(summaryPage.id);
  }, [summaryPage?.id]);
  const knownWebTabs = useRef(new Set());
  const updateState = (next) => {
    const addedAI = next.tabs.some((item) => item.ai && !knownWebTabs.current.has(item.id));
    knownWebTabs.current = new Set(next.tabs.map((item) => item.id));
    setState(next);
    if (addedAI) { setActiveToolId(null); onAiOpen?.(); }
  };
  const action = async (type, value = {}) => {
    try { setActionError(''); if (type === 'new' || type === 'select') setActiveToolId(null); updateState(await window.scodex.browserAction({ type, ...value })); }
    catch (error) { setActionError(String(error.message || error).replace(/^Error invoking remote method '[^']+': /, '')); }
  };
  useEffect(() => {
    let mounted = true;
    window.scodex.getBrowserState().then((next) => { if (mounted) updateState(next); }).catch(onError);
    const unsubscribe = window.scodex.onBrowserState(updateState);
    return () => { mounted = false; unsubscribe(); };
  }, []);
  useEffect(() => { window.scodex.getBrowserHistory().then(setBrowserHistory).catch(() => {}); }, [state.activeId, tab?.url, tab?.title]);
  useEffect(() => {
    if (addressFocused) return;
    let value = tab?.url || '';
    if (value && preferences?.browserShowFullUrl === false) {
      try { value = new URL(value).origin; } catch {}
    }
    setAddress(value);
  }, [tab?.url, tab?.id, addressFocused, preferences?.browserShowFullUrl]);
  useEffect(() => {
    if (!open) { setMenuOpen(false); window.scodex.layoutBrowser(null).catch(onError); return; }
    let frame;
    const layout = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = contentRef.current?.getBoundingClientRect();
        window.scodex.layoutBrowser(rect && !activeTool && !suspended && !desktopMenuOpen && !menuOpen && !capture && !actionError && tab?.url && !tab.error
          ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null).catch(onError);
      });
    };
    const observer = new ResizeObserver(layout);
    if (contentRef.current) observer.observe(contentRef.current);
    window.addEventListener('resize', layout);
    layout();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('resize', layout); };
  }, [open, expanded, suspended, desktopMenuOpen, menuOpen, capture, actionError, activeTool?.id, tab?.id, tab?.url, tab?.error, tab?.sqlEditorSignIn, tab?.supabaseSyncSetup, supabaseError]);
  const canCapture = tab?.url && !tab.ai && !tab.loading && !captureWorking;
  const canAttach = contextAccess !== 'chat-only' && Boolean(screenshotDraft?.chatId);
  const screenshotActions = preferences?.browserScreenshotAction === 'attach' ? ['attach', 'annotate'] : ['annotate', 'attach'];
  const capturePage = async (mode) => {
    if (!canCapture || (mode === 'attach' && !canAttach)) return;
    const request = {};
    captureRequestRef.current = request;
    const isCurrent = () => screenshotDraftRef.current === screenshotDraft && captureRequestRef.current === request;
    setMenuOpen(false); setCaptureWorking(true);
    try {
      setActionError('');
      const image = await window.scodex.browserAction({ type: 'capture', id: tab.id });
      if (!isCurrent()) return;
      const selectionOnly = preferences?.browserScreenshotRegion === 'selection';
      if (mode === 'annotate' || selectionOnly) setCapturedPage({ ...image, draft: screenshotDraft, isCurrent, selectionOnly });
      else {
        const prefix = 'data:image/png;base64,';
        if (!image.dataUrl.startsWith(prefix)) throw new Error('网页截图格式无效。');
        const pixels = Uint8Array.fromBase64(image.dataUrl.slice(prefix.length));
        const file = new File([pixels], '网页截图.png', { type: 'image/png' });
        await onAttachScreenshot(file, { chatId: screenshotDraft.chatId, isCurrent });
      }
    } catch (error) { if (isCurrent()) setActionError(errorText(error)); }
    finally { setCaptureWorking(false); }
  };
  useEffect(() => {
    if (!menuOpen) return;
    const escape = (event) => { if (event.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [menuOpen]);
  const navigate = (event) => {
    event.preventDefault();
    document.activeElement?.blur();
    setAddressFocused(false);
    action('navigate', { url: address });
  };
  const switchTool = (kind) => {
    const existing = toolTabs.find((item) => item.kind === kind);
    if (existing) { setActiveToolId(existing.id); setMenuOpen(false); return; }
    const titles = { chat: '侧边聊天', terminal: '终端', 'environment-output': '环境操作', files: '打开文件', services: '运行与预览', results: '结果' };
    const next = { id: `tool-${window.crypto.randomUUID()}`, kind, title: titles[kind] };
    setToolTabs((current) => [...current, next]); setActiveToolId(next.id); setMenuOpen(false);
  };
  const hideOnlyBlankWebTab = Boolean(activeTool && state.tabs.length === 1 && !tab?.url);
  const visibleWebTabs = state.tabs.filter((item) => !(hideOnlyBlankWebTab && item.id === tab?.id));
  useEffect(() => {
    if (!requestedTool) return;
    if ((requestedTool.workspaceRoot && requestedTool.workspaceRoot !== workspaceRoot)
      || (requestedTool.browserTabId && requestedTool.browserTabId !== tab?.id)) return;
    const focusAddress = () => {
      const field = document.querySelector('[aria-label="搜索或输入网址"]');
      field?.focus(); field?.select();
    };
    if (requestedTool.kind === 'browser') { setActiveToolId(null); setMenuOpen(false); }
    else if (requestedTool.kind === 'results') {
      if (taskResults?.conversationId === requestedTool.chatId) switchTool('results');
    }
    else if (requestedTool.kind === 'summary-page') {
      const id = `summary-page-${requestedTool.chatId}`;
      if (summaryPage?.id !== id) return;
      setActiveToolId(id);
      setMenuOpen(false);
    }
    else if (requestedTool.kind === 'temporary-chat') {
      const { id } = requestedTool;
      const next = { id, kind: 'temporary-chat', title: '临时聊天', workspaceRoot };
      setToolTabs((current) => current.some((item) => item.id === id) ? current : [...current, next]);
      setActiveToolId(id);
      setMenuOpen(false);
    }
    else if (requestedTool.kind === 'tab-number') {
      if (!open || suspended || capture || requestedTool.workspaceRoot !== workspaceRoot) return;
      const { index } = requestedTool;
      const web = visibleWebTabs[index];
      const tool = visibleToolTabs[index - visibleWebTabs.length];
      if (!web && !tool) return;
      setAddressFocused(false);
      setMenuOpen(false);
      if (web) action('select', { id: web.id });
      else setActiveToolId(tool.id);
    }
    else if (['browser-address', 'browser-new', 'browser-close', 'browser-back', 'browser-forward', 'browser-reload', 'browser-force-reload'].includes(requestedTool.kind)) {
      if (!open || suspended || capture || choosingContact || loginScope) return;
      if (requestedTool.kind === 'browser-address') {
        if (!activeTool) focusAddress();
        else if (requestedTool.activateBrowser) {
          setActiveToolId(null);
          const frame = requestAnimationFrame(focusAddress);
          return () => cancelAnimationFrame(frame);
        }
      } else if (requestedTool.kind === 'browser-new') {
        action('new').then(() => requestAnimationFrame(focusAddress));
      } else if (requestedTool.kind === 'browser-close') {
        if (activeTool) closeTool(activeTool.id);
        else if (tab) action('close', { id: tab.id }).then(() => requestAnimationFrame(focusAddress));
      } else if (!activeTool && tab?.url) {
        action(requestedTool.kind.slice('browser-'.length), { id: tab.id });
      }
    }
    else if (requestedTool.kind === 'tab-next' || requestedTool.kind === 'tab-previous') {
      if (suspended || capture || choosingContact || loginScope) return;
      const tabs = [...visibleWebTabs.map((item) => ({ id: item.id, kind: 'web' })), ...visibleToolTabs.map((item) => ({ id: item.id, kind: 'tool' }))];
      if (!tabs.length) { action('new'); return; }
      const current = activeTool?.id || state.activeId;
      const index = tabs.findIndex((item) => item.id === current);
      const next = tabs[(index + (requestedTool.kind === 'tab-next' ? 1 : tabs.length - 1) + tabs.length) % tabs.length];
      if (next.kind === 'web') action('select', { id: next.id }); else setActiveToolId(next.id);
    }
    else { if (requestedTool.kind === 'files' && requestedTool.path) setFileRequest(requestedTool); switchTool(requestedTool.kind); }
  }, [requestedTool?.id]);
  useEffect(() => {
    if (!open || activeTool?.kind !== 'summary-page' || requestedTool?.kind !== 'summary-page' || summaryPage?.id !== `summary-page-${requestedTool.chatId}`) return;
    summaryPageRef.current?.focus();
  }, [requestedTool?.id, activeTool?.id, open]);
  useEffect(() => {
    if (open && !suspended && activeTool?.kind === 'results' && requestedTool?.kind === 'results'
      && taskResults?.conversationId === requestedTool.chatId && focusedResultsRequest.current !== requestedTool.id) {
      focusedResultsRequest.current = requestedTool.id;
      resultsTabRef.current?.focus();
    }
  }, [requestedTool?.id, activeTool?.id, taskResults?.conversationId, open, suspended]);
  const resizeRef = useRef(null);
  const constrainedWidth = (value) => Math.max(320, Math.min(660, window.innerWidth - 460, Math.round(value)));
  const closeTool = (id) => {
    setToolTabs((current) => current.filter((item) => item.id !== id));
    if (activeToolId === id) setActiveToolId(null);
  };
  const openHistoryItem = (item) => { setAddress(item.url); setAddressFocused(false); action('navigate', { url: item.url }); };
  const uniqueHistory = browserHistory.filter((item, index, all) => item.url && all.findIndex((candidate) => candidate.url === item.url) === index).slice(0, 8);
  const suggestions = address.trim() ? uniqueHistory.filter((item) => `${item.title} ${item.url}`.toLocaleLowerCase().includes(address.trim().toLocaleLowerCase())).slice(0, 8) : uniqueHistory;
  return <aside className="browser-pane" hidden={!open} aria-label="标签工作台">
    {!expanded && <div className="panel-resize-handle" role="separator" aria-label="调整第三工作台宽度" aria-orientation="vertical" aria-valuemin={320} aria-valuemax={660} aria-valuenow={panelWidth} tabIndex={0} onPointerDown={(event) => { if (event.button !== 0) return; event.preventDefault(); resizeRef.current = { x: event.clientX, width: panelWidth, next: panelWidth }; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={(event) => { if (!resizeRef.current) return; const width = constrainedWidth(resizeRef.current.width + resizeRef.current.x - event.clientX); resizeRef.current.next = width; onWidthChange?.(width); }} onPointerUp={(event) => { if (!resizeRef.current) return; const width = resizeRef.current.next; resizeRef.current = null; event.currentTarget.releasePointerCapture(event.pointerId); onWidthCommit?.(width); }} onPointerCancel={() => { if (resizeRef.current) { const width = resizeRef.current.width; resizeRef.current = null; onWidthCommit?.(width); } }} onKeyDown={(event) => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); onWidthCommit?.(constrainedWidth(event.key === 'Home' ? 320 : event.key === 'End' ? 660 : panelWidth + (event.key === 'ArrowLeft' ? 20 : -20))); }}><span /></div>}
    <div className="browser-tabs-toolbar">
      <div className="browser-tabs" role="tablist" aria-label="工作台标签">
        {visibleWebTabs.map((item) => <div className={'browser-tab ' + (!activeTool && item.id === tab?.id ? 'active' : '')} key={item.id}>
          <button role="tab" aria-selected={!activeTool && item.id === tab?.id} aria-controls="browser-tab-content" title={item.title} onClick={() => { setAddressFocused(false); action('select', { id: item.id }); }}>{item.loading ? <LoaderCircle size={15} className="spin" /> : <Globe size={15} />}<span>{item.ai ? 'AI · ' : ''}{item.title}</span></button>
          <button className="tab-close" aria-label={'关闭标签 ' + item.title} title="关闭标签" onClick={() => action('close', { id: item.id })}><X size={14} /></button>
        </div>)}
        {visibleToolTabs.map((item) => <div className={'browser-tab ' + (item.id === activeToolId ? 'active' : '')} key={item.id}>
          <button ref={item.kind === 'results' ? resultsTabRef : undefined} role="tab" aria-selected={item.id === activeToolId} aria-controls="browser-tab-content" title={item.title} onClick={() => setActiveToolId(item.id)}>{['chat', 'temporary-chat'].includes(item.kind) ? <MessageSquare size={15} /> : item.kind === 'terminal' ? <Terminal size={15} /> : item.kind === 'results' ? <Files size={15} aria-hidden="true" /> : <FileCode2 size={15} />}<span>{item.title}</span></button>
          <button className="tab-close" aria-label={'关闭标签 ' + item.title} title="关闭标签" onClick={() => {
            if (item.kind === 'summary-page') summaryPage.onClose();
            closeTool(item.id);
          }}><X size={14} /></button>
        </div>)}
      </div>
      <button className="icon-button" aria-label="新建标签页" title="新建标签页" disabled={state.tabs.length >= (state.maxTabs || 10)} onClick={() => action('new')}><Plus size={18} /></button>
      <button className="icon-button" aria-label={expanded ? '还原标签工作台' : '放大标签工作台'} title={expanded ? '还原面板' : '放大面板'} onClick={onExpand}>{expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
      <button className="icon-button" aria-label="收起标签工作台" title="隐藏面板，保留标签" onClick={onToggle}><PanelRightClose size={19} /></button>
    </div>
    {!activeTool && <form className="browser-address-toolbar" onSubmit={navigate}>
      <div className="browser-history-controls"><button type="button" className="icon-button" aria-label="网页后退" disabled={!tab?.canGoBack} onClick={() => action('back')}><ArrowLeft size={16} /></button><button type="button" className="icon-button" aria-label="网页前进" disabled={!tab?.canGoForward} onClick={() => action('forward')}><ArrowRight size={16} /></button><button type="button" className="icon-button" aria-label="刷新网页" disabled={!tab?.url} onClick={() => action('reload')}><RotateCw size={16} /></button></div>
      <div className="browser-address"><Search size={15} /><input aria-label="搜索或输入网址" placeholder="搜索或输入网址" value={address} onFocus={() => { setAddressFocused(true); setAddress(tab?.url || ''); }} onBlur={() => window.setTimeout(() => setAddressFocused(false), 120)} onChange={(event) => setAddress(event.target.value)} />{addressFocused && <div className="browser-address-suggestions" role="listbox" aria-label="网页历史建议">
        {suggestions.map((item) => <button type="button" key={`${item.url}-${item.visitedAt}`} role="option" onMouseDown={(event) => event.preventDefault()} onClick={() => openHistoryItem(item)}><Globe size={15} /><span><strong>{item.title || item.url}</strong><small>{item.url}</small></span></button>)}
        {address.trim() && !suggestions.some((item) => item.url.toLocaleLowerCase() === address.trim().toLocaleLowerCase()) && <button type="button" className="browser-search-suggestion" onMouseDown={(event) => event.preventDefault()} onClick={() => { setAddressFocused(false); action('navigate', { url: address }); }}><Search size={15} /><span><strong>搜索网页</strong><small>{address}</small></span></button>}
        {!suggestions.length && !address.trim() && <p>最近没有打开的网页</p>}
      </div>}</div>
      <button type="button" className="icon-button" aria-label="标签页选项" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}><Ellipsis size={18} /></button>
    </form>}
    {!activeTool && tab?.ai && <div className="browser-ai-status"><Globe size={15} /><span>AI 独立会话 · 操作前逐次审批</span></div>}
    {!activeTool && tab?.supabaseSyncSetup && <div className="browser-ai-notice browser-login-return">
      <span role="status">{tab.supabaseProjectRef ? '确认后读取此项目的公钥并启用云同步。' : '请在 Supabase 完成注册或登录，再打开要同步的项目。'}</span>
      <button className="secondary-button" type="button" disabled={suspended || supabaseConnecting || tab.loading || Boolean(tab.error) || !tab.supabaseProjectRef} onClick={connectSupabase}>
        {supabaseConnecting ? '读取项目中…' : '连接此项目'}
      </button>
      {supabaseError?.tabId === tab.id && <span role="alert">{supabaseError.text}</span>}
    </div>}
    {!activeTool && tab?.sqlEditorSignIn && <div className="browser-ai-notice browser-login-return">
      <span role="status">请在网页登录并确认授权。登录后可返回原 SQL Editor。</span>
      <button type="button" className="secondary-button" disabled={tab.loading || suspended}
        onClick={() => action('return-supabase-sql', { id: tab.id })}>返回 SQL Editor</button>
      <button type="button" className="text-tool" disabled={suspended}
        onClick={() => action('dismiss-supabase-sql', { id: tab.id })}>关闭提示</button>
    </div>}
    {!activeTool && tab?.notice && <p className="browser-ai-notice" role="status">{tab.notice}</p>}
    <div className="browser-content" id="browser-tab-content" role="tabpanel" ref={contentRef} aria-label={activeTool?.title || tab?.title || '新标签页'}>
      {activeTool?.kind === 'summary-page' && <textarea key={summaryPage.id} ref={summaryPageRef} className="browser-summary-page" aria-label="页面正文" placeholder="空白页面" maxLength={128_000} value={summaryPage.content} onChange={event => summaryPage.onChange(event.target.value)} />}
      {toolTabs.map((item) => <div className="browser-tool-tab-content" hidden={item.id !== activeTool?.id} key={item.id}>
        {['chat', 'temporary-chat'].includes(item.kind) && <SideChatPanel model={model} reasoningOptions={reasoningOptions}
          defaultReasoningEffort={defaultReasoningEffort} contextAccess={contextAccess} onContextPermission={onContextPermission}
          temporary={item.kind === 'temporary-chat'} draftRequest={item.kind === 'chat' && requestedTool?.kind === 'chat' ? requestedTool : null} />}
        {item.kind === 'terminal' && workspaceRoot && <TerminalPanel key={workspaceRoot} workspaceRoot={workspaceRoot} active={open && item.id === activeToolId} />}
        {item.kind === 'environment-output' && <EnvironmentOutput run={environmentRun} />}
        {item.kind === 'services' && <DevServicesPanel workspaceRoot={workspaceRoot} active={open && item.id === activeToolId} contextAccess={contextAccess} onPreview={(url) => action('new', { url })} />}
        {item.kind === 'results' && taskResults && <TaskResultsPanel key={JSON.stringify([taskResults.conversationId, workspaceRoot])}
          {...taskResults} workspaceRoot={workspaceRoot} active={open && !suspended && item.id === activeTool?.id} onOpenFile={onOpenFile} />}
        {item.kind === 'files' && <MessageFilesPanel workspaceRoot={workspaceRoot} request={fileRequest} active={open && !suspended && item.id === activeTool?.id} onPath={(path, reference) => setFileRequest({ path, reference, workspaceRoot, id: window.crypto.randomUUID() })} />}
      </div>)}
      {!activeTool && <>
        {capture ? <BrowserScreenshotEditor capture={capture} disabled={contextAccess === 'chat-only' || !capture.draft.chatId}
          onClose={() => { captureRequestRef.current = null; setCapturedPage(null); }}
          onAttach={file => onAttachScreenshot(file, { chatId: capture.draft.chatId, isCurrent: capture.isCurrent })} />
          : menuOpen && !suspended && loginScope === contactPageScope && tab?.id ? <BrowserLoginPicker tabId={tab.id} url={tab.url} onDone={() => { if (contactContext.current === loginScope) { setLoginScope(null); setMenuOpen(false); } }} onCancel={() => setLoginScope(null)} />
          : menuOpen && choosingContact ? <BrowserContactPicker tabId={tab.id} url={tab.url} onDone={() => { if (contactContext.current === contactScope) { setContactScope(null); setMenuOpen(false); } }} onCancel={() => setContactScope(null)} />
          : menuOpen ? <div className="browser-options"><h2>标签页选项</h2><button className="secondary-button" onClick={() => { action('new'); setMenuOpen(false); }} disabled={state.tabs.length >= 10}><Plus size={17} />新建标签页</button>{screenshotActions.map(mode => <button key={mode} className="secondary-button" data-screenshot-action={mode} disabled={!canCapture || (mode === 'attach' && !canAttach)} onClick={() => capturePage(mode)}><Camera size={17} />{mode === 'annotate' ? '批注截图' : '截图并加入聊天草稿'}</button>)}<button className="secondary-button" disabled={!tab?.url || tab.ai || tab.loading || !!tab.error} onClick={() => setContactScope(contactPageScope)}><ContactRound size={17} />填写联系信息</button><button className="secondary-button" disabled={!tab?.url || tab.ai || tab.loading || !!tab.error || suspended} onClick={() => setLoginScope(contactPageScope)}><KeyRound size={17} />填写登录信息</button><button className="secondary-button" onClick={() => { setMenuOpen(false); onTerminal?.(); }}><ExternalLink size={17} />在独立窗口打开终端</button><button className="secondary-button" onClick={() => { setMenuOpen(false); onToggle(); }}><PanelRightOpen size={17} />隐藏工作台，保留页面</button><button className="text-tool" onClick={() => setMenuOpen(false)}>返回页面</button></div>
          : actionError || tab?.error ? <div className="browser-page-error" role="alert"><Globe size={32} /><h2>页面暂时无法打开</h2><p>{actionError || tab.error}</p><button className="secondary-button" onClick={() => { setActionError(''); action('reload'); }} disabled={!tab?.url}><RotateCw size={16} />重试当前页面</button><button className="text-tool" onClick={() => action('new')}>打开新标签页</button></div>
          : !tab?.url ? <div className="browser-newtab">
            <div className="browser-newtab-heading"><Globe size={17} /><h2>工具</h2></div><div className="browser-tool-list">
              <button onClick={() => switchTool('files')}><FolderOpen size={19} /><span>文件</span><ChevronRight size={16} /></button>
              <button onClick={() => switchTool('chat')}><MessageSquare size={19} /><span>侧边聊天</span><ChevronRight size={16} /></button>
              <button onClick={() => switchTool('terminal')}><Terminal size={19} /><span>终端</span><span className="tool-badge">PowerShell</span></button>
              <button onClick={() => switchTool('services')}><Terminal size={19} /><span>运行与预览</span><ChevronRight size={16} /></button>
            </div><h2 className="browser-recommend-title">推荐</h2><div className="browser-recommendations">
              {(uniqueHistory.length ? uniqueHistory.slice(0, 3).map((item) => ({ title: item.title || item.url, url: item.url })) : [
                { title: 'GitHub', url: 'https://github.com' }, { title: 'Stack Overflow', url: 'https://stackoverflow.com' }, { title: 'npm', url: 'https://www.npmjs.com' },
              ]).map((item, index) => <button key={item.url} title={item.url} onClick={() => { setAddress(item.url); action('navigate', { url: item.url }); }}><span className={'recommend-icon ' + ['skill-recommend', 'sheet-recommend', 'image-recommend'][index]}><Globe size={22} /></span><span>{item.title}</span></button>)}
            </div>
          </div> : <div className="browser-loading">{tab.loading && <><LoaderCircle size={20} className="spin" /><span>正在加载网页…</span></>}</div>}
      </>}
    </div>
  </aside>;
}
