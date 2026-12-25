import fileSummary from '../../electron/task-file-summary.cjs';
import { DiffLines } from './diff-lines.jsx';
import React, { useEffect, useState } from 'react';
import { ChevronDown, SquarePlus, Undo2 } from 'lucide-react';

export function TaskFileChanges({ record, conversationId, disabled, workspaceRoot, readOnly = false, onUndo }) {
  const [data, setData] = useState(record.files ? record : null);
  const [expanded, setExpanded] = useState(false), [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [loadedDiff, setLoadedDiff] = useState(false);
  const details = (summaryOnly = false) => window.scodex ? window.scodex.taskChangeDetails(record.id, conversationId, { summaryOnly, workspaceRoot }) : window.scodexWindow.action({ type: 'change-details', changeId: record.id, summaryOnly });
  useEffect(() => {
    if (readOnly && record.files) return;
    let active = true;
    setLoadedDiff(false); setExpanded(false); setShowAll(false);
    details(true).then(value => { if (active) setData(value); })
      .catch(() => { if (active) setError('文件修改记录不可用，请查看操作记录。'); });
    return () => { active = false; };
  }, [record.id, conversationId, workspaceRoot, readOnly]);
  async function toggleDiff() {
    if (expanded) { setExpanded(false); return; }
    setExpanded(true); setShowAll(true); if (loadedDiff) return;
    try { setData(await details()); setLoadedDiff(true); setError(''); }
    catch { setError('文件差异无法读取，请重试。'); }
  }
  async function undo() {
    const question = data.undoPending ? '继续撤销本次任务的文件修改？工作台会先核对现有文件。发现后续修改时会停止。'
      : '撤销本次任务的文件修改？已有的用户内容会恢复，任务中新建的文件会删除；发现后续修改时停止撤销。';
    if (!window.confirm(question)) return;
    setBusy(true); setError('');
    try { const value = window.scodex ? await window.scodex.undoTaskChanges(record.id, conversationId) : await window.scodexWindow.action({ type: 'change-undo', changeId: record.id }); setData(previous => ({ ...previous, ...value, files: previous.files })); onUndo?.(); }
    catch (cause) { setError(String(cause.message || cause).replace(/^Error invoking remote method '[^']+': /, '')); try { setData(await details()); } catch {} onUndo?.(); }
    finally { setBusy(false); }
  }
  if (!data) return <div className="task-changes-notice" role="status">{error || '正在读取文件修改…'}</div>;
  const added = data.files.reduce((sum, file) => sum + (file.added || 0), 0), removed = data.files.reduce((sum, file) => sum + (file.removed || 0), 0);
  const incomplete = !!data.warning || data.coverage?.complete === false;
  const categories = fileSummary.summarizeTaskFiles(data.files, !incomplete);
  const categoryText = Object.entries(fileSummary.FILE_CATEGORIES).filter(([key]) => categories[key] > 0).map(([key, label]) => label + ' ' + categories[key]).join(' · ');
  const unknownLines = data.files.some(file => file.added === null || file.removed === null);
  const compactFile = !incomplete && data.files.length === 1 ? data.files[0].path : '';
  const visibleFiles = showAll ? data.files : data.files.slice(0, 3);
  const hiddenCount = data.files.length - visibleFiles.length;
  const reasons = { entries: '条目上限', bytes: '快照容量', time: '扫描时限', large: '大文件', unreadable: '无法读取', changed: '读取期间变化', link: '目录联接', storage: '加密存储不可用' };
  return <section className="task-file-changes" aria-label="本次任务文件修改">
    <div className="task-changes-heading"><span className="task-changes-icon"><SquarePlus size={17} aria-hidden="true" /></span><div className="task-changes-summary"><strong title={compactFile || undefined}>{compactFile ? `已编辑 ${compactFile.split(/[\\/]/).pop()}` : incomplete && !data.files.length ? '修改情况未完整确认' : (incomplete ? '已确认修改 ' : '已编辑 ') + data.files.length + ' 个文件'}</strong>{data.files.length > 0 && <span className="task-changes-totals">{(incomplete || unknownLines) && <span>已确认行数</span>}<span className="task-lines-added" aria-label={'已确认新增 ' + added + ' 行'}>+{added}</span><span className="task-lines-removed" aria-label={'已确认删除 ' + removed + ' 行'}>−{removed}</span></span>}{data.undone && <span className="task-changes-undone">已撤销</span>}</div>
      <div className="task-changes-actions">{!readOnly && <button type="button" className="text-tool" disabled={disabled || busy || data.undone || data.unavailable || incomplete} onClick={undo}>{busy ? '正在撤销…' : data.undone ? '已撤销' : data.undoPending ? '继续撤销' : '撤销'}<Undo2 size={13} aria-hidden="true" /></button>}<button type="button" className="task-changes-view" disabled={!data.files.length} aria-expanded={expanded} onClick={toggleDiff}>{expanded ? '收起变更' : '查看变更'}</button></div>
    </div>
    {data.files.length > 0 && <p className="task-changes-notice" aria-label="文件分类统计">{categoryText}{incomplete ? ' · 仅已确认范围，其余数量未知' : ''}</p>}
    {(!compactFile || expanded) && <div className="task-change-files">{visibleFiles.map(file => <div key={file.path}><div className="task-change-file"><span className="task-change-path" title={file.path}>{file.path}</span><small>{fileSummary.FILE_CATEGORIES[fileSummary.fileCategory(file.path)]}</small>{file.added === null ? <span className="task-change-unknown">未计行数</span> : <span className="task-change-counts"><span className="task-lines-added">+{file.added}</span><span className="task-lines-removed">−{file.removed}</span></span>}</div>{expanded && <pre className="task-change-diff" aria-label={`${file.path} 文件差异`} tabIndex={0}><DiffLines text={file.diff || '正在读取差异…'} /></pre>}</div>)}</div>}
    {data.files.length > 3 && <button type="button" className="task-changes-more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? '收起文件' : `再显示 ${hiddenCount} 个文件`}{showAll ? <ChevronDown size={14} className="task-changes-more-up" /> : <ChevronDown size={14} />}</button>}
    {incomplete && data.coverage && <p className="task-changes-notice">已跳过 {data.coverage.skippedFiles} 项；{Object.entries(data.coverage.reasons || {}).map(([key, count]) => (reasons[key] || key) + " " + count).join("、")}{(data.coverage.reasons?.entries || data.coverage.reasons?.time) ? "；其余文件数量未确认" : ""}。依赖、构建产物和受保护路径不在命令记录范围内。</p>}
    {data.warning && <p className="task-changes-notice">{data.warning}</p>}{error && <p className="task-changes-notice message-error" role="alert">{error}</p>}
  </section>;
}
