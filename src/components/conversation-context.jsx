import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import routing from '../../electron/architecture-routing.cjs';
import budgetText from '../../electron/context-budget.cjs';

const { ARCHITECTURE_NAMES } = routing;
const CATEGORIES = [
  ['messages', '消息'],
  ['systemTools', '系统工具'],
  ['mcpTools', 'MCP 工具'],
  ['systemPrompt', '系统提示词'],
  ['skills', '技能'],
  ['other', '未归因'],
];
const { formatTokens, inputBudget, inputBudgetOverage } = budgetText;
const formatPercent = value => Number.isFinite(value) ? `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%` : '—';
const formatTime = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '';

function categoryRows(breakdown, total) {
  if (breakdown?.version !== 1 || breakdown.basis !== 'local-estimate' || !Number.isSafeInteger(total) || total < 0) return null;
  const tokens = breakdown.tokens;
  if (CATEGORIES.some(([key]) => !Number.isSafeInteger(tokens?.[key]) || tokens[key] < 0)
    || CATEGORIES.reduce((sum, [key]) => sum + tokens[key], 0) !== total) return null;
  return CATEGORIES.map(([key, label]) => ({ key, label, tokens: tokens[key], rate: total ? tokens[key] / total : 0 }));
}

export function useDraftContextEstimate(text, scope, enabled) {
  const [result, setResult] = useState(null);
  const active = enabled && text.length > 0;
  const estimateDraft = window.scodex?.estimateDraftContext;
  useEffect(() => {
    if (!active || !estimateDraft) return undefined;
    let current = true;
    const limit = 2 * 1024 * 1024;
    const timer = window.setTimeout(() => {
      estimateDraft({ text: text.slice(0, limit) }).then(value => {
        if (!current) return;
        setResult({ text, scope, state: 'loaded', value: { ...value, truncated: value.truncated || text.length > limit } });
      }).catch(() => {
        if (current) setResult({ text, scope, state: 'error' });
      });
    }, 180);
    return () => { current = false; window.clearTimeout(timer); };
  }, [active, estimateDraft, scope, text]);
  if (!active) return { state: 'idle' };
  if (!estimateDraft) return { state: 'error' };
  return result?.text === text && result.scope === scope ? result : { state: 'loading' };
}

export function draftContextLabel({ state, value }, count) {
  const estimate = state === 'loaded' ? '草稿约 ' + formatTokens(value?.tokens) + ' tokens' + (value?.truncated ? '（节选）' : '')
    : state === 'loading' ? '估算草稿中…' : state === 'error' ? '草稿估算暂不可用' : '';
  return [estimate, count && '附件 ' + count + ' 项未计入'].filter(Boolean).join(' · ');
}

