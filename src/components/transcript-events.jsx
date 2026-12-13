import React, { useId, useState } from 'react';
import { Activity, Check, ChevronRight, CircleAlert, FileCode2, ListChecks, ListCollapse, LoaderCircle, Monitor, Pencil, Search, ShieldAlert, SquareTerminal, X } from 'lucide-react';
import { operationDetail, operationSummary, transcriptToolKind } from '../lib/message-presentation.js';
import { DiffLines } from './diff-lines.jsx';
import { MessageImageGallery } from './message-image-gallery.jsx';
import modeDefinitions from '../../electron/model-modes.cjs';
import './transcript-events.css';

function eventIcon({ status, name }) {
  if (status === 'failed') return CircleAlert;
  if (status === 'deferred' || name === 'update_plan' || name === 'register_implementation_plan') return ListChecks;
  if (transcriptToolKind(name) === 'command') return status === 'running' ? LoaderCircle : SquareTerminal;
  if (name === 'context_compaction') return ListCollapse;
  if (name?.startsWith('desktop_')) return Monitor;
  if (status === 'running') return LoaderCircle;
  if (status !== 'succeeded') return X;
  if (transcriptToolKind(name) === 'search' || name === 'list_directory') return Search;
  return ['write_file', 'edit_file'].includes(name) ? Pencil : Check;
}

const issueLabels = { failed: '失败', cancelled: '已停止', interrupted: '已中断', deferred: '未执行' };

function activityIssues(operations) {
  return Object.entries(issueLabels).flatMap(([status, label]) => {
    const count = operations.filter(operation => operation.status === status).length;
    return count ? [`${count} 项${label}`] : [];
  }).join('、');
}

function TranscriptDisclosure({ className, group, operation, Icon, caption, preview, previewOnly, note, issues, label, state, live, open, onOpenChange, children }) {
  const bodyId = useId();
  return <details open={open} className={'transcript-disclosure ' + className} data-group={group} data-state={state} data-operation-name={operation}>
    <summary onClick={onOpenChange && (event => {
      event.preventDefault();
      onOpenChange(!open);
    })} aria-label={label || (preview ? `${caption} ${preview}` : undefined)} aria-controls={bodyId}>
      <Icon size={15} className={Icon === LoaderCircle ? 'agent-operation-status spin' : 'agent-operation-status'} aria-hidden="true" />
      <span className="agent-operation-title" aria-live={live ? 'polite' : undefined}>
        {!previewOnly && <span>{caption}</span>}
        {preview && <small title={preview}>{preview}</small>}
        {note && <span className="transcript-note">{note}</span>}
        {issues && <span className="agent-activity-issues">{issues}</span>}
      </span>
      <ChevronRight size={13} className="agent-chevron" aria-hidden="true" />
    </summary>
    <div className="agent-operation-body" id={bodyId}>{children}</div>
  </details>;
}

export function TranscriptEventGroup({ entry, active, renderEntry }) {
  const { entries } = entry;
  const [open, setOpen] = useState(false);
  const operations = entries.map(item => item.operation);
  const running = active && operations.some(item => item.status === 'running');
  const commands = operations.filter(item => transcriptToolKind(item.name) === 'command');
  const commandCount = commands.length;
  const searchCount = operations.filter(item => item.name === 'browser_search').length;
  const textSearchCount = operations.filter(item => transcriptToolKind(item.name) === 'search' && item.name !== 'browser_search').length;
  const otherCount = operations.length - commandCount - searchCount - textSearchCount;
  const caption = [
    commandCount > 0 && (commandCount === 1 ? operationSummary(commands[0]).caption : commandCount + ' 条命令'),
    searchCount > 0 && (searchCount === 1 ? '搜索网页' : searchCount + ' 次网页搜索'),
    textSearchCount > 0 && (textSearchCount === 1 ? '搜索项目内容' : textSearchCount + ' 次项目搜索'),
    otherCount > 0 && otherCount + (commandCount || searchCount || textSearchCount ? ' 项其他操作' : ' 项操作'),
  ].filter(Boolean).join(' · ');
  const issues = activityIssues(operations);
  const state = running ? 'running' : issues ? 'attention' : 'complete';
  return <TranscriptDisclosure className="agent-operation-group" group="steps" Icon={running ? LoaderCircle : Activity}
    caption={caption} state={state} live={running} note={running ? '进行中' : undefined} issues={issues}
    label={[caption, issues, running && '进行中'].filter(Boolean).join('，')} open={open} onOpenChange={setOpen}>
    {entries.map(renderEntry)}
  </TranscriptDisclosure>;
}

