import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { fixedMenuAction, formatShortcut, MENU_SHORTCUTS, shortcutFromEvent } from '../lib/shortcuts.js';
import './app-menu-bar.css';

const MENUS = [
  { id: 'file', label: '文件', items: [
    ['new-window', '新窗口', 'Ctrl+Shift+N'], ['new-chat', '新聊天', 'Ctrl+N'], ['temporary-chat', '临时聊天'],
    ['new-project', '新建项目…'], ['open-folder', '打开文件夹', 'Ctrl+O'],
    null, ['close-window', '关闭窗口', 'Alt+F4'], ['quit-app', '退出 Scodex', 'Ctrl+Q'],
  ] },
  { id: 'edit', label: '编辑', items: [
    ['undo', '撤销', 'Ctrl+Z'], ['redo', '重做', 'Ctrl+Y'], null,
    ['cut', '剪切', 'Ctrl+X'], ['copy', '复制', 'Ctrl+C'], ['paste', '粘贴', 'Ctrl+V'],
    ['delete', '删除'], null, ['selectAll', '全选', 'Ctrl+A'], null, ['settings', '设置', 'Ctrl+,'],
  ] },
  { id: 'view', label: '视图', items: [
    ['sidebar', '显示/隐藏侧边栏', 'Ctrl+Shift+S'], ['bottom-panel', '显示/隐藏底部面板'], ['editor-status-bar', '显示/隐藏编辑器状态栏'],
    ['pin-chat-summary', '切换摘要面板固定状态'],
    ['terminal', '打开终端', 'Ctrl+J'], ['navigation-panel', '显示/隐藏导航面板'],
    ['side-chat', '打开侧边聊天'], ['mini', '打开迷你界面'], ['browser', '显示/隐藏浏览器', 'Ctrl+Shift+B'],
    ['switch-chat-tabs', '在聊天与标签间切换'],
    null, ['browser-submenu', '浏览器'],
    null, ['find', '查找'], ['back', '返回', 'Alt+←'], ['forward', '前进', 'Alt+→'],
    ['nav-previous', '上一个工作台功能'], ['nav-next', '下一个工作台功能'],
    ['project-previous', '上一个侧栏项目'], ['project-next', '下一个侧栏项目'],
    ['tab-previous', '上一个标签页'], ['tab-next', '下一个标签页'],
    null, ['zoom-in', '放大', 'Ctrl+='], ['zoom-out', '缩小', 'Ctrl+-'], ['zoom-reset', '实际大小', 'Ctrl+0'],
    null, ['fullscreen', '切换全屏', 'F11'],
  ] },
  { id: 'help', label: '帮助', items: [
    ['help-docs', '文档'], ['shortcuts', '显示键盘快捷键'], ['help-news', '新功能'],
    null, ['diagnostics', '故障排除'], ['system-status', '系统状态'], ['help-feedback', '反馈'],
    null, ['tasks', '任务管理器'], ['help-trace', '性能跟踪…'],
    null, ['help-update', '检查更新…'], ['about', '关于 Scodex'],
  ] },
];

const BROWSER_ITEMS = [
  ['browser-new', '新建浏览器标签页'], ['browser-address', '聚焦浏览器地址栏'],
  ['browser-reload', '刷新网页'], ['browser-back', '网页后退'], ['browser-forward', '网页前进'],
];
const browserMenuId = 'app-menu-browser-submenu';
const editActions = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll']);
const menuItems = (root, submenu = false) => Array.from(root?.querySelectorAll(`${submenu ? '.app-menu-submenu' : '.app-menu-popover:not(.app-menu-submenu)'} button[role="menuitem"]:not(:disabled)`) || []);
const menuTrigger = (root, id) => root?.querySelector(`[data-app-menu-id="${id}"]`);

