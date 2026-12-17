import { skillDisplayName, skillDisplayDescription } from '../../electron/skill-presentation.mjs';
import React, { useEffect, useState } from 'react';
import { BookOpen, ExternalLink, FolderOpen, Monitor, Plus, RefreshCw, Search, Settings2, X } from 'lucide-react';
import { BrowserContactSettings } from './browser-contact-settings.jsx';
import { BrowserLoginSettings } from './browser-login-settings.jsx';

export function IntegrationSwitch({ label, checked, onChange, disabled = false }) {
  return <button type="button" className={'settings-switch ' + (checked ? 'checked' : '')} role="switch" aria-label={label} aria-checked={Boolean(checked)} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}

function Row({ label, description, children }) {
  return <div className="settings-row"><div className="settings-row-copy"><strong>{label}</strong>{description && <p>{description}</p>}</div><div className="settings-row-control">{children}</div></div>;
}

function Group({ title, children, actions }) {
  return <section className="settings-section"><div className="integration-section-heading"><h2>{title}</h2>{actions}</div><div className="settings-row-group">{children}</div></section>;
}

function Segments({ label, value, options, onChange }) {
  return <div className="integration-segments" role="group" aria-label={label}>{options.map(([id, text]) => <button key={id} type="button" aria-pressed={value === id} className={value === id ? 'selected' : ''} onClick={() => onChange(id)}>{text}</button>)}</div>;
}

function useAction() {
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const run = async (operation) => {
    setError(''); setWorking(true);
    try { return await operation(); }
    catch (caught) { setError(String(caught.message || caught).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); return null; }
    finally { setWorking(false); }
  };
  return { error, working, run };
}

export function PluginSettings({ preferences, skills = [], inventory, onPreference, onPluginEnabled, onRefreshSkills }) {
  const [query, setQuery] = useState('');
  const action = useAction();
  const disabled = preferences.disabledSkillIds || [];
  const directories = preferences.skillDirectories || [];
  const configuredPlugins = (inventory?.plugins || []).filter((plugin) => !plugin.managed && plugin.configPath);
  const filtered = skills.filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(query.toLowerCase()));
  const save = async (update) => { const saved = await onPreference(update); if (!saved) throw new Error('保存失败，请重试。'); return saved; };
  const addDirectory = () => action.run(async () => {
    const directory = await window.scodex.chooseSkillDirectory();
    if (!directory) return;
    await save({ skillDirectories: [...new Set([...directories, directory])] });
    await onRefreshSkills();
  });
  return <div className="integration-settings plugin-settings">
    <div className="integration-toolbar"><div /><div className="integration-actions"><button className="secondary-button" disabled={action.working} onClick={() => action.run(() => window.scodex.openSkillDirectory())}>浏览目录</button><button className="primary-button" disabled={action.working || directories.length >= 20} onClick={addDirectory}><Plus size={15} />添加技能目录</button></div></div>
    <div className="integration-toolbar"><div className="integration-auto-note"><BookOpen size={17} /><span><strong>AI 自动调用 SKILL</strong><small>根据你的需求匹配本机技能指引，不在聊天中显示手动选择器。</small></span></div><label className="integration-search"><Search size={16} /><input aria-label="搜索已安装技能" placeholder="搜索技能" value={query} onChange={(event) => setQuery(event.target.value)} /></label></div>
    {action.error && <p className="integration-error" role="alert">{action.error}</p>}
    <div className="integration-toolbar plugin-master"><div><strong>允许 AI 使用本地技能</strong><p>启用后由 AI 根据需求自动匹配 SKILL.md，不需要手动选择。</p></div><IntegrationSwitch label="允许 AI 自动调用 SKILL" checked={preferences.skillsEnabled} onChange={(checked) => action.run(() => save({ skillsEnabled: checked }))} /></div>
    <div className="plugin-skill-list">{filtered.map((skill) => <div className="plugin-skill-row" key={skill.id}><span className="plugin-skill-icon"><BookOpen size={18} /></span><div><strong>{skillDisplayName(skill)}</strong><p>{skillDisplayDescription(skill)}</p><details><summary>原始名称和来源标识</summary><code>{skill.name}</code><br /><code>{skill.id}</code></details></div><span className="plugin-skill-source">{skill.sourceLabel || (skill.id.startsWith('custom:') ? '自选目录' : skill.source.startsWith('skills/') ? '个人' : '插件')}</span><IntegrationSwitch label={`允许调用 ${skillDisplayName(skill)}`} checked={!disabled.includes(skill.id)} disabled={!preferences.skillsEnabled || action.working} onChange={(checked) => action.run(() => save({ disabledSkillIds: checked ? disabled.filter((id) => id !== skill.id) : [...disabled, skill.id] }))} /></div>)}</div>
    {!filtered.length && <p className="integration-empty">{skills.length ? '没有匹配的技能' : '未找到可读取的 SKILL.md，可添加本地技能目录。'}</p>}
    <div className="integration-actions"><button className="secondary-button" disabled={action.working} onClick={() => action.run(onRefreshSkills)}><RefreshCw size={15} />重新读取</button></div>
    <Group title="Codex 插件配置">
      {configuredPlugins.length ? configuredPlugins.map((plugin) => <Row key={plugin.id} label={plugin.name} description={`${plugin.source} · ${plugin.provider}`}><IntegrationSwitch label={`启用插件 ${plugin.name}`} checked={plugin.codexEnabled !== false} disabled={action.working} onChange={(checked) => action.run(() => onPluginEnabled(plugin.id, checked))} /></Row>) : <Row label="未发现可配置插件" description="已读取本机 .codex 配置；插件启用状态会显示在这里。" />}
    </Group>
    {directories.length > 0 && <Group title="自选技能目录">{directories.map((directory) => <Row key={directory} label={directory} description="从该目录读取 SKILL.md；移除不会删除本地文件。"><button className="icon-button" aria-label={`移除目录 ${directory}`} disabled={action.working} onClick={() => action.run(async () => { await save({ skillDirectories: directories.filter((item) => item !== directory) }); await onRefreshSkills(); })}><X size={16} /></button></Row>)}</Group>}
    <p className="settings-footnote">技能内容会在 AI 判断当前需求需要时提交给模型；聊天工具栏不再提供手动技能选择器。</p>
  </div>;
}