function readModelActivity(operation) {
  if (!['candidate_scores', 'independent_model', 'candidate_revision'].includes(operation.name) || !operation.output) return null;
  try { return JSON.parse(operation.output); } catch { return null; }
}

const criteriaLabels = {
  correctness: '正确性',
  consistency: '与用户要求和方案的一致性',
  evidence: '证据充分度',
  constraints: '约束与兼容性',
  verifiability: '可验证性',
  risk: '风险控制',
};

function CandidateScores({ result }) {
  return <ul className="candidate-scores" aria-label="各候选的评判结果">
    {result.candidates.map(candidate => {
      const review = candidate.reviews[0];
      const failure = result.scoringFailures.find(item => item?.proposalId === candidate.id);
      const judge = review?.reviewer || failure?.reviewer;
      const verdict = review ? `${candidate.score}/100 · ${candidate.eligible ? '达标' : '未达标'}`
        : result.scoring === 'single' ? '单路直达' : '未评分';
      return <li key={candidate.id}>
        <div><strong>{modeDefinitions.labelForMode(candidate.id)}候选</strong><span>{verdict}</span></div>
        {candidate.model && <small>候选模型 {candidate.model}</small>}
        {judge && <small>评判模型 {modeDefinitions.labelForMode(judge)}{review?.model ? ' · ' + review.model : ''}</small>}
        {review && <><dl>{Object.entries(criteriaLabels).map(([criterion, label]) => <div key={criterion}>
          <dt>{label} ({result.criteria[criterion]}%)</dt><dd>{review.scores[criterion]}/10</dd>
        </div>)}</dl><p>{review.critique}</p></>}
        {failure && <p>{failure.reason}</p>}
        {candidate.revisionHistory?.length > 0 && <p>修订前 {candidate.revisionHistory[0].score}/100 · 已针对缺口重新评分</p>}
        {candidate.revisionFailure && <p>修订未完成：{candidate.revisionFailure}</p>}
      </li>;
    })}
  </ul>;
}

export function ModelQualityNotice({ operations, pending }) {
  const warnings = operations?.filter(item => item.name === 'model_quality_warning') || [];
  if (!warnings.length) return null;
  return <details className="model-quality-notice">
    <summary><CircleAlert size={15} aria-hidden="true" /><span role="status">模型质量提醒 · {pending ? '工作继续' : '未中断任务'}{warnings.length > 1 ? ` · ${warnings.length} 项` : ''}</span><ChevronRight size={13} aria-hidden="true" /></summary>
    {warnings.map(item => <p key={item.id}>{item.detail}</p>)}
  </details>;
}

function CommandDetails({ operation, detail, caption }) {
  const running = operation.status === 'running';
  const sandboxUnavailable = operation.errorCode === 'windows_sandbox_unavailable';
  const exitCode = Number.isInteger(operation.exitCode) ? operation.exitCode
    : operation.exitCode === null ? '进程已终止' : running ? '等待进程退出' : '未记录';
  return <div className="agent-shell">
    <div className="agent-shell-heading">Shell</div>
    <div className="agent-shell-content" role="group" aria-label="命令和输出" tabIndex={0}>
      {detail && <pre aria-label="命令"><span aria-hidden="true">$ </span><code>{detail}</code></pre>}
      {operation.output ? <pre className="agent-operation-output" aria-label="命令输出">{operation.output}</pre>
        : <p className="agent-tool-note">{running ? '等待返回内容…' : '没有保存输出。'}</p>}
    </div>
    {operation.truncated && <p className="agent-tool-note agent-shell-notice">输出已截断。</p>}
    <dl className="agent-tool-details agent-shell-metadata">
      <div><dt>状态</dt><dd>{caption}</dd></div>
      {operation.path && <div><dt>工作目录</dt><dd>{operation.path}</dd></div>}
      <div><dt>{sandboxUnavailable ? '隔离组件退出码' : '退出码'}</dt><dd className="agent-exit-code">{exitCode}</dd></div>
    </dl>
  </div>;
}

