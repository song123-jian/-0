import React, { useState } from 'react';
import { History, RefreshCw } from 'lucide-react';

const versionLabel = value => value || '未声明版本';
const changeLabels = { added: '新增', modified: '修改', removed: '移除' };
const errorText = error => String(error.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '');

function PackageVersion({ label, data }) {
  return <div><dt>{label}</dt><dd>{versionLabel(data.version)} · {data.fileCount} 个文件{Boolean(data.excludedCount) && ` · 跳过 ${data.excludedCount} 项缓存`}</dd>
    <dd><code title="包的 SHA-256 指纹">{data.fingerprint}</code></dd></div>;
}

export function SkillVersionPanel({ skillId, onChanged }) {
  const [history, setHistory] = useState(null);
  const [preview, setPreview] = useState(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const run = async action => {
    if (working) return;
    setError(''); setNotice(''); setWorking(true);
    try { await action(); } catch (failure) { setError(errorText(failure)); } finally { setWorking(false); }
  };
  const prepare = action => run(async () => { setPreview(null); setPreview(await action()); });
  const apply = () => run(async () => {
    const { token, mode } = preview;
    setPreview(null);
    await window.scodex.applySkillVersion(skillId, token);
    setNotice(mode === 'rollback' ? '技能已回滚，替换前版本也已保留。' : '技能已更新，上一版本已保留。');
    await onChanged?.();
    if (history) setHistory(await window.scodex.skillVersionHistory(skillId));
  });
  return <section className="skill-match-panel skill-version-panel" aria-label="本地技能版本" aria-busy={working}>
    <h3>本地版本</h3>
    <div className="skill-version-toolbar">
      <button type="button" className="secondary-button" disabled={working} onClick={() => prepare(() => window.scodex.updateSkill(skillId))}><RefreshCw size={15} />预览本地更新</button>
      <button type="button" className="secondary-button" disabled={working} onClick={() => run(async () => setHistory(await window.scodex.skillVersionHistory(skillId)))}><History size={15} />查看版本历史</button>
    </div>
    {working && <p role="status">正在核对技能包…</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {history && <div aria-label="技能版本历史">
      {history.length ? <><p>最近 {history.length} 个可查看的历史记录。</p><ul className="skill-version-history">{history.map(row => <li key={row.id}>
        <div><strong>{versionLabel(row.version)}</strong><small>{new Date(row.savedAt).toLocaleString('zh-CN')} · <code>{row.fingerprint.slice(0, 12)}</code></small>{row.unavailable && <small>{row.unavailable}</small>}</div>
        <button type="button" className="secondary-button" disabled={working || Boolean(row.unavailable)} onClick={() => prepare(() => window.scodex.previewSkillRollback(skillId, row.id))}>预览回滚</button>
      </li>)}</ul></> : <p>此技能暂无历史版本。</p>}
    </div>}
    {preview && <div className="skill-version-preview" aria-label="技能版本差异">
      <h4>{preview.mode === 'rollback' ? '回滚预览' : '更新预览'}</h4>
      {preview.sourcePath && <p>候选目录 <code>{preview.sourcePath}</code></p>}
      <dl><PackageVersion label="当前包" data={preview.current} /><PackageVersion label="候选包" data={preview.candidate} /></dl>
      {preview.unchanged ? <p>两个包的文件内容一致，无需替换。</p> : <>
        <p>{Object.entries(changeLabels).map(([kind, label]) => `${label} ${preview.changes.filter(item => item.kind === kind).length} 项`).join(' · ')}</p>
        <ul className="skill-version-files" tabIndex={0} aria-label="变更文件">{preview.changes.map(item => <li key={item.path}>
          <span>{changeLabels[item.kind]}</span> <code>{item.path}</code>
          <small title={[item.before?.sha256, item.after?.sha256].filter(Boolean).join(' → ')}>{[item.before, item.after].filter(Boolean).map(file => `${file.size} B · ${file.sha256.slice(0, 12)}`).join(' → ')}</small>
        </li>)}</ul>
        <p>确认后将替换当前包并保留上一版本。更换技能包时不会执行其中的脚本。</p>
      </>}
      <div className="skill-version-toolbar">
        {preview.token && <button type="button" className="primary-button" disabled={working} onClick={apply}>{preview.mode === 'rollback' ? '确认回滚' : '确认更新'}</button>}
        <button type="button" className="secondary-button" disabled={working} onClick={() => setPreview(null)}>{preview.token ? '取消预览' : '关闭预览'}</button>
      </div>
    </div>}
  </section>;
}
