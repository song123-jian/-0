import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FilePlus2, FileSpreadsheet, FileText, Globe, Image, List, Paperclip, Plus, Presentation, Workflow, X } from 'lucide-react';
import { CHAT_OUTPUTS } from '../lib/chat-output.js';
import './chat-summary-panel.css';

const previewLimit = 3;
const visualizationActions = new Set(['visualize_render', 'takeover_visualize_render']);

function collectEntries(messages) {
  const outputs = [], sources = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { id, role, pending, fileChanges, operations, attachments, images, contextName } = messages[i];
    if (role === 'assistant') {
      if (!pending && fileChanges?.id) outputs.push({ key: `${id}-changes`, id, name: '文件修改', icon: FileText });
      for (const [index, operation] of (operations || []).entries()) {
        if (operation.name === 'browser_search' && operation.status === 'succeeded') {
          sources.push({ key: `${id}-search-${index}`, id, name: '网页搜索', icon: Globe });
        }
        if (visualizationActions.has(operation.name) && operation.status === 'succeeded' && operation.visualization) {
          outputs.push({ key: `${id}-output-${index}`, id, name: operation.visualization.title || '可视化', icon: FileText });
        }
      }
    }
    if (role === 'user') {
      for (const [index, file] of (attachments || []).entries()) {
        if (file.name) sources.push({ key: `${id}-file-${index}`, id, name: file.name, icon: Paperclip });
      }
      for (const [index, image] of (images || []).entries()) {
        if (image.name) sources.push({ key: `${id}-image-${index}`, id, name: image.name, icon: Image });
      }
      if (contextName) sources.push({ key: `${id}-context`, id, name: contextName, icon: FileText });
    }
  }
  return { outputs, sources };
}

function SummaryList({ title, items, empty, expanded, onLocate, actions }) {
  return <section aria-label={title}>
    <header><h2>{title}</h2>{actions}</header>
    {items.length ? <ul>{(expanded ? items : items.slice(0, previewLimit)).map(({ key, id, name, icon: Icon }) => (
      <li key={key}><button type="button" title={name} onClick={() => onLocate(id)}><Icon size={15} aria-hidden="true" /><span>{name}</span></button></li>
    ))}</ul> : <p>{empty}</p>}
  </section>;
}

const outputIcons = { document: FileText, presentation: Presentation, spreadsheet: FileSpreadsheet, site: Globe, page: FilePlus2 };
const outputOptions = [...CHAT_OUTPUTS, { kind: 'page', label: '页面' }];

