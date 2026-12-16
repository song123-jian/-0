import React, { useId } from 'react';
import { Check, ChevronRight, CircleAlert, FileCode2, ListChecks, ListCollapse, LoaderCircle, Monitor, Pause, Pencil, Search, SquareTerminal, X } from 'lucide-react';
import { operationDetail, operationSummary, transcriptToolKind } from '../../lib/message-presentation.js';
import { readActivity } from '../../lib/activity-format.js';
import { DiffLines } from '../diff-lines.jsx';
import { MessageImageGallery } from '../message-image-gallery.jsx';
import { CandidateScores } from '../transcript-events.jsx';
import { CommandDetail } from './CommandDetail.jsx';
import { FileActivity } from './FileActivity.jsx';

function rowIcon({ name, status }, kind, active) {
  if (status === 'running') return active ? LoaderCircle : Pause;
  if (kind === 'command') return SquareTerminal;
  if (name === 'context_compaction') return ListCollapse;
  if (status === 'failed') return CircleAlert;
  if (kind === 'search') return Search;
  if (name?.startsWith('desktop_')) return Monitor;
  if (name === 'update_plan' || name === 'register_implementation_plan') return ListChecks;
  if (name === 'write_file' || name === 'edit_file') return Pencil;
  return status === 'succeeded' ? Check : X;
}

function readModelActivity(operation) {
  if (!['candidate_scores', 'independent_model', 'candidate_revision'].includes(operation.name) || !operation.output) return null;
  try { return JSON.parse(operation.output); } catch { return null; }
}

const fileActions = {
  write_file: '在编辑器查看', edit_file: '在编辑器查看', spreadsheet_edit: '在表格中查看',
  image_edit: '在图片中查看', artifact_image: '在图片中查看', artifact_write: '查看文档内容',
};

function ToolDetail({ operation, index, caption, search, onBrowser, onServices, onOpenFile }) {
  const detail = operationDetail(operation);
  const modelActivity = readModelActivity(operation);
  const scores = operation.name === 'candidate_scores' && modelActivity?.version === 1 && modelActivity.criteria
    && Array.isArray(modelActivity.scoringFailures) && Array.isArray(modelActivity.candidates)
    && modelActivity.candidates.every(candidate => Array.isArray(candidate?.reviews) && candidate.reviews.every(review => review?.scores))
    ? modelActivity : null;
  const proposal = ['independent_model', 'candidate_revision'].includes(operation.name) && typeof modelActivity?.text === 'string' ? modelActivity : null;
  const { name, path, status, truncated, exitCode } = operation;
  const output = !search && operation.output === detail ? '' : operation.output;
  const action = fileActions[name];
  return <>
    {search ? <dl className="agent-tool-details">
      <dt>状态</dt><dd>{caption}</dd>
      {detail && <><dt>搜索词</dt><dd>{detail}</dd></>}
      {path && <><dt>{name === 'browser_search' ? '搜索地址' : '搜索范围'}</dt><dd>{path}</dd></>}
    </dl> : <>
      {detail && <p className="agent-operation-detail">{detail}</p>}
      {path && <div className="agent-operation-path">{path}</div>}
    </>}
    {operation.diff && <pre className="agent-diff" aria-label={'文件差异 ' + (index + 1)}><DiffLines text={operation.diff} /></pre>}
    {scores && <CandidateScores result={scores} />}
    {proposal?.model && <p className="agent-operation-detail">候选模型 {proposal.model}</p>}
    {!scores && output && <pre className="agent-operation-output" tabIndex={0}
      aria-label={proposal ? '候选方案正文' : search ? '搜索返回' : '操作输出 ' + (index + 1)}>{proposal?.text ?? output}</pre>}
    {search && !output && <p>{status === 'running' ? '等待返回内容…' : '没有保存输出。'}</p>}
    {search && truncated && <p>搜索达到扫描或显示上限。</p>}
    {name?.startsWith('browser_') && onBrowser && <button className="text-tool" onClick={onBrowser}>在第三工作台查看网页</button>}
    {name?.startsWith('service_') && onServices && <button className="text-tool" onClick={onServices}>查看运行与预览</button>}
    {exitCode !== undefined && <p className="agent-exit-code">退出码 {exitCode === null ? '进程已终止' : exitCode}{truncated && ' · 输出显示已截断'}</p>}
    {action && path && onOpenFile && <button className="text-tool" onClick={() => onOpenFile(path)}><FileCode2 size={16} />{action}</button>}
  </>;
}

export function ActivityRow({ operation, index, active, open, onToggle, onOpenFile, onBrowser, onServices }) {
  const id = useId();
  const file = readActivity(operation);
  const image = operation.status === 'succeeded' && operation.screenshot;
  if (file) return <>
    <FileActivity operation={operation} read={file} active={active} onOpenFile={onOpenFile} />
    {image && <MessageImageGallery images={[image]} label="已读取" />}
  </>;

  const kind = transcriptToolKind(operation.name);
  const command = kind === 'command' && operation.status !== 'deferred';
  const Icon = rowIcon(operation, kind, active);
  const { caption, preview } = operationSummary(operation);
  const label = [caption, preview].filter(Boolean).join(' ');
  const classes = ['activity-row', 'agent-operation', operation.status, command && 'agent-command-operation'].filter(Boolean).join(' ');
  const line = <>
    <Icon size={14} className={'agent-operation-status' + (Icon === LoaderCircle ? ' spin' : '')} aria-hidden="true" />
    <span className="activity-label agent-operation-title">{label}</span>
  </>;
  if (operation.inspectionOnly) return <div className="activity-line" data-operation-name={operation.name}>{line}</div>;
  return <>
    <details className={classes} data-operation-name={operation.name} open={open}>
      <summary className="activity-line" aria-label={label} aria-controls={id} onClick={event => {
        event.preventDefault();
        onToggle(!open);
      }}>
        {line}
        <ChevronRight size={13} className="activity-chevron" aria-hidden="true" />
      </summary>
      <div className="activity-detail agent-operation-body" id={id}>
        {open && (command ? <CommandDetail operation={operation} active={active} />
          : <ToolDetail operation={operation} index={index} caption={caption} search={kind === 'search'}
              onOpenFile={onOpenFile} onBrowser={onBrowser} onServices={onServices} />)}
      </div>
    </details>
    {image && <MessageImageGallery images={[image]} label="已返回" />}
  </>;
}
