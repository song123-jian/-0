import React, { useId, useState } from 'react';
import { Check, ChevronRight, CircleAlert, FileCode2, ListChecks, LoaderCircle, ShieldAlert } from 'lucide-react';
import modeDefinitions from '../../electron/model-modes.cjs';
import './transcript-events.css';

function OverviewSection({ className, Icon, caption, note, children }) {
  const bodyId = useId();
  return <details className={'transcript-disclosure ' + className}>
    <summary aria-controls={bodyId}>
      <Icon size={15} aria-hidden="true" />
      <span>{caption}</span>
      {note && <span className="transcript-note">{note}</span>}
      <ChevronRight size={13} className="agent-chevron" aria-hidden="true" />
    </summary>
    <div className="agent-operation-body" id={bodyId}>{children}</div>
  </details>;
}

const criteriaLabels = {
  correctness: '正确性',
  consistency: '与用户要求和方案的一致性',
  evidence: '证据充分度',
  constraints: '约束与兼容性',
  verifiability: '可验证性',
  risk: '风险控制',
};

export function CandidateScores({ result }) {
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
    {plan && <OverviewSection className="agent-plan-summary" Icon={ListChecks} caption="任务计划"
      note={`${plan.filter(step => step.status === 'completed').length}/${plan.length} 已完成`}>
      <ol className="agent-plan" aria-label="任务计划">
        {plan.map((step, index) => <li key={index} className={step.status}>
          <span>{step.status === 'completed' ? <Check size={15} /> : step.status === 'in_progress' ? <LoaderCircle size={15} className="spin" /> : index + 1}</span>{step.text}
        </li>)}
      </ol>
    </OverviewSection>}
    {changes.size > 0 && <OverviewSection className="agent-changes-summary" Icon={FileCode2} caption={`${changes.size} 个文件已修改`}>
      <ul>{[...changes.values()].map(item => <li key={item.path}>
        <button className="text-tool" disabled={!onOpenFile} onClick={() => onOpenFile(item.path)}>{item.path}</button>
        <span className="agent-added">+{item.added}</span><span className="agent-removed">−{item.removed}</span>
      </li>)}</ul>
    </OverviewSection>}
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