function OutputMenu({ disabled, hasOutputs, onCreate, expanded, onExpand, controls }) {
  const id = useId();
  const region = useRef(null), menu = useRef(null), trigger = useRef(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || disabled) return;
    menu.current?.querySelector('button')?.focus();
    const dismiss = (event) => { if (!region.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open, disabled]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const toggle = (event) => { trigger.current = event.currentTarget; setOpen(value => !value); };
  const keys = (event) => {
    const entries = [...(menu.current?.querySelectorAll('button') || [])];
    const index = entries.indexOf(document.activeElement);
    const key = event.key;
    if (!['Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault(); event.stopPropagation();
    if (key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    else entries[key === 'Home' ? 0 : key === 'End' ? entries.length - 1 : (index + entries.length + (key === 'ArrowDown' ? 1 : -1)) % entries.length]?.focus();
  };
  const attrs = { disabled, 'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-controls': open ? id : undefined, onClick: toggle };
  return <div ref={region} className="chat-summary-creation" onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <header><h2><button type="button" className="chat-summary-section-toggle" aria-expanded={expanded} aria-controls={controls} onClick={() => { setOpen(false); onExpand(); }}>输出内容<ChevronDown size={13} aria-hidden="true" /></button></h2><button type="button" className="icon-button small" {...attrs} aria-label="添加输出" title="创建输出内容"><Plus size={15} aria-hidden="true" /></button></header>
    {expanded && !hasOutputs && <button type="button" className="chat-summary-create-row" {...attrs}>创建输出内容</button>}
    {open && !disabled && <div ref={menu} id={id} className="chat-summary-create-menu" role="menu" aria-label="创建输出内容" onKeyDown={keys}>
      {outputOptions.map(({ kind, label }) => {
        const Icon = outputIcons[kind];
        return <button type="button" role="menuitem" key={kind} tabIndex={-1} onClick={() => { setOpen(false); onCreate(kind); }}><Icon size={15} aria-hidden="true" />{label}</button>;
      })}
    </div>}
  </div>;
}

const agentLabels = { queued: '等待中', running: '运行中', complete: '已完成', cancelled: '已停止', interrupted: '已中断', error: '失败' };

export function ChatSummaryToggle({ open, pinned, onToggle }) {
  return <button type="button" className="icon-button chat-summary-toggle" title="聊天摘要" aria-label="聊天摘要"
    aria-pressed={pinned} aria-expanded={open} aria-controls={open ? 'chat-summary-panel' : undefined} onClick={onToggle}><List size={16} aria-hidden="true" /></button>;
}

export function ChatSummaryPanel({ conversationId, messages, open, onDismiss, onLocate, canAddSource, onAddSource, canCreateOutput, onCreateOutput }) {
  const outputsId = useId(), agentsId = useId();
  const panelRef = useRef(null), dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const dismiss = () => {
    dismissRef.current();
    document.querySelector('.chat-summary-toggle')?.focus({ preventScroll: true });
  };
  const [drawer, setDrawer] = useState(() => window.matchMedia('(max-width: 1000px)').matches);
  const [expanded, setExpanded] = useState(false);
  const [outputsOpen, setOutputsOpen] = useState(true), [agentsOpen, setAgentsOpen] = useState(false);
  const [agents, setAgents] = useState([]), [agentError, setAgentError] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1000px)');
    const update = () => setDrawer(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!open) return;
    let current = true;
    window.scodex.listAgents().then(list => {
      if (current) { setAgents(list.filter(agent => agent.parentId === conversationId)); setAgentError(false); }
    }).catch(() => { if (current) { setAgents([]); setAgentError(true); } });
    return () => { current = false; };
  }, [open, conversationId, agentsOpen]);
  useEffect(() => {
    if (!open) return;
    const origin = document.activeElement, panel = panelRef.current;
    if (drawer) panel?.querySelector('button')?.focus({ preventScroll: true });
    const escape = (event) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault(); dismiss();
      } else if (drawer && event.key === 'Tab') {
        const controls = [...(panelRef.current?.querySelectorAll('button:not(:disabled), [tabindex="0"]') || [])].filter(item => item.checkVisibility());
        const index = controls.indexOf(document.activeElement);
        if (event.shiftKey && index <= 0) { event.preventDefault(); controls.at(-1)?.focus(); }
        else if (!event.shiftKey && (index === controls.length - 1 || index < 0)) { event.preventDefault(); controls[0]?.focus(); }
      }
    };
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('keydown', escape);
      if (drawer && (panel?.contains(document.activeElement) || document.activeElement === document.body)) origin?.isConnected && origin.focus({ preventScroll: true });
    };
  }, [open, drawer]);
  const { outputs, sources } = open ? collectEntries(messages) : { outputs: [], sources: [] };
  const canExpand = outputs.length > previewLimit || sources.length > previewLimit;
  return <>
    {open && <><div className="chat-summary-backdrop" aria-hidden="true" onClick={dismiss} />
    <aside ref={panelRef} id="chat-summary-panel" className="chat-summary-panel" aria-label="聊天摘要" role={drawer ? 'dialog' : undefined} aria-modal={drawer || undefined}>
      <div className="chat-summary-heading"><strong>聊天摘要</strong><button type="button" className="icon-button small chat-summary-close" aria-label="关闭聊天摘要" onClick={dismiss}><X size={16} aria-hidden="true" /></button></div>
      <section aria-label="输出内容">
        <OutputMenu disabled={!canCreateOutput} hasOutputs={outputs.length > 0} expanded={outputsOpen} onExpand={() => setOutputsOpen(value => !value)} controls={outputsId} onCreate={onCreateOutput} />
        <ul id={outputsId} hidden={!outputsOpen || !outputs.length}>{(expanded ? outputs : outputs.slice(0, previewLimit)).map(({ key, id, name, icon: Icon }) => (
          <li key={key}><button type="button" title={name} onClick={() => onLocate(id)}><Icon size={15} aria-hidden="true" /><span>{name}</span></button></li>
        ))}</ul>
      </section>
      {!!agents.length && <section aria-label="子智能体">
        <button type="button" className="chat-summary-section-toggle" aria-label={`子智能体 · ${agents.length}`} aria-expanded={agentsOpen} aria-controls={agentsId} onClick={() => setAgentsOpen(value => !value)}>{`子智能体 · ${agents.length}`}<ChevronRight size={13} aria-hidden="true" /></button>
        <ul id={agentsId} hidden={!agentsOpen}>{agents.map(agent => <li className="chat-summary-agent" key={agent.id}><span title={agent.title}>{agent.title}</span><small>{agentLabels[agent.status] || agent.status}</small></li>)}</ul>
      </section>}
      {agentError && <p role="status">暂时无法读取子智能体记录</p>}
      <SummaryList title="来源" items={sources} empty="暂无来源" expanded={expanded} onLocate={onLocate} actions={<button type="button" className="icon-button small" disabled={!canAddSource} aria-label="添加来源" title="向当前聊天添加附件" onClick={onAddSource}><Plus size={15} aria-hidden="true" /></button>} />
      <button type="button" className="chat-summary-more" disabled={!canExpand} aria-expanded={canExpand ? expanded : undefined} onClick={() => setExpanded(value => !value)}><Workflow size={14} aria-hidden="true" />{expanded ? '收起部分条目' : '查看全部'}</button>
    </aside></>}
  </>;
}
