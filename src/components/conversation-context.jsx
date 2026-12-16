import React from 'react';
import routing from '../../electron/architecture-routing.cjs';

const { ARCHITECTURE_NAMES } = routing;
const formatTokens = value => Number.isFinite(value) && value >= 0 ? value.toLocaleString() : '—';

export function ConversationContext({ messages, showUsage = true }) {
  const request = showUsage ? messages.findLast(message => message.role === 'assistant') : null;
  const usage = request?.contextUsage;
  const blocked = usage?.overBudget || (!usage && request?.error?.includes('请求未发送'));
  const saved = messages.findLast(message => message.contextCheckpoint)?.contextCheckpoint;
  if (!usage && !saved && !blocked) return null;
  const checkpointLabel = saved?.engine === 'responses' ? '服务端压缩' : '历史摘要';
  const capacity = Number.isFinite(usage?.capacityTokens) && usage.capacityTokens > 0 ? usage.capacityTokens : null;
  const percentage = capacity && !blocked ? Math.min(100, Math.round(usage.sentTokens / capacity * 100)) : null;
  const usedTokens = usage?.sentTokens.toLocaleString();
  const inputBudget = capacity ? ' / ' + formatTokens(capacity) : '';
  const percentLabel = percentage !== null ? ' · ' + percentage + '%' : '';
  const estimate = usage ? '请求上下文估算 ' + usedTokens + inputBudget + ' tokens' + percentLabel : '';
  const label = blocked ? '未发送' : percentage !== null ? percentage + '%' : usage ? usedTokens + ' tokens' : checkpointLabel;
  const route = ARCHITECTURE_NAMES[usage?.configuredRoute];
  const groups = Array.isArray(usage?.enabledToolGroups) ? usage.enabledToolGroups : [];
  const toolLabel = usage?.toolTokensIncludedInMessages ? '工具目录（计入消息）' : '工具目录';
  const breakdown = [usage?.messageTokens, usage?.toolTokens, usage?.reservedOutputTokens].some(Number.isFinite)
    ? `消息 ${formatTokens(usage.messageTokens)} · ${toolLabel} ${formatTokens(usage.toolTokens)} · 输出预留 ${formatTokens(usage.reservedOutputTokens)}` : '';
  const autoSummary = request?.operations?.some(operation => operation.name === 'context_compaction'
    && operation.status === 'succeeded' && operation.title === '上下文已自动压缩');
  const compression = usage?.compressedUnits > 0 ? `已缩减 ${usage.compressedUnits} 个历史片段`
    : autoSummary ? '已自动压缩历史' : '';
  return <details className="conversation-context">
    <summary aria-label={`对话上下文 · ${label}`} title={estimate || label}>
      {percentage !== null && <span className="context-usage-ring" aria-hidden="true" style={{ '--context-used': label }} />}
      <span>{label}</span>
    </summary>
    <div className="context-summary">
      {blocked && <p>本轮超出输入预算，主请求未发送。</p>}
      {estimate && <p className="context-estimate" title="本地估算，不是服务计费用量。">{estimate}</p>}
      {Number.isFinite(usage?.windowTokens) && <p className="context-breakdown">
        配置窗口 {formatTokens(usage.windowTokens)} · 输入预算 {formatTokens(capacity)} tokens
      </p>}
      {breakdown && <p className="context-breakdown">{breakdown}</p>}
      {(route || usage?.model || Number.isFinite(usage?.toolCount) || groups.length > 0) && <p className="context-route">
        {[route && `用途：${route}`, usage?.model, Number.isFinite(usage?.toolCount) ? `工具 ${usage.toolCount}` : '', groups.length ? `启用 ${groups.join('、')}` : ''].filter(Boolean).join(' · ')}
      </p>}
      {compression && <p className="context-compression">{compression}</p>}
      {saved && <><strong>{checkpointLabel}</strong>{saved.summary && <pre>{saved.summary}</pre>}</>}
    </div>
  </details>;
}