const DEFAULT_COMPUTER_CONFIG = { accentColor: '#339CFF', direction: 'ltr', locale: 'zh-CN', strings: { usingComputer: 'Scodex 正在使用你的电脑', escToCancel: '按 Esc 可停止' } };
const DEFAULT_BROWSER_CONFIG = { approvalMode: 'ask', downloadApprovalMode: 'ask', fullCdpAccessEnabled: false };

export function ComputerSettings({ preferences, integrationConfig, desktopApps = [], onPreference, onIntegrationUpdate }) {
  const action = useAction();
  const controlled = preferences.computerControlAppIds || [];
  const alwaysAllowed = desktopApps.filter((application) => controlled.includes(application.id));
  const allowedExecutables = preferences.computerControlAllowedExecutables || [];
  const savedComputer = integrationConfig?.computer || DEFAULT_COMPUTER_CONFIG;
  const [draft, setDraft] = useState({ ...DEFAULT_COMPUTER_CONFIG, ...savedComputer, strings: { ...DEFAULT_COMPUTER_CONFIG.strings, ...(savedComputer.strings || {}) } });
  useEffect(() => setDraft({ ...DEFAULT_COMPUTER_CONFIG, ...savedComputer, strings: { ...DEFAULT_COMPUTER_CONFIG.strings, ...(savedComputer.strings || {}) } }), [savedComputer.accentColor, savedComputer.direction, savedComputer.locale, savedComputer.strings?.usingComputer, savedComputer.strings?.escToCancel]);
  const updateDraft = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const updateString = (key, value) => setDraft((current) => ({ ...current, strings: { ...current.strings, [key]: value } }));
  const saveComputerConfig = () => action.run(async () => {
    const saved = await onIntegrationUpdate?.({ computer: draft });
    if (!saved) throw new Error('电脑操控配置保存失败，请重试。');
  });
  return <div className="integration-settings">
    <Group title="始终允许的应用">
      {alwaysAllowed.map((application) => <Row key={application.id} label={application.name}><Monitor size={18} aria-hidden="true" /></Row>)}
      {allowedExecutables.map((executable) => <Row key={executable} label={executable.split(/[\\/]/).at(-1)} description={executable}>
        <button type="button" className="secondary-button" disabled={action.working} onClick={() => action.run(() => onPreference({ revokeComputerExecutable: executable }))}>撤销授权</button>
      </Row>)}
      {!alwaysAllowed.length && !allowedExecutables.length && <Row label="尚未授权应用" />}
    </Group>
    <Group title="控制">
      <Row label="停止电脑操控" description="电脑操控运行时，Esc 或状态条“停止”会取消本轮操控。"><kbd>Esc</kbd></Row>
      {desktopApps.map((application) => {
        const authorized = controlled.includes(application.id);
        const browser = ['chrome', 'edge'].includes(application.id);
        const canOpen = (preferences.computerControlEnabled || authorized) && !action.working;
        return <Row key={application.id} label={application.name} description={application.installed ? '已检测到应用' : '未检测到应用'}>
          <div className="integration-actions">
            {application.installed && <button type="button" className="secondary-button" aria-label={`打开 ${application.name}`} disabled={!canOpen} onClick={() => action.run(() => window.scodex.openDesktopApp(application.id))}>打开</button>}
            {application.installed && browser && <button type="button" className="icon-button" aria-label={`管理 ${application.name} 扩展`} title="管理扩展" disabled={!canOpen} onClick={() => action.run(() => window.scodex.openDesktopApp(application.id, 'extensions'))}><Settings2 size={16} /></button>}
            <IntegrationSwitch label={`允许操控 ${application.name}`} checked={authorized} disabled={(!application.installed && !authorized) || action.working} onChange={(checked) => onPreference({ computerControlAppIds: checked ? [...controlled, application.id] : controlled.filter((id) => id !== application.id) })} />
          </div>
        </Row>;
      })}
      <Row label="任意应用" description="首次访问应用时请求授权。"><IntegrationSwitch label="允许操控任意应用" checked={preferences.computerControlEnabled} onChange={(checked) => onPreference({ computerControlEnabled: checked })} /></Row>
    </Group>
    <Group title="电脑操控外观与文案">
      <Row label="跟随工作台外观" description="悬浮提示条同步工作台的浅色、深色和强调色。"><IntegrationSwitch label="电脑操控跟随工作台外观" checked={preferences.computerFollowTheme !== false} onChange={(checked) => action.run(async () => { if (!await onPreference({ computerFollowTheme: checked })) throw new Error('外观设置保存失败，请重试。'); })} /></Row>
      <Row label="独立强调色" description="关闭外观联动后使用此颜色。"><input type="color" aria-label="电脑操控强调色" disabled={preferences.computerFollowTheme !== false} value={draft.accentColor} onChange={(event) => updateDraft('accentColor', event.target.value.toUpperCase())} /></Row>
      <Row label="文字方向"><select aria-label="电脑操控文字方向" value={draft.direction} onChange={(event) => updateDraft('direction', event.target.value)}><option value="ltr">从左到右</option><option value="rtl">从右到左</option></select></Row>
      <Row label="语言区域"><input className="integration-prefix" aria-label="电脑操控语言区域" maxLength={32} value={draft.locale} onChange={(event) => updateDraft('locale', event.target.value)} /></Row>
      <Row label="使用电脑提示"><input className="integration-prefix" aria-label="使用电脑提示" maxLength={240} value={draft.strings.usingComputer} onChange={(event) => updateString('usingComputer', event.target.value)} /></Row>
      <Row label="停止提示"><input className="integration-prefix" aria-label="停止提示" maxLength={240} value={draft.strings.escToCancel} onChange={(event) => updateString('escToCancel', event.target.value)} /></Row>
      <Row label="保存配置" description={integrationConfig?.root ? `配置目录：${integrationConfig.root}` : '未找到参考配置目录，将在保存时创建。'}><button className="primary-button" type="button" disabled={action.working} onClick={saveComputerConfig}>{action.working ? '保存中…' : '保存电脑操控配置'}</button></Row>
    </Group>
    {action.error && <p className="integration-error" role="alert">{action.error}</p>}
    <p className="settings-footnote">关闭外观联动后，悬浮提示条从 `.codex/computer-use/config.json` 读取独立颜色；方向、语言和文案始终从该配置读取。工具仍受当前授权策略与 Windows 用户权限限制。</p>
  </div>;
}

