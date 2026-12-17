import React from 'react';
import { callFailureLabels } from '../../lib/model-diagnostics.js';
import { protocols, ROUTE_REASON_NAMES, TASK_NAMES } from '../../lib/model-center.js';
import setup from '../../../electron/role-collaboration.cjs';
import { roleCountLabel } from './RoleSelection.jsx';

const reasons = { ...ROUTE_REASON_NAMES, 'resume-pinned': '沿用已绑定的续接路线',
  'visual-pinned': '图片或视频沿用当前选择', 'implementation-pinned': '使用已指定的实施模型' };
const statusLabels = { running: '进行中', succeeded: '已完成', failed: '未完成', cancelled: '已停止' };

const effortLabels = { none: '关闭', minimal: '最低', low: '轻度', medium: '中', high: '高', xhigh: '极高', max: 'Max', ultra: 'Ultra' };
const contextLabels = { compacting: '正在压缩', compacted: '已压缩', failed: '压缩未完成', blocked: '超过窗口，未发送主请求' };

const collaborationLabels = { planned: '等待开始', running: '进行中', succeeded: '已完成', failed: '未完成', cancelled: '已停止', skipped: '已跳过', interrupted: '已中断' };
const collaborationDetails = { unavailable: '参与模型与目前路线不匹配或不可用', empty: '没有可发送的文字或未收到有效内容',
  timeout: '超过等待时间', 'primary-failed': '主回复未完成', interrupted: '重开后未自动重发' };
const groupLabels = { primary: '主请求', collaboration: '协作', compact: '压缩' };

export function TurnExecution({ record, context, serviceName, openUsage, stopAuxiliary }) {
  const { route, scope, elapsedMs, status, changes, contextStatus, usage, collaboration, roleCollaboration } = record;
  const failure = status === 'failed' ? usage?.failure : null;
  const materials = [scope.history > 0 && `历史 ${scope.history} 条`, scope.attachments > 0 && `附件 ${scope.attachments} 个`,
    scope.images > 0 && `图片 ${scope.images} 张`, scope.folders > 0 && `文件夹 ${scope.folders} 个`, scope.fileContext && '引用资料', scope.tools && '项目工具可用'].filter(Boolean);
  return <details className="turn-execution">
    <summary aria-label="本轮执行详情">本轮执行 · {statusLabels[status]}{roleCollaboration?.requiredReview && ' · 待验收'}
      {status === 'succeeded' && (roleCollaboration?.pending || collaboration?.status === 'running') && ' · 辅助角色仍在运行'}</summary>
    <dl>
      <div><dt>所用模型</dt><dd>{route.model} · {protocols[route.protocol] || (route.protocol === 'local-process' ? '本地' : '协议待定')}</dd></div>
      <div><dt>选路</dt><dd>{TASK_NAMES[route.task]} · {reasons[route.reason]}{changes > 0 && ` · 接续 ${changes} 次`}</dd></div>
      {route.serviceId && <div><dt>连接</dt><dd>{serviceName || route.serviceId} · {route.proxy ? '独立代理' : '默认网络'}</dd></div>}
      <div><dt>计划中的资料</dt><dd>{materials.length ? materials.join('、') : '本轮输入'}</dd></div>
      {(route.requestedEffort || route.effectiveKnown) && <div><dt>推理强度</dt><dd>所选 {effortLabels[route.requestedEffort] || '服务默认'}
        {' · '}{route.effectiveKnown ? `发送 ${effortLabels[route.effectiveEffort] || '未带参数'}` : '尚未发送'}
        {route.effortReason === 'rejected' && ' · 已按明确拒绝调整一次'}
        {route.effortReason === 'capability' && ' · 已按协议或能力调整'}</dd></div>}
      {(Number.isFinite(context?.sentTokens) || contextStatus) && <div><dt>上下文</dt><dd>{contextLabels[contextStatus] || '已估算'}
        {Number.isFinite(context?.sentTokens) && ` · 输入估算 ${context.sentTokens.toLocaleString()} token`}
        {Number.isFinite(context?.windowTokens) && ` · 窗口 ${context.windowTokens.toLocaleString()}`}</dd></div>}
      {usage?.requests > 0 && <div><dt>调用</dt><dd>{Object.entries(usage.groups).filter(([, group]) => group.requests > 0)
        .map(([kind, group]) => `${groupLabels[kind]} ${group.requests} 次`).join(' · ')}
        {usage.retries > 0 && ` · 含重试 ${usage.retries} 次`}{usage.transportSwitches > 0 && ` · 传输切换 ${usage.transportSwitches} 次`}</dd></div>}
      {usage?.requests > 0 && <div><dt>服务回报</dt><dd>{usage.reported ? `输入 ${usage.inputTokens.toLocaleString()} · 输出 ${usage.outputTokens.toLocaleString()} token` : '用量未知'}
        {usage.requests > usage.reported && ` · ${usage.requests - usage.reported} 次缺少回报`}</dd></div>}
      {usage?.requests > 0 && <div><dt>费用估算</dt><dd>{usage.estimated ? `¥${usage.estimatedCost.toFixed(4)} · 按调用时单价估算 ${usage.estimated} 次` : '未知'}</dd></div>}
      {failure && <div><dt>失败位置</dt><dd>{callFailureLabels[failure.failureStage]}{failure.httpStatus && ` · HTTP ${failure.httpStatus}`}
        {Number.isFinite(failure.retryAfter) && ` · 建议等待 ${failure.retryAfter} 秒`}</dd></div>}
      {Number.isFinite(usage?.firstTextMs) && <div><dt>请求首字</dt><dd>{(usage.firstTextMs / 1000).toFixed(2)} 秒</dd></div>}
      {Number.isFinite(elapsedMs) && <div><dt>总耗时</dt><dd>{(elapsedMs / 1000).toFixed(2)} 秒</dd></div>}
    </dl>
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
    {usage?.requests > 0 && openUsage && <button className="text-tool" type="button" onClick={openUsage}>查看本轮用量</button>}
  </details>;
}
