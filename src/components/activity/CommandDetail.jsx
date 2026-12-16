import React, { useEffect, useState } from 'react';
import { Check, CircleAlert, Copy, LoaderCircle, Pause, X } from 'lucide-react';

function CopyButton({ text, label }) {
  const [result, setResult] = useState('');
  useEffect(() => {
    if (!result) return;
    const timeout = setTimeout(() => setResult(''), 2000);
    return () => clearTimeout(timeout);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('已复制');
    } catch {
      setResult('复制失败');
    }
  }
  const Icon = result === '已复制' ? Check : result ? CircleAlert : Copy;
  return <button className="activity-copy" type="button" onClick={copy} title={result || label} aria-label={label}>
    <Icon size={13} aria-hidden="true" />
    <span role="status">{result}</span>
  </button>;
}

const states = {
  succeeded: ['成功', Check], failed: ['失败', CircleAlert], running: ['运行中', LoaderCircle],
  cancelled: ['已停止', X], interrupted: ['已中断', X], deferred: ['未执行', Pause],
};

export function CommandDetail({ operation, active }) {
  const { detail, output, path, exitCode, status, truncated, errorCode } = operation;
  const running = status === 'running' && active;
  const waiting = status === 'running' && !active;
  const [label, Icon] = waiting ? ['等待继续', Pause] : states[status] || ['状态未记录', CircleAlert];
  const code = Number.isInteger(exitCode) ? exitCode : exitCode === null ? '进程已终止' : running ? '等待进程退出' : '未记录';
  const exitLabel = errorCode === 'windows_sandbox_unavailable' ? '隔离组件退出码' : '退出码';
  const info = [path && '工作目录 ' + path, exitLabel + ' ' + code].filter(Boolean).join(' · ');
  return <div className="activity-shell agent-shell">
    <div className="activity-shell-heading">
      <span className="agent-shell-heading">Shell</span>
      {detail && <CopyButton text={detail} label="复制命令" />}
    </div>
    <div className="activity-console agent-shell-content" role="group" aria-label="命令和输出" tabIndex={0}>
      {detail && <pre className="activity-input" aria-label="命令"><span aria-hidden="true">$ </span><code>{detail}</code></pre>}
      {output ? <div className="activity-output">
        <CopyButton text={output} label="复制输出" />
        <pre className="agent-operation-output" aria-label="命令输出">{output}</pre>
      </div> : <p>{running ? '等待返回内容…' : '没有保存输出。'}</p>}
    </div>
    <div className="activity-shell-footer">
      {truncated && <span>输出已截断</span>}
      <span className="activity-shell-status" tabIndex={0} title={info} aria-label={label + '，' + info}>
        <Icon size={13} className={running ? 'spin' : undefined} aria-hidden="true" />{label}
        <span className="activity-shell-info" role="tooltip">
          {path && <span>工作目录 {path}</span>}
          <span>{exitLabel} <span className="agent-exit-code">{code}</span></span>
        </span>
      </span>
    </div>
  </div>;
}
