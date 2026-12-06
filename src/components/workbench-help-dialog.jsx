import React, { useEffect, useRef, useState } from 'react';
import './workbench-help-dialog.css';

const headings = {
  'help-docs': '工作台文档', 'help-news': '新功能', 'help-feedback': '反馈',
  'help-trace': '性能跟踪', 'help-update': '检查工作台更新',
};
const updateMessages = {
  available: '有更新可用。请从发布页获取适用的 Windows 安装包。',
  current: '本机已安装当前正式版本。',
  ahead: '本机版本高于当前公开版本。',
};

export function WorkbenchHelpDialog({ action, version, onClose }) {
  const dialog = useRef(null);
  const [update, setUpdate] = useState(null);
  const [trace, setTrace] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (operation, apply) => {
    setBusy(true);
    setError('');
    try { const result = await operation(); apply?.(result); }
    catch (failure) { setError(String(failure.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { setBusy(false); }
  };
  const refreshUpdate = () => run(window.scodex.checkWorkbenchUpdate, setUpdate);
  useEffect(() => {
    dialog.current.showModal();
    if (action === 'help-update') void refreshUpdate();
    if (action === 'help-trace') void run(window.scodex.getPerformanceTrace, setTrace);
  }, [action]);
  useEffect(() => {
    if (!trace?.recording || busy) return undefined;
    let active = true;
    const timer = setInterval(() => {
      window.scodex.getPerformanceTrace().then(result => { if (active) setTrace(result); }).catch(() => {});
    }, 1000);
    return () => { active = false; clearInterval(timer); };
  }, [trace?.recording, busy]);

  return <dialog ref={dialog} className="workbench-help-dialog" aria-labelledby="workbench-help-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2 id="workbench-help-title">{headings[action]}</h2><button className="secondary-button" autoFocus onClick={onClose}>关闭</button></header>
    {action === 'help-docs' && <dl>
      <dt>打开工作区</dt><dd>在文件菜单选择“打开文件夹”。侧栏可切换项目、继续已有聊天或创建独立聊天。</dd>
      <dt>控制文件与终端权限</dt><dd>从编辑菜单打开设置，在常规中核对默认权限。切换项目后，文件、终端和对话均按当前项目处理。</dd>
      <dt>查看任务产出的文件</dt><dd>在聊天摘要或内容标签页打开成品。摘要菜单可准备文档、演示文稿、电子表格和站点。</dd>
      <dt>修改快捷键</dt><dd>在设置中打开“键盘快捷键”，按名称或组合键搜索。保存后可立即用新按键操作。</dd>
    </dl>}
    {action === 'help-news' && <>
      <p>工作台 {version}</p>
      <ul><li>外观可分别保存浅色和深色主题、界面字体和代码字体。</li><li>摘要可生成文档、演示文稿、电子表格和站点，并核对成品归属。</li><li>浏览器可管理历史、下载记录、扩展和逐网站的工具权限。</li></ul>
      <button className="secondary-button" disabled={busy} onClick={() => run(() => window.scodex.openWorkbenchHelpLink('releases'))}>查看发布记录</button>
    </>}
    {action === 'help-feedback' && <>
      <p>在 Scodex 项目问题页报告问题。请提供工作台版本和可复现的操作步骤。</p>
      <button className="secondary-button" disabled={busy} onClick={() => run(() => window.scodex.openWorkbenchHelpLink('issues'))}>打开项目问题页</button>
    </>}
    {action === 'help-update' && <>
      <dl><dt>本机版本</dt><dd>{version}</dd><dt>公开正式版本</dt><dd>{update?.publishedVersion || '—'}</dd></dl>
      <p role="status">{busy ? '正在检查…' : update ? updateMessages[update.status] : ''}</p>
      <div className="workbench-help-actions"><button className="secondary-button" disabled={busy} onClick={refreshUpdate}>重新检查</button><button className="secondary-button" disabled={busy} onClick={() => run(() => window.scodex.openWorkbenchHelpLink('releases'))}>打开发布页</button></div>
    </>}
    {action === 'help-trace' && <>
      <p>记录工作台进程的性能事件，最长 60 秒。停止后保存到本机，可在 Perfetto 中打开。</p>
      <p role="status">{trace?.recording ? '正在跟踪' : trace?.latest ? '已保存：' + trace.latest : '尚无跟踪文件'}</p>
      <div className="workbench-help-actions">
        <button className="primary-button" disabled={busy || !trace} onClick={() => run(trace.recording ? window.scodex.stopPerformanceTrace : window.scodex.startPerformanceTrace, setTrace)}>{trace?.recording ? '停止并保存' : '开始跟踪'}</button>
        <button className="secondary-button" disabled={busy || !trace?.latest} onClick={() => run(window.scodex.openPerformanceTraces)}>打开跟踪文件夹</button>
      </div>
    </>}
    {(error || trace?.error) && <p role="alert">{error || trace.error}</p>}
  </dialog>;
}
