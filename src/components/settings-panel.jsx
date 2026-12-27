import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppWindow, ArrowLeft, BookOpen, Bot, Brain, Check, ChevronDown, Clipboard, Code2, Download, FileText, Folder, FolderOpen, GitBranch, Globe, Info, Keyboard, LayoutPanelLeft, Monitor, Moon, Palette, RefreshCw, RotateCcw, Search, Settings2, ShieldCheck, Sun, Terminal, X } from 'lucide-react';
import { WORK_MODES } from '../lib/modes.js';
import { DEFAULT_SHORTCUTS, SHORTCUT_COMMANDS, fixedMenuAction, formatShortcut, normalizeShortcut, normalizeShortcuts, shortcutFromEvent, supportsEmbeddedShortcut } from '../lib/shortcuts.js';
import { StoragePanel } from './storage-panel.jsx';
import { ModelConnectionPanel } from './model-connection-panel.jsx';
import { PluginSettings, ComputerSettings, BrowserSettings, GitSettings } from './integration-settings.jsx';
import FONT_FAMILIES from '../../electron/font-families.json';
import { NEUTRAL_ACCENT, resolveAccentColor } from '../../electron/appearance-theme.mjs';
import { HighlightedCode } from './highlighted-code.jsx';
import { appearanceDefaults, appearancePresetLabel, appearancePresetOptions, codeFonts, codeSizes, codeThemeOptions, fontVariants, activeTheme, activePresetFont, parseThemeText, resolveWindowBackdrop, restoreChatGptFonts, themePaletteText, themeText, uiFontSizeRange, visualTheme } from '../lib/appearance.js';
import { ReferenceSettings } from './reference-settings.jsx';
import { AgentsSettings } from './agents-settings.jsx';
import { LocalEnvironments } from './local-environments.jsx';
import { RuntimeEnvironment } from './runtime-environment.jsx';
import { HookSettings } from './hook-settings.jsx';
import { miniShortcutFromEvent } from '../../electron/mini-shortcut.mjs';
import workbenchLogo from '../../build/icon.svg';

const CATEGORIES = [
  { id: 'general', label: '常规', icon: Settings2, group: '应用', search: '权限 工作区 聊天目录 压缩 归档 插件 技能 开源 许可 默认模式 完整视图 底部面板 默认打开终端 shell 语言 关闭窗口 通知 托盘 驻留 最小化 退出 纯文本编辑器 Markdown 上下文窗口 使用情况 后续消息 跟进处理 排队 引导 彩纸礼炮 趣味实验' },
  { id: 'import', label: '导入', icon: Download, group: '数据与隐私', search: 'Claude Code JSONL 历史 聊天 预览' },
  { id: 'appearance', label: '外观', icon: Palette, group: '应用', search: '字体 微软雅黑 字号 高级 界面字号 代码字号 等宽 代码主题 主题 模式 强调色 背景 前景 侧栏 对比度 动效 差异标记 颜色差异标记 加号/减号差异标记 内容字体 界面字体样式 内容字体样式 代码字体样式 手形光标 导入 导出' },
  { id: 'archived', label: '已归档的聊天', icon: FolderOpen, group: '数据与隐私', search: '聊天 归档 恢复 删除 搜索' },
  { id: 'personalization', label: '个性化', icon: FileText, group: '应用', search: 'AGENTS.md AGENTS.override.md 规范 规则 自定义 指令 编辑 保存 学习记忆' },
  { id: 'mini', label: '迷你界面', icon: AppWindow, group: '应用', search: '迷你 窗口 小窗 聊天 独立 显示 Mini 全局快捷键' },
  { id: 'workspace', label: '工作台与标签', icon: LayoutPanelLeft, group: '应用', search: '导航 侧栏 隐藏 第三 页面 标签 状态栏 技能' },
  { id: 'learning', label: '学习与成长', icon: Brain, group: '数据与隐私', search: '学习成长 云端记忆 本地记忆 技能 导入 偏好 纠正 经验 GitHub 同步 自动保存 删除 清空' },
  { id: 'storage', label: '设备存储', icon: FolderOpen, group: '数据与隐私', search: '存储空间 数据目录 会话 草稿 文件 保存 本地 归档 聊天 子智能体 工作树 清理' },
  { id: 'shortcuts', label: '键盘快捷键', icon: Keyboard, group: '应用', search: 'Ctrl Alt Enter 快捷键 数字快捷键 组合键 搜索' },
  { id: 'model', label: '模型与连接', icon: Globe, group: '集成', search: 'Grok 中转站 服务地址 添加连接 默认模型 密钥 凭据 API 网络 智能路由 选路 协作 诊断 用量 高级设置 更多设置 代理' },
  { id: 'sync', label: '应用同步', icon: RefreshCw, group: '数据与隐私', search: 'Supabase 云同步 应用同步 冲突 离线 副本 Key' },
  { id: 'agent', label: '配置', icon: Bot, group: '集成', search: '智能体 默认 审批 策略 沙盒 权限 网页搜索 输出详细程度 推理摘要 可用推理强度 工作空间依赖 诊断 重新安装 config.toml' },
  { id: 'skills', label: '技能', icon: BookOpen, group: '集成', search: '技能 SKILL 指引 目录 搜索 启用 停用 刷新 自动调用' },
  { id: 'plugins', label: '插件', icon: Settings2, group: '集成', search: '插件 MCP 启用 停用 管理 技能' },
  { id: 'computer', label: '电脑操控', icon: Monitor, group: '集成', search: '桌面 应用 Chrome Edge Excel 授权 扩展' },
  { id: 'browser', label: '浏览器', icon: Globe, group: '集成', search: '网站 权限 下载 缓存 历史 地址 URL 摄像头 麦克风' },
  { id: 'hooks', label: '钩子', icon: Code2, group: '编码', search: '生命周期 hooks.json config.toml 刷新' },
  { id: 'git', label: 'Git', icon: GitBranch, group: '编码', search: '分支 前缀 提交 指令 PR Pull Request 合并 压缩 强制推送 草稿 审查 内联' },
  { id: 'environment', label: '环境', icon: Terminal, group: '编码', search: '工作区 终端 Shell 执行环境 一键 检测 安装 下载 修复 依赖 Node npm Python pip Git 诊断 项目 设置 清理 脚本 操作' },
  { id: 'worktrees', label: 'Worktrees', icon: GitBranch, group: '编码', search: '工作树 Git 副本 保留 清理 创建' },
  { id: 'about', label: '关于 Scodex', icon: Info, group: '关于', search: '版本 Electron 说明 能力' },
];

const ACCENT_PRESETS = [
  ['default', '默认', '#176C5B'], ['blue', '蓝色', '#2878C7'], ['green', '绿色', '#16836B'],
  ['yellow', '黄色', '#B17A00'], ['pink', '粉色', '#C75183'], ['orange', '橙色', '#C76332'],
  ['purple', '紫色', '#7259B8'], ['black', '黑色', '#34383B'],
];

const FILE_OPEN_OPTIONS = [
  ['vscode', 'VS Code', Code2, 'vscode'],
  ['visual-studio', 'Visual Studio', AppWindow, 'visual-studio'],
  ['default', 'Default app', AppWindow, 'default'],
  ['explorer', 'File Explorer', Folder, 'explorer'],
  ['git-bash', 'Git Bash', Terminal, 'git-bash'],
];

function SettingRow({ label, description, children, wide = false, shortcutId }) {
  return <div className={'settings-row ' + (wide ? 'wide-control' : '')} data-shortcut-id={shortcutId}><div className="settings-row-copy"><strong>{label}</strong>{description && <p>{description}</p>}</div><div className="settings-row-control">{children}</div></div>;
}

function SettingsGroup({ title, children }) {
  return <section className="settings-section"><h2>{title}</h2><div className="settings-row-group">{children}</div></section>;
}

const LOGIN_STARTUP_LABELS = {
  loading: '正在读取 Windows 状态…', enabled: '开启', disabled: '关闭', unregistered: '尚未登记',
  unavailable: '无法读取 Windows 启动项', unsupported: '仅适用于 Windows',
};

function LoginStartupSetting() {
  const [status, setStatus] = useState('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const enabling = useRef(false);
  const request = useRef(0);
  useEffect(() => {
    const refresh = async () => {
      if (enabling.current) return;
      const current = ++request.current;
      const next = await window.scodex.getLoginStartupStatus().catch(() => 'unavailable');
      if (request.current === current) setStatus(next);
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { request.current++; window.removeEventListener('focus', refresh); };
  }, []);
  const enable = async () => {
    if (enabling.current) return;
    enabling.current = true;
    const current = ++request.current;
    setError(''); setBusy(true);
    try {
      const next = await window.scodex.enableLoginStartup();
      if (request.current === current) setStatus(next);
    } catch (cause) {
      if (request.current === current) setError(String(cause.message || cause));
    } finally {
      enabling.current = false;
      if (request.current === current) setBusy(false);
    }
  };
  return <SettingRow label="登录时启动" description={<><span role="status">{LOGIN_STARTUP_LABELS[status]}</span>{error && <> · <span role="alert">{error}</span></>}</>}>
    <div className="desktop-action-buttons">
      {status === 'unregistered' && <button className="secondary-button" disabled={busy} onClick={enable}>启用登录启动</button>}
      <button className="secondary-button" disabled={status === 'unsupported'} onClick={() => { setError(''); window.scodex.openStartupSettings().catch(cause => setError(String(cause.message || cause))); }}>打开“启动应用”</button>
    </div>
  </SettingRow>;
}

function FileOpenLocationSelect({ value, onChange }) {
  const root = useRef(null);
  const trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const selected = FILE_OPEN_OPTIONS.find(([key]) => key === value) || FILE_OPEN_OPTIONS[0];
  const SelectedIcon = selected[2];
  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', onKeyDown); };
  }, [open]);
  const toggleOpen = () => {
    if (!open) {
      const bounds = trigger.current?.getBoundingClientRect();
      setOpenUp(Boolean(bounds && bounds.bottom + 230 > window.innerHeight));
    }
    setOpen((current) => !current);
  };
  return <div className="settings-file-open-select" ref={root}>
    <button ref={trigger} type="button" className="settings-file-open-trigger" aria-label="默认文件打开位置" aria-haspopup="listbox" aria-expanded={open} onClick={toggleOpen}>
      <SelectedIcon size={18} aria-hidden="true" /><span>{selected[1]}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    {open && <div className={'settings-file-open-menu' + (openUp ? ' open-up' : '')} role="listbox" aria-label="默认文件打开位置选项">{FILE_OPEN_OPTIONS.map(([key, label, Icon, tone]) => <button type="button" role="option" data-value={key} aria-selected={value === key} className={'settings-file-open-option ' + (value === key ? 'selected ' : '') + 'tone-' + tone} key={key} onClick={() => { onChange(key); setOpen(false); trigger.current?.focus(); }}><Icon size={18} aria-hidden="true" /><span>{label}</span>{value === key && <Check size={17} aria-hidden="true" />}</button>)}</div>}
  </div>;
}

function Switch({ label, checked, onChange, disabled = false }) {
  return <button type="button" className={'settings-switch ' + (checked ? 'checked' : '')} role="switch" aria-label={label} aria-checked={Boolean(checked)} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}


function ShortcutField({ label, value, onChange, onClear, disabled = false, fromEvent = shortcutFromEvent, format = formatShortcut }) {
  const [capturing, setCapturing] = useState(false);
  const trigger = useRef(null);
  useEffect(() => {
    if (!capturing) return undefined;
    const onKeyDown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') { setCapturing(false); trigger.current?.focus(); return; }
      const next = fromEvent(event);
      if (!next) return;
      onChange(next);
      setCapturing(false);
      trigger.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturing, fromEvent, onChange]);
  return <div className="shortcut-field">
    <kbd>{capturing ? '请按组合键' : value ? format(value) : '未设置'}</kbd>
    <button ref={trigger} type="button" className="secondary-button" disabled={disabled} onClick={() => setCapturing(value => !value)} onBlur={() => setCapturing(false)}>{capturing ? '取消' : '修改'}</button>
    {value && <button type="button" className="icon-button small" aria-label={`移除${label}快捷键`} title="移除快捷键" disabled={disabled} onClick={onClear}><X size={15} /></button>}
  </div>;
}