export function ConversationContext({
  messages,
  showUsage = true,
  draftContext = { state: 'idle' },
  draftAttachmentCount = 0,
  model = '',
  serviceId = '',
}) {
  const panelRef = useRef(null);
  const popupRef = useRef(null);
  const summaryRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [telemetry, setTelemetry] = useState(null);
  const [telemetryState, setTelemetryState] = useState('idle');
  const [telemetryRevision, setTelemetryRevision] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const request = showUsage ? messages.findLast(message => message.role === 'assistant' && message.contextUsage) : null;
  const usage = request?.contextUsage;
  const blocked = usage?.overBudget || (!usage && showUsage && messages.findLast(message => message.role === 'assistant')?.error?.includes('请求未发送'));
  const saved = messages.findLast(message => message.contextCheckpoint)?.contextCheckpoint;
  const activeModel = usage?.model || model;
  const activeServiceId = usage?.serviceId || serviceId;
  const { state: draftState, value: draftEstimate } = draftContext;
  const hasDraft = showUsage && (draftState !== 'idle' || draftAttachmentCount > 0);

  useEffect(() => {
    if (!open || !statsOpen || !showUsage || !activeModel || !activeServiceId || typeof window.scodex?.getContextTelemetry !== 'function') {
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
  }, [activeModel, activeServiceId, open, statsOpen, showUsage, telemetryRevision]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = event => {
      if (panelRef.current && !panelRef.current.contains(event.target)) {
        panelRef.current.open = false;
        setOpen(false);
      }
    };
    const closeOnEscape = event => {
      if (event.key !== 'Escape' || !panelRef.current) return;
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

  const checkpointLabel = saved?.engine === 'responses' ? '已保存服务端压缩项' : '已保存历史摘要';
  const sentTokens = Number.isSafeInteger(usage?.sentTokens) && usage.sentTokens >= 0 ? usage.sentTokens : null;
  const budget = inputBudget(sentTokens, usage?.capacityTokens);
  const capacity = budget.capacityTokens;
  const percentage = capacity && sentTokens !== null ? Math.round(sentTokens / capacity * 100) : null;
  const usedTokens = formatTokens(sentTokens);
  const label = blocked ? '未发送' : percentage !== null ? percentage + '%' : usage ? usedTokens + ' tokens' : '上下文';
  const route = ARCHITECTURE_NAMES[usage?.configuredRoute];
  const groups = Array.isArray(usage?.enabledToolGroups) ? usage.enabledToolGroups : [];
  const toolLabel = usage?.toolTokensIncludedInMessages ? '工具目录（计入消息）' : '工具目录';
  const rows = categoryRows(usage?.breakdown, sentTokens);
  const inProgress = messages.findLast(message => message.pending && Number.isFinite(message.compactionStartedAt));
  const progress = inProgress?.compactionProgress;
  const lastCompaction = messages.findLast(message => message.operations?.some(item => item.name === 'context_compaction'))
    ?.operations.findLast(item => item.name === 'context_compaction');
  const compactState = inProgress ? 'running' : lastCompaction?.status || (saved ? 'succeeded' : 'idle');
  const compactTitle = inProgress ? inProgress.phase === 'paused' ? '自动压缩已暂停' : '正在自动压缩'
    : lastCompaction?.title || (saved ? checkpointLabel : '等待自动压缩');
  const serviceLimits = telemetry?.serviceLimits;
  const limitsExpired = Number.isFinite(Date.parse(serviceLimits?.expiresAt)) && Date.parse(serviceLimits.expiresAt) <= now;
  const cache = telemetry?.cache;
  const hasPanelContent = Boolean(usage || saved || inProgress || lastCompaction || blocked || hasDraft || showUsage && activeModel);

  useEffect(() => {
    if (!serviceLimits?.expiresAt || limitsExpired) return undefined;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(serviceLimits.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [serviceLimits?.expiresAt, limitsExpired]);

  useLayoutEffect(() => {
    const anchor = panelRef.current;
    const popup = popupRef.current;
    if (!open || !anchor?.open || !popup) return undefined;
    const updateBounds = () => {
      const gap = 8;
      const viewportWidth = document.documentElement.clientWidth;
      const rect = anchor.getBoundingClientRect();
      const above = rect.top - 2 * gap;
      const below = window.innerHeight - rect.bottom - 2 * gap;
      const inlineEnd = getComputedStyle(anchor).direction === 'rtl' ? viewportWidth - rect.left : rect.right;
      const width = popup.getBoundingClientRect().width;
      const end = Math.min(viewportWidth - gap, Math.max(width + gap, inlineEnd));
      popup.dataset.placement = below > above ? 'below' : 'above';
      popup.style.setProperty('--context-available-height', Math.max(0, Math.floor(Math.max(above, below))) + 'px');
      popup.style.setProperty('--context-inline-offset', inlineEnd - end + 'px');
    };
    updateBounds();
    const observer = new ResizeObserver(updateBounds);
    observer.observe(anchor);
    const composer = anchor.closest('.composer-area');
    if (composer) observer.observe(composer);
    window.addEventListener('resize', updateBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateBounds);
    };
  }, [hasPanelContent, open]);

  if (!hasPanelContent) return null;

  return <details ref={panelRef} className="conversation-context" onToggle={event => {
    if (event.target !== event.currentTarget) return;
    setOpen(event.currentTarget.open);
    if (event.currentTarget.open) setNow(Date.now());
  }}>
    <summary ref={summaryRef} aria-label={'对话上下文 · ' + label} title="查看请求预算、压缩状态和服务统计">
      {percentage !== null && !blocked && <span className="context-usage-ring" aria-hidden="true" style={{ '--context-used': Math.min(100, percentage) + '%' }} />}
      <span>{label}</span>
    </summary>
    <div ref={popupRef} className="context-summary">
      <header className="context-panel-heading"><h2>对话上下文</h2><span className="context-mode-tag">自动压缩</span></header>
      {blocked && <p className="context-budget-warning" role="status">{inputBudgetOverage(budget) || '本轮超出输入预算'}。主请求未发送。</p>}
      {usage && <>
        <div className="context-usage-summary">
          <div className="context-usage-caption"><span>本地估算 · 输入 / 预算</span>{percentage !== null && <b>{percentage}%</b>}</div>
          <p className="context-estimate"><strong>{usedTokens}</strong><span> / {formatTokens(capacity)} tokens</span></p>
          {percentage !== null && <div className="context-budget-track" role="progressbar" aria-label="本地估算的输入占用"
            aria-valuenow={Math.min(100, percentage)} aria-valuetext={percentage + '%，' + usedTokens + ' tokens'} data-over={blocked || percentage > 100 ? 'true' : undefined}>
            <span style={{ width: Math.min(100, percentage) + '%' }} />
          </div>}
          <p className="context-service-input"><span>服务回报 · 同次输入</span><b>{Number.isSafeInteger(usage.reportedInputTokens) ? formatTokens(usage.reportedInputTokens) + ' tokens' : blocked ? '未发送' : '暂无回报'}</b></p>
        </div>
        <dl className="context-budget-grid">
          <div><dt>输出预留</dt><dd>{formatTokens(usage.reservedOutputTokens)}</dd></div>
          <div><dt>上下文压缩额度</dt><dd>{formatTokens(usage.autoCompactTokens)}</dd></div>
        </dl>
        <p className="context-muted">配置窗口 {formatTokens(usage.windowTokens)} tokens。{usage.autoCompactScope === 'body_after_prefix' ? '压缩额度按前缀之后的内容计算。' : '压缩额度是当前模型的自动触发阈值。'}</p>
      </>}
      {usage?.compressedUnits > 0 && <p className="context-muted">本次请求使用了 {formatTokens(usage.compressedUnits)} 个旧记录节选，完整记录仍保留。</p>}
      <section className="context-compaction-status" data-state={compactState} aria-label="自动压缩状态">
        <p className="context-compaction-title" role={inProgress || compactState === 'failed' ? 'status' : undefined}><span aria-hidden="true" />{compactTitle}</p>
        {progress && <p className="context-muted">第 {progress.completed + 1} / {progress.total} 批 · 已完成 {progress.completed} 批</p>}
        {!inProgress && lastCompaction?.detail && <p className="context-muted">{lastCompaction.detail}</p>}
        {!inProgress && !lastCompaction && !saved && <p className="context-muted">达到阈值后，系统会自动整理旧历史。</p>}
        {saved && <details className="context-history-summary"><summary>{checkpointLabel}{formatTime(saved.createdAt) && <time dateTime={saved.createdAt}>{formatTime(saved.createdAt)}</time>}</summary>
          {saved.summary ? <pre>{saved.summary}</pre> : <p className="context-muted">此续接项由模型服务生成。</p>}
        </details>}
      </section>

      {usage && <details className="context-panel-section context-disclosure" aria-label="请求上下文分类">
        <summary>本次请求组成</summary>
        <p className="context-muted">消息 {formatTokens(usage.messageTokens)} · {toolLabel} {formatTokens(usage.toolTokens)}</p>
        {rows ? <ul className="context-category-list">
          {rows.map(row => <li key={row.key}>
            <span className={'context-category-dot is-' + row.key} aria-hidden="true" />
            <span className="context-category-name">{row.label}</span>
            <span className="context-category-value">{formatTokens(row.tokens)} · {formatPercent(row.rate)}</span>
          </li>)}
        </ul> : <p className="context-muted">此请求未保存来源分类。</p>}
        {(route || usage.model || Number.isFinite(usage.toolCount) || groups.length > 0) && <p className="context-route">
          {[route, usage.model, Number.isFinite(usage.toolCount) ? '工具 ' + usage.toolCount : '', groups.length ? '启用 ' + groups.join('、') : ''].filter(Boolean).join(' · ')}
        </p>}

      </details>}

      {showUsage && <details className="context-panel-section context-disclosure" aria-label="近 24 小时服务统计"
        onToggle={event => setStatsOpen(event.currentTarget.open)}>
        <summary>近 24 小时服务统计</summary>
        <div className="context-section-heading"><span className="context-muted">当前服务和模型</span><button type="button" className="context-refresh" aria-label="刷新服务统计" disabled={telemetryState === 'loading' || !activeModel || !activeServiceId}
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
      </details>}

      {hasDraft && <details className="context-panel-section context-disclosure" aria-label="当前草稿估算">
        <summary>当前草稿</summary>
        {draftState === 'loading' && <p className="context-muted" role="status">正在估算草稿文字…</p>}
        {draftState === 'error' && <p className="context-muted" role="alert">草稿估算暂不可用。</p>}
        {draftState === 'loaded' && <p className="context-draft-total">约 {formatTokens(draftEstimate?.tokens)} tokens{draftEstimate?.truncated ? ' · 只估算前 2 Mi 字符' : ''}</p>}
        {draftAttachmentCount > 0 && <p className="context-muted">本轮附加资料共 {draftAttachmentCount} 项，尚未计入草稿估算。</p>}
        <p className="context-muted">本地估算只统计文字，不会发送草稿。</p>
      </details>}

      {telemetryState === 'loaded' && cache?.rate == null && <p className="context-muted">当前服务的用量回执没有缓存明细，无法计算命中率。</p>}
    </div>
  </details>;
}
