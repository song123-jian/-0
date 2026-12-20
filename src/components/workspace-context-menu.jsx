import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, ArrowUpRight, BookOpen, Check, ChevronRight, Copy, Eye, FileText, FolderInput, FolderOpen, FolderOutput, GitFork, Image, LoaderCircle, MessageSquare, MessageSquarePlus, PanelBottom, Paperclip, Pencil, Pin, PinOff, SlidersHorizontal, Terminal, Trash2, X, PanelsTopLeft } from 'lucide-react';

const ICONS = { rename: Pencil, pin: Pin, unpin: PinOff, unread: Eye, project: FolderOpen, fork: GitFork, copy: Copy, window: PanelsTopLeft, open: ArrowUpRight, archive: Archive, restore: ArchiveRestore, delete: Trash2, new: MessageSquarePlus, attach: Paperclip, chat: MessageSquare, folder: FolderOpen, snapshot: PanelsTopLeft, file: FileText, image: Image, skill: BookOpen };
Object.assign(ICONS, { move: FolderInput, removeProject: FolderOutput, tools: SlidersHorizontal, terminal: Terminal, bottom: PanelBottom });
function placeMenu(node, x, y) {
  const { width, height } = node.getBoundingClientRect();
  node.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  node.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
  node.dataset.positioned = '';
}
function focusFirst(node) {
  node.querySelector('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
}

export function WorkspaceContextMenu({ target, entries, onAction, onClose, appearance }) {
  const rootRef = useRef(null), childRef = useRef(null), parentRef = useRef(null);
  const [submenu, setSubmenu] = useState(null);
  const header = target.variant === 'header';
  const childEntries = submenu && entries.find(entry => entry.id === submenu.id && !entry.disabled)?.children;
  useLayoutEffect(() => {
    const node = rootRef.current;
    placeMenu(node, target.x, target.y);
    if (!childRef.current?.contains(document.activeElement)) focusFirst(node);
  }, [target, header]);
  useEffect(() => {
    const dismiss = e => { if (!rootRef.current?.contains(e.target) && !childRef.current?.contains(e.target) && !target.anchor?.contains(e.target)) onClose(false); };
    const blur = () => onClose(false);
    const escape = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault(); onClose();
    };
    document.addEventListener('pointerdown', dismiss); window.addEventListener('resize', blur); window.addEventListener('blur', blur);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', blur); window.removeEventListener('blur', blur);
    };
  }, [onClose, target.anchor]);
  useLayoutEffect(() => {
    if (!childRef.current || !parentRef.current) return;
    const node = childRef.current, { width } = node.getBoundingClientRect(), anchor = parentRef.current.getBoundingClientRect();
    const spaceOnLeft = anchor.right + 3 + width > innerWidth - 8;
    placeMenu(node, spaceOnLeft ? anchor.left - width - 3 : anchor.right + 3, anchor.top - 5);
    if (submenu?.keyboard && !node.contains(document.activeElement)) focusFirst(node);
  }, [submenu, childEntries]);
  function open(entry, element, keyboard = false) {
    if (entry.disabled) return;
    parentRef.current = element;
    setSubmenu({ id: entry.id, keyboard });
  }
  function keys(event) {
    if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault(); const menu = event.target.closest('[role=menu]'), items = [...menu.querySelectorAll(':scope > [role=menuitem]:not(:disabled)')], index = items.indexOf(event.target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; items[next]?.focus();
    } else if (event.key === 'ArrowLeft' && childRef.current?.contains(event.target)) { event.preventDefault(); setSubmenu(null); parentRef.current?.focus(); }
    else if (event.key === 'ArrowRight') {
      const entry = entries.find(e => e.id === event.target.dataset.action);
      if (entry?.children) { event.preventDefault(); open(entry, event.target, true); }
    }
  }
  const rows = (items, child = false) => items.map(entry => {
    if (entry.separator) return <div className="workspace-menu-separator" role="separator" key={entry.id} />;
    if (entry.heading) return <div className="workspace-menu-heading" key={entry.id}>{entry.heading}</div>;
    const Icon = ICONS[entry.icon] || Copy;
    return <button key={entry.id} type="button" role="menuitem" className={'workspace-menu-item' + (entry.danger ? ' danger' : '')} disabled={entry.disabled}
      title={entry.reason || entry.label} data-action={entry.id} aria-haspopup={entry.children ? 'menu' : undefined} aria-expanded={entry.children ? submenu?.id === entry.id : undefined}
      onPointerEnter={event => { if (!child) entry.children && !entry.disabled ? open(entry, event.currentTarget) : setSubmenu(null); }}
      onClick={event => { if (entry.children) open(entry, event.currentTarget, true); else onAction(entry.id); }}>
      {entry.checked ? <Check size={16} /> : <Icon size={16} />}<span>{entry.label}</span>{entry.shortcut && <kbd>{entry.shortcut}</kbd>}{entry.children && <ChevronRight size={15} />}
    </button>;
  });
  const sidebarChat = !header && target.kind === 'chat' ? ' workspace-sidebar-chat-menu' : '';
  const compact = header ? ' workspace-chat-header-menu' : sidebarChat;
  return createPortal(<><div ref={rootRef} {...appearance.attributes} style={appearance.style} className={'workspace-context-menu' + compact} role="menu" aria-label={header ? '聊天选项' : target.kind === 'chat' ? '聊天右键菜单' : '项目右键菜单'} onKeyDown={keys} onContextMenu={e => e.preventDefault()}>{rows(entries)}</div>
    {childEntries && <div ref={childRef} {...appearance.attributes} style={appearance.style} className={'workspace-context-menu workspace-submenu' + (header ? ' workspace-chat-header-submenu' : sidebarChat)} role="menu" aria-label={entries.find(entry => entry.id === submenu.id).label} onKeyDown={keys}>{rows(childEntries, true)}</div>}</>, document.body);
}