function MiniShortcutSetting() {
  const [binding, setBinding] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const reportError = failure => setError(String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
  useEffect(() => {
    let current = true;
    window.scodex.miniShortcut().then(value => { if (current) setBinding(value); }, failure => { if (current) reportError(failure); });
    return () => { current = false; };
  }, []);
  const change = async (next) => {
    setSaving(true);
    setError('');
    try { setBinding(await window.scodex.miniShortcut(next)); }
    catch (failure) { reportError(failure); }
    finally { setSaving(false); }
  };
  return <>
    <SettingRow label="显示 Mini" description="工作台运行时，可在其他窗口按组合键打开当前项目的迷你界面。组合键须包含 Ctrl、Alt 或 Win。">
      <ShortcutField label="显示 Mini" value={binding?.value || ''} disabled={saving || !binding} fromEvent={miniShortcutFromEvent} format={value => value}
        onChange={change} onClear={() => change('')} />
    </SettingRow>
    {binding?.value && !binding.active && <p className="integration-error" role="status">{binding.value} 未生效，组合键可能已被占用。 <button className="secondary-button" type="button" disabled={saving} onClick={() => change(binding.value)}>重试注册</button></p>}
    {error && <p className="integration-error" role="alert">{error}</p>}
  </>;
}

function KeyboardShortcutSettings({ preferences, onPreference }) {
  const [search, setSearch] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [shortcutError, setShortcutError] = useState('');
  const searchField = useRef(null);
  const bindings = normalizeShortcuts(preferences.shortcuts);
  const sendShortcut = preferences.sendShortcut === 'enter' ? 'Enter' : 'Ctrl+Enter';
  const numberMode = preferences.numberShortcutMode === 'chats' ? 'chats' : 'tabs';
  const query = search.trim().toLowerCase();
  const matches = (label, binding) => capturing
    ? !query || binding.toLowerCase() === query
    : `${label} ${binding} ${formatShortcut(binding)}`.toLowerCase().includes(query)
      || Boolean(binding && query && normalizeShortcut(search) === binding);
  const visible = SHORTCUT_COMMANDS.filter(({ id, label }) => matches(label, bindings[id]));
  const showSend = matches('发送当前消息', sendShortcut);
  const toggleCapture = () => {
    setCapturing(value => !value);
    setSearch('');
    searchField.current?.focus();
  };
  const captureKey = (event) => {
    if (!capturing || event.nativeEvent.isComposing) return;
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') { setCapturing(false); setSearch(''); return; }
    const shortcut = shortcutFromEvent(event);
    if (shortcut) setSearch(shortcut);
  };
  const updateShortcut = (id, value) => {
    const conflict = value && Object.entries(bindings).find(([otherId, shortcut]) => otherId !== id && shortcut === value);
    if (conflict) {
      const label = SHORTCUT_COMMANDS.find(({ id: otherId }) => otherId === conflict[0])?.label || conflict[0];
      setShortcutError(`此组合键已分配给“${label}”。`);
      return;
    }
    if (value && (fixedMenuAction(value) || value === sendShortcut)) {
      setShortcutError('此组合键由工作台或消息发送使用。');
      return;
    }
    if (value && SHORTCUT_COMMANDS.find((item) => item.id === id)?.scope && !supportsEmbeddedShortcut(value)) {
      setShortcutError('请选择含 Ctrl 或 Alt 的组合键，或使用功能键。');
      return;
    }
    setShortcutError('');
    onPreference({ shortcuts: { ...bindings, [id]: value } });
  };
  return <>
    <div className="settings-shortcut-search" role="search" aria-label="快捷键列表">
      <Search size={16} aria-hidden="true" />
      <input ref={searchField} aria-label="搜索键盘快捷键" placeholder={capturing ? '按下要搜索的组合键' : '搜索命令或组合键'} value={search} readOnly={capturing} onChange={(event) => setSearch(event.target.value)} onKeyDown={captureKey} />
      <button className="icon-button small" type="button" aria-label="按组合键搜索" aria-pressed={capturing} title="按组合键搜索" onClick={toggleCapture}><Keyboard size={17} /></button>
    </div>
    <SettingsGroup title="导航">
      <SettingRow label="数字快捷键" description={numberMode === 'tabs'
        ? 'Ctrl+1–9 切换工作台标签，Alt+1–9 选择当前项目的最近聊天。'
        : 'Ctrl+1–9 选择当前项目的最近聊天，Alt+1–9 切换工作台标签。'}>
        <select aria-label="数字快捷键" value={numberMode} onChange={(event) => onPreference({ numberShortcutMode: event.target.value })}>
          <option value="tabs">Ctrl+1–9 切换标签页</option>
          <option value="chats">Ctrl+1–9 选择聊天</option>
        </select>
      </SettingRow>
    </SettingsGroup>
    {['常用操作', '聊天和工作台', '浏览器'].map(group => {
      const commands = visible.filter(item => item.group === group);
      if (!commands.length && !(showSend && group === '常用操作')) return null;
      return <SettingsGroup title={group} key={group}>
        {commands.map(({ id, label }) => <SettingRow key={id} shortcutId={id} label={label}><ShortcutField label={label} value={bindings[id]} onChange={(value) => updateShortcut(id, value)} onClear={() => updateShortcut(id, '')} /></SettingRow>)}
        {showSend && group === '常用操作' && <SettingRow label="发送当前消息"><kbd>{sendShortcut}</kbd></SettingRow>}
      </SettingsGroup>;
    })}
    {!visible.length && !showSend && <SettingsGroup title="常用操作"><SettingRow label="没有匹配的快捷键" /></SettingsGroup>}
    {shortcutError && <p className="integration-error" role="alert">{shortcutError}</p>}
    <button className="settings-reset-button" type="button" onClick={() => { setShortcutError(''); onPreference({ shortcuts: DEFAULT_SHORTCUTS }); }}><RotateCcw size={16} />恢复默认快捷键</button>
  </>;
}

function ColorField({ label, value, onChange }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (!/^#[0-9a-f]{6}$/i.test(text)) { setText(value); return; }
    if (text.toUpperCase() !== value.toUpperCase()) onChange(text.toUpperCase());
  };
  return <div className="settings-color-field"><input type="color" aria-label={label} value={value} onChange={(event) => onChange(event.target.value.toUpperCase())} /><input className="settings-hex-input" aria-label={'输入' + label} value={text} maxLength={7} spellCheck={false} onChange={(event) => setText(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setText(value); event.stopPropagation(); } }} /></div>;
}

function AccentSelect({ value, mode, onChange }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  const choices = [...ACCENT_PRESETS, [NEUTRAL_ACCENT, mode === 'dark' ? '白色' : '黑色（跟随模式）', NEUTRAL_ACCENT]];
  const selected = choices.find(([, , choice]) => choice === value);
  const color = resolveAccentColor(value, mode);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const button = trigger.current;
    const popup = menu.current;
    const scrollArea = root.current.closest('.settings-detail');
    const gap = Number.parseFloat(getComputedStyle(popup).getPropertyValue('--accent-menu-gap'));
    const place = () => {
      const clip = scrollArea?.getBoundingClientRect();
      const anchor = button.getBoundingClientRect();
      const top = Math.max(0, clip?.top ?? 0);
      const bottom = Math.min(window.innerHeight, clip?.bottom ?? window.innerHeight);
      const before = Math.floor(anchor.top - top - gap);
      const after = Math.floor(bottom - anchor.bottom - gap);
      const contentHeight = popup.scrollHeight + popup.offsetHeight - popup.clientHeight;
      const above = after < contentHeight && before > after;
      popup.dataset.placement = above ? 'above' : 'below';
      popup.style.maxHeight = Math.max(0, above ? before : after) + 'px';
    };
    place();
    const selectedRadio = popup.querySelector('input[type="radio"]:checked') || popup.querySelector('input[type="radio"]');
    selectedRadio?.focus({ preventScroll: true });
    const selectedLabel = selectedRadio?.closest('label');
    if (selectedLabel) {
      const row = selectedLabel.getBoundingClientRect();
      const view = popup.getBoundingClientRect();
      if (row.bottom > view.bottom) popup.scrollTop += row.bottom - view.bottom;
      if (row.top < view.top) popup.scrollTop += row.top - view.top;
    }
    scrollArea?.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    const outside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    const keyboard = (event) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard);
    return () => {
      scrollArea?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', keyboard);
    };
  }, [open]);
  // Clicking a radio label can blur the previous control before the label activates its input.
  return <div className="settings-accent-select" ref={root} onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button ref={trigger} type="button" className="settings-accent-trigger" aria-label="强调色" aria-expanded={open} onClick={() => setOpen(!open)}><i style={{ background: color }} /><span>{selected?.[1] || '自定义'}</span><ChevronDown size={16} /></button>
    {open && <div ref={menu} className="settings-accent-menu" role="radiogroup" aria-label="强调色选项">{choices.map(([key, label, choice]) => <label key={key}><input type="radio" name="appearance-accent" value={choice} checked={value === choice} onChange={() => onChange(choice)} /><i style={{ background: resolveAccentColor(choice, mode) }} /><span>{label}</span>{value === choice && <Check size={16} />}</label>)}<div className="settings-accent-custom"><span>自定义</span><ColorField label="自定义强调色" value={color} onChange={onChange} /></div></div>}
  </div>;
}

function AppearanceModes({ value, onChange }) {
  return <div className="settings-mode-choices" role="group" aria-label="外观模式">{[['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([mode, label]) => <button key={mode} type="button" className={'settings-mode-choice ' + (value === mode ? 'selected' : '')} aria-label={label} aria-pressed={value === mode} onClick={() => onChange(mode)}><span className={'settings-mode-preview preview-' + mode} aria-hidden="true"><span className="preview-sidebar"><i /><i /><i /></span><span className="preview-content"><i /><i /><i /><b /></span></span><span>{label}</span></button>)}</div>;
}

function ThemeTransfer({ preferences, resolvedTheme, onPreference }) {
  const [text, setText] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef(null);
  const selectThemeText = (value, message) => {
    setText(value);
    setFeedback(message);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); });
  };
  const exportTheme = () => selectThemeText(themeText(preferences), '主题配置已选中，可复制保存。');
  const copyPalette = async () => {
    const value = themePaletteText(preferences, resolvedTheme);
    setBusy(true);
    try {
      await navigator.clipboard.writeText(value);
      setFeedback('已复制当前配色。');
    } catch {
      selectThemeText(value, '剪贴板不可用，已选中当前配色。');
    } finally { setBusy(false); }
  };
  const importTheme = async () => {
    let update;
    try { update = parseThemeText(text, preferences, resolvedTheme); }
    catch { setFeedback('无法读取主题配置，请粘贴从 Scodex 导出的完整内容。'); return; }
    setBusy(true);
    try { setFeedback(await onPreference(update) ? '主题已应用。' : '主题保存失败。'); }
    finally { setBusy(false); }
  };
  return <details className="settings-theme-transfer">
    <summary>导入和导出主题</summary>
    <label>主题配置<textarea ref={field} aria-label="主题配置" value={text} maxLength={4096} rows={5} spellCheck={false} onChange={event => { setText(event.target.value); setFeedback(''); }} /></label>
    <div className="settings-theme-actions">
      <button type="button" className="secondary-button" onClick={exportTheme} disabled={busy}>导出主题</button>
      <button type="button" className="secondary-button" onClick={copyPalette} disabled={busy}>复制当前配色</button>
      <button type="button" className="secondary-button" onClick={importTheme} disabled={busy || !text.trim()}>应用主题</button>
    </div>
    {feedback && <p className="settings-footnote" role="status">{feedback}</p>}
  </details>;
}

function ContrastRange({ value, onChange }) {
  const [draft, setDraft] = useState(null);
  const edit = useRef(0);
  const submitted = useRef(0);
  const change = event => {
    edit.current += 1;
    setDraft(Number(event.currentTarget.value));
  };
  const commit = async event => {
    const revision = edit.current;
    if (submitted.current === revision) return;
    submitted.current = revision;
    try { await onChange(Number(event.currentTarget.value)); }
    finally { if (edit.current === revision) setDraft(null); }
  };
  const display = draft ?? value;
  return <div className="settings-contrast-control">
    <input type="range" aria-label="对比度" min={0} max={100} value={display} onChange={change}
      onPointerUp={commit} onPointerCancel={commit} onKeyUp={commit} onBlur={commit} />
    <output>{display}</output>
  </div>;
}

function FontVariantSetting({ label, value, onChange }) {
  return <SettingRow label={label}>
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {Object.entries(fontVariants).map(([id, variant]) => <option key={id} value={id}>{variant.label}</option>)}
    </select>
  </SettingRow>;
}

function PixelSizeField({ label, value, min, max, placeholder, onChange }) {
  const [draft, setDraft] = useState(null);
  const commit = () => {
    if (draft === null) return;
    const size = /^[0-9]+$/.test(draft) ? Number(draft) : null;
    if (size !== null && size >= min && size <= max && size !== value) onChange(size);
    setDraft(null);
  };
  return <div className="settings-pixel-size">
    <input type="number" aria-label={label} min={min} max={max} step={1} value={draft ?? value ?? ''} placeholder={placeholder}
      onChange={event => setDraft(event.target.value)} onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === 'Escape') { event.stopPropagation(); setDraft(null); }
      }} />
    <span aria-hidden="true">px</span>
  </div>;
}