export function BrowserSettings({ preferences, integrationConfig, onPreference, onIntegrationUpdate }) {
  const [contactManagerOpen, setContactManagerOpen] = useState(false);
  const [loginManagerOpen, setLoginManagerOpen] = useState(false);
  const action = useAction();
  const [history, setHistory] = useState(null);
  const [downloads, setDownloads] = useState(null);
  const [extensions, setExtensions] = useState(null);
  const [externalEndpoint, setExternalEndpoint] = useState(preferences.browserExternalEndpoint || '');
  useEffect(() => setExternalEndpoint(preferences.browserExternalEndpoint || ''), [preferences.browserExternalEndpoint]);
  const [ruleHost, setRuleHost] = useState('');
  const [feedback, setFeedback] = useState('');
  useEffect(() => window.scodex.onBrowserDownloadError((message) => setFeedback(message)), []);
  useEffect(() => { let active = true; window.scodex.getBrowserExtensions().then(value => { if (active) setExtensions(value); })
    .catch(error => { if (active) setFeedback(String(error.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); });
    return () => { active = false; }; }, []);
  const rules = preferences.browserSiteRules || [];
  const browserConfig = integrationConfig?.browser || DEFAULT_BROWSER_CONFIG;
  const saveIntegration = (update) => action.run(async () => {
    const saved = await onIntegrationUpdate?.({ browser: update });
    if (!saved) throw new Error('浏览器配置保存失败，请重试。');
  });
  const save = async (update) => {
    const saved = await onPreference(update);
    if (!saved) throw new Error('保存失败，请重试。');
    return saved;
  };
  const updateRule = (host, update) => action.run(() => save({ browserSiteRules: rules.map((rule) => rule.host === host ? { ...rule, ...update } : rule) }));
  const addRule = () => action.run(async () => {
    let url;
    try { url = new URL(ruleHost.includes('://') ? ruleHost : `https://${ruleHost}`); } catch { throw new Error('请输入有效的网站地址。'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || !url.hostname) throw new Error('请输入 HTTP 或 HTTPS 网站地址。');
    const host = url.hostname.toLowerCase();
    if (rules.some((rule) => rule.host === host)) throw new Error('该网站已经添加。');
    if (rules.length >= 200) throw new Error('最多保存 200 个网站规则。');
    await save({ browserSiteRules: [...rules, { host, browse: 'allow', download: 'allow', cdp: 'allow', upload: 'allow', websiteTools: 'inherit', camera: false, microphone: false }] });
    setRuleHost('');
  });
  return <div className="integration-settings">
    <Group><Row label="浏览器" description="显示内置标签工作台，网页与本地文件和模型接口隔离。"><IntegrationSwitch label="启用内置浏览器" checked={preferences.browserPanelOpen} onChange={(checked) => onPreference({ browserPanelOpen: checked })} /></Row></Group>
    <Group title="AI 网页操作"><Row label="允许 AI 使用内置浏览器" description="执行任务时可搜索、读取网页并直接操作；使用独立临时会话，与手工页面的登录信息分开。"><IntegrationSwitch label="允许 AI 使用内置浏览器" checked={preferences.browserAiEnabled} onChange={(checked) => onPreference({ browserAiEnabled: checked })} /></Row><Row label="操作审批" description="保存到 `.codex/browser/config.toml` 的 `approval_mode`。"><Segments label="浏览器操作审批" value={browserConfig.approvalMode} options={[[ 'ask', '每次询问' ], [ 'never_ask', '不询问' ]]} onChange={(value) => saveIntegration({ approvalMode: value })} /></Row><Row label="下载审批" description="保存到 `download_approval_mode`；不询问时直接保存到下载目录。"><Segments label="浏览器下载审批" value={browserConfig.downloadApprovalMode} options={[[ 'ask', '保存前询问' ], [ 'never_ask', '不询问' ]]} onChange={(value) => saveIntegration({ downloadApprovalMode: value })} /></Row><Row label="临时会话" description="仅当前项目和对话可由 AI 操作；切换项目、关闭 AI 浏览器或完整退出会清理。托盘隐藏保留页面。"><span className="settings-value">项目隔离</span></Row></Group>
    <Group title="连接 Chrome / Edge"><Row label="外部浏览器调试地址" description="连接已启用远程调试的本机浏览器，使用其现有标签和登录状态。例如 http://127.0.0.1:9222；浏览器需以独立用户目录启动调试端口。"><div className="external-browser-connection"><input aria-label="外部浏览器调试地址" placeholder="http://127.0.0.1:9222" value={externalEndpoint} onChange={event => setExternalEndpoint(event.target.value)} /><button className="secondary-button" disabled={action.working} onClick={() => action.run(async () => { await save({ browserExternalEndpoint: externalEndpoint.trim() }); setFeedback(externalEndpoint.trim() ? '外部浏览器地址已保存' : '外部浏览器已断开'); })}>保存</button><button className="secondary-button" disabled={action.working || !preferences.browserExternalEndpoint} onClick={() => action.run(async () => { const result=await window.scodex.testExternalBrowser(); setFeedback('连接成功 · '+result.tabs+' 个网页标签'); })}>测试连接</button></div></Row></Group>
    <Group title="AI 操作审批"><Row label="审批方式" description="实际工具调用仍遵循 Scodex 当前权限边界。"><span className="settings-value">{browserConfig.approvalMode === 'never_ask' ? '不额外询问' : '按当前权限策略'}</span></Row></Group>
    <Group title="常规">
      <Row label="网页 URL 和链接打开位置" description="控制网页新窗口链接；地址栏输入始终在内置浏览器打开。"><select aria-label="网页链接打开位置" value={preferences.browserLinkOpenTarget || 'builtin'} onChange={(event) => onPreference({ browserLinkOpenTarget: event.target.value })}><option value="system">默认浏览器</option><option value="builtin">Scodex</option></select></Row>
      <Row label="本地 URL 打开位置" description="localhost 和回环地址的新窗口链接。"><select aria-label="本地 URL 打开位置" value={preferences.browserLocalUrlTarget || 'builtin'} onChange={(event) => onPreference({ browserLocalUrlTarget: event.target.value })}><option value="builtin">Scodex</option><option value="system">默认浏览器</option></select></Row>
      <Row label="显示完整网址" description="在地址栏中显示路径、查询参数和片段。"><IntegrationSwitch label="显示完整网址" checked={preferences.browserShowFullUrl !== false} onChange={(checked) => onPreference({ browserShowFullUrl: checked })} /></Row>
      <Row label="浏览数据" description="清除内置浏览器的网站数据、缓存、浏览历史和下载记录；会退出网站登录，不删除已下载文件。"><button className="secondary-button" disabled={action.working} onClick={() => { if (window.confirm('清除内置浏览器的网站数据和缓存？此操作会退出网站登录。')) action.run(async () => { await window.scodex.browserAction({ type: 'clear-data' }); setHistory([]); setDownloads([]); setFeedback('浏览数据已清除'); }); }}>清除浏览数据</button></Row>
      <Row label="浏览历史" description="查看和管理手工浏览的页面，最多保留 500 条；重启后仍可查看。"><button className="secondary-button" disabled={action.working} onClick={() => action.run(async () => setHistory(await window.scodex.getBrowserHistory()))}>管理</button></Row>
      <Row label="批注截图" description="从手工网页标签的选项菜单采集并批注，加入聊天前不会发送。"><span className="settings-value">网页标签选项</span></Row>
      <Row label="批注截图范围"><select aria-label="批注截图范围" value={preferences.browserScreenshotRegion || 'full'} disabled={action.working} onChange={event => { const value = event.target.value; action.run(() => save({ browserScreenshotRegion: value })); }}><option value="full">始终包含</option><option value="selection">仅限拖拽选中区域</option></select></Row>
      <Row label="网页截图默认操作" description="在网页标签选项中将默认操作排在前面；也可临时选择另一项。截图只加入当前聊天草稿。"><select aria-label="网页截图默认操作" value={preferences.browserScreenshotAction || 'annotate'} disabled={action.working} onChange={event => { const value = event.target.value; action.run(() => save({ browserScreenshotAction: value })); }}><option value="annotate">先批注</option><option value="attach">直接加入聊天草稿</option></select></Row>
      <Row label="AI 网页截图" description="决定 AI 是否可将网页视口图片加入任务上下文。"><Segments label="AI 网页截图访问" value={preferences.browserScreenshotAccess || 'ask'} options={[[ 'ask', '每次询问' ], [ 'allow', '允许' ], [ 'block', '禁止' ]]} onChange={value => save({ browserScreenshotAccess: value })} /></Row>
    </Group>
    {history && <Group title={`浏览历史 (${history.length})`} actions={history.length > 0 && <button className="secondary-button" disabled={action.working} onClick={() => { if (window.confirm('清空浏览历史？')) action.run(async () => setHistory(await window.scodex.browserAction({ type: 'clear-history' }))); }}>清空历史</button>}>{history.length ? history.map((item) => <Row key={item.id} label={item.title || new URL(item.url).hostname} description={item.url}><div className="integration-actions"><button className="icon-button" aria-label={`重新打开 ${item.title}`} title="重新打开" onClick={() => action.run(() => window.scodex.browserAction({ type: 'new', url: item.url }))}><ExternalLink size={16} /></button><button className="icon-button" aria-label={`移除浏览记录 ${item.title}`} title="移除记录" disabled={action.working} onClick={() => action.run(async () => setHistory(await window.scodex.browserAction({ type: 'remove-history', id: item.id })))}><X size={16} /></button></div></Row>) : <Row label="暂无浏览记录" />}</Group>}
    <Group title="自动填充和密码">
      <Row label="密码管理器" description="使用系统加密保存登录记录。在手工标签页选择填写，应用不会代为提交。"><button type="button" className="secondary-button" aria-label="管理密码" aria-expanded={loginManagerOpen} onClick={() => setLoginManagerOpen(open => !open)}>管理</button></Row>
      {loginManagerOpen && <BrowserLoginSettings />}
      <Row label="联系信息"><button type="button" className="secondary-button" aria-label="管理联系信息" aria-expanded={contactManagerOpen} onClick={() => setContactManagerOpen(open => !open)}>管理</button></Row>
      {contactManagerOpen && <BrowserContactSettings />}
    </Group>
    <Group title="扩展程序"><Row label="本地扩展" description="已解压的扩展作用于所有项目的手工网页标签。"><button className="secondary-button" disabled={action.working} onClick={() => action.run(async () => { const result = await window.scodex.addBrowserExtension(); if (result) setExtensions(result); })}><Plus size={16} />添加扩展</button></Row>
      {extensions?.map(extension => <Row key={extension.path} label={`${extension.name} ${extension.version}`} description={extension.error ? `${extension.path} · ${extension.error}` : extension.path}><div className="integration-actions"><IntegrationSwitch label={`启用 ${extension.name}`} checked={extension.enabled && extension.loaded} disabled={action.working} onChange={enabled => action.run(async () => setExtensions(await window.scodex.setBrowserExtensionEnabled(extension.path, enabled)))} /><button className="icon-button" aria-label={`移除扩展 ${extension.name}`} title="移除扩展" disabled={action.working} onClick={() => action.run(async () => { const result = await window.scodex.removeBrowserExtension(extension.path); if (result) setExtensions(result); })}><X size={16} /></button></div></Row>)}
      {extensions?.length === 0 && <Row label="暂无扩展" />}</Group>
    <Group title="下载">
      <Row label="位置" description={preferences.browserDownloadDirectory || '系统下载文件夹'}><button className="secondary-button" disabled={action.working} onClick={() => action.run(async () => { const directory = await window.scodex.chooseBrowserDownloadDirectory(); if (directory) await onPreference({ browserDownloadDirectory: directory }); })}>更改</button></Row>
      <Row label="下载前询问保存位置" description="启用时每次手工下载使用系统保存对话框；关闭后保存到上述目录。"><IntegrationSwitch label="下载前询问保存位置" checked={preferences.browserAskBeforeDownload !== false} disabled={action.working} onChange={(checked) => action.run(() => save({ browserAskBeforeDownload: checked }))} /></Row>
      <Row label="下载历史记录" description="查看已完成的下载，最多保留 500 条；清理记录不会删除文件。"><button className="secondary-button" disabled={action.working} onClick={() => action.run(async () => setDownloads(await window.scodex.getBrowserDownloads()))}>管理下载历史记录</button></Row>
    </Group>
    {downloads && <Group title={`下载历史记录 (${downloads.length})`} actions={downloads.length > 0 && <button className="secondary-button" disabled={action.working} onClick={() => { if (window.confirm('清空下载历史记录？已下载文件会保留。')) action.run(async () => setDownloads(await window.scodex.browserAction({ type: 'clear-download-history' }))); }}>清空记录</button>}>{downloads.length ? downloads.map((item) => <Row key={item.id} label={item.filename} description={`${item.path} · ${item.source}`}><div className="integration-actions"><button className="icon-button" aria-label={`定位下载 ${item.filename}`} title="在文件夹中显示" disabled={action.working} onClick={() => action.run(() => window.scodex.browserAction({ type: 'reveal-download', id: item.id }))}><FolderOpen size={16} /></button><button className="icon-button" aria-label={`移除下载记录 ${item.filename}`} title="移除记录" disabled={action.working} onClick={() => action.run(async () => setDownloads(await window.scodex.browserAction({ type: 'remove-download', id: item.id })))}><X size={16} /></button></div></Row>) : <Row label="暂无下载记录" />}</Group>}
    <Group title="浏览器权限"><Row label="网站设置" description="下方可为具体网站配置浏览、下载、上传、摄像头和麦克风权限。上传规则也适用于该站向其他站发送的文件、Blob 及 multipart 表单。" /><Row label="历史记录" description="选择 AI 是否可读取手工浏览记录；默认每次询问。"><Segments label="AI 浏览历史访问" value={preferences.browserHistoryAccess || 'ask'} options={[[ 'ask', '每次询问' ], [ 'allow', '允许' ], [ 'block', '禁止' ]]} onChange={value => save({ browserHistoryAccess: value })} /></Row><Row label="默认使用网站工具" description="站点可覆盖默认权限。执行前会显示网站、工具和参数供确认。"><IntegrationSwitch label="默认使用网站工具" checked={Boolean(preferences.browserPreferWebsiteTools)} disabled={action.working} onChange={checked => save({ browserPreferWebsiteTools: checked })} /></Row></Group>
    <Group title="网站权限">
      <form className="integration-site-form" onSubmit={(event) => { event.preventDefault(); addRule(); }}><input aria-label="网站或主机名" placeholder="example.com 或 localhost" value={ruleHost} onChange={(event) => setRuleHost(event.target.value)} /><button className="secondary-button" disabled={action.working || !ruleHost.trim()}><Plus size={15} />添加</button></form>
      <div className="integration-site-table" tabIndex={0} role="region" aria-label="网站权限表">
        <div className="integration-site-head"><strong>网站或模式</strong><span>浏览</span><span>下载</span><span>上传</span><span>CDP</span><span>网站工具</span><span>设备权限</span></div>
        <div className="integration-site-row"><strong>默认</strong><span>允许</span><span>允许</span><span>允许</span><span>允许</span><span>{preferences.browserPreferWebsiteTools ? '允许' : '禁止'}</span><span>禁止</span></div>
        {rules.map((rule) => <div className="integration-site-row" key={rule.host}>
          <strong>{rule.host}<button className="icon-button small" aria-label={`移除网站 ${rule.host}`} disabled={action.working} onClick={() => action.run(() => save({ browserSiteRules: rules.filter((item) => item.host !== rule.host) }))}><X size={14} /></button></strong>
          {[['browse', '浏览'], ['download', '下载'], ['upload', '上传'], ['cdp', 'CDP'], ['websiteTools', '网站工具']].map(([key, label]) => <select key={key} aria-label={`${rule.host} ${label}权限`} value={rule[key] || (key === 'websiteTools' ? 'inherit' : 'allow')} disabled={action.working} onChange={(event) => updateRule(rule.host, { [key]: event.target.value })}>{key === 'websiteTools' && <option value="inherit">使用默认</option>}<option value="allow">允许</option><option value="block">禁止</option></select>)}
          <span className="integration-device-controls"><label><input type="checkbox" aria-label={`${rule.host} 摄像头`} checked={rule.camera} disabled={action.working} onChange={(event) => updateRule(rule.host, { camera: event.target.checked })} />摄像头</label><label><input type="checkbox" aria-label={`${rule.host} 麦克风`} checked={rule.microphone} disabled={action.working} onChange={(event) => updateRule(rule.host, { microphone: event.target.checked })} />麦克风</label></span>
        </div>)}
      </div>
    </Group>
    <Group title="开发者模式"><Row label="启用完整 CDP 访问权限" description="向模型开放当前对话 AI 标签的完整调试命令与事件；可读取敏感网页数据、运行脚本、修改页面及提交请求。仅使用独立临时会话，仍遵循当前审批策略。"><IntegrationSwitch label="启用完整 CDP 访问权限" checked={Boolean(browserConfig.fullCdpAccessEnabled)} disabled={!preferences.browserAiEnabled || action.working} onChange={(checked) => saveIntegration({ fullCdpAccessEnabled: checked })} /></Row><Row label="配置目录" description={integrationConfig?.root || '未找到 .codex 配置目录，将在保存时创建。'} /></Group>
    {action.error && <p className="integration-error" role="alert">{action.error}</p>}{feedback && <p role="status">{feedback}</p>}
  </div>;
}

export function GitSettings({ preferences, onPreference }) {
  const [prefix, setPrefix] = useState(preferences.gitBranchPrefix ?? 'scodex/');
  const [commit, setCommit] = useState(preferences.gitCommitInstructions || '');
  const [pullRequest, setPullRequest] = useState(preferences.gitPullRequestInstructions || '');
  const [error, setError] = useState('');
  const persist = async (update) => {
    const saved = await onPreference(update);
    if (!saved) { setError('保存失败，请重试。'); return false; }
    setError(''); return true;
  };
  const savePrefix = async () => {
    const value = prefix.trim();
    if (value && (/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(value) || value.includes('..') || value.includes('@{') || value.startsWith('/') || value.startsWith('-') || value.includes('//') || value.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock')) || value.endsWith('.'))) {
      setError('请输入有效的 Git 分支前缀，例如 scodex/。'); return;
    }
    await persist({ gitBranchPrefix: value });
  };
  const saveCommit = () => persist({ gitCommitInstructions: commit });
  const savePullRequest = () => persist({ gitPullRequestInstructions: pullRequest });
  return <div className="integration-settings git-settings">
    <Group>
      <Row label="分支前缀" description="Scodex 提议创建新分支时使用的前缀。"><input className="integration-prefix" aria-label="分支前缀" maxLength={80} value={prefix} onChange={(event) => setPrefix(event.target.value)} onBlur={savePrefix} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></Row>
      <Row label="Pull Request 合并方法" description="生成合并建议时使用的默认方式。"><Segments label="Pull Request 合并方法" value={preferences.gitMergeMethod || 'merge'} options={[[ 'merge', '合并' ], [ 'squash', '压缩合并' ]]} onChange={(value) => persist({ gitMergeMethod: value })} /></Row>
      <Row label="始终强制推送" description="在版本控制中启用受保护的强制推送，并将此偏好用于生成推送命令。"><IntegrationSwitch label="始终强制推送" checked={preferences.gitForcePush} onChange={(checked) => persist({ gitForcePush: checked })} /></Row>
      <Row label="创建草稿 Pull Request" description="生成 PR 创建命令时默认使用草稿。"><IntegrationSwitch label="创建草稿 Pull Request" checked={preferences.gitDraftPullRequest !== false} onChange={(checked) => persist({ gitDraftPullRequest: checked })} /></Row>
      <Row label="审查结果呈现方式" description="选择审查建议的排版偏好。"><Segments label="审查结果呈现方式" value={preferences.gitReviewResultMode || 'inline'} options={[[ 'inline', '内联' ], [ 'separate', '单独' ]]} onChange={(value) => persist({ gitReviewResultMode: value })} /></Row>
    </Group>
    {error && <p className="integration-error" role="alert">{error}</p>}
    <section className="integration-instructions"><label htmlFor="git-commit-instructions">提交指令</label><p>将添加到提交信息生成提示中</p><textarea id="git-commit-instructions" aria-label="提交指令" placeholder="添加提交信息指引…" maxLength={8000} value={commit} onChange={(event) => { setCommit(event.target.value); persist({ gitCommitInstructions: event.target.value }); }} onBlur={saveCommit} /></section>
    <section className="integration-instructions"><label htmlFor="git-pr-instructions">Pull Request 指令</label><p>将添加到 PR 标题/描述生成提示中</p><textarea id="git-pr-instructions" aria-label="Pull Request 指令" placeholder="添加 Pull Request 指引…" maxLength={8000} value={pullRequest} onChange={(event) => { setPullRequest(event.target.value); persist({ gitPullRequestInstructions: event.target.value }); }} onBlur={savePullRequest} /></section>
    <p className="settings-footnote">分支前缀在离开输入框时校验保存，其余选项和指令自动保存，并用于 Git 任务的模型指引。左侧“版本控制”可查看差异、暂存、创建本地提交和分支，隔离工作树可作为项目打开。远端推送、PR 创建／合并和独立审查聊天仍需明确执行。</p>
  </div>;
}
