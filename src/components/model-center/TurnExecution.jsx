import React from 'react';
import { callFailureLabels, recoveryDetails } from '../../lib/model-diagnostics.js';
import { protocols, ROUTE_REASON_NAMES, TASK_NAMES } from '../../lib/model-center.js';
import setup from '../../../electron/role-collaboration.cjs';
import contextBudget from '../../../electron/context-budget.cjs';
import { roleCountLabel } from './RoleSelection.jsx';

const reasons = { ...ROUTE_REASON_NAMES, 'resume-pinned': '沿用已绑定的续接路线',
  'visual-pinned': '图片或视频沿用当前选择', 'implementation-pinned': '使用已指定的实施模型' };
const statusLabels = { running: '进行中', succeeded: '已完成', failed: '未完成', cancelled: '已停止' };

const effortLabels = { none: '关闭', minimal: '最低', low: '轻度', medium: '中', high: '高', xhigh: '极高', max: 'Max', ultra: 'Ultra' };
const contextLabels = { compacting: '正在压缩', compacted: '已压缩', failed: '压缩未完成', blocked: '超出输入预算，主请求未发送' };

const collaborationLabels = { planned: '等待开始', running: '进行中', succeeded: '已完成', failed: '未完成', cancelled: '已停止', skipped: '已跳过', interrupted: '已中断' };
const collaborationDetails = { unavailable: '参与模型与目前路线不匹配或不可用', empty: '没有可发送的文字或未收到有效内容',
  timeout: '超过等待时间', 'primary-failed': '主回复未完成', interrupted: '重开后未自动重发' };
const groupLabels = { primary: '主请求', collaboration: '协作', compact: '压缩' };
const taskLabels = { answer: '问答', plan: '只读方案', code: '实施', office: '办公' };
const permissionLabels = { 'read-only': '只读', 'workspace-write': '项目内写入', 'danger-full-access': '完整访问' };
const approvalLabels = { never: '无需逐项确认', 'on-request': '按需确认', 'on-failure': '失败后确认', untrusted: '仅信任操作直接执行' };
const deliveryLabels = { ready: '交付使用', partial: '部分交付', pending: '尚未完成交付', incomplete: '尚未完成交付' };
const ruleStatusLabels = { loaded: '已加载规则', empty: '未发现有效规则', 'chat-only': '本轮未加载（仅对话权限）', failed: '规则加载失败', skipped: '本轮跳过规则加载' };
const stepStatusLabels = { completed: '已记录完成', in_progress: '进行中', pending: '待实施' };

