import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, CircleAlert, Code2, Download, GitBranch, Package, RefreshCw, ShieldCheck, Terminal } from 'lucide-react';
import './runtime-environment.css';

const statusText = { ready: '可用', missing: '缺失', incompatible: '版本不兼容', error: '检测失败' };
const sourceText = { scodex: 'Scodex 专用', system: '系统 PATH', windows: 'Windows 系统', 'scodex-cli': '独立 CLI' };
const icons = { node: Code2, npm: Package, python: Code2, pip: Package, git: GitBranch, shell: Terminal, cli: Terminal };
const describe = result => `${statusText[result.status] || '未检测'}${result.version ? ' · ' + result.version : ''}`;

export function RuntimeEnvironment({ enabled, terminalShell, projectId, disabled, onToolsUpdated }) {
  const [report, setReport] = useState(null);
  const [working, setWorking] = useState('check');
  const [error, setError] = useState('');
  const [output, setOutput] = useState('');
  const [feedback, setFeedback] = useState('');
  const [progress, setProgress] = useState(null);
  const request = useRef(0);
  const mounted = useRef(true);
  const lock = useRef(false);
  const onUpdated = useRef(onToolsUpdated);
  onUpdated.current = onToolsUpdated;
  const check = useCallback(async () => {
    const id = ++request.current;
    setWorking('check'); setError('');
    try {
      const value = await window.scodex.checkRuntimeEnvironment();
      if (!mounted.current || id !== request.current) return;
      setReport(value);
      setWorking(value.busy ? 'repair' : '');
      if (value.busy) setProgress(value.progress);
    } catch (cause) {
      if (mounted.current && id === request.current) { setError(String(cause.message || cause)); setWorking(''); }
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current += 1; };
  }, []);
  useEffect(() => { void check(); }, [check, enabled, terminalShell, projectId]);
  useEffect(() => window.scodex.onWorkspaceToolsProgress(value => {
    if (!mounted.current) return;
    setProgress(value);
    if (['complete', 'error'].includes(value.stage) && !lock.current) void check();
  }), [check]);
  const repair = async () => {
    if (lock.current) return;
    lock.current = true;
    const id = ++request.current;
    setWorking('repair'); setError(''); setOutput(''); setFeedback(''); setProgress(null);
    try {
      const result = await window.scodex.repairRuntimeEnvironment();
      if (!mounted.current || id !== request.current) return;
      if (result.report) setReport(result.report);
      if (result.tools) onUpdated.current?.(result.tools);
      setOutput(result.output || '');
      if (!result.ok) setError('安装未完成，上一可用安装保持不变。请查看安装记录，检查网络或目录权限后重试。');
      else setFeedback(result.unchanged ? '检测完成，专用工具均可用，无需下载安装。' : '专用工具已安装并通过复检。新建的终端和任务将使用新环境。');
    } catch (cause) {
      if (mounted.current && id === request.current) setError(String(cause.message || cause));
    } finally {
      lock.current = false;
      if (mounted.current) {
        if (id === request.current) setWorking('');
        else void check();
      }
    }
  };
  const busy = Boolean(working);
  const allReady = report?.ok;
  const percent = progress?.total > 0 ? Math.min(100, progress.received / progress.total * 100) : undefined;
  return <section className="runtime-environment" aria-labelledby="runtime-environment-title" aria-busy={busy}>
    <header className="runtime-environment-heading">
      <div className="runtime-environment-symbol"><ShieldCheck size={23} aria-hidden="true" /></div>
      <div><h2 id="runtime-environment-title">执行环境</h2><p>检测工具是否真正可运行，缺少时自动补齐。</p></div>
      <span className={'runtime-environment-status ' + (allReady ? 'is-ready' : 'is-warning')}>
        {allReady ? <CheckCircle2 size={15} aria-hidden="true" /> : <CircleAlert size={15} aria-hidden="true" />}
        {working === 'check' ? '检测中' : !report ? '尚未检测' : allReady ? '环境就绪' : `${report.missing} 项待处理`}
      </span>
    </header>
    <div className="runtime-environment-actions">
      <button type="button" className="primary-button" disabled={busy || disabled} onClick={repair}><Download size={16} aria-hidden="true" />{working === 'repair' ? '正在检测与安装' : '一键检测并安装'}</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={check}><RefreshCw size={16} aria-hidden="true" />仅检测</button>
    </div>
    <p className="runtime-environment-note">优先使用已校验缓存和内置包，缺包时从固定官方源下载并校验 SHA-256。安装到 Scodex 专用目录，不改系统 PATH，也不覆盖现有系统工具。</p>
    {working === 'repair' && <div className="runtime-environment-progress" role="status"><span>{progress?.message || '正在检查缺失组件。'}</span>
      {progress?.received > 0 && <span>{(progress.received / 1024 / 1024).toFixed(1)}{progress.total > 0 ? ` / ${(progress.total / 1024 / 1024).toFixed(1)}` : ''} MB</span>}
      <progress aria-label="当前组件安装进度" max={100} value={percent} />
    </div>}
    {error && <p className="runtime-environment-feedback is-error" role="alert">{error}</p>}
    {feedback && <p className="runtime-environment-feedback is-ready" role="status">{feedback}</p>}
    {report && !report.enabled && <p className="runtime-environment-feedback is-warning">当前工作空间关闭了 Scodex 依赖项，执行时使用系统环境。安装完成后，可在下方开启 Scodex 依赖项以使用专用工具。</p>}
    {report?.managedError && <p className="runtime-environment-feedback is-warning">{report.managedError}</p>}
    <div className="runtime-environment-list">{report?.items.map(item => {
      const Icon = icons[item.id] || Package;
      return <details className="runtime-environment-item" key={item.id} data-runtime-id={item.id} data-runtime-status={item.status}>
        <summary><span className="runtime-environment-tool-icon"><Icon size={19} aria-hidden="true" /></span><span className="runtime-environment-tool-copy"><strong>{item.name}{!item.required && <small>可选</small>}</strong><span>{item.status === 'ready' ? `${item.version} · ${sourceText[item.source] || item.source}` : item.impact}</span></span><span className={'runtime-environment-item-state is-' + item.status}>{item.status === 'ready' ? <CheckCircle2 size={15} aria-hidden="true" /> : <CircleAlert size={15} aria-hidden="true" />}{statusText[item.status]}</span></summary>
        <div className="runtime-environment-details"><p>{item.impact}</p><p>{item.detail}</p>{item.path && <code>{item.path}</code>}
          {item.managed && <dl><dt>Scodex 专用</dt><dd>{describe(item.managed)}</dd><dt>系统环境</dt><dd>{describe(item.system)}</dd><dt>安装目标版本</dt><dd>{item.target}</dd></dl>}
          {item.managed && item.managed.status !== 'ready' && <p>一键安装会补齐或修复专用工具组，检查成功后整体启用。原有安装保留。</p>}
          {item.advice && <p>{item.advice}</p>}
        </div>
      </details>;
    })}</div>
    {report && <p className="runtime-environment-note">检测于 {new Date(report.detectedAt).toLocaleString()}。这里只管理通用执行工具，项目专用库由项目依赖文件和安装流程管理。</p>}
    {output && <details className="runtime-environment-log"><summary>查看安装记录</summary><pre tabIndex={0}>{output}</pre></details>}
  </section>;
}
