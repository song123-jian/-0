import React from 'react';

export function ConversationContext({ messages, showUsage = true }) {
  const usage = showUsage ? messages.findLast(message => message.role === 'assistant' &&
    Number.isFinite(message.contextUsage?.sentTokens) && message.contextUsage.sentTokens >= 0)?.contextUsage : null;
  const saved = messages.findLast(message => message.contextCheckpoint)?.contextCheckpoint;
  if (!usage && !saved) return null;
  const checkpointLabel = saved?.engine === 'responses' ? '服务端压缩' : '历史摘要';
  const capacity = Number.isFinite(usage?.capacityTokens) && usage.capacityTokens > 0 ? usage.capacityTokens : null;
  const percentage = capacity ? Math.min(100, Math.round(usage.sentTokens / capacity * 100)) : null;
  const usedTokens = usage?.sentTokens.toLocaleString();
  const estimate = usage ? `请求上下文估算 ${usedTokens}${capacity ? ` / ${capacity.toLocaleString()} tokens · ${percentage}%` : ' tokens'}` : '';
  const label = percentage !== null ? `${percentage}%` : usage ? `${usedTokens} tokens` : checkpointLabel;
  return <details className="conversation-context">
    <summary aria-label={`对话上下文 · ${label}`} title={estimate || checkpointLabel}>
      {percentage !== null && <span className="context-usage-ring" aria-hidden="true" style={{ '--context-used': label }} />}
      <span>{label}</span>
    </summary>
    <div className="context-summary">
      {estimate && <p className="context-estimate" title="本地估算，不是服务计费用量。">{estimate}</p>}
      {saved && <><strong>{checkpointLabel}</strong>{saved.summary && <pre>{saved.summary}</pre>}</>}
    </div>
  </details>;
}