function AppearanceSettings({ preferences, resolvedTheme, backdropSupported, onPreference }) {
  const [localFonts, setLocalFonts] = useState([]);
  useEffect(() => {
    let active = true;
    window.scodex?.listLocalFonts?.().then(fonts => { if (active) setLocalFonts(fonts); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const localOptions = useMemo(() => {
    const seen = new Set(FONT_FAMILIES.map(([name]) => name.toLowerCase()));
    const seenCode = new Set(codeFonts.map(([name]) => name.toLowerCase()));
    const ui = [], code = [];
    for (const { family, monospace } of localFonts) {
      const key = family.toLowerCase();
      if (!seen.has(key)) { seen.add(key); ui.push([family, family]); }
      if (monospace && !seenCode.has(key)) { seenCode.add(key); code.push([family, family]); }
    }
    const sorted = (a, b) => a[1].localeCompare(b[1]);
    return { ui: [...FONT_FAMILIES, ...ui.sort(sorted)], code: [...codeFonts, ...code.sort(sorted)] };
  }, [localFonts]);
  const theme = visualTheme(activeTheme(preferences, resolvedTheme), resolvedTheme);
  const presetOptions = appearancePresetOptions(resolvedTheme).filter(([id]) => id !== 'scodex');
  const selectedPresetUnavailable = theme.resolvedPreset && theme.resolvedPreset !== theme.appearancePreset;
  const separate = preferences.separateThemePalettes === true;
  const advancedOpen = preferences.appearanceAdvancedOpen !== false;
  const updatePalette = patch => onPreference(separate ? { themePalettes: { [resolvedTheme]: patch } } : patch);
  const updateTheme = (key, value) => updatePalette({ [key]: value });
  const updateColor = (key, value) => updatePalette(theme.resolvedPreset
    ? { appearancePresetColors: { [key]: value } } : { [key]: value });
  const presetFontLabel = font => font.startsWith('ui-monospace') ? '等宽' : font.split(',')[0].replaceAll('"', '');
  const fontSelect = (key, label, options) => {
    const preset = theme.presetFonts?.[key];
    const value = activePresetFont(theme, key) ? 'preset' : theme[key];
    return <select aria-label={label} value={value}
      onChange={event => preset
        ? updatePalette({ appearancePresetFonts: { [key]: event.target.value === 'preset' ? null : event.target.value } })
        : updateTheme(key, event.target.value)}>
      {preset && <option value="preset">跟随主题（{presetFontLabel(preset)}）</option>}
      {options.map(([value, name]) => <option key={value} value={value}>{value === 'system' ? '系统默认' : key === 'codeFontFamily' && value === 'default' ? '默认等宽' : name}</option>)}
      {value && value !== 'preset' && !options.some(([name]) => name === value) && <option value={value}>{value}</option>}
    </select>;
  };
  const presetUi = activePresetFont(theme, 'fontFamily');
  const themeBackdrop = resolveWindowBackdrop({ ...theme, windowBackdrop: 'theme' }, resolvedTheme, backdropSupported);
  const themeLabel = resolvedTheme === 'dark' ? '深色' : '浅色';
  const background = theme.backgroundColor || (resolvedTheme === 'dark' ? '#15191A' : '#F5F7F6');
  const foreground = theme.foregroundColor || (resolvedTheme === 'dark' ? '#E5EBE8' : '#1B2825');
  return <>
    <SettingsGroup title="视觉风格">
      <SettingRow label="模式" description="跟随系统，或固定使用浅色、深色外观。"><AppearanceModes value={preferences.themeMode} onChange={themeMode => onPreference({ themeMode })} /></SettingRow>
      <SettingRow label="主题" description="高对比主题加深文字和控件之间的边界。"><select aria-label="主题" value={preferences.themeStyle} onChange={event => onPreference({ themeStyle: event.target.value })}><option value="standard">标准</option><option value="high-contrast">高对比</option></select></SettingRow>
      <SettingRow label="主题预设" description={selectedPresetUnavailable ? '该预设不支持当前模式，暂用 ChatGPT 配色。' : '应用配色、字体与窗口材质。自定义配色可导出保存，随时恢复。'}>
        <select aria-label="主题预设" value={theme.appearancePreset} onChange={event => updatePalette({ appearancePreset: event.target.value, appearancePresetColors: null, appearancePresetFonts: null })}>
          <option value="scodex">Scodex（默认）</option>
          {selectedPresetUnavailable && <option value={theme.appearancePreset} disabled>{appearancePresetLabel(theme.appearancePreset)}（当前模式不可用）</option>}
          <optgroup label="更多配色">{presetOptions.filter(([id]) => id !== 'scodex').map(([id, label]) => <option key={id} value={id}>{label}</option>)}</optgroup>
        </select>
      </SettingRow>
      <SettingRow label="代码主题" description="用于聊天代码块、编辑器和差异视图。">
        <select aria-label="代码主题" value={theme.codeTheme} onChange={event => updateTheme('codeTheme', event.target.value)}>
          {codeThemeOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </SettingRow>
      <SettingRow label="强调色"><AccentSelect key={'accent-' + resolvedTheme} mode={resolvedTheme} value={theme.accentColor} onChange={value => updateColor('accentColor', value)} /></SettingRow>
      <SettingRow label="背景" description="更改工作台表面背景色。"><ColorField key={'background-' + resolvedTheme} label="背景颜色" value={background} onChange={value => updateColor('backgroundColor', value)} /></SettingRow>
      <SettingRow label="前景" description="更改主要文字颜色。"><ColorField key={'foreground-' + resolvedTheme} label="前景颜色" value={foreground} onChange={value => updateColor('foregroundColor', value)} /></SettingRow>
      <SettingRow label="字体" description="界面字体用于工作区控件，内容字体用于聊天正文和输入框，等宽字体用于代码与终端。缺少字形时按字体栈顺序回退。">{fontSelect('fontFamily', '界面字体', localOptions.ui)}</SettingRow>
    </SettingsGroup>
    <ThemeTransfer preferences={preferences} resolvedTheme={resolvedTheme} onPreference={onPreference} />
    <section className="settings-section settings-appearance-advanced">
      <h2><button type="button" className="settings-appearance-toggle" aria-expanded={advancedOpen} aria-controls="appearance-advanced-options" onClick={() => onPreference({ appearanceAdvancedOpen: !advancedOpen })}><ChevronDown size={16} aria-hidden="true" />高级</button></h2>
      <div id="appearance-advanced-options" hidden={!advancedOpen}>
        <SettingsGroup title="显示">
          <SettingRow label="独立明暗主题" description={separate ? `正在调整${themeLabel}主题。切换模式可调整另一套设置。` : '浅色和深色共用配色、侧栏和字体。'}><Switch label="独立明暗主题" checked={separate} onChange={separateThemePalettes => onPreference({ separateThemePalettes })} /></SettingRow>
          <SettingRow label="半透明侧栏" description="让工作台侧栏透出当前主题的背景色。"><Switch label="半透明侧栏" checked={theme.translucentSidebar} onChange={value => updateTheme('translucentSidebar', value)} /></SettingRow>
          <SettingRow label="窗口材质" description={backdropSupported ? '适用于主工作台和分离窗口。' : '本机不支持原生 Mica，使用纯色背景。'}>
            <select aria-label="窗口材质" value={theme.windowBackdrop} onChange={event => updateTheme('windowBackdrop', event.target.value)}>
              <option value="theme">跟随主题（{themeBackdrop === 'mica' ? 'Mica 云母' : '纯色'}）</option>
              <option value="mica" disabled={!backdropSupported}>Mica 云母</option>
              <option value="solid">纯色</option>
            </select>
          </SettingRow>
          <SettingRow label="对比度" description="调整次要文字和边框的深浅。"><ContrastRange key={resolvedTheme + separate} value={theme.contrast} onChange={value => updateColor('contrast', value)} /></SettingRow>
          <SettingRow label="减少动态效果"><select aria-label="减少动态效果" value={preferences.reduceMotion || 'system'} onChange={event => onPreference({ reduceMotion: event.target.value })}><option value="system">跟随系统</option><option value="on">始终减少</option><option value="off">使用标准动效</option></select></SettingRow>
        </SettingsGroup>
        <SettingsGroup title="字体和阅读">
          <FontVariantSetting label="界面字体样式" value={theme.fontVariant} onChange={value => updateTheme('fontVariant', value)} />
          <SettingRow label="界面字号" description="统一调整导航、设置、工具与辅助文字的大小，保留各内容层级。">
            <select aria-label="字体大小" value={preferences.fontSize} onChange={event => onPreference({ fontSize: Number(event.target.value) })}>
              <option value={14}>紧凑 · 14</option><option value={16}>标准 · 16</option><option value={18}>大字 · 18</option><option value={20}>更大 · 20</option>
              {![14, 16, 18, 20].includes(preferences.fontSize) && <option value={preferences.fontSize}>{preferences.fontSize} 像素</option>}
            </select>
            <PixelSizeField label="输入界面字号（像素）" value={preferences.fontSize} min={uiFontSizeRange.min} max={uiFontSizeRange.max}
              onChange={fontSize => onPreference({ fontSize })} />
          </SettingRow>
          <SettingRow label="内容字体" description="适用于聊天正文和输入框。">
            {fontSelect('contentFontFamily', '内容字体', [['inherit', '跟随界面字体'], ...localOptions.ui])}
          </SettingRow>
          <FontVariantSetting label="内容字体样式" value={theme.contentFontVariant} onChange={value => updateTheme('contentFontVariant', value)} />
          <SettingRow label="聊天输入字号" description="单独控制编辑区文字，便于长消息输入。"><select aria-label="聊天输入字号" value={preferences.chatInputFontSize ?? appearanceDefaults.chatInputFontSize} onChange={event => onPreference({ chatInputFontSize: Number(event.target.value) })}>{[12, 13, 14, 15, 16, 18, 20].map(size => <option key={size} value={size}>{size} 像素</option>)}</select></SettingRow>
          <SettingRow label="聊天输出字号" description="单独控制回复正文，代码、状态和说明文字保持清楚的层级。"><select aria-label="聊天输出字号" value={preferences.chatOutputFontSize ?? appearanceDefaults.chatOutputFontSize} onChange={event => onPreference({ chatOutputFontSize: Number(event.target.value) })}>{[12, 13, 14, 15, 16, 18, 20].map(size => <option key={size} value={size}>{size} 像素</option>)}</select></SettingRow>
          <SettingRow label="等宽字体" description="用于编辑器、代码块、终端和差异视图。">{fontSelect('codeFontFamily', '等宽字体', localOptions.code)}</SettingRow>
          <FontVariantSetting label="代码字体样式" value={theme.codeFontVariant} onChange={value => updateTheme('codeFontVariant', value)} />
          <SettingRow label="代码字号">
            <select aria-label="代码字号" value={preferences.codeFontSize ?? ''} onChange={event => onPreference({ codeFontSize: event.target.value ? Number(event.target.value) : null })}>
              <option value="">默认</option>{codeSizes.map(size => <option key={size} value={size}>{size} 像素</option>)}
            </select>
            <PixelSizeField label="输入代码字号（像素）" value={preferences.codeFontSize} min={codeSizes[0]} max={codeSizes.at(-1)} placeholder="默认"
              onChange={codeFontSize => onPreference({ codeFontSize })} />
          </SettingRow>
          <SettingRow label="恢复默认字体" description={separate ? `只恢复${themeLabel}主题的字体与字形样式，保留字号、配色和其他设置。` : '恢复共用的字体与字形样式，保留字号、配色和其他设置。'}>
            <button className="secondary-button" type="button" onClick={() => updatePalette(restoreChatGptFonts(theme))}>恢复默认字体</button>
          </SettingRow>
          <SettingRow label="差异行标记" description="为新增和删除的行显示侧边色条。"><Switch label="差异行标记" checked={preferences.diffIndicators} onChange={diffIndicators => onPreference({ diffIndicators })} /></SettingRow>
          <SettingRow label="颜色差异标记" description="在新增行和删除行上显示不同的底色。"><Switch label="颜色差异标记" checked={preferences.diffColors !== false} onChange={diffColors => onPreference({ diffColors })} /></SettingRow>
          <SettingRow label="加号/减号差异标记" description="显示新增行和删除行的行首符号。"><Switch label="加号/减号差异标记" checked={preferences.diffSigns !== false} onChange={diffSigns => onPreference({ diffSigns })} /></SettingRow>
          <SettingRow label="手形光标" description="悬停在按钮、链接和菜单项上时显示手形光标。"><Switch label="手形光标" checked={preferences.pointerCursor !== false} onChange={pointerCursor => onPreference({ pointerCursor })} /></SettingRow>
          <SettingRow label="拼写检查" description="在聊天输入框中使用系统语言的拼写检查。"><Switch label="拼写检查" checked={preferences.chatSpellCheck !== false} onChange={chatSpellCheck => onPreference({ chatSpellCheck })} /></SettingRow>
        </SettingsGroup>
        <div className="settings-font-preview"><span>字体预览</span><h2>让每一次阅读，都更清楚。</h2><p>{presetUi ? presetFontLabel(presetUi) : theme.fontFamily === 'system' ? '系统字体' : theme.fontFamily} · Scodex 工作台</p><p className="settings-content-font-preview">今天的计划、代码与数据，都在这里。0123456789</p><code><HighlightedCode text={'const workspace = "Scodex";'} language="js" /></code></div>
      </div>
    </section>
    <button className="settings-reset-button" type="button" onClick={() => onPreference(appearanceDefaults)}><RotateCcw size={16} />重置为默认设置</button>
  </>;
}

function SupabaseSyncSettings({ appState, chatBusy, onSaved, onOpen, onSync, syncStatus }) {
  const current = appState?.supabaseSync;
  const connected = Boolean(current?.enabled);
  const [pairing, setPairing] = useState('');
  const [working, setWorking] = useState('');
  const [status, setStatus] = useState(null);

  const perform = async (operation, action) => {
    setWorking(operation);
    setStatus(null);
    try {
      await action();
    } catch (error) {
      setStatus({ type: 'error', text: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') });
    } finally { setWorking(''); }
  };
  const open = (register) => perform('open', async () => {
    await onOpen({ register, pairing: pairing.trim() });
    setPairing('');
  });
  const disconnect = () => perform('disconnect', async () => {
    onSaved(await window.scodex.disconnectSupabaseSync());
    setStatus({ type: 'ok', text: '已切换到本机模式。' });
  });
  const copyPairing = () => perform('copy', async () => {
    await window.scodex.copySupabaseSyncPairing();
    setStatus({ type: 'ok', text: '同步口令已复制。' });
  });

  return <>
    <SettingsGroup title="Supabase 应用同步">
      <SettingRow label={connected ? '云同步已启用' : '仅使用本机'} description={connected
        ? '自动同步聊天和可同步的偏好，冲突以本机为准。'
        : '聊天、草稿和设置自动保存到本机。要跨设备同步，请连接 Supabase。'}>
        {connected
          ? <button className="secondary-button" type="button" disabled={working !== '' || chatBusy} onClick={disconnect}>仅使用本机</button>
          : <div className="setting-actions">
            <button className="secondary-button" type="button" disabled={working !== ''} onClick={() => open(true)}>注册 Supabase</button>
            <button className="primary-button" type="button" disabled={working !== ''} onClick={() => open(false)}>登录 Supabase</button>
          </div>}
      </SettingRow>
      {!connected && <SettingRow label="已有同步口令（可选）" description="连接另一台设备时，可在登录前粘贴原设备生成的口令。">
        <input className="integration-prefix" aria-label="已有同步口令" type="password" autoComplete="off" spellCheck={false}
          maxLength={16384} value={pairing} disabled={working !== ''} onChange={event => setPairing(event.target.value)} />
      </SettingRow>}
      {connected && <>
        <SettingRow label="Supabase 项目地址" description={current.projectUrl} />
        <SettingRow label="连接其他设备" description="同步口令可访问此同步空间，请仅在自己的设备之间传递。">
          <button className="secondary-button" type="button" disabled={working !== '' || !current.hasSyncSecret} onClick={copyPairing}><Clipboard size={16} />复制同步口令</button>
        </SettingRow>
        <SettingRow label="手动同步" description={'远端版本 ' + current.version + '。'}>
          <button className="secondary-button" type="button" disabled={working !== '' || chatBusy} onClick={() => perform('sync', onSync)}>
            <RefreshCw size={16} />{working === 'sync' ? '同步中…' : '立即同步'}
          </button>
        </SettingRow>
      </>}
    </SettingsGroup>
    {(status || syncStatus) && <section className="settings-config-status" aria-live="polite">
      {status && <p className={status.type === 'error' ? 'settings-agent-error' : ''} role={status.type === 'error' ? 'alert' : 'status'}>{status.text}</p>}
      {syncStatus && syncStatus.text !== status?.text && <p className={syncStatus.type === 'error' ? 'settings-agent-error' : ''} role={syncStatus.type === 'error' ? 'alert' : 'status'}>{syncStatus.text}</p>}
    </section>}
  </>;
}

function MemoryLabel({ children, explanation, below = false }) {
  const id = useId();
  return <span className="memory-label" data-tooltip-below={below || undefined}>
    {children}
    <button type="button" className="memory-info" aria-label={children + '说明'} aria-describedby={id}><Info size={13} aria-hidden="true" /></button>
    <span className="memory-tooltip" role="tooltip" id={id}>{explanation}</span>
  </span>;
}

function LearningMemoryUse({ preferences, onPreference }) {
  const enabled = preferences.useLearningMemory !== false;
  const learn = preferences.learnFromChats === true;
  return <SettingsGroup title="本地学习选项">
    <SettingRow label="从聊天中生成学习记忆">
      <Switch label="从聊天中生成学习记忆" checked={enabled && learn} disabled={!enabled} onChange={learnFromChats => onPreference({ learnFromChats })} />
    </SettingRow>
    <SettingRow label="允许从使用工具的聊天中生成记忆">
      <Switch label="允许从使用工具的聊天中生成记忆" checked={enabled && learn && preferences.learnFromToolChats === true} disabled={!enabled || !learn} onChange={learnFromToolChats => onPreference({ learnFromToolChats })} />
    </SettingRow>
  </SettingsGroup>;
}

function PersonalizationMemoryDelete({ chatBusy }) {
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    window.scodex.getLearningMemory().then(memory => { if (current) setCount(memory.entries?.length || 0); }).catch(() => {});
    return () => { current = false; };
  }, [chatBusy]);
  const clear = async () => {
    if (!window.confirm('清空全部学习记忆？')) return;
    setBusy(true); setError('');
    try { const memory = await window.scodex.clearLearningMemory(); setCount(memory.entries?.length || 0); }
    catch (cause) { setError(String(cause?.message || cause)); }
    finally { setBusy(false); }
  };
  return <SettingsGroup title="本机记忆管理">
    <SettingRow label="删除本机学习记忆"><button type="button" aria-label="删除本机学习记忆" className="secondary-button" disabled={busy || chatBusy || !count} onClick={clear}>删除</button></SettingRow>
    {error && <p className="settings-agent-error" role="alert">{error}</p>}
  </SettingsGroup>;
}

function LearningMemoryPanel({ appState, currentChat, chatBusy, preferences, onPreference, onRefreshSkills }) {
  const [memory, setMemory] = useState(appState?.learningMemory || { entries: [], sync: { enabled: true, status: 'never' } });
  const [kind, setKind] = useState('preference');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [skillState, setSkillState] = useState(appState?.learningSkills || { sources: [], recycle: [], generated: [], auto: { enabled: true }, recentRuns: [] });
  const [skillWorking, setSkillWorking] = useState(false);
  const [skillError, setSkillError] = useState('');
  const [skillNotice, setSkillNotice] = useState('');
  const [clearPreview, setClearPreview] = useState(null);
  const [clearSelection, setClearSelection] = useState([]);
  const [restoreSelection, setRestoreSelection] = useState([]);
  const currentProjectId = currentChat ? currentChat.projectId || '' : appState?.activeProjectId || '';
  const currentProjectName = appState?.projects?.find(project => project.id === currentProjectId)?.name;
  const currentProjectRef = useRef(currentProjectId);
  currentProjectRef.current = currentProjectId;
  useEffect(() => { if (appState?.learningMemory) setMemory(appState.learningMemory); }, [appState?.learningMemory]);
  useEffect(() => { window.scodex.getLearningMemory().then(setMemory).catch(() => {}); }, []);
  useEffect(() => {
    setClearPreview(null); setClearSelection([]); setRestoreSelection([]); setSkillError(''); setSkillNotice('');
    if (!currentProjectId) { setSkillState({ sources: [], recycle: [], generated: [], auto: { enabled: true }, recentRuns: [] }); return undefined; }
    let current = true;
    window.scodex.getLearningSkillGeneration(currentProjectId).then(value => { if (current) setSkillState(value); })
      .catch(cause => { if (current) setSkillError(String(cause?.message || cause)); });
    return () => { current = false; };
  }, [currentProjectId]);
  useEffect(() => window.scodex.onLearningSkillGenerationChanged(event => {
    if (event?.projectId !== currentProjectRef.current) return;
    window.scodex.getLearningSkillGeneration(event.projectId).then(value => {
      if (currentProjectRef.current === event.projectId) setSkillState(value);
    }).catch(() => {});
  }), []);
  const run = async (operation, success = '') => {
    setWorking(true); setError(''); setNotice('');
    try { const next = await operation(); if (next) setMemory(next); if (success) setNotice(typeof success === 'function' ? success(next) : success); return next; }
    catch (cause) { setError(String(cause?.message || cause)); return null; }
    finally { setWorking(false); }
  };
  const save = () => {
    const value = text.trim();
    if (!value) { setError('请先填写要记住的内容。'); return; }
    const operation = editing
      ? window.scodex.editLearningMemory({ id: editing, kind, text: value })
      : window.scodex.addLearningMemory({ kind, text: value });
    return run(() => operation, editing ? '记忆已更新。' : '记忆已保存。').then(next => { if (next) { setText(''); setEditing(''); } });
  };
  const startEdit = (entry) => { setEditing(entry.id); setKind(entry.kind); setText(entry.text); setError(''); setNotice(''); };
  const sync = () => run(() => window.scodex.syncLearningMemory(), result => ({
    synced: '云端记忆已同步。', unchanged: '云端记忆已是最新状态。', failed: '同步失败，本地记录已保留。', pending: '同步时内容有变动，请稍后重试。',
  })[result.status] || '云端同步未执行。');
  const importCloud = () => run(() => window.scodex.importCloudLearningMemory(), result => ({
    imported: '已导入并合并云端记忆，未上传本地记录。', unchanged: '没有需要新增的云端记忆。', empty: '云端还没有可导入的记忆。',
  })[result.status]);
  const runSkillAction = async (operation, message) => {
    const projectId = currentProjectId;
    if (!projectId) return;
    setSkillWorking(true); setSkillError(''); setSkillNotice('');
    try {
      const result = await operation(projectId);
      const snapshot = result?.snapshot || result;
      if (currentProjectRef.current !== projectId) return result;
      if (snapshot?.sources && snapshot?.recycle) setSkillState(snapshot);
      if (result?.status === 'generated') {
        setSkillNotice(`已生成「${result.generated.name}」。本次使用 ${result.movedToRecovery} 条来源，${result.remainingSources} 条仍待整理。`);
        await onRefreshSkills?.({ notify: false });
      } else if (typeof message === 'function') setSkillNotice(message(result));
      else if (message) setSkillNotice(message);
      return result;
    } catch (cause) {
      if (currentProjectRef.current === projectId) setSkillError(String(cause?.message || cause));
      return null;
    } finally { setSkillWorking(false); }
  };
  const previewSourceClear = async () => {
    const projectId = currentProjectId;
    if (!projectId) return;
    setSkillWorking(true); setSkillError(''); setSkillNotice('');
    try {
      const preview = await window.scodex.previewLearningSkillClear(projectId);
      if (currentProjectRef.current === projectId) { setClearPreview(preview); setClearSelection(preview.ids); }
    } catch (cause) { setSkillError(String(cause?.message || cause)); }
    finally { setSkillWorking(false); }
  };
  const clearSelectedSources = () => runSkillAction(projectId => window.scodex.clearLearningSkillSources({ projectId, ids: clearSelection }), result => {
    setClearPreview(null); setClearSelection([]);
    return `已把 ${clearSelection.length} 条来源移入七天恢复区。`;
  });
  const restoreSelectedSources = () => runSkillAction(projectId => window.scodex.restoreLearningSkillSources({ projectId, ids: restoreSelection }), result => {
    const restored = restoreSelection.length; setRestoreSelection([]); return `已恢复 ${restored} 条来源。`;
  });
  const isShared = entry => !Object.hasOwn(entry, 'projectId');
  const entries = (memory.entries || []).filter(entry => isShared(entry) || entry.projectId === currentProjectId);
  const latestTurn = currentChat?.messages?.findLast(message => message.role === 'assistant' && !message.contextAction);
  const references = (latestTurn?.memoryReferenceIds || []).map(id => entries.find(entry => entry.id === id)).filter(Boolean);
  const origin = entry => isShared(entry) ? '个人记忆 · 所有对话' : [
    entry.skillId ? '本机技能经验' : '聊天中记录', currentProjectName || '独立对话',
  ].join(' · ');
  const syncLabel = { never: '尚未同步', pending: '同步中或待重试', synced: '已同步', failed: '同步失败，已保留本地记录' }[memory.sync?.status] || '尚未同步';
  return <div className="learning-memory-settings">
    <section className="settings-row-group learning-memory-card" aria-label="记忆设置">
      <SettingRow label={<MemoryLabel below explanation="对已配置的 GitHub 仓库同步加密记忆。开启后可手动同步或导入，退出工作台时不会自动上传。">云端记忆</MemoryLabel>}
        description="同步可共享的偏好和手工整理的记忆。项目技能经验仅保留在本机。">
        <Switch label="云端记忆" checked={memory.sync?.enabled === true} disabled={working} onChange={enabled => run(() => window.scodex.configureLearningMemory({ enabled }), enabled ? '已开启手动云端记忆。' : '已关闭云端记忆。')} />
      </SettingRow>
      <SettingRow label={<MemoryLabel explanation="在本机加密保存用户偏好和项目约定，相关内容可供后续任务参考。自动记录可在下方单独设置；已安装技能仍在 SKILL 技能页管理。">本地记忆与技能</MemoryLabel>}
        description="在后续任务中参考已保存的本机偏好和项目约定。">
        <Switch label="本地记忆与技能" checked={preferences.useLearningMemory !== false} disabled={working || chatBusy} onChange={useLearningMemory => onPreference({ useLearningMemory })} />
      </SettingRow>
      <SettingRow label="使用随附本机模型"
        description={appState?.localModelActive ? '当前使用本机模型。匹配的技能经验仅在本机复用；显式本机模式不可用时，不会自动改用线上模型。'
          : appState?.localModelAvailable ? '切到本机模型后可复用匹配的本机技能经验，不改写原模型配置。' : '尚未找到本机模型文件。技能仍可读取和执行，但本机经验不会发送给外部模型。'}>
        <Switch label="使用随附本机模型" checked={preferences.preferLocalModel === true} disabled={working || chatBusy || (!appState?.localModelAvailable && !preferences.preferLocalModel)}
          onChange={preferLocalModel => onPreference({ preferLocalModel })} />
      </SettingRow>
    </section>
    <section className="learning-skill-generation-card" aria-label="项目学习技能">
      <div className="learning-skill-generation-heading">
        <div><strong>项目学习技能</strong><p>{currentProjectName ? `仅使用「${currentProjectName}」中成功保存的上下文压缩摘要和归档聊天。` : '选择一个项目后，可整理该项目的压缩摘要和归档聊天。'}</p></div>
        <span className="learning-skill-count">{skillState.sources?.length || 0} 条待整理</span>
      </div>
      <div className="learning-skill-generation-auto">
        <div><strong>每日空闲时自动生成</strong><p>仅对当前项目生效。设备空闲五分钟后检查，每 24 小时最多尝试一次。只使用随附本机模型，缺少模型时跳过并保留来源。</p></div>
        <Switch label="每日空闲时自动生成项目 Skill" checked={skillState.auto?.enabled === true} disabled={!currentProjectId || skillWorking || chatBusy}
          onChange={enabled => runSkillAction(projectId => window.scodex.configureLearningSkillGeneration({ autoEnabled: enabled, projectId }), enabled ? '已启用每日本机生成。' : '已暂停每日自动生成。')} />
      </div>
      <div className="learning-skill-generation-actions">
        <button className="primary-button" type="button" disabled={!currentProjectId || skillWorking || chatBusy || !skillState.sources?.length || appState?.localModelAvailable !== true}
          onClick={() => runSkillAction(projectId => window.scodex.generateLearningSkill({ projectId, provider: 'local' }))}>立即用本机模型生成</button>
        <button className="secondary-button" type="button" disabled={!currentProjectId || skillWorking || chatBusy || !skillState.sources?.length
          || preferences.skillsEnabled === false || !appState?.cloudConnection?.hasCredential || !appState?.cloudConnection?.model}
          title={preferences.skillsEnabled === false ? '请先启用技能' : undefined}
          onClick={() => runSkillAction(projectId => window.scodex.generateLearningSkill({ projectId, provider: 'online' }))}>在线模型仅本次生成…</button>
        <button className="secondary-button" type="button" disabled={!currentProjectId || skillWorking || chatBusy || !skillState.sources?.length}
          onClick={previewSourceClear}>预览手动清理</button>
      </div>
      {!appState?.localModelAvailable && <p className="learning-skill-model-note">当前未发现随附本机模型。自动生成会跳过，手动生成可在本次明确同意后使用线上模型。</p>}
      {skillState.auto?.lastRunAt && <p className="learning-skill-model-note">本项目最近一次自动尝试：{new Date(skillState.auto.lastRunAt).toLocaleString('zh-CN')}。可在“最近生成记录”中查看结果。</p>}
      {skillState.storageError && <p className="settings-agent-error" role="alert">{skillState.storageError}</p>}
      {skillError && <p className="settings-agent-error" role="alert">{skillError}</p>}
      {skillNotice && <p className="learning-memory-status" role="status">{skillNotice}</p>}
      {Boolean(skillState.sources?.length) && <div className="learning-skill-source-list" aria-label="待整理来源">
        {skillState.sources.slice(-12).reverse().map(source => <article key={source.id}><span>{source.kind === 'checkpoint' ? '压缩摘要' : '归档聊天'}</span><strong>{source.title}</strong><p>{source.excerpt}</p></article>)}
        {skillState.sources.length > 12 && <p className="learning-skill-model-note">显示最近 12 条，共 {skillState.sources.length} 条待整理。</p>}
      </div>}
      {clearPreview && <div className="learning-skill-clear-preview" aria-label="手动清理预览">
        <div><strong>将移入七天恢复区</strong><small>{clearPreview.ids.length} 条来源。不会删除聊天、压缩检查点、附件、手工记忆或已生成的 Skill。</small></div>
        <label><input type="checkbox" checked={clearSelection.length === clearPreview.ids.length} onChange={event => setClearSelection(event.target.checked ? clearPreview.ids : [])} />全选</label>
        <div className="learning-skill-source-list learning-skill-select-list">
          {clearPreview.sources.map(source => <label key={source.id}><input type="checkbox" checked={clearSelection.includes(source.id)} onChange={event => setClearSelection(current => event.target.checked ? [...current, source.id] : current.filter(id => id !== source.id))} />
            <span>{source.kind === 'checkpoint' ? '压缩摘要' : '归档聊天'} · {source.title}<small>{source.excerpt}</small></span></label>)}
        </div>
        <div className="learning-skill-generation-actions"><button className="secondary-button" type="button" disabled={skillWorking} onClick={() => { setClearPreview(null); setClearSelection([]); }}>取消</button>
          <button className="secondary-button" type="button" disabled={skillWorking || !clearSelection.length} onClick={clearSelectedSources}>移入恢复区</button></div>
      </div>}
      {skillState.generated?.length > 0 && <div className="learning-skill-generated-list" aria-label="已生成的项目技能">
        <strong>已生成</strong>{skillState.generated.slice(0, 8).map(skill => <article key={skill.id}><span>{skill.name}</span><small>{skill.description}</small><small>{skill.sourceCount} 条来源 · {new Date(skill.createdAt).toLocaleDateString('zh-CN')} · 自动调用关闭</small></article>)}
      </div>}
      {skillState.recycle?.length > 0 && <div className="learning-skill-recovery" aria-label="七天来源恢复区">
        <div className="learning-skill-recovery-heading"><strong>七天恢复区（{skillState.recycle.length}）</strong><button type="button" className="secondary-button" disabled={skillWorking || !restoreSelection.length} onClick={restoreSelectedSources}>恢复所选</button></div>
        {skillState.recycle.map(source => <label key={source.id}><input type="checkbox" checked={restoreSelection.includes(source.id)} onChange={event => setRestoreSelection(current => event.target.checked ? [...current, source.id] : current.filter(id => id !== source.id))} />
          <span>{source.reason === 'generated' ? '已生成 Skill' : '手动清理'} · {source.title}<small>到期：{new Date(source.expiresAt).toLocaleString('zh-CN')}</small></span></label>)}
      </div>}
      {skillState.recentRuns?.length > 0 && <details className="learning-skill-run-history"><summary>最近生成记录</summary>
        {skillState.recentRuns.slice(0, 5).map((run, index) => <p key={run.at + index}>{run.mode === 'auto' ? '自动' : '手动'} · {run.provider === 'online' ? '线上模型' : '本机模型'} · {run.status === 'succeeded' ? '已完成' : run.status === 'skipped' ? '已跳过' : '未完成'} · {new Date(run.at).toLocaleString('zh-CN')}{run.message ? ` · ${run.message}` : ''}</p>)}
      </details>}
    </section>
    <SettingsGroup title="本轮引用">
      {references.length ? <ul aria-label="本轮引用的记忆" className="settings-evidence-list">{references.map(entry => <li key={entry.id}>
        <small>{origin(entry)}</small><p>{entry.text}</p>
      </li>)}</ul> : <p className="settings-empty-note">当前对话的最近一轮没有可显示的记忆引用。</p>}
    </SettingsGroup>
    <section className="settings-row-group learning-memory-card" aria-label="管理云端记忆">
      <SettingRow label="管理云端记忆" description="从云端读取并合并可解密的记忆；导入不会上传本地记录。">
        <button className="secondary-button memory-import-button" type="button" disabled={working || chatBusy} onClick={importCloud}>导入</button>
      </SettingRow>
    </section>
    {error && <p className="settings-agent-error" role="alert">{error}</p>}{notice && <p className="learning-memory-status" role="status">{notice}</p>}
    <details className="learning-memory-details">
    <summary>查看和编辑记忆</summary>
    <LearningMemoryUse preferences={preferences} onPreference={onPreference} />
    <SettingsGroup title="记录学习内容">
      <SettingRow label="记忆类型" description="只保存你明确整理的偏好、纠正和经验摘要。"><select aria-label="学习记忆类型" value={kind} disabled={working} onChange={(event) => setKind(event.target.value)}><option value="preference">用户偏好</option><option value="correction">用户纠正</option><option value="lesson">经验摘要</option></select></SettingRow>
      <SettingRow label={editing ? '编辑记忆' : '新增记忆'} description="不会保存完整聊天、密钥、令牌、私密配置或本机路径。"><textarea aria-label="学习记忆内容" maxLength={2000} value={text} disabled={working} onChange={(event) => setText(event.target.value)} placeholder="例如：回答消息中的重试应直接撤回失败版本，不打开编辑框。" /></SettingRow>
      <SettingRow label={editing ? '保存修改' : '保存记忆'}><div className="learning-memory-actions"><button className="primary-button" type="button" disabled={working || chatBusy || !text.trim()} onClick={save}>{editing ? '保存修改' : '保存记忆'}</button>{editing && <button className="secondary-button" type="button" disabled={working} onClick={() => { setEditing(''); setText(''); }}>取消</button>}</div></SettingRow>
    </SettingsGroup>
    <SettingsGroup title={`当前范围的记忆（${entries.length}）`}>
      {entries.length ? <div className="learning-memory-list">{entries.map(entry => <article className="learning-memory-item" key={entry.id}><div><span className="learning-memory-kind">{{ preference: '偏好', correction: '纠正', lesson: '经验' }[entry.kind] || entry.kind}</span><p>{entry.text}</p><small>{origin(entry)}</small>{entry.skillId && <small>{entry.verification?.invalidatedAt ? '已标为失效' : entry.verification?.proofVersion !== 2 ? '旧证据，需重新验证' : '只限匹配的项目和技能版本；验证结果有效期 180 天'}</small>}</div><div className="learning-memory-item-actions">{entry.skillId && !entry.verification?.invalidatedAt && <button className="secondary-button" type="button" disabled={working} onClick={() => run(() => window.scodex.invalidateSkillLesson(entry.id), '已标为失效，不再自动复用。')}>标为失效</button>}<button className="icon-button small" type="button" aria-label="编辑学习记忆" disabled={working} onClick={() => startEdit(entry)}><Clipboard size={15} /></button><button className="icon-button small" type="button" aria-label="删除学习记忆" disabled={working || chatBusy} onClick={() => run(() => window.scodex.removeLearningMemory(entry.id), '记忆已删除。')}><X size={15} /></button></div></article>)}</div> : <p className="settings-empty-note">还没有保存的学习记忆。</p>}
      <SettingRow label="清空全部记忆" description="清空操作会记录删除标记，下次手动同步时同步到 GitHub。"><button className="secondary-button" type="button" disabled={working || chatBusy || !memory.entries?.length} onClick={() => { if (window.confirm('清空全部学习记忆？')) run(() => window.scodex.clearLearningMemory(), '学习记忆已清空。'); }}>清空全部</button></SettingRow>
    </SettingsGroup>
    <SettingsGroup title="云端同步状态">
      <SettingRow label="最近同步状态" description={memory.sync?.lastError ? `错误类别：${memory.sync.lastError}` : 'GitHub 只保存加密的结构化记忆文件。'}><span className={'settings-value ' + (memory.sync?.status === 'failed' ? 'settings-error-value' : '')}>{syncLabel}</span></SettingRow>
      <SettingRow label="立即同步"><button className="secondary-button" type="button" disabled={working || chatBusy || memory.sync?.enabled !== true} onClick={sync}><RefreshCw size={16} />立即同步</button></SettingRow>
    </SettingsGroup>
    <p className="settings-footnote">学习记忆只作为相关任务的普通参考，不会覆盖当前用户指令、AGENTS.md 规则或安全边界；程序不会根据记忆修改自身源码。</p>
    </details>
  </div>;
}

function LicenseDialog({ onClose }) {
  const dialog = useRef(null);
  const [licenses, setLicenses] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current.showModal();
    let mounted = true;
    window.scodex.getLicenses().then((value) => { if (mounted) setLicenses(value); }).catch(() => { if (mounted) setError('暂时无法读取许可声明，请重新打开。'); });
    return () => { mounted = false; };
  }, []);
  return <dialog ref={dialog} className="settings-license-dialog" aria-labelledby="license-title" onClose={onClose}>
    <header><h2 id="license-title">开源许可证</h2><button autoFocus className="icon-button" aria-label="关闭许可证" onClick={() => dialog.current.close()}><X size={21} /></button></header>
    <p>Scodex 使用以下开源组件。各组件保留其原始许可和版权声明。</p>
    <div className="license-list">{error ? <p role="alert">{error}</p> : licenses ? licenses.map((item) => <details key={item.name + item.version}><summary>{item.name} <span>{item.version} · {item.license}</span></summary>{item.notices.length ? item.notices.map((notice) => <pre key={notice.file}>{notice.text}</pre>) : <p>该组件声明的许可为 {item.license}；随包未提供单独许可文本。</p>}</details>) : <p role="status">正在读取许可声明…</p>}</div>
  </dialog>;
}

const REASONING_EFFORTS = [
  ['low', '轻度'], ['medium', '中'], ['high', '高'],
  ['xhigh', '极高'], ['max', 'Max'], ['ultra', 'Ultra'],
];

function ReasoningEffortSelect({ value, onChange }) {
  const detailsRef = useRef(null);
  const [saving, setSaving] = useState(false);
  const selected = new Set(value);
  useEffect(() => {
    const closeOutside = (event) => {
      if (detailsRef.current?.open && !detailsRef.current.contains(event.target)) detailsRef.current.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  const toggleEffort = async (effort) => {
    if (saving || (selected.has(effort) && value.length === 1)) return;
    setSaving(true);
    try { await onChange(selected.has(effort) ? value.filter((item) => item !== effort) : [...value, effort]); }
    finally { setSaving(false); }
  };
  return <details ref={detailsRef} className="settings-effort-select" onKeyDown={(event) => {
    if (event.key === 'Escape' && detailsRef.current?.open) {
      event.preventDefault();
      detailsRef.current.open = false;
      detailsRef.current.querySelector('summary')?.focus();
    }
  }} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }}>
    <summary aria-label="选择可用推理强度">已选择 {value.length} 个<ChevronDown size={14} /></summary>
    <div className="settings-effort-menu" role="group" aria-label="可用推理强度" aria-busy={saving}>
      {REASONING_EFFORTS.map(([effort, label]) => <label key={effort}>
        <input type="checkbox" aria-label={`${label}推理强度`} checked={selected.has(effort)} disabled={saving || (selected.has(effort) && value.length === 1)} onChange={() => toggleEffort(effort)} />
        <span>{label}</span>
      </label>)}
      <p>至少保留一个级别</p>
    </div>
  </details>;
}

const agentSettingLabels = {
  approvalPolicy: '审批策略', sandboxMode: '沙盒模式', webSearch: '网页搜索', outputDetail: '输出详细程度',
  reasoningSummary: '推理摘要', availableReasoningEfforts: '可用推理强度', defaultReasoningEffort: '默认推理强度',
  workspaceDependencies: '工作区依赖', networkAccess: '沙盒网络访问', networkDomains: '允许的域名', allowLocalBinding: '本机端口监听',
};
const agentSourceLabels = { project: '当前项目', ancestor: '上级工作区', personal: '个人配置', default: '程序默认' };

function EffectiveAgentSettings({ sources }) {
  if (!sources) return null;
  return <details className="learning-memory-details">
    <summary>当前生效配置及来源</summary>
    <dl className="settings-evidence-list">
      {Object.entries(sources).map(([key, { scope, path, value }]) => <div key={key}>
        <dt>{agentSettingLabels[key] || key}</dt>
        <dd>{Array.isArray(value) ? value.join('、') || '无' : typeof value === 'boolean' ? value ? '开启' : '关闭' : value}
          <small>{agentSourceLabels[scope]}{path && ' · ' + path}</small></dd>
      </div>)}
    </dl>
  </details>;
}

export function SettingsPanel({ currentChat, onAppSync, appSyncStatus, onPreviewConfetti, onImportClaude, onSyncClaude, claudeSyncState, onOpenWorktree, onOpenMini, onEnvironmentSaved, initialCategory, onModelConnectionSaved, onSupabaseSyncSaved, onOpenSupabaseSync, onModalChange, appState, workspaceRoot, preferences, resolvedTheme, agentSettings: effectiveAgentSettings, onPreference, onAgentSetting, onPermissionMode, onIntegrationUpdate, onBrowserCapture, onPluginEnabled, onConfigureConversationStorage, onOpenCodexConfig, onDiagnoseCodex, onOpenCodexDiagnostic, onUpdateCodex, onReinstallTools, onChooseWorkspace, onReveal, onCopyPath, onRefreshSkills, skills = [], inventory, connectionLabel, onView, library, chatBusy, backupArchive, onManageChats, onExportConversationBackup, onPreviewConversationBackup, onImportConversationBackup }) {
  const [selected, setSelected] = useState(initialCategory?.id || 'general');
  const [desktopError, setDesktopError] = useState('');
  const [miniError, setMiniError] = useState('');
  const [importPreview, setImportPreview] = useState(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importResult, setImportResult] = useState('');
  const chooseClaudeImport = async () => {
    setImportBusy(true); setImportError(''); setImportResult(''); setImportPreview(null);
    try { setImportPreview(await window.scodex.previewClaudeImport()); }
    catch (error) { setImportError(String(error.message || error)); }
    finally { setImportBusy(false); }
  };
  const applyClaudeImport = async () => {
    if (!importPreview?.token) return;
    setImportBusy(true); setImportError('');
    try { const result = await onImportClaude(importPreview.token); setImportResult(`已新增 ${result.added} 个聊天，更新 ${result.updated} 个，跳过 ${result.skipped} 个。`); setImportPreview(null); }
    catch (error) { setImportError(String(error.message || error)); }
    finally { setImportBusy(false); }
  };
  useEffect(() => { if (initialCategory?.id && CATEGORIES.some((item) => item.id === initialCategory.id)) setSelected(initialCategory.id); }, [initialCategory]);
  const [scope, setScope] = useState('shared');
  const [configurationStatus, setConfigurationStatus] = useState(null);
  const [configurationRevision, setConfigurationRevision] = useState(0);
  const [savingAgent, setSavingAgent] = useState(false);
  const [presentationSettingFeedback, setPresentationSettingFeedback] = useState(null);
  const presentationSettingRequest = useRef(0);
  const presentationSettingPending = useRef(false);
  const scopeState = appState?.agentSettingsScopes?.[scope];
  const agentSettings = scopeState?.settings || effectiveAgentSettings;
  const settingsConnection = appState?.cloudConnection || appState?.connection;
  const settingsProtocol = ['chat', 'responses', 'anthropic'].includes(settingsConnection?.apiProtocol) ? settingsConnection.apiProtocol : 'chat';
  const settingsProtocolName = settingsProtocol === 'responses' ? 'Responses API' : settingsProtocol === 'anthropic' ? 'Messages API' : 'Chat Completions';
  const runtimeFullAccess = appState?.permissionPolicy?.sandboxMode === 'danger-full-access'
    && appState?.permissionPolicy?.approvalPolicy === 'never';
  const [licensesOpen, setLicensesOpen] = useState(false);
  useEffect(() => { onModalChange?.(licensesOpen); return () => onModalChange?.(false); }, [licensesOpen, onModalChange]);
  const [search, setSearch] = useState('');
  const [codexAction, setCodexAction] = useState(null);
  const [workingCodexAction, setWorkingCodexAction] = useState('');
  const [tools, setTools] = useState(appState?.workspaceTools || { installed: false });
  const [toolProgress, setToolProgress] = useState('');
  useEffect(() => window.scodex.onWorkspaceToolsProgress?.((progress) => {
    const size = progress.received ? `（${(progress.received / 1024 / 1024).toFixed(1)}${progress.total ? ' / ' + (progress.total / 1024 / 1024).toFixed(1) : ''} MB）` : '';
    setToolProgress(progress.message + size);
  }), []);
  useEffect(() => { setTools(appState?.workspaceTools || { installed: false }); }, [appState?.workspaceTools]);
  const categories = useMemo(() => CATEGORIES.filter((category) => (category.label + ' ' + category.search).toLowerCase().includes(search.trim().toLowerCase())), [search]);
  const modelDirty = useRef(false);
  const category = selected === 'model' && modelDirty.current ? CATEGORIES.find(item => item.id === 'model')
    : categories.find((item) => item.id === selected) || categories[0];
  const active = category?.id;
  useEffect(() => {
    if (active !== 'agent') return undefined;
    let mounted = true;
    setConfigurationStatus({ loading: true });
    window.scodex.getCodexConfigurationStatus(scope).then((value) => { if (mounted) setConfigurationStatus(value); })
      .catch(() => { if (mounted) setConfigurationStatus({ ok: false, warnings: [], error: '暂时无法读取配置，请刷新或运行诊断。' }); });
    return () => { mounted = false; };
  }, [active, scope, workspaceRoot, configurationRevision]);
  const updateAgentSetting = async (key, value, targetScope = scope) => {
    setSavingAgent(true);
    try { return await onAgentSetting(key === null ? null : { [key]: value }, targetScope); }
    finally { setSavingAgent(false); }
  };
  const updatePresentationSetting = async (key, value) => {
    if (presentationSettingPending.current) return null;
    presentationSettingPending.current = true;
    const request = ++presentationSettingRequest.current;
    const targetScope = scope;
    setPresentationSettingFeedback({ key, state: 'saving', scope: targetScope });
    try {
      const saved = await updateAgentSetting(key, value, targetScope);
      if (request !== presentationSettingRequest.current) return null;
      if (!saved) {
        setPresentationSettingFeedback({ key, state: 'error', scope: targetScope });
        return null;
      }
      setPresentationSettingFeedback({ key, state: 'saved', scope: targetScope });
      return saved;
    } catch {
      if (request === presentationSettingRequest.current) setPresentationSettingFeedback({ key, state: 'error', scope: targetScope });
      return null;
    } finally {
      if (request === presentationSettingRequest.current) presentationSettingPending.current = false;
    }
  };
  const presentationSettingStatus = key => {
    if (presentationSettingFeedback?.key !== key) return null;
    const status = presentationSettingFeedback.state;
    const label = presentationSettingFeedback.scope === 'workspace' ? '当前工作空间' : 'Scodex 默认';
    const text = status === 'saving' ? '正在保存…' : status === 'saved' ? `已保存至${label}` : '保存失败，请查看上方提示并重试。';
    return <p className={'settings-agent-save-status is-' + status} role={status === 'error' ? 'alert' : 'status'}>{text}</p>;
  };
  const applyPermissionMode = async (mode) => {
    setSavingAgent(true);
    setDesktopError('');
    try {
      await onPermissionMode(mode);
      setScope('workspace');
    } catch (error) { setDesktopError(String(error.message || error)); }
    finally { setSavingAgent(false); }
  };
  const runCodexAction = async (kind, action) => {
    setWorkingCodexAction(kind);
    setToolProgress('');
    setCodexAction({ kind, status: 'running', output: '' });
    try {
      const result = await action();
      if (result?.tools) setTools(result.tools);
      setCodexAction({
        kind,
        status: result?.cancelled ? 'cancelled' : result?.ok ? 'complete' : 'failed',
        output: String(result?.output || '').slice(-16_000),
        exitCode: result?.exitCode,
        health: result?.health,
        logPath: result?.logPath,
        truncated: String(result?.output || '').length > 16_000,
      });
    } catch (error) {
      setCodexAction({ kind, status: 'failed', output: String(error?.message || error).slice(-16_000) });
    } finally {
      setWorkingCodexAction('');
    }
  };

  return <section className="settings-view">
    <aside className="settings-sidebar">
      <button type="button" className="settings-return" aria-label="返回聊天" onClick={() => onView('assistant')}>
        <ArrowLeft size={16} aria-hidden="true" /><span>返回应用</span>
      </button>
      <div className="settings-sidebar-title"><h1>设置</h1><span className="version-badge">v{appState?.version || '—'}</span></div>
      <label className="settings-search"><Search size={18} /><input aria-label="搜索设置" placeholder="搜索设置" value={search} onChange={(event) => setSearch(event.target.value)} />{search && <button className="icon-button small" aria-label="清除设置搜索" onClick={() => setSearch('')}><X size={15} /></button>}</label>
      <nav className="settings-category-list" aria-label="设置分类">{['应用', '数据与隐私', '集成', '编码', '关于'].map((group) => {
        const items = categories.filter((item) => item.group === group);
        return items.length ? <div className="settings-category-group" key={group}><p>{group}</p>{items.map(({ id, label, icon: Icon }) => <button className={'settings-category ' + (active === id ? 'active' : '')} data-settings-id={id} aria-current={active === id ? 'page' : undefined} key={id} onClick={() => {
          if (active === 'model' && id !== active && modelDirty.current && !window.confirm('放弃未保存的模型配置？')) return;
          modelDirty.current = false;
          setSelected(id);
        }}><Icon size={18} /><span>{label}</span></button>)}</div> : null;
      })}</nav>
      <div className="settings-sidebar-footer"><Monitor size={17} /><span>本地桌面工作台</span></div>
    </aside>
    <div className="settings-detail" key={active}>
      {category ? <div className="settings-detail-inner"><header className="settings-detail-heading"><h1>{category.label}</h1><p>{active === 'storage' ? '查看此电脑的存储空间占用情况并管理本地文件。' : active === 'personalization' ? '自定义本机任务使用的规范与指令。' : active === 'model' ? '更换默认模型只影响新聊天。当前聊天可在输入框旁直接切换。' : active === 'general' ? '管理本地权限、默认行为和通知。' : active === 'appearance' ? '选择舒适清晰的配色和字体。' : active === 'agent' ? '配置新聊天的权限、网页访问和智能体回复。' : '设置会自动保存到当前电脑。'}</p></header>
        {appState?.settingsIssue && <p className="integration-error" role="alert">{appState.settingsIssue}</p>}
        {active === 'personalization' && <><LearningMemoryUse preferences={preferences} onPreference={onPreference} /><PersonalizationMemoryDelete chatBusy={chatBusy} /><AgentsSettings busy={chatBusy} onModalChange={onModalChange} /></>}
        {active === 'mini' && <SettingsGroup title="迷你界面"><SettingRow label="当前聊天" description="在紧凑的独立窗口继续当前聊天，发送、停止和审批与主工作台实时同步。"><button className="secondary-button" disabled={!library?.activeId} onClick={() => { setMiniError(''); onOpenMini().catch((error) => setMiniError(String(error.message || error))); }}><AppWindow size={16} />打开迷你界面</button></SettingRow><MiniShortcutSetting />{miniError && <p className="integration-error" role="alert">{miniError}</p>}</SettingsGroup>}
        {['browser', 'computer', 'skills', 'agent'].includes(active) && <ReferenceSettings category={active} projectId={appState?.activeProjectId || ''} preferences={preferences} onPreference={onPreference} onAgentSetting={onAgentSetting} onIntegrationUpdate={onIntegrationUpdate} onRefreshSkills={onRefreshSkills} busy={chatBusy} />}
        {active === 'general' && <>
          <SettingsGroup title="权限">
            <SettingRow label="本机上下文" description="是否允许随消息附加文件、图片和技能。"><select aria-label="本机上下文" value={preferences.contextAccess} onChange={(event) => onPreference({ contextAccess: event.target.value })}><option value="manual">允许本机内容</option><option value="chat-only">仅对话</option></select></SettingRow>
            <SettingRow label="完整访问权限" description={runtimeFullAccess ? '工作台按完整访问权限运行。浏览器中单独启用的审批、网站规则、应用授权和 Windows 用户权限仍然生效。' : '当前运行时尚未启用完整访问。'}><span className="settings-value">{runtimeFullAccess ? '直接执行' : '未启用'}</span></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="常规">
            <SettingRow label="本地聊天文件夹" description={appState?.conversationDirectory || appState?.userDataPath || '当前应用数据目录'} wide><button className="secondary-button" disabled={chatBusy || Boolean(appState?.historyError)} onClick={() => onConfigureConversationStorage({ chooseDirectory: true })}><FolderOpen size={16} />更改</button></SettingRow>
            <SettingRow label="本地工作区" description={workspaceRoot} wide><button className="secondary-button" onClick={onChooseWorkspace}>更改</button></SettingRow>
            <SettingRow label="默认文件打开位置" description="默认打开文件和文件夹的位置。"><FileOpenLocationSelect value={preferences.defaultFileOpen} onChange={(value) => onPreference({ defaultFileOpen: value })} /></SettingRow>
            <SettingRow label="集成终端 Shell" description="从工作台打开终端时使用的程序。"><select aria-label="集成终端 Shell" value={preferences.terminalShell} onChange={(event) => onPreference({ terminalShell: event.target.value })}><option value="powershell">PowerShell</option><option value="cmd">命令提示符</option></select></SettingRow>
            <SettingRow label="默认终端位置" description="选择快捷键打开终端及项目环境操作显示输出的位置。"><select aria-label="默认终端位置" value={preferences.terminalPlacement || 'right'} onChange={(event) => onPreference({ terminalPlacement: event.target.value })}><option value="bottom">底部</option><option value="right">右侧</option></select></SettingRow>
            <SettingRow label="显示底部面板按钮" description="在工作台标题栏显示底部面板按钮。"><Switch label="显示底部面板按钮" checked={preferences.showBottomPanelControl !== false} onChange={(checked) => onPreference({ showBottomPanelControl: checked })} /></SettingRow>
            <SettingRow label="语言" description="当前桌面界面语言。"><span className="settings-value">简体中文</span></SettingRow>
            <SettingRow label="关闭窗口前确认" description="完整退出时检查未保存文件和生成请求；隐藏到托盘不会丢弃编辑。">
              <select aria-label="关闭窗口前确认" value={preferences.closeConfirmation} onChange={(event) => onPreference({ closeConfirmation: event.target.value })}>
                <option value="busy">有未完成工作时</option>
                <option value="keyboardOnly">仅在使用关闭快捷键时</option>
                <option value="always">每次关闭</option>
              </select>
            </SettingRow>
            <SettingRow label="默认使用完整视图" description="新建聊天时收起侧栏和标签工作台，将空间留给当前内容。"><Switch label="默认使用完整视图" checked={preferences.defaultFullView} onChange={(checked) => onPreference({ defaultFullView: checked })} /></SettingRow>
            <SettingRow label="新聊天的内容标签页使用完整视图" description="尚无消息的新聊天从收起状态打开内容标签页时，默认展开标签区；仍可随时还原为并排视图。"><Switch label="新聊天的内容标签页使用完整视图" checked={preferences.defaultFullViewForNewChatTabs === true} onChange={(checked) => onPreference({ defaultFullViewForNewChatTabs: checked })} /></SettingRow>
            <SettingRow label="首页建议" description="在空白聊天中显示可填入输入框的常用任务建议。"><Switch label="首页建议" checked={preferences.homeSuggestions} onChange={(checked) => onPreference({ homeSuggestions: checked })} /></SettingRow>
            <LoginStartupSetting />
            <SettingRow label="新对话默认模式" description="已有对话保留各自的工作模式。"><select aria-label="新对话默认模式" value={preferences.defaultMode} onChange={(event) => onPreference({ defaultMode: event.target.value })}>{WORK_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}</select></SettingRow>
            <SettingRow label="显示编辑器状态栏" description="在文件编辑器底部显示路径、编码和编辑状态。"><Switch label="显示编辑器状态栏" checked={preferences.showEditorStatusBar} onChange={(checked) => onPreference({ showEditorStatusBar: checked })} /></SettingRow>
            <SettingRow label="自动归档不活跃聊天" description="启动时归档超过指定天数未更新的聊天。当前和置顶聊天保留，可在设备存储恢复。"><select aria-label="自动归档不活跃聊天" disabled={chatBusy || Boolean(appState?.historyError)} value={preferences.autoArchiveDays} onChange={(event) => onConfigureConversationStorage({ autoArchiveDays: Number(event.target.value) })}><option value={0}>永不</option><option value={30}>30 天后</option><option value={90}>90 天后</option></select></SettingRow>
            <SettingRow label="压缩本地保存的聊天历史记录" description="使用 gzip 节省聊天文件占用，立即生效；关闭后还原为 JSON。"><Switch label="压缩聊天记录" disabled={chatBusy || Boolean(appState?.historyError)} checked={preferences.compressHistory} onChange={(checked) => onConfigureConversationStorage({ compressHistory: checked })} /></SettingRow>
            <SettingRow label="开源许可证" description="查看随工作台使用的开源组件及许可声明。"><button className="secondary-button" onClick={() => setLicensesOpen(true)}>查看</button></SettingRow>
            <SettingRow label="插件"><Switch label="允许使用已安装的插件" checked={preferences.pluginsEnabled !== false} onChange={(checked) => onPreference({ pluginsEnabled: checked })} /></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="弹出窗口">
            <SettingRow label="默认使用独立聊天" description="新建聊天后同时打开独立窗口；主工作台仍保留聊天入口。"><Switch label="默认使用独立聊天" checked={preferences.defaultIndependentChat} onChange={(checked) => onPreference({ defaultIndependentChat: checked })} /></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="系统托盘">
            <SettingRow label="启用系统托盘" description="在 Windows 通知区域显示 Scodex 图标，单击恢复，右键打开快捷菜单。"><Switch label="启用系统托盘" checked={preferences.trayEnabled !== false} onChange={(checked) => onPreference({ trayEnabled: checked })} /></SettingRow>
            <SettingRow label="关闭窗口后驻留托盘" description="保存聊天和草稿后隐藏窗口；未保存的编辑、终端、模型请求和定时任务继续保留。"><Switch label="关闭窗口后驻留托盘" disabled={preferences.trayEnabled === false} checked={preferences.closeToTray !== false} onChange={(checked) => onPreference({ closeToTray: checked })} /></SettingRow>
            <SettingRow label="最小化到托盘" description="最小化窗口时隐藏任务栏按钮，可通过托盘图标或再次启动程序恢复。"><Switch label="最小化到托盘" disabled={preferences.trayEnabled === false} checked={Boolean(preferences.minimizeToTray)} onChange={(checked) => onPreference({ minimizeToTray: checked })} /></SettingRow>
            <SettingRow label="后台运行" description="隐藏到托盘后程序继续运行；完整退出后停止定时任务和终端。"><div className="desktop-action-buttons"><button className="secondary-button" disabled={preferences.trayEnabled === false} onClick={() => window.scodex.hideToTray().catch((error) => setDesktopError(String(error.message || error)))}>隐藏到托盘</button><button className="secondary-button" onClick={() => window.scodex.quitApp().catch((error) => setDesktopError(String(error.message || error)))}>退出程序</button></div></SettingRow>
            {desktopError && <p className="tools-inline-error" role="alert">{desktopError}</p>}
          </SettingsGroup>
          <SettingsGroup title="编辑器">
            <SettingRow label="纯文本编辑器"><Switch label="纯文本编辑器" checked={preferences.plainTextEditor !== false} onChange={(plainTextEditor) => onPreference({ plainTextEditor })} /></SettingRow>
            <SettingRow label="显示上下文窗口使用情况" description="在主聊天输入框上方显示估算用量。已知窗口容量时一并显示占比。"><Switch label="显示上下文窗口使用情况" checked={preferences.showContextWindowUsage !== false} onChange={(showContextWindowUsage) => onPreference({ showContextWindowUsage })} /></SettingRow>
            <SettingRow label="发送快捷键" description="Shift Enter 始终换行；中文输入法选词时不会发送。"><select aria-label="发送快捷键" value={preferences.sendShortcut} onChange={(event) => onPreference({ sendShortcut: event.target.value })}><option value="ctrl-enter">Ctrl Enter 发送</option><option value="enter">Enter 发送</option></select></SettingRow>
            <SettingRow label="跟进处理方式" description="选择主聊天运行时的默认发送行为。当 Enter 用于发送时，按 Ctrl Enter 可临时使用另一种行为。"><select aria-label="跟进处理方式" value={preferences.followUpMode || 'steer'} onChange={(event) => onPreference({ followUpMode: event.target.value })}><option value="queue">排队</option><option value="steer">引导</option></select></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="通知">
            <SettingRow label="轮次完成通知" description="设置任务完成后何时提醒。"><select aria-label="任务完成通知"
              value={!preferences.notifyOnComplete ? 'off' : preferences.notifyOnCompleteWhenFocused ? 'always' : 'background'}
              onChange={({ target: { value } }) => onPreference({ notifyOnComplete: value !== 'off', notifyOnCompleteWhenFocused: value === 'always' })}>
              <option value="off">从不</option><option value="background">仅在未聚焦时</option><option value="always">始终</option>
            </select></SettingRow>
            <SettingRow label="启用权限通知"><Switch label="权限通知" checked={preferences.notifyOnPermissions} onChange={(checked) => onPreference({ notifyOnPermissions: checked })} /></SettingRow>
            <SettingRow label="启用问题通知" description="工作台处于后台且对话等待回答时显示提醒。"><Switch label="问题通知" checked={preferences.notifyOnQuestions} onChange={(checked) => onPreference({ notifyOnQuestions: checked })} /></SettingRow>
            <SettingRow label="通知提示音" description="用于任务完成、权限、问题及任务故障提醒。"><select aria-label="通知提示音" value={preferences.notificationSound} onChange={(event) => onPreference({ notificationSound: event.target.value })}><option value="default">系统默认</option><option value="silent">静音</option></select></SettingRow>
            <SettingRow label="任务故障通知" description="请求失败且工作台处于后台时显示通知。"><Switch label="任务故障通知" checked={preferences.notifyOnIssues} onChange={(checked) => onPreference({ notifyOnIssues: checked })} /></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="趣味实验">
            <SettingRow label="彩纸礼炮" description="在聊天中输入 /confetti 触发彩纸特效。">
              <div className="desktop-action-buttons">
                <Switch label="彩纸礼炮" checked={preferences.confettiEffects === true} onChange={confettiEffects => onPreference({ confettiEffects })} />
                <button type="button" className="secondary-button compact" disabled={preferences.confettiEffects !== true} onClick={onPreviewConfetti}>预览</button>
              </div>
            </SettingRow>
          </SettingsGroup>
        </>}
        {active === 'import' && <SettingsGroup title="Claude Code 聊天记录">
          <SettingRow label="选择历史目录" description="读取目录中的 JSONL 聊天文字，先预览再导入；不执行历史工具操作。"><button className="secondary-button" type="button" disabled={importBusy || chatBusy} onClick={chooseClaudeImport}><FolderOpen size={16} />选择目录</button></SettingRow>
          <SettingRow label="当前来源目录" description="同步时只读取此目录，不修改 Claude Code 原始文件。"><span className="settings-value">{preferences.claudeImportDirectory || '尚未选择'}</span></SettingRow>
          <SettingRow label="持续同步" description="工作台空闲时每分钟检查新增文字消息。"><Switch label="持续同步 Claude Code 聊天" checked={preferences.claudeAutoSync === true} disabled={!preferences.claudeImportDirectory || importBusy} onChange={(claudeAutoSync) => onPreference({ claudeAutoSync })} /></SettingRow>
          <SettingRow label="立即同步"><button className="secondary-button" type="button" disabled={!preferences.claudeImportDirectory || importBusy || chatBusy} onClick={async () => {
            setImportBusy(true); setImportError('');
            try { const result = await onSyncClaude(); setImportResult(`新增 ${result.added} 个，更新 ${result.updated} 个聊天。`); }
            catch (error) { setImportError(String(error.message || error)); }
            finally { setImportBusy(false); }
          }}><RefreshCw size={16} />立即同步</button></SettingRow>
          {claudeSyncState?.status === 'error' && <p className="integration-error" role="alert">同步：{claudeSyncState.message}</p>}
          {importPreview && <><SettingRow label="导入预览" description={importPreview.directory} wide><span className="settings-value">{importPreview.sessions} 个聊天 · {importPreview.messages} 条文字消息</span></SettingRow>
            <SettingRow label="跳过的记录" description="工具结果、无法识别的记录和超出大小限制的文件不会导入。"><span className="settings-value">{importPreview.skippedRecords} 条记录 · {importPreview.skippedFiles} 个文件</span></SettingRow>
            <SettingRow label="确认导入" description={importPreview.titles.join('；') || '没有可导入的聊天'}><button className="primary-button" type="button" disabled={importBusy || chatBusy || !importPreview.sessions} onClick={applyClaudeImport}>导入聊天</button></SettingRow></>}
          {importResult && <p className="settings-footnote" role="status">{importResult}</p>}
          {importError && <p className="integration-error" role="alert">{importError}</p>}
        </SettingsGroup>}
        {active === 'appearance' && <AppearanceSettings preferences={preferences} resolvedTheme={resolvedTheme} backdropSupported={appState?.windowBackdropSupported === true} onPreference={onPreference} />}
        {active === 'workspace' && <>
          <SettingsGroup title="布局">
            <SettingRow label="收起左侧导航" description="仅显示图标，为主工作区留出更多空间。"><Switch label="收起左侧导航" checked={preferences.railCollapsed} onChange={(checked) => onPreference({ railCollapsed: checked })} /></SettingRow>
            <SettingRow label="显示导航面板" description="显示左侧的主页、最近、定时任务与设置图标。项目侧栏有独立的开关。"><Switch label="显示导航面板" checked={preferences.showNavigationPanel !== false} onChange={(checked) => onPreference({ showNavigationPanel: checked })} /></SettingRow>
            <SettingRow label="固定聊天摘要面板" description="在聊天工具栏下方显示该聊天的输出与来源。切换项目时只显示当前聊天的内容。"><Switch label="固定聊天摘要面板" checked={preferences.chatSummaryPinned === true} onChange={(checked) => onPreference({ chatSummaryPinned: checked })} /></SettingRow>
            <SettingRow label="显示标签工作台" description="右侧第三工作台提供独立网页标签。隐藏后保留已打开页面。"><Switch label="显示标签工作台" checked={preferences.browserPanelOpen} onChange={(checked) => onPreference({ browserPanelOpen: checked })} /></SettingRow>
            <SettingRow label="放大标签工作台" description="暂时收起主区域；可从面板右上角还原。"><Switch label="放大标签工作台" checked={preferences.browserPanelExpanded} onChange={(checked) => onPreference({ browserPanelExpanded: checked, browserPanelOpen: true })} /></SettingRow>
            <SettingRow label="显示编辑器底部状态栏"><Switch label="显示编辑器底部状态栏" checked={preferences.showEditorStatusBar} onChange={(checked) => onPreference({ showEditorStatusBar: checked })} /></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="网页标签">
            <SettingRow label="网页隔离" description="网页标签不能调用本地文件或模型接口。"><span className="settings-value status-value"><Check size={16} />已启用</span></SettingRow>
            <SettingRow label="页面保留"><span className="settings-value">最多 10 个标签</span></SettingRow>
          </SettingsGroup>
        </>}
        {active === 'learning' && <LearningMemoryPanel appState={appState} currentChat={currentChat} chatBusy={chatBusy} preferences={preferences} onPreference={onPreference} onRefreshSkills={onRefreshSkills} />}
        {['storage', 'archived', 'worktrees'].includes(active) && <StoragePanel
          initialScreen={active === 'storage' ? 'overview' : active} initialArchiveId={active === 'archived' ? initialCategory?.chatId : undefined} backupArchive={backupArchive} archiveIssue={appState?.archiveIssue}
          onOpenWorktree={onOpenWorktree} workspaceRoot={workspaceRoot} library={library} busy={chatBusy}
          historyError={appState?.historyError} onManageChats={onManageChats} onChooseWorkspace={onChooseWorkspace}
          onRevealWorkspace={onReveal} onCopyWorkspace={onCopyPath} onExportConversationBackup={onExportConversationBackup}
          onPreviewConversationBackup={onPreviewConversationBackup} onImportConversationBackup={onImportConversationBackup} />}
        {active === 'shortcuts' && <KeyboardShortcutSettings preferences={preferences} onPreference={onPreference} />}
        {active === 'model' && <ModelConnectionPanel connection={appState?.cloudConnection || appState?.connection} permission={appState?.permissionPolicy} projectId={currentChat?.projectId ?? appState?.activeProjectId}
          onSaved={onModelConnectionSaved} onDirty={value => { modelDirty.current = value; }} />}
        {active === 'sync' && <SupabaseSyncSettings onSync={onAppSync} syncStatus={appSyncStatus} appState={appState} chatBusy={chatBusy} onSaved={onSupabaseSyncSaved} onOpen={onOpenSupabaseSync} />}
        {active === 'agent' && <>
          <EffectiveAgentSettings sources={appState?.agentSettingsScopes?.workspace?.effectiveSources} />
          {appState?.agentSettingsError && <p className="settings-agent-error" role="alert">{appState.agentSettingsError}</p>}
          <div className="settings-configuration-toolbar">
            <select aria-label="配置范围" disabled={savingAgent} value={scope} onChange={(event) => setScope(event.target.value)}><option value="shared">Scodex 默认</option><option value="workspace">当前工作空间</option></select>
            <button className="secondary-button" onClick={() => onOpenCodexConfig(scope)}><FolderOpen size={16} />打开 config.toml</button>
          </div>
          <section className="settings-config-status" aria-label="配置检查" aria-live="polite">
            <div><span>{configurationStatus?.loading ? '正在读取配置…' : '配置检查'}</span><button className="icon-button small" aria-label="刷新配置检查" disabled={configurationStatus?.loading} onClick={() => setConfigurationRevision((value) => value + 1)}><RefreshCw size={15} /></button></div>
            {configurationStatus?.error && <p role="alert">{configurationStatus.error}</p>}
            {configurationStatus?.ok && !configurationStatus.warnings?.length && <p>当前范围未收到配置告警。</p>}
            {configurationStatus?.warnings?.map((warning, index) => <div className="settings-config-warning" key={index}><strong>{warning.summary}</strong>{warning.details && <p>{warning.details}</p>}{warning.path && <p>{warning.path}{warning.range?.start?.line ? `:${warning.range.start.line}` : ''}</p>}</div>)}
          </section>
          <SettingsGroup title="权限与访问">
            <SettingRow label="工作区权限预设" description="将沙盒与审批策略应用到当前工作区。">
              <div className="permission-preset-buttons">
                <button className="secondary-button" disabled={savingAgent || chatBusy} onClick={() => applyPermissionMode('read-only')}>只读</button>
                <button className="secondary-button" disabled={savingAgent || chatBusy} onClick={() => applyPermissionMode('request-approval')}>请求批准</button>
                <button className="secondary-button" disabled={savingAgent || chatBusy} onClick={() => applyPermissionMode('full-access')}>完全访问</button>
              </div>
            </SettingRow>
            {desktopError && <p className="tools-inline-error" role="alert">{desktopError}</p>}
            <SettingRow label="批准策略" description="请求批准时，只有显式申请越过沙箱的命令才需要批准。"><select aria-label="批准策略" value={agentSettings.approvalPolicy} onChange={(event) => updateAgentSetting('approvalPolicy', event.target.value)}><option value="on-request">请求批准</option><option value="never">从不请求审批</option></select></SettingRow>
            <SettingRow label="沙盒设置" description="受限命令使用 Codex Windows 原生沙箱；沙箱不可用时不运行。"><select aria-label="沙盒设置" value={agentSettings.sandboxMode} onChange={(event) => updateAgentSetting('sandboxMode', event.target.value)}><option value="read-only">只读</option><option value="workspace-write">工作空间写入</option><option value="danger-full-access">完全访问</option></select></SettingRow>
            <SettingRow label="工作台权限边界" description="文件工具仍保护应用配置和凭据。Windows 账号权限不变。"><span className="settings-value">{agentSettings.sandboxMode === 'read-only' ? '只读沙箱' : agentSettings.sandboxMode === 'workspace-write' ? '工作空间写入沙箱' : '不使用沙箱'} · {agentSettings.approvalPolicy === 'on-request' ? '请求批准' : '不请求批准'}</span></SettingRow>
            <SettingRow label="网页搜索" description={settingsProtocol === 'responses'
              ? 'Responses API 使用原生网页搜索。缓存和索引关闭外部网页访问，实时模式允许外部检索。'
              : `${settingsProtocolName} 没有对应的缓存或索引搜索接口。实时模式通过 AI 浏览器搜索，并继续遵守浏览器启用、网站规则与审批设置。`}>
              <div className="settings-agent-setting-control"><select aria-label="网页搜索" disabled={savingAgent} value={agentSettings.webSearch} onChange={(event) => updatePresentationSetting('webSearch', event.target.value)}><option value="disabled">禁用</option><option value="cached">缓存</option><option value="indexed">索引</option><option value="live">实时</option></select>{presentationSettingStatus('webSearch')}</div>
            </SettingRow>
            <SettingRow label="命令网络访问" description="域名限制用于工作台网络工具；受限 Shell 默认断网，只有同时允许全部域名（*）和本机地址才打开其网络。"><Switch label="命令网络访问" checked={Boolean(agentSettings.networkAccess)} onChange={(checked) => updateAgentSetting('networkAccess', checked)} /></SettingRow>
            <SettingRow label="允许网络域名" description="用逗号分隔，例如 api.openai.com, *.example.com。"><input className="integration-prefix" aria-label="允许网络域名" value={(agentSettings.networkDomains || []).join(', ')} onChange={(event) => updateAgentSetting('networkDomains', event.target.value.split(',').map((item) => item.trim()).filter(Boolean))} /></SettingRow>
            <SettingRow label="允许本机和私有地址" description="只在需要访问 localhost 或内网服务时开启。"><Switch label="允许本机和私有地址" checked={Boolean(agentSettings.allowLocalBinding)} onChange={(checked) => updateAgentSetting('allowLocalBinding', checked)} /></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="模型输出">
            <SettingRow label="输出详细程度" description={settingsProtocol === 'responses'
              ? '控制最终回复的篇幅。服务拒绝原生参数时，Scodex 会改用明确的回复指令并提示。'
              : settingsProtocol === 'chat'
                ? '控制最终回复的篇幅。Chat Completions 服务拒绝原生参数时，Scodex 会改用回复指令并提示。'
                : '控制最终回复的篇幅。Messages 服务使用回复指令，模型服务仍决定实际遵循程度。'}>
              <div className="settings-agent-setting-control"><select aria-label="输出详细程度" disabled={savingAgent} value={agentSettings.outputDetail} onChange={(event) => updatePresentationSetting('outputDetail', event.target.value)}><option value="default">模型默认</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select>{presentationSettingStatus('outputDetail')}</div>
            </SettingRow>
            <SettingRow label="推理摘要" description={settingsProtocol === 'responses'
              ? 'Responses API 可请求模型提供活动摘要。服务不支持时会提示，并继续生成正文。'
              : `${settingsProtocolName} 不提供 Scodex 当前使用的推理摘要接口。此设置在 Responses API 请求中生效。`}>
              <div className="settings-agent-setting-control"><select aria-label="推理摘要" disabled={savingAgent} value={agentSettings.reasoningSummary} onChange={(event) => updatePresentationSetting('reasoningSummary', event.target.value)}><option value="auto">自动</option><option value="concise">简洁</option><option value="detailed">详细</option><option value="none">无</option></select>{presentationSettingStatus('reasoningSummary')}</div>
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup title="系统权限状态">
            <SettingRow label="Windows 管理员令牌" description={appState?.windowsSecurity?.note || '正在读取当前进程状态。'}><span className="settings-value">{appState?.windowsSecurity?.isElevated ? '已提升' : '普通用户'}</span></SettingRow>
            <SettingRow label="权限审计" description="记录工作台权限判定和用户审批，不包含 API Key 或文件正文。"><button className="secondary-button" onClick={() => window.scodex.refreshPermissionSecurity().then(() => window.location.reload())}>刷新状态</button></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="模型功能">
            <SettingRow label="可用推理强度" description="决定本机对话输入栏可选的回答深度，模型是否支持由服务提供方决定。"><ReasoningEffortSelect value={agentSettings.availableReasoningEfforts} onChange={(value) => updateAgentSetting('availableReasoningEfforts', value)} /></SettingRow>
            <SettingRow label="默认推理强度" description="新对话默认使用此级别；每个对话可单独调整。"><select aria-label="默认推理强度" value={agentSettings.defaultReasoningEffort} onChange={(event) => updateAgentSetting('defaultReasoningEffort', event.target.value)}>{REASONING_EFFORTS.filter(([effort]) => agentSettings.availableReasoningEfforts.includes(effort)).map(([effort, label]) => <option key={effort} value={effort}>{label}</option>)}</select></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="工作空间依赖项">
            <SettingRow label="Scodex 依赖项" description="在新开的 CLI 和终端中加载随应用预置的 Node.js、npm、Python、pip 和 Git 工具。"><Switch label="Scodex 依赖项" checked={agentSettings.workspaceDependencies} onChange={(checked) => updateAgentSetting('workspaceDependencies', checked)} /></SettingRow>
            <SettingRow label="诊断 Scodex 工作空间" description="检查当前 CLI 安装、配置、凭据和运行环境，完整报告保存在本机。"><button className="secondary-button" disabled={Boolean(workingCodexAction)} onClick={() => runCodexAction('diagnose', onDiagnoseCodex)}><Search size={16} />{workingCodexAction === 'diagnose' ? '诊断中' : '诊断'}</button></SettingRow>
            <SettingRow label="工作空间工具状态" description={tools.error || (tools.installed ? `Node.js ${tools.nodeVersion} · Python ${tools.pythonVersion} · pip ${tools.pipVersion}${tools.gitVersion ? ' · Git ' + tools.gitVersion : ''}` : '工具已随应用预置；启动时自动离线安装。')}><span className="settings-value">{tools.installed ? '已安装' : tools.error ? '需要修复' : '未安装'}</span></SettingRow>
            <SettingRow label="工作空间工具" description="使用应用内置工具包离线安装或修复；不会联网，已有项目文件和可用安装会保留。"><button className="secondary-button settings-reinstall-button" disabled={Boolean(workingCodexAction)} onClick={() => runCodexAction('reinstall', onReinstallTools)}><RotateCcw size={16} />{workingCodexAction === 'reinstall' ? '安装中' : '重新安装'}</button></SettingRow>
            <SettingRow label="更新 Codex CLI" description="检查并安装可用的 CLI 新版本；与工作空间工具重装分别管理。"><button className="secondary-button settings-update-button" disabled={Boolean(workingCodexAction)} onClick={() => runCodexAction('update', onUpdateCodex)}><RefreshCw size={16} />{workingCodexAction === 'update' ? '更新中' : '检查更新'}</button></SettingRow>
          </SettingsGroup>
          <p className="settings-footnote">{scope === 'shared' ? '默认设置由两个 Scodex CLI 启动器共享；工作空间覆盖项优先生效。' : scopeState?.inherited ? '当前工作空间继承上级工作空间和 Scodex 默认。修改后只覆盖当前选项。' : '当前工作空间已设置覆盖项，其余选项继续从上级工作空间和 Scodex 默认继承。'}新开的 CLI 会话读取相同规则。</p>
          <SettingsGroup title="配置文件">
            <SettingRow label="设置保存位置" description={scopeState?.path || '当前没有可用的 Scodex 配置目录。'} wide><span className="settings-value">自动保存</span></SettingRow>
            {scope === 'workspace' && <SettingRow label="恢复默认设置" description="清除当前工作空间的界面设置覆盖，恢复上级工作空间和 Scodex 默认。"><button className="secondary-button" disabled={savingAgent || scopeState?.inherited} onClick={() => updateAgentSetting(null)}>使用默认设置</button></SettingRow>}
          </SettingsGroup>
          {codexAction && <section className="settings-diagnostic" aria-live="polite"><div className="settings-diagnostic-heading"><strong>{codexAction.kind === 'diagnose' ? '诊断结果' : codexAction.kind === 'reinstall' ? '工作空间安装结果' : '更新结果'}</strong><span>{codexAction.status === 'running' ? '处理中' : codexAction.status === 'complete' ? '执行完成' : codexAction.status === 'cancelled' ? '已取消' : '未完成'}</span></div>{codexAction.status === 'running' && toolProgress && <p role="status">{toolProgress}</p>}{codexAction.health && <p>报告状态：{codexAction.health === 'ok' ? '正常' : ['warning', 'warn'].includes(codexAction.health) ? '有警告，请查看报告' : ['error', 'fail'].includes(codexAction.health) ? '发现问题，请查看报告' : codexAction.health}</p>}{codexAction.truncated && <p>下方显示报告末尾，完整内容可打开本机报告查看。</p>}{codexAction.output && <pre tabIndex={0} aria-label="Scodex 操作报告">{codexAction.output}</pre>}{codexAction.logPath && <p><button className="secondary-button" onClick={onOpenCodexDiagnostic}><FolderOpen size={16} />打开完整报告</button></p>}{codexAction.status === 'complete' && codexAction.kind === 'update' && <p>请重新启动 Codex CLI 会话以加载更新后的工具。</p>}{codexAction.status === 'failed' && codexAction.exitCode !== undefined && <p>退出代码：{codexAction.exitCode}</p>}</section>}
          <p className="settings-footnote">工作台用当前系统账号运行 PowerShell。完整访问仍受 Windows UAC 和当前用户文件权限限制。</p>
        </>}
        {active === 'skills' && <PluginSettings preferences={preferences} skills={skills} inventory={inventory} onPreference={onPreference} onPluginEnabled={onPluginEnabled} onRefreshSkills={onRefreshSkills} />}
        {active === 'plugins' && <PluginSettings preferences={preferences} skills={skills} inventory={inventory} onPreference={onPreference} onPluginEnabled={onPluginEnabled} onRefreshSkills={onRefreshSkills} />}
        {active === 'environment' && <>
          <RuntimeEnvironment enabled={effectiveAgentSettings.workspaceDependencies} terminalShell={preferences.terminalShell} projectId={appState?.activeProjectId} disabled={chatBusy || Boolean(workingCodexAction)} onToolsUpdated={setTools} />
          <LocalEnvironments projects={appState?.projects || []} activeProjectId={appState?.activeProjectId} onSaved={onEnvironmentSaved} />
          <SettingsGroup title="工作空间">
            <SettingRow label="当前工作区" description={workspaceRoot} wide><button className="secondary-button" onClick={onChooseWorkspace}><FolderOpen size={16} />更改</button></SettingRow>
            <SettingRow label="打开工作区" description="使用默认文件打开位置查看当前项目。"><button className="secondary-button" onClick={onReveal}><FolderOpen size={16} />打开</button></SettingRow>
          </SettingsGroup>
          <SettingsGroup title="终端与依赖">
            <SettingRow label="集成终端 Shell"><select aria-label="环境集成终端 Shell" value={preferences.terminalShell} onChange={(event) => onPreference({ terminalShell: event.target.value })}><option value="powershell">PowerShell</option><option value="cmd">命令提示符</option></select></SettingRow>
            <SettingRow label="Scodex 依赖项" description="当前工作空间 · Node.js、npm、Python、pip、Git"><Switch label="环境 Scodex 依赖项" checked={effectiveAgentSettings.workspaceDependencies} disabled={savingAgent || chatBusy || !workspaceRoot} onChange={(checked) => updateAgentSetting('workspaceDependencies', checked, 'workspace')} /></SettingRow>
            <SettingRow label="工作空间工具状态" description={tools.error || (tools.installed ? `Node.js ${tools.nodeVersion} · Python ${tools.pythonVersion} · pip ${tools.pipVersion}${tools.gitVersion ? ' · Git ' + tools.gitVersion : ''}` : '工具已随应用预置；启动时自动离线安装。')}><span className="settings-value">{tools.installed ? '已安装' : tools.error ? '需要修复' : '未安装'}</span></SettingRow>
          </SettingsGroup>
        </>}
        {active === 'hooks' && <HookSettings key={JSON.stringify([workspaceRoot, preferences.pluginsEnabled])} workspaceRoot={workspaceRoot} />}
        {active === 'computer' && <ComputerSettings preferences={preferences} integrationConfig={appState?.integrationConfig} desktopApps={appState?.desktopApps} onPreference={onPreference} onIntegrationUpdate={onIntegrationUpdate} />}
        {active === 'browser' && <BrowserSettings preferences={preferences} integrationConfig={appState?.integrationConfig} onPreference={onPreference} onIntegrationUpdate={onIntegrationUpdate} onCapture={onBrowserCapture} />}
        {active === 'git' && <GitSettings preferences={preferences} onPreference={onPreference} />}
        {active === 'about' && <><SettingsGroup title={<span className="settings-app-brand"><img src={workbenchLogo} width={32} height={32} alt="" aria-hidden="true" />Scodex</span>}><SettingRow label="当前版本"><span className="settings-value">{appState?.version || '—'}</span></SettingRow><SettingRow label="运行方式" description="Windows 桌面应用，可使用本地模型或已配置的在线模型。"><span className="settings-value">本地运行</span></SettingRow><SettingRow label="上下文用量"><span className="settings-value">请求用量与响应诊断见“模型与连接”</span></SettingRow></SettingsGroup><p className="settings-footnote">支持对话、项目与最近记录；本地输入输出由 AI 按需求处理。模型输出取决于服务可用性。</p></>}
      </div> : <div className="settings-search-empty"><Search size={30} /><h2>没有匹配的设置</h2><p>试试“字体”“标签”或“模型”。</p><button className="secondary-button" onClick={() => setSearch('')}>清除搜索</button></div>}
    </div>
    {licensesOpen && <LicenseDialog onClose={() => setLicensesOpen(false)} />}
  </section>;
}