export function TranscriptEvent({ operation, index, onOpenFile, onBrowser, onServices, open, onOpenChange }) {
  const { caption, preview } = operationSummary(operation);
  if (operation.inspectionOnly) {
    const Icon = eventIcon(operation);
    return <div className={'agent-inspection-row ' + operation.status} data-operation-name={operation.name}>
      <Icon size={15} className={Icon === LoaderCircle ? 'spin' : undefined} aria-hidden="true" />
      <span>{caption}{preview && ' ' + preview}</span>
    </div>;
  }
  const detail = operationDetail(operation);
  const modelActivity = readModelActivity(operation);
  const scores = operation.name === 'candidate_scores' && modelActivity?.version === 1 && modelActivity.criteria
    && Array.isArray(modelActivity.scoringFailures) && Array.isArray(modelActivity.candidates)
    && modelActivity.candidates.every(candidate => Array.isArray(candidate?.reviews) && candidate.reviews.every(review => review?.scores))
    ? modelActivity : null;
  const proposal = ['independent_model', 'candidate_revision'].includes(operation.name) && typeof modelActivity?.text === 'string' ? modelActivity : null;
  const toolKind = transcriptToolKind(operation.name);
  const isCommand = toolKind === 'command';
  const isWebSearch = operation.name === 'browser_search';
  const textDetail = !toolKind && detail;
  const output = operation.output === textDetail ? null : operation.output;
  const running = operation.status === 'running';
  return <>
    <TranscriptDisclosure className={'agent-operation ' + operation.status + (toolKind ? ' agent-tool-operation' : '') + (isCommand ? ' agent-command-operation' : '')}
      operation={operation.name} Icon={eventIcon(operation)} caption={caption} preview={preview}
      previewOnly={isCommand && operation.status === 'succeeded' && Number.isInteger(operation.exitCode) && Boolean(preview)}
      open={toolKind ? open : undefined} onOpenChange={toolKind ? onOpenChange : undefined}>
      {textDetail && <p className="agent-operation-detail">{textDetail}</p>}
      {isCommand ? <CommandDetails operation={operation} detail={detail} caption={caption} /> : toolKind ? <dl className="agent-tool-details">
        <dt>状态</dt><dd>{caption}</dd>
        {detail && <><dt>搜索词</dt><dd>{detail}</dd></>}
        {operation.path && <><dt>{isWebSearch ? '搜索地址' : '搜索范围'}</dt><dd>{operation.path}</dd></>}
      </dl> : operation.path && <div className="agent-operation-path">{operation.path}</div>}
      {operation.diff && <pre className="agent-diff" aria-label={'文件差异 ' + (index + 1)}><DiffLines text={operation.diff} /></pre>}
      {scores && <CandidateScores result={scores} />}
      {proposal?.model && <p className="agent-operation-detail">候选模型 {proposal.model}</p>}
      {!isCommand && !scores && output && <pre className="agent-operation-output" aria-label={proposal ? '候选方案正文' : toolKind ? '搜索返回' : '操作输出 ' + (index + 1)} tabIndex={0}>{proposal?.text ?? output}</pre>}
      {toolKind === 'search' && !output && <p className="agent-operation-detail agent-tool-note">{running ? '等待返回内容…' : '没有保存输出。'}</p>}
      {toolKind === 'search' && operation.truncated && <p className="agent-operation-detail agent-tool-note">搜索达到扫描或显示上限。</p>}
      {operation.name?.startsWith('browser_') && onBrowser && <button className="text-tool" onClick={onBrowser}>在第三工作台查看网页</button>}
      {operation.name?.startsWith('service_') && onServices && <button className="text-tool" onClick={onServices}>查看运行与预览</button>}
      {!isCommand && operation.exitCode !== undefined && <p className="agent-exit-code">退出码：{operation.exitCode === null ? '进程已终止' : operation.exitCode}{operation.truncated ? ' · 输出显示已截断' : ''}</p>}
      {operation.path && ['write_file', 'edit_file', 'read_file', 'spreadsheet_read', 'spreadsheet_edit', 'image_read', 'image_edit', 'artifact_read', 'artifact_write', 'artifact_image'].includes(operation.name) && onOpenFile && <button className="text-tool" onClick={() => onOpenFile(operation.path)}><FileCode2 size={16} />{operation.name?.startsWith('spreadsheet_') ? '在表格中查看' : operation.name === 'artifact_image' || operation.name?.startsWith('image_') ? '在图片中查看' : operation.name?.startsWith('artifact_') ? '查看文档内容' : '在编辑器查看'}</button>}
    </TranscriptDisclosure>
    {operation.status === 'succeeded' && operation.screenshot && <MessageImageGallery images={[operation.screenshot]} label="已返回" />}
  </>;
}

