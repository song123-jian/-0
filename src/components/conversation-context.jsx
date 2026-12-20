import React, { useEffect, useRef, useState } from 'react';
import routing from '../../electron/architecture-routing.cjs';

const { ARCHITECTURE_NAMES } = routing;
const CATEGORIES = [
  ['messages', '消息'],
  ['systemTools', '系统工具'],
  ['mcpTools', 'MCP 工具'],
  ['systemPrompt', '系统提示词'],
  ['skills', '技能'],
  ['other', '其他'],
];
const formatTokens = value => Number.isFinite(value) && value >= 0 ? value.toLocaleString() : '—';
const formatPercent = value => Number.isFinite(value) ? `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%` : '—';
const formatTime = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '';

function categoryRows(breakdown, total) {
  if (breakdown?.version !== 1 || breakdown.basis !== 'local-estimate' || !Number.isSafeInteger(total) || total < 0) return null;
  const tokens = breakdown.tokens;
  if (CATEGORIES.some(([key]) => !Number.isSafeInteger(tokens?.[key]) || tokens[key] < 0)
    || CATEGORIES.reduce((sum, [key]) => sum + tokens[key], 0) !== total) return null;
  return CATEGORIES.map(([key, label]) => ({ key, label, tokens: tokens[key], rate: total ? tokens[key] / total : 0 }));
}

