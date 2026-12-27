import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, FolderOpen, LoaderCircle, MessageSquare, Plus, Reply, Square, X } from 'lucide-react';
import { MessageBubble } from '../workbench.jsx';
import { ComposerTextarea, ComposerEditorSettings } from './composer-textarea.jsx';
import conversationTurns from '../../electron/conversation-turns.cjs';
import { appearancePresentation } from '../lib/appearance.js';
import { messageDayMarkers } from '../lib/message-presentation.js';
import { answerForCopy } from '../lib/delivery-report.js';
import { transcriptMessageGroups } from '../lib/conversation-steering.js';
import { conversationDisplayMessages } from '../lib/conversation-workflow.js';
import { MessageTimeline } from './message-timeline.jsx';
import { ComposerQuestionDock, createQuestionDrafts } from './input-question.jsx';

const { assertReplayTarget, isForkableAnswer, turnActions, turnStamp } = conversationTurns;

export function WorkspaceWindow() {
  const [snapshot,setSnapshot]=useState(null),[draft,setDraft]=useState(''),[error,setError]=useState(''),[waiting,setWaiting]=useState(false),[copied,setCopied]=useState(''),[editRequest,setEditRequest]=useState(null);
  const [questionDrafts] = useState(createQuestionDrafts);
  const inputRef=useRef(null),draftRef=useRef(''),pendingDraftRef=useRef(null),positions=useRef(new Map());
  useEffect(()=>{
    let mounted=true;
    const update=value=>{if(!mounted)return;setSnapshot(value);const text=value?.chat?.draft||'';if(pendingDraftRef.current===null||pendingDraftRef.current===text){setDraft(text);draftRef.current=text;pendingDraftRef.current=null;}};
    window.scodexWindow.getSnapshot().then(update).catch(e=>setError(e.message));
    const off=window.scodexWindow.onSnapshot(update);return()=>{mounted=false;off();};
  },[]);
  async function action(input) { setError('');try{return await window.scodexWindow.action(input);}catch(e){setError(e.message);return false;} }
  async function send() {
    if(!draft.trim()||waiting)return;setWaiting(true);
    const text=draft;setDraft('');draftRef.current='';pendingDraftRef.current='';
    if(await action({type:'draft',text:''})===false){setDraft(text);draftRef.current=text;pendingDraftRef.current=null;setWaiting(false);return;}
    try{const result=await action({type:'send',text});if(result===false&&!draftRef.current){setDraft(text);draftRef.current=text;pendingDraftRef.current=text;await action({type:'draft',text});}}finally{setWaiting(false);}
  }
  const chat=snapshot?.chat,busy=chat?.messages.some(m=>m.pending),archived=Boolean(chat?.archivedAt||snapshot?.project?.archivedAt),preferences=snapshot?.preferences||{};
  useEffect(() => { questionDrafts.prune(chat ? [chat] : []); }, [questionDrafts, chat]);
  const displayMessages = useMemo(() => conversationDisplayMessages(chat?.messages || [], chat?.queuedMessages), [chat?.messages, chat?.queuedMessages]);
  const messageDays = useMemo(() => messageDayMarkers(displayMessages), [displayMessages]);
  const transcriptGroups = useMemo(() => transcriptMessageGroups(displayMessages), [displayMessages]);
  const compact = new URLSearchParams(location.search).get('compact') === '1';
  useEffect(() => { if (compact && chat?.id && !archived) inputRef.current?.focus(); }, [compact, chat?.id, archived]);
  const { editMessageId, retryMessageId } = turnActions(chat);
  const openMessageEditor = messageId => {
    try {
      const request = { type: 'edit-message', messageId, stamp: turnStamp(chat) };
      setEditRequest({ ...request, source: chat.messages[assertReplayTarget(chat, request)] });
    } catch (cause) { setError(cause.message); }
  };
  const appearance = appearancePresentation({ fontSize: 16, ...preferences }, preferences.themeMode === 'dark' ? 'dark' : 'light', !compact && snapshot?.windowBackdropSupported === true);
  return <ComposerEditorSettings.Provider value={{ plain: preferences.plainTextEditor !== false, spellCheck: preferences.chatSpellCheck !== false }}><main className="detached-workspace" style={appearance.style} {...appearance.attributes} data-compact={compact}>
    <header className="detached-heading"><div><FolderOpen size={18}/><span><strong>{snapshot?.title||'正在打开工作台…'}</strong><small>{snapshot?.project?.name||'Scodex'}{archived?' · 已归档':''}</small></span></div>
      <button type="button" className="secondary-button" disabled={!snapshot?.available} onClick={()=>action({type:'focus'})}><ArrowUpRight size={16}/>在主工作台中打开</button></header>
    {!snapshot&&<div className="detached-empty"><LoaderCircle size={22} className="spin"/>正在同步工作台…</div>}
    {snapshot&&!snapshot.available&&<div className="detached-empty">此项目或聊天已被删除，请回到主工作台。</div>}
    {snapshot?.available&&snapshot.kind==='project'&&<section className="detached-project"><div className="detached-project-heading"><h1>{snapshot.title}</h1><button type="button" className="primary-button" disabled={archived} onClick={()=>action({type:'new-chat'})}><Plus size={16}/>新建聊天</button></div><p>{snapshot.project.path}</p><div className="history-list">{snapshot.chats.map(c=><button type="button" key={c.id} className="detached-project-chat" onClick={()=>action({type:'open-chat',chatId:c.id})}><MessageSquare size={18}/><span><strong>{c.title}</strong><small>{c.archivedAt?'已归档':c.running?'运行中':c.unreadResult?'有新结果':'本机聊天'}</small></span><ArrowUpRight size={16}/></button>)}</div>{!snapshot.chats.length&&<p>项目中还没有聊天。</p>}</section>}
    {snapshot?.available&&snapshot.kind==='chat'&&<>
      <MessageTimeline conversationId={chat.id} messages={displayMessages} positions={positions.current}><div className="detached-messages"><div className="message-list">{transcriptGroups.map(group => {
        const render = ({ message: m, index, inline }) => <MessageBubble key={m.id} message={m} dayMarker={messageDays[index]} conversationId={chat.id} copied={copied===m.id}
        inlineMessages={inline} renderInlineMessage={inline?.length ? render : undefined}
        deliveryWorkspace={snapshot.project?.path || snapshot.workspaceRoot} deliveryRevision={snapshot.deliveryRevision}
        onDeliveryFile={!archived ? path => action({ type: 'delivery-result', messageId: m.id, path }) : undefined}
        onCopy={()=>navigator.clipboard.writeText(answerForCopy(m)).then(()=>setCopied(m.id)).catch(e=>setError(e.message))}
        onEdit={m.id === editMessageId ? () => openMessageEditor(m.id) : undefined}
        editRequest={editRequest?.messageId === m.id ? editRequest : null} onEditCancel={() => setEditRequest(null)}
        onEditSubmit={async input => { setError(''); await window.scodexWindow.action(input); }}
        onFork={isForkableAnswer(m) ? () => action({ type: 'fork', messageId: m.id }) : undefined}
        actionsDisabled={busy || archived || waiting}
        onReply={()=>action({type:'reply',messageId:m.id})}
        onContinue={!m.contextAction && (m.cancelled || m.resumable) && m.id === chat.messages.at(-1)?.id ? ()=>action({type:'continue',messageId:m.id}) : undefined}
        onRetry={m.id === retryMessageId ? () => action({ type: 'retry-message', messageId: m.id, stamp: turnStamp(chat) }) : undefined}
        onApproval={(id,allowed)=>action({type:'approval',approvalId:id,allowed})}
        onMessagePath={(path,reference)=>action({type:'source-reference',messageId:m.id,reference:reference || {path}})}
        onOpenFile={path=>action({type:'file',path})} onBrowser={()=>action({type:'focus'})} onServices={()=>action({type:'focus'})}/>;
        return render(group);
      })}{!chat.messages.length&&<div className="detached-empty"><MessageSquare size={28}/><strong>在这里继续你的工作</strong><p>回复、审批与停止会实时同步到主工作台。</p></div>}</div></div></MessageTimeline>
      <div className="detached-composer"><ComposerQuestionDock conversationId={chat.id} messages={chat.messages} drafts={questionDrafts}
        onAnswer={(requestId, questionId, answers) => window.scodexWindow.action({ type: 'answer-question', requestId, questionId, answers })} />{chat.replyTo && <div className="composer-reply" role="status"><Reply size={15} aria-hidden="true" /><span><strong>回复{chat.replyTo.role === 'user' ? '用户消息' : '助手消息'}</strong><small>{chat.replyTo.excerpt}</small></span><button type="button" className="icon-button small" aria-label="取消回复" title="取消回复" onClick={()=>action({type:'reply',messageId:''})}><X size={14}/></button></div>}<ComposerTextarea ref={inputRef} aria-label="独立窗口输入工作内容" placeholder={archived?'聊天已归档，请先在主工作台恢复':'输入工作内容…'} value={draft} disabled={archived} maxLength={64000}
        onChange={e=>{setDraft(e.target.value);draftRef.current=e.target.value;pendingDraftRef.current=e.target.value;action({type:'draft',text:e.target.value});}}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          const modified = event.ctrlKey || event.metaKey;
          if (modified !== (snapshot.preferences?.sendShortcut === 'ctrl-enter')) return;
          event.preventDefault();
          send();
        }} />
        <div><span>{chat.model||snapshot.model} · {chat.mode==='plan'?'规划只读':snapshot.canExecute?'自动衔接':'仅对话'}</span>
        {busy?<><button type="button" className="send-button stop-button" aria-label="独立窗口停止生成" onClick={()=>action({type:'stop'})}><Square size={15}/></button><button type="button" className="send-button steering-send-button" aria-label="独立窗口提交运行中补充" title="补充到当前任务" disabled={!draft.trim()||waiting||archived} onClick={send}><ArrowUp size={18}/></button></>:<button type="button" className="send-button" aria-label="独立窗口发送消息" disabled={!draft.trim()||waiting||archived} onClick={send}><ArrowUp size={18}/></button>}</div></div>
    </>}
    {error&&<div className="detached-error" role="alert">{error}</div>}
    <footer className="detached-footer">本机实时窗口 · 任务与主工作台共享项目，关闭此窗口后任务继续运行。</footer>
  </main></ComposerEditorSettings.Provider>;
}