export function AppMenuBar({ onAction, onOpenChange, shortcuts, disabled = false, sidebarExpanded, sidebarAvailable, canGoBack, canGoForward }) {
  const [open, setOpen] = useState(null);
  const [browserMenuOpen, setBrowserMenuOpen] = useState(false);
  const root = useRef(null);
  const previousFocus = useRef(null);
  const pendingFocus = useRef(null);
  const focusBrowserItems = useRef(false);
  const browserTrigger = useRef(null);
  const browserMenu = useRef(null);
  const openMenu = (id) => {
    if (id !== open || !id) {
      focusBrowserItems.current = false;
      setBrowserMenuOpen(false);
    }
    setOpen(id);
    onOpenChange?.(Boolean(id));
  };
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || pending.id !== open) return;
    pendingFocus.current = null;
    menuItems(root.current).at(pending.last ? -1 : 0)?.focus();
  }, [open]);
  useLayoutEffect(() => {
    if (!browserMenuOpen) return;
    const anchor = browserTrigger.current;
    const popup = browserMenu.current;
    if (!anchor || !popup) return;
    const parent = anchor.closest('.app-menu-popover');
    const place = () => {
      const row = anchor.getBoundingClientRect();
      const menu = parent.getBoundingClientRect();
      const edge = 4;
      const width = popup.offsetWidth;
      const alignRight = menu.right + width <= window.innerWidth - edge || menu.left - width < edge;
      const left = alignRight ? menu.right - 1 : menu.left - width + 1;
      popup.style.left = `${Math.max(edge, Math.min(window.innerWidth - width - edge, left))}px`;
      popup.style.top = `${Math.max(edge, Math.min(window.innerHeight - popup.offsetHeight - edge, row.top))}px`;
      popup.style.visibility = row.bottom <= menu.top || row.top >= menu.bottom ? 'hidden' : '';
    };
    place();
    if (focusBrowserItems.current) {
      focusBrowserItems.current = false;
      menuItems(root.current, true)[0]?.focus();
    }
    parent.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    return () => { parent.removeEventListener('scroll', place); window.removeEventListener('resize', place); };
  }, [browserMenuOpen]);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (event.type === 'keydown' && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault();
        const origin = previousFocus.current;
        pendingFocus.current = null;
        previousFocus.current = null;
        openMenu(null);
        (origin?.isConnected ? origin : menuTrigger(root.current, open))?.focus();
      }
      if (event.type === 'pointerdown' && !root.current?.contains(event.target)) {
        pendingFocus.current = null;
        previousFocus.current = null;
        openMenu(null);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  useEffect(() => {
    const onKey = (event) => {
      if (disabled || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      const action = fixedMenuAction(shortcutFromEvent(event));
      if (!action) return;
      event.preventDefault();
      onAction(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onAction, disabled]);
  const openWithFocus = (id, last = false) => {
    if (id === open) {
      menuItems(root.current).at(last ? -1 : 0)?.focus();
      return;
    }
    pendingFocus.current = { id, last };
    openMenu(id);
  };
  const openBrowserMenu = (focus = false) => {
    if (focus && browserMenuOpen) menuItems(root.current, true)[0]?.focus();
    else {
      focusBrowserItems.current = focus;
      setBrowserMenuOpen(true);
    }
  };
  const closeBrowserMenu = () => {
    setBrowserMenuOpen(false);
    browserTrigger.current?.focus();
  };
  const onMenuKey = (event) => {
    if (disabled || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const trigger = event.target.closest('.app-menu-trigger');
    const item = event.target.closest('.app-menu-popover [role="menuitem"]');
    if (!trigger && !item) return;
    const id = trigger?.dataset.appMenuId || open;
    const { key } = event;
    const inBrowserMenu = Boolean(item?.closest('.app-menu-submenu'));
    if (item && item === browserTrigger.current && (key === 'ArrowRight' || key === 'Enter' || key === ' ')) {
      openBrowserMenu(true);
    } else if (browserMenuOpen && (inBrowserMenu || item === browserTrigger.current) && (key === 'ArrowLeft' || key === 'Escape')) {
      closeBrowserMenu();
    } else if (inBrowserMenu && key === 'ArrowRight') {
      return;
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const index = MENUS.findIndex(menu => menu.id === id);
      if (index === -1) return;
      const step = key === 'ArrowLeft' ? -1 : 1;
      const next = MENUS[(index + step + MENUS.length) % MENUS.length].id;
      if (open) openWithFocus(next);
      else menuTrigger(root.current, next)?.focus();
    } else if (trigger && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) {
      if (!open) previousFocus.current = trigger;
      if ((key === 'Enter' || key === ' ') && open === id) {
        previousFocus.current = null;
        openMenu(null);
      } else openWithFocus(id, key === 'ArrowUp');
    } else if (item && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
      const items = menuItems(root.current, inBrowserMenu);
      const current = items.indexOf(item);
      if (current === -1) return;
      const step = key === 'ArrowUp' ? -1 : 1;
      const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : (current + step + items.length) % items.length;
      if (!inBrowserMenu) setBrowserMenuOpen(false);
      items[next].focus();
    } else return;
    event.preventDefault();
  };
  const activate = (id, event) => {
    const origin = previousFocus.current;
    pendingFocus.current = null;
    previousFocus.current = null;
    openMenu(null);
    if (editActions.has(id) && origin?.isConnected) origin.focus();
    else if (event.detail === 0 && document.activeElement === event.currentTarget) menuTrigger(root.current, open)?.focus();
    onAction(id, origin);
  };
  const renderAction = ([id, label, defaultHint], inBrowserMenu = false) => {
    const commands = MENU_SHORTCUTS.filter((command) => command.action === id);
    const binding = commands.find((command) => shortcuts[command.id]);
    const hint = commands.length ? formatShortcut(binding && shortcuts[binding.id]) : defaultHint;
    return <button type="button" role="menuitem" key={id} data-menu-action={id} onPointerEnter={inBrowserMenu ? undefined : () => setBrowserMenuOpen(false)} onClick={(event) => activate(id, event)}><span>{label}</span>{hint && <kbd>{hint}</kbd>}</button>;
  };
  const sidebarOpen = sidebarAvailable && sidebarExpanded;
  const sidebarLabel = sidebarOpen ? '收起侧栏' : '展开侧栏';
  const navigationTitle = (label, binding) => binding ? `${label}（${formatShortcut(binding)}）` : label;
  const navigate = (action) => {
    if (open) {
      pendingFocus.current = null;
      previousFocus.current = null;
      openMenu(null);
    }
    onAction(action);
  };
  return <nav className="app-menu-bar" aria-label="应用程序菜单" ref={root} onKeyDown={onMenuKey}>
    <div className="app-menu-navigation" role="group" aria-label="工作台导航">
      <button type="button" aria-label={sidebarLabel} title={sidebarLabel} aria-controls="workbench-sidebar" aria-expanded={sidebarOpen}
        disabled={disabled || !sidebarAvailable} onClick={() => navigate('sidebar')}>{sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}</button>
      <button type="button" aria-label="后退" title={navigationTitle('后退', shortcuts.historyBack)} disabled={disabled || !canGoBack}
        onClick={() => navigate('back')}><ArrowLeft size={15} /></button>
      <button type="button" aria-label="前进" title={navigationTitle('前进', shortcuts.historyForward)} disabled={disabled || !canGoForward}
        onClick={() => navigate('forward')}><ArrowRight size={15} /></button>
    </div>
    {MENUS.map((menu) => <div className="app-menu-slot" key={menu.id}>
      <button type="button" className={'app-menu-trigger' + (open === menu.id ? ' active' : '')} data-app-menu-id={menu.id} aria-haspopup="menu" aria-expanded={open === menu.id} disabled={disabled} onPointerDownCapture={() => { if (!open) previousFocus.current = document.activeElement; }} onClick={() => openMenu(open === menu.id ? null : menu.id)} onMouseEnter={() => { if (open && open !== menu.id) openMenu(menu.id); }}>{menu.label}</button>
      {open === menu.id && <div className="app-menu-popover" role="menu" aria-label={menu.label}>
        {menu.items.map((item, index) => {
          if (!item) return <div className="app-menu-divider" role="separator" key={`divider-${index}`} />;
          const [id, label] = item;
          if (id === 'browser-submenu') return <button type="button" role="menuitem" key={id} data-menu-action={id} ref={browserTrigger} aria-haspopup="menu" aria-expanded={browserMenuOpen} aria-controls={browserMenuOpen ? browserMenuId : undefined}
            onPointerEnter={(event) => { if (event.pointerType === 'mouse') openBrowserMenu(); }} onClick={(event) => openBrowserMenu(event.detail === 0)}><span>{label}</span><ChevronRight size={14} aria-hidden="true" /></button>;
          return renderAction(item);
        })}
      </div>}
      {open === 'view' && menu.id === 'view' && browserMenuOpen && <div className="app-menu-popover app-menu-submenu" id={browserMenuId} role="menu" aria-label="浏览器" ref={browserMenu}>
        {BROWSER_ITEMS.map(item => renderAction(item, true))}
      </div>}
    </div>)}
    <div className="app-menu-drag-region" aria-hidden="true" />
  </nav>;
}