export function TurnExecution({ record, context, serviceName, openUsage, stopAuxiliary }) {
  const { route, scope, elapsedMs, status, changes, contextStatus, usage, collaboration, roleCollaboration, policy, deliveryBasis } = record;
  const failure = status === 'failed' ? usage?.failure : null;
  const materials = [scope.history > 0 && `历史 ${scope.history} 条`, scope.attachments > 0 && `附件 ${scope.attachments} 个`,
    scope.images > 0 && `图片 ${scope.images} 张`, scope.folders > 0 && `文件夹 ${scope.folders} 个`, scope.fileContext && '引用资料', scope.tools && '项目工具可用'].filter(Boolean);
  return <details className="turn-execution">
    <summary aria-label="本轮执行详情">本轮执行 · {statusLabels[status]}{roleCollaboration?.requiredReview && ' · 待验收'}
      {status === 'succeeded' && (roleCollaboration?.pending || collaboration?.status === 'running') && ' · 辅助角色仍在运行'}</summary>
    <dl>
      {record.taskProgress?.totalSteps > 0 && <div><dt>原方案断点</dt><dd>已完成 {record.taskProgress.completedSteps}/{record.taskProgress.totalSteps} 步 · {record.taskProgress.currentStep ? '继续第 ' + record.taskProgress.currentStep + ' 步' : '步骤均已记录完成，仍需交付验收'}{record.taskProgress.planMismatch && ' · 新计划与原方案步骤数不一致，原进度已保留'}</dd></div>}
      {policy && <>
        <div><dt>本轮任务</dt><dd>{taskLabels[policy.task]}{policy.explicitPlanMode && ' · 用户开启规划模式'}</dd></div>
        <div><dt>运行环境</dt><dd>{policy.sandboxMode ? permissionLabels[policy.sandboxMode] : '环境权限未记录'}</dd></div>
        <div><dt>本轮策略</dt><dd>{!policy.tools ? '仅对话' : policy.readOnly ? '本轮只读' : '允许按授权实施'}</dd></div>
        <div><dt>审批策略</dt><dd>{policy.approvalPolicy ? approvalLabels[policy.approvalPolicy] : '审批策略未记录'}</dd></div>
        {policy.proposalId && <div><dt>承接方案</dt><dd>消息 {policy.proposalId} · {policy.scope || '当前方案全部步骤'}
          {policy.sourceId && <small> · 原需求 {policy.sourceId}</small>}</dd></div>}
        <div><dt>规则依据</dt><dd>{ruleStatusLabels[policy.ruleStatus] || (policy.fingerprint ? (policy.rules.length ? `${policy.rules.length} 份已加载` : '未发现有效规则') : '本轮未记录规则加载依据')}
          {policy.fingerprint && ` · ${policy.fingerprint.slice(0, 12)}`}</dd></div>
      </>}
      {deliveryBasis && <div><dt>交付依据</dt><dd>{deliveryBasis.kind === 'plan' && deliveryBasis.status === 'ready' ? '交付使用（只读方案）' : deliveryLabels[deliveryBasis.status]}
        {` · 文件 ${deliveryBasis.verifiedWrites}/${deliveryBasis.writes} 已核对 · 回读 ${deliveryBasis.reads} · 验证命令 ${deliveryBasis.commands}`}
        {deliveryBasis.ui && ' · 有界面验收记录'}{deliveryBasis.issues > 0 && ` · 待核对 ${deliveryBasis.issues} 项`}</dd></div>}
      <div><dt>所用模型</dt><dd>{route.model} · {protocols[route.protocol] || (route.protocol === 'local-process' ? '本地' : '协议待定')}</dd></div>
      <div><dt>选路</dt><dd>{TASK_NAMES[route.task]} · {reasons[route.reason]}{route.automatic && ' · 自动'}{changes > 0 && ` · 接续 ${changes} 次`}</dd></div>
      {route.serviceId && <div><dt>连接</dt><dd>{serviceName || route.serviceId} · {route.proxy ? '独立代理' : '默认网络'}</dd></div>}
      <div><dt>计划中的资料</dt><dd>{materials.length ? materials.join('、') : '本轮输入'}</dd></div>
      {(route.requestedEffort || route.effectiveKnown) && <div><dt>推理强度</dt><dd>所选 {effortLabels[route.requestedEffort] || '服务默认'}
        {' · '}{route.effectiveKnown ? `发送 ${effortLabels[route.effectiveEffort] || '未带参数'}` : '尚未发送'}
        {route.effortReason === 'rejected' && ' · 已按明确拒绝调整一次'}
        {route.effortReason === 'capability' && ' · 已按协议或能力调整'}</dd></div>}
      {(Number.isFinite(context?.sentTokens) || contextStatus) && <div><dt>上下文</dt><dd>{contextLabels[contextStatus] || '已估算'}
        {Number.isFinite(context?.sentTokens) && ` · 输入估算 ${contextBudget.inputBudgetLabel(context)}`}
        {context?.overByTokens > 0 && ` · ${contextBudget.inputBudgetOverage(context)}`}
        {Number.isFinite(context?.reservedOutputTokens) && ` · 输出预留 ${contextBudget.formatTokens(context.reservedOutputTokens)}`}
        {Number.isFinite(context?.windowTokens) && ` · 配置窗口 ${contextBudget.formatTokens(context.windowTokens)}`}</dd></div>}
      {usage?.requests > 0 && <div><dt>调用</dt><dd>{Object.entries(usage.groups).filter(([, group]) => group.requests > 0)
        .map(([kind, group]) => `${groupLabels[kind]} ${group.requests} 次`).join(' · ')}
        {usage.retries > 0 && ` · 含重试 ${usage.retries} 次`}{usage.transportSwitches > 0 && ` · 传输切换 ${usage.transportSwitches} 次`}</dd></div>}
      {usage?.requests > 0 && <div><dt>本轮累计服务回报</dt><dd>{usage.reported ? `输入 ${usage.inputTokens.toLocaleString()} · 输出 ${usage.outputTokens.toLocaleString()} token` : '用量未知'}
        {usage.requests > usage.reported && ` · ${usage.requests - usage.reported} 次缺少回报`}
        {usage.cachedInputTokens > 0 && ` · 缓存读取 ${usage.cachedInputTokens.toLocaleString()} token`}
        {usage.cacheMeasuredInputTokens > 0 && ` · 缓存读取占比 ${(usage.cachedInputTokens / usage.cacheMeasuredInputTokens * 100).toFixed(1)}%`}
        {usage.cacheWriteInputTokens > 0 && ` · 缓存写入 ${usage.cacheWriteInputTokens.toLocaleString()} token`}</dd></div>}
      {usage?.inputComparisons > 0 && <div><dt>输入用量对照</dt><dd>{usage.inputComparisons} 次有配对数据 · 估算 {usage.estimatedComparedInputTokens.toLocaleString()} · 服务回报 {usage.reportedComparedInputTokens.toLocaleString()} token</dd></div>}
      {usage?.requests > 0 && <div><dt>费用估算</dt><dd>{usage.estimated ? `¥${usage.estimatedCost.toFixed(4)} · 按调用时单价估算 ${usage.estimated} 次` : '未知'}</dd></div>}
      {failure && <div><dt>失败位置</dt><dd>{callFailureLabels[failure.failureStage]}{failure.httpStatus && ` · HTTP ${failure.httpStatus}`}
        {Number.isFinite(failure.retryAfter) && ` · 建议等待 ${failure.retryAfter} 秒`}{recoveryDetails(failure) && ` · ${recoveryDetails(failure)}`}</dd></div>}
      {Number.isFinite(usage?.firstTextMs) && <div><dt>请求首字</dt><dd>{(usage.firstTextMs / 1000).toFixed(2)} 秒</dd></div>}
      {Number.isFinite(elapsedMs) && <div><dt>总耗时</dt><dd>{(elapsedMs / 1000).toFixed(2)} 秒</dd></div>}
    </dl>
    {record.taskRecord?.plan.steps.length > 0 && <details className="turn-execution-rules">
      <summary>任务步骤与验收记录</summary>
      <ol>{record.taskRecord.plan.steps.map(step => <li key={step.id}>
        <span>{step.text} · {stepStatusLabels[step.status]}</span>
        <small>{record.taskRecord.verification.filter(item => item.stepId === step.id && item.status === 'passed').length} 条通过的定向验证</small>
      </li>)}</ol>
    </details>}
    {policy?.rules.length > 0 && <details className="turn-execution-rules">
      <summary>已加载的 AGENTS.md</summary>
      <ul>{policy.rules.map(rule => <li key={rule.path}><span>{rule.path}</span><small>SHA-256 {rule.hash}</small></li>)}</ul>
    </details>}
    {collaboration && <section className="turn-execution-collaboration" aria-label="只读协作结果">
      <strong>{collaboration.kind === 'review' ? '加复核' : '并行对比'} · {collaboration.model} · {collaborationLabels[collaboration.status]}</strong>
      {collaboration.detail && <p>{collaborationDetails[collaboration.detail]}</p>}
      {collaboration.text && <p>{collaboration.text}</p>}
    </section>}
    {roleCollaboration && <section className="turn-execution-collaboration" aria-label="角色协作结果">
      <strong>{roleCountLabel(roleCollaboration.count)} · 调用预算已用 {roleCollaboration.requests} / {roleCollaboration.maxRequests}</strong>
      {roleCollaboration.requiredReview && <p>必需角色尚未给出通过验收所需的结果。主回复与已保存的操作仍可查看。</p>}
      {!roleCollaboration.roles.length ? <p>主控独立完成，没有辅助请求。</p> : <ul>{roleCollaboration.roles.map(item => <li key={item.role} data-role={item.role} data-status={item.status}>
        <strong>{setup.ROLE_DEFINITIONS[item.role].label}</strong> · {item.target?.model || '未分配模型'} · {item.required ? '必需' : '可选'}
        {' · '}{collaborationLabels[item.status]}
        {item.verdict && ' · ' + ({ pass: '复核通过', needs_attention: '有待处理问题', unverified: '复核未能确认' })[item.verdict]}
        {item.version && <small title={item.version}> · 资料版本 {item.version.slice(0, 12)}</small>}
        {item.detail && <p>{setup.ROLE_DETAILS[item.detail]}</p>}
        {item.text && <p>{item.text}</p>}
      </li>)}</ul>}
    </section>}
    {stopAuxiliary && (roleCollaboration?.pending || collaboration?.status === 'running') &&
      <button className="text-tool" type="button" onClick={stopAuxiliary}>停止辅助角色</button>}
    {usage?.requests > 0 && openUsage && !context?.overBudget && <button className="text-tool" type="button" onClick={openUsage}>查看本轮用量</button>}
  </details>;
}