export function TranscriptOverview({ operations, onOpenFile }) {
  const plan = operations.findLast(item => item.plan?.length)?.plan;
  const changes = new Map();
  for (const item of operations) {
    if (!item.path || !item.diff || item.status !== 'succeeded') continue;
    const entry = changes.get(item.path) || { path: item.path, added: 0, removed: 0 };
    entry.added += item.diff.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).length;
    entry.removed += item.diff.split('\n').filter(line => line.startsWith('-') && !line.startsWith('---')).length;
    changes.set(item.path, entry);
  }
  if (!plan && !changes.size) return null;
  return <div className="agent-activity-overview">
    {plan && <TranscriptDisclosure className="agent-plan-summary" Icon={ListChecks} caption="任务计划"
      note={`${plan.filter(step => step.status === 'completed').length}/${plan.length} 已完成`}>
      <ol className="agent-plan" aria-label="任务计划">
        {plan.map((step, index) => <li key={index} className={step.status}>
          <span>{step.status === 'completed' ? <Check size={15} /> : step.status === 'in_progress' ? <LoaderCircle size={15} className="spin" /> : index + 1}</span>{step.text}
        </li>)}
      </ol>
    </TranscriptDisclosure>}
    {changes.size > 0 && <TranscriptDisclosure className="agent-changes-summary" Icon={FileCode2} caption={`${changes.size} 个文件已修改`}>
      <ul>{[...changes.values()].map(item => <li key={item.path}>
        <button className="text-tool" disabled={!onOpenFile} onClick={() => onOpenFile(item.path)}>{item.path}</button>
        <span className="agent-added">+{item.added}</span><span className="agent-removed">−{item.removed}</span>
      </li>)}</ul>
    </TranscriptDisclosure>}
  </div>;
}

export function AgentApproval({ approval, onApproval }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decide = async (allowed) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await onApproval(approval.id, allowed); }
    catch (value) { setError(value?.message || '审批未能提交'); }
    finally { setBusy(false); }
  };
  const labels = { mcp: 'MCP 调用审批', browser: '网页操作审批', service: '开发服务审批', spreadsheet: '表格修改审批', image: '图片操作审批', desktop: '电脑操控审批' };
  return <div className="agent-approval" role="region" aria-label={labels[approval.kind] || '命令审批'}>
    <div><ShieldAlert size={20} /><strong>{approval.title}</strong></div>
    <p>{approval.note}</p>
    {approval.server && <p className="agent-mcp-target">服务器：{approval.server} · 工具：{approval.tool}</p>}
    <div className="agent-operation-path">{approval.path}</div>
    <pre>{approval.command}</pre>
    <div className="agent-approval-actions">
      <button type="button" className="secondary-button" disabled={busy || !onApproval} onClick={() => decide(false)}>拒绝</button>
      {approval.allowAlways && <button type="button" className="secondary-button" disabled={busy || !onApproval} onClick={() => decide('always')}>始终允许</button>}
      <button type="button" className="primary-button" disabled={busy || !onApproval} onClick={() => decide(true)}>{approval.allowLabel || '允许本次命令'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