export function WorkspaceActionDialog({ state, onClose, onConfirm, onChooseDirectory, appearance }) {
  const [value, setValue] = useState(state.value || ''), [directory, setDirectory] = useState(state.directory || ''), [format, setFormat] = useState('md');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), formRef = useRef(null);
  useEffect(() => { (formRef.current?.querySelector('input,select') || formRef.current?.querySelector('.workspace-action-footer button'))?.focus(); }, []);
  const destructive = state.type === 'delete';
  async function submit(event) {
    event.preventDefault(); setError(''); setBusy(true);
    try { await onConfirm({ value, directory, format }); onClose(); } catch(e) { setError(e.message); } finally { setBusy(false); }
  }
  return createPortal(<div {...appearance.attributes} style={appearance.style} className="modal-backdrop workspace-action-backdrop" onMouseDown={e => { if(e.target===e.currentTarget&&!busy)onClose(); }}>
    <form ref={formRef} className="workspace-action-dialog" role="dialog" aria-modal="true" aria-labelledby="workspace-action-title" onSubmit={submit} onKeyDown={e => {
      if(e.key==='Escape'&&!busy){e.preventDefault();onClose();}
      if(e.key==='Tab'){const items=[...e.currentTarget.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled)')],i=items.indexOf(document.activeElement);if(e.shiftKey&&i===0){e.preventDefault();items.at(-1)?.focus();}else if(!e.shiftKey&&i===items.length-1){e.preventDefault();items[0]?.focus();}}
    }}>
      <div className="workspace-action-heading"><h2 id="workspace-action-title">{state.type==='rename'?'重命名':state.type==='export'?'导出聊天':'永久删除'}</h2><button type="button" className="icon-button" aria-label="关闭操作对话框" disabled={busy} onClick={onClose}><X size={18}/></button></div>
      <p>{state.description}</p>
      {state.type==='rename' && <label>名称<input aria-label="新名称" value={value} maxLength={state.kind==='project'?80:100} required disabled={busy} onFocus={e=>e.target.select()} onChange={e=>setValue(e.target.value)}/></label>}
      {state.type==='export' && <><label>导出格式<select aria-label="导出格式" value={format} disabled={busy} onChange={e=>setFormat(e.target.value)}><option value="md">Markdown（.md）</option><option value="txt">纯文本（.txt）</option></select></label><label>导出文件夹<div className="workspace-export-directory"><input aria-label="导出文件夹" placeholder="留空保存到本机 Scodex 导出文件夹" value={directory} disabled={busy} onChange={e=>setDirectory(e.target.value)}/><button type="button" className="secondary-button" disabled={busy} onClick={async()=>{try{const p=await onChooseDirectory();if(p)setDirectory(p);}catch(e){setError(e.message);}}}><FolderOpen size={16}/>选择</button></div></label><small>保存为新文件，不覆盖同名文件；图片和附件以名称列出。</small></>}
      {destructive && <div className="workspace-delete-warning"><Trash2 size={18}/><span>{state.warning}</span></div>}
      {error&&<p className="workspace-action-error" role="alert">{error}</p>}
      <div className="workspace-action-footer"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>取消</button><button className={'primary-button'+(destructive?' danger-button':'')} disabled={busy||state.type==='rename'&&!value.trim()}>{busy&&<LoaderCircle className="spin" size={16}/>} {destructive?'永久删除':state.type==='export'?'保存导出':'保存'}</button></div>
    </form>
  </div>, document.body);
}