export function ConversationContext({
  messages,
  showUsage = true,
  draftText = '',
  draftAttachmentCount = 0,
  model = '',
  serviceId = '',
}) {
  const panelRef = useRef(null);
  const summaryRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [telemetry, setTelemetry] = useState(null);
  const [telemetryState, setTelemetryState] = useState('idle');
  const [telemetryRevision, setTelemetryRevision] = useState(0);
  const [draftEstimate, setDraftEstimate] = useState(null);
  const [draftState, setDraftState] = useState('idle');
  const [now, setNow] = useState(() => Date.now());

  const request = showUsage ? messages.findLast(message => message.role === 'assistant' && message.contextUsage) : null;
  const usage = request?.contextUsage;
  const blocked = usage?.overBudget || (!usage && showUsage && messages.findLast(message => message.role === 'assistant')?.error?.includes('请求未发送'));
  const saved = messages.findLast(message => message.contextCheckpoint)?.contextCheckpoint;
  const activeModel = usage?.model || model;
  const activeServiceId = usage?.serviceId || serviceId;
  const hasDraft = showUsage && typeof draftText === 'string' && draftText.length > 0;

  useEffect(() => {
    if (!showUsage || !activeModel || !activeServiceId || typeof window.scodex?.getContextTelemetry !== 'function') {
      setTelemetry(null);
      setTelemetryState('idle');
      return undefined;
    }
    let current = true;
    setTelemetry(null);
    setTelemetryState('loading');
    window.scodex.getContextTelemetry({ model: activeModel, serviceId: activeServiceId })
      .then(value => {
        if (!current) return;
        setTelemetry(value);
        setTelemetryState('loaded');
      })
      .catch(() => {
        if (!current) return;
        setTelemetry(null);
        setTelemetryState('error');
      });
    return () => { current = false; };
  }, [activeModel, activeServiceId, showUsage, telemetryRevision]);

  useEffect(() => {
    if (!hasDraft || typeof window.scodex?.estimateDraftContext !== 'function') {
      setDraftEstimate(null);
      setDraftState('idle');
      return undefined;
    }
    let current = true;
    setDraftState('loading');
    const timer = window.setTimeout(() => {
      window.scodex.estimateDraftContext({ text: draftText })
        .then(value => {
          if (!current) return;
          setDraftEstimate(value);
          setDraftState('loaded');
        })
        .catch(() => {
          if (!current) return;
          setDraftEstimate(null);
          setDraftState('error');
        });
    }, 180);
    return () => { current = false; window.clearTimeout(timer); };
  }, [draftText, hasDraft]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = event => {
      if (panelRef.current && !panelRef.current.contains(event.target)) {
        panelRef.current.open = false;
        setOpen(false);
      }
    };
    const closeOnEscape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      panelRef.current.open = false;
      setOpen(false);
      summaryRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [open]);

  const checkpointLabel = saved?.engine === 'responses' ? '服务端压缩' : '历史摘要';
  const capacity = Number.isFinite(usage?.capacityTokens) && usage.capacityTokens > 0 ? usage.capacityTokens : null;
  const sentTokens = Number.isSafeInteger(usage?.sentTokens) && usage.sentTokens >= 0 ? usage.sentTokens : null;
  const percentage = capacity && sentTokens !== null && !blocked ? Math.min(100, Math.round(sentTokens / capacity * 100)) : null;
  const usedTokens = usage ? formatTokens(usage.sentTokens) : '';
  const inputBudget = capacity ? ' / ' + formatTokens(capacity) : '';
  const percentLabel = percentage !== null ? ' · ' + percentage + '%' : '';
  const estimate = usage ? '请求上下文估算 ' + usedTokens + inputBudget + ' tokens' + percentLabel : '';
  const label = blocked ? '未发送' : percentage !== null ? percentage + '%' : usage ? usedTokens + ' tokens' : checkpointLabel;
  const route = ARCHITECTURE_NAMES[usage?.configuredRoute];
  const groups = Array.isArray(usage?.enabledToolGroups) ? usage.enabledToolGroups : [];
  const toolLabel = usage?.toolTokensIncludedInMessages ? '工具目录（计入消息）' : '工具目录';
  const breakdown = [usage?.messageTokens, usage?.toolTokens, usage?.reservedOutputTokens].some(Number.isFinite)
    ? `消息 ${formatTokens(usage.messageTokens)} · ${toolLabel} ${formatTokens(usage.toolTokens)} · 输出预留 ${formatTokens(usage.reservedOutputTokens)}` : '';
  const rows = categoryRows(usage?.breakdown, sentTokens);
  const autoSummary = request?.operations?.some(operation => operation.name === 'context_compaction'
    && operation.status === 'succeeded' && operation.title === '上下文已自动压缩');
  const compression = usage?.compressedUnits > 0 ? `已缩减 ${usage.compressedUnits} 个历史片段`
    : autoSummary ? '已自动压缩历史' : '';
  const serviceLimits = telemetry?.serviceLimits;
  const limitsExpired = Number.isFinite(Date.parse(serviceLimits?.expiresAt)) && Date.parse(serviceLimits.expiresAt) <= now;
  const cache = telemetry?.cache;
  const hasPanelContent = Boolean(usage || saved || blocked || hasDraft || activeModel || telemetryState !== 'idle');

  useEffect(() => {
    if (!serviceLimits?.expiresAt || limitsExpired) return undefined;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(serviceLimits.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [serviceLimits?.expiresAt, limitsExpired]);

  if (!hasPanelContent) return null;

  return <details ref={panelRef} className="conversation-context" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary ref={summaryRef} aria-label={`对话上下文 · ${label}`} title={estimate || label}>
      {percentage !== null && <span className="context-usage-ring" aria-hidden="true" style={{ '--context-used': label }} />}
      <span>{label}</span>
    </summary>
    <div className="context-summary">
      {blocked && <p role="status">本轮超出输入预算，主请求未发送。</p>}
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

      {usage && <section className="context-panel-section" aria-label="请求上下文分类">
        <h3>本次请求组成</h3>
        {rows ? <ul className="context-category-list">
          {rows.map(row => <li key={row.key}>
            <span className={'context-category-dot is-' + row.key} aria-hidden="true" />
            <span className="context-category-name">{row.label}</span>
            <span className="context-category-value">{formatTokens(row.tokens)} · {formatPercent(row.rate)}</span>
          </li>)}
        </ul> : <p className="context-muted">此请求没有保存分类估算。重新发送后会记录可识别的来源，旧记录保持可读。</p>}
      </section>}

      {showUsage && <section className="context-panel-section" aria-label="近 24 小时服务统计">
        <div className="context-section-heading"><h3>近 24 小时</h3><button type="button" className="context-refresh" aria-label="刷新服务统计" disabled={telemetryState === 'loading' || !activeModel || !activeServiceId}
          onClick={() => setTelemetryRevision(value => value + 1)}>刷新</button></div>
        {telemetryState === 'loading' && <p className="context-muted" role="status">正在读取此服务和模型的统计…</p>}
        {telemetryState === 'error' && <p className="context-muted" role="alert">统计暂时无法读取。可刷新重试。</p>}
        {telemetryState === 'idle' && <p className="context-muted">当前没有可查询的服务和模型标识。</p>}
        {telemetryState === 'loaded' && <>
          <div className="context-cache-rate">
            <strong>{cache?.rate == null ? '—' : formatPercent(cache.rate)}</strong>
            <span>加权缓存命中率</span>
          </div>
          <p className="context-muted">{formatTokens(cache?.reportedRequests || 0)} / {formatTokens(cache?.requests || 0)} 条请求返回缓存明细。</p>
          <h4>服务限流余量</h4>
          {!serviceLimits && <p className="context-muted">当前服务未提供可读的请求或 Token 限流信息。</p>}
          {serviceLimits && limitsExpired && <p className="context-muted">上次限流信息已过期，可刷新后重新读取。</p>}
          {serviceLimits && !limitsExpired && <>
            {serviceLimits.windows.map(window => {
              const remainingRate = window.limit ? window.remaining / window.limit : 0;
              return <div className="context-limit-row" key={window.id}>
                <div><span>{window.label}</span><strong>{formatTokens(window.remaining)} / {formatTokens(window.limit)}</strong></div>
                <div className="context-limit-track" role="progressbar" aria-label={window.label} aria-valuemin="0" aria-valuemax={window.limit} aria-valuenow={window.remaining}>
                  <span style={{ width: `${Math.max(0, Math.min(100, remainingRate * 100))}%` }} />
                </div>
                {window.resetAt && <small>重置 {formatTime(window.resetAt)}</small>}
              </div>;
            })}
            <p className="context-muted">观测于 {formatTime(serviceLimits.observedAt)}。服务限流窗口不等同于订阅额度。</p>
          </>}
        </>}
        <h4>订阅额度</h4>
        <div className="context-quota-grid">
          {['5 小时', '每周', 'MCP'].map(name => <div key={name}><span>{name}</span><strong>服务未提供</strong></div>)}
        </div>
      </section>}

      {hasDraft && <section className="context-panel-section" aria-label="当前草稿估算">
        <h3>当前草稿</h3>
        {draftState === 'loading' && <p className="context-muted" role="status">正在估算草稿文字…</p>}
        {draftState === 'error' && <p className="context-muted" role="alert">草稿估算暂不可用。</p>}
        {draftState === 'loaded' && <p className="context-draft-total">约 {formatTokens(draftEstimate?.tokens)} tokens{draftEstimate?.truncated ? ' · 只估算前 2 Mi 字符' : ''}</p>}
        {draftAttachmentCount > 0 && <p className="context-muted">图片与文件附件共 {draftAttachmentCount} 项，尚未计入草稿估算。</p>}
        <p className="context-muted">本地估算只统计文字，不会发送草稿。</p>
      </section>}

      {telemetryState === 'loaded' && cache?.rate == null && <p className="context-muted">当前服务的用量回执没有缓存明细，无法计算命中率。</p>}
    </div>
  </details>;
}
