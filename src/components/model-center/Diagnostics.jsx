import React, { useEffect, useState } from 'react';
import { callFailureLabels, recoveryDetails } from '../../lib/model-diagnostics.js';
import { enabled, modes, field, modeField, serviceFor, formatTokens, estimatedCost, protocols, modelName, requestKindLabel } from '../../lib/model-center.js';
import { ModelOptions } from './Models.jsx';
import { diagnosticProbes } from '../../lib/model-diagnostics.js';
import contextBudget from '../../../electron/context-budget.cjs';

export function Budget({ config, selected }) {
  const [budget, setBudget] = useState(null);
  const model = field(config, selected, 'model');
  const contextWindowTokens = field(config, selected, 'contextWindowTokens');
  const compactThreshold = config.directory.preferences[selected].threshold;
  const { maxOutputTokens } = config;
  useEffect(() => {
    let active = true;
    setBudget(null);
    const timer = setTimeout(() => {
      window.scodex.previewModelBudget({ model, contextWindowTokens, compactThreshold, maxOutputTokens })
        .then(value => { if (active) setBudget(value); })
        .catch(() => { if (active) setBudget({ error: true }); });
    }, 160);
    return () => { active = false; clearTimeout(timer); };
  }, [model, contextWindowTokens, compactThreshold, maxOutputTokens]);
  if (!budget || budget.error) return <small>{budget?.error ? '读取上下文配置失败' : '正在计算可用上下文…'}</small>;
  return <section className="mc-section" data-budget="true"><h3>上下文预算 · {budget.source}</h3>
    <dl className="mc-metrics">{[['总窗口', budget.capacity], ['预留输出', budget.reserved], ['可用输入预算', budget.budget], ['自动压缩阈值', budget.threshold]]
      .map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{formatTokens(count)}</dd></div>)}</dl>
    <small>按当前配置估算，单位为 token。{budget.inputLimit ? '模型输入上限 ' + formatTokens(budget.inputLimit) + '。' : ''}</small>
  </section>;
}

function Usage({ config, turnId }) {
  const [filteredTurn, setFilteredTurn] = useState(turnId || '');
  const [report, setReport] = useState(null);
  const [days, setDays] = useState(7);
  const [customRange, setCustomRange] = useState(false);
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [model, setModel] = useState('');
  const [service, setService] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setReport(null);
    window.scodex.getModelUsage(filteredTurn || undefined).then(data => { if (active) setReport(data); })
      .catch(() => { if (active) setReport({ error: true }); });
    return () => { active = false; };
  }, [refresh, filteredTurn]);
  const records = report?.records || [];
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  const fromTime = from ? Date.parse(from + 'T00:00:00') : Number.NEGATIVE_INFINITY;
  const throughTime = through ? Date.parse(through + 'T23:59:59.999') : Number.POSITIVE_INFINITY;
  const invalidRange = customRange && fromTime > throughTime;
  const matches = item => {
    const at = Date.parse(item.at);
    return (filteredTurn || (customRange ? !invalidRange && at >= fromTime && at <= throughTime : !days || at >= start.getTime()))
      && (!model || item.model === model) && (!service || item.serviceId === service);
  };
  const rows = records.filter(matches);
  const blocked = (report?.blockedContexts || []).filter(matches);
  const costs = rows.map(estimatedCost).filter(Number.isFinite);
  const total = key => rows.reduce((sum, item) => sum + (item.usage?.[key] || 0), 0);
  const average = key => {
    const values = rows.map(item => item[key]).filter(Number.isFinite);
    return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
  };
  const successCount = rows.filter(item => item.status === 'succeeded').length;
  const serviceRows = [...new Set(rows.map(item => item.serviceId || 'unknown'))].map(id => {
    const items = rows.filter(item => (item.serviceId || 'unknown') === id);
    const first = items.map(item => item.firstVisibleTextMs ?? item.firstTextMs ?? item.firstTokenMs).filter(Number.isFinite);
    return { id, items, succeeded: items.filter(item => item.status === 'succeeded').length,
      firstMs: first.length ? Math.round(first.reduce((sum, value) => sum + value, 0) / first.length) : null,
      durationMs: Math.round(items.reduce((sum, item) => sum + item.durationMs, 0) / items.length) };
  });
  const failures = Object.entries(rows.filter(item => item.status !== 'succeeded').reduce((counts, item) => {
    const reason = callFailureLabels[item.failureStage] || item.networkErrorCode || (item.httpStatus ? 'HTTP ' + item.httpStatus : item.status);
    counts[reason] = (counts[reason] || 0) + 1;
    return counts;
  }, {})).sort((a, b) => b[1] - a[1]);
  return <section className="mc-section"><div className="mc-bar"><h3>{filteredTurn ? '本轮调用' : '本机用量'}</h3>
    <div className="mc-actions">{filteredTurn && <button onClick={() => setFilteredTurn('')}>查看全部用量</button>}
      <button onClick={() => setRefresh(value => value + 1)}>刷新记录</button></div></div>
    <div className="mc-actions">
      {!filteredTurn && <select aria-label="统计时间" value={customRange ? 'custom' : days} onChange={e => {
        setCustomRange(e.target.value === 'custom');
        if (e.target.value !== 'custom') setDays(Number(e.target.value));
      }}>
        <option value={1}>今天</option><option value={7}>近 7 天</option><option value={30}>近 30 天</option><option value={0}>全部记录</option><option value="custom">自定义日期</option>
      </select>}
      {customRange && <><label>从<input type="date" aria-label="开始日期" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label>至<input type="date" aria-label="结束日期" value={through} onChange={e => setThrough(e.target.value)} /></label></>}
      <select aria-label="用量服务" value={service} onChange={e => setService(e.target.value)}><option value="">所有服务</option>
        {config.directory.services.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select>
      <select aria-label="用量模型" value={model} onChange={e => setModel(e.target.value)}><option value="">所有模型</option>
        {[...new Set([...records, ...(report?.blockedContexts || [])].map(item => item.model))].map(id => <option key={id}>{id}</option>)}</select>
    </div>
    {invalidRange && <p role="alert">开始日期不能晚于结束日期。</p>}
    {!report ? <p>正在读取用量…</p> : report.error ? <p role="alert">无法读取用量，请重试。</p> : !rows.length && !blocked.length ? <p>所选范围内暂无请求记录。</p> : <>
      {rows.length > 0 && <><dl className="mc-metrics">{[['成功率', successCount + ' / ' + rows.length + ' · ' + Math.round(successCount / rows.length * 100) + '%'],
        ['输入 token', formatTokens(total('inputTokens'))], ['输出 token', formatTokens(total('outputTokens'))],
        ['缓存读取 token', formatTokens(total('cachedInputTokens'))], ['缓存写入 token', formatTokens(total('cacheWriteInputTokens'))],
        ['平均首字耗时', average('firstVisibleTextMs') ?? average('firstTextMs') ?? average('firstTokenMs') ?? '未知'],
        ['平均总耗时', average('durationMs') ?? '未知'],
        ['费用估算', costs.length ? '¥' + costs.reduce((a, b) => a + b, 0).toFixed(4) : '未知']].map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === 'number' ? value.toLocaleString() + ' ms' : value}</dd></div>)}</dl>
      <small>最近 1,000 条以内 · {rows.filter(row => !row.usage).length} 条缺少用量 · 按调用时单价估算了 {costs.length} 条</small>
      <details><summary>服务对比 · {serviceRows.length}</summary>{serviceRows.map(group => <div className="mc-line" key={group.id}>
        <span>{config.directory.services.find(item => item.id === group.id)?.name || (group.id === 'unknown' ? '未记录服务' : group.id)}
          <small>{group.succeeded} / {group.items.length} 成功 · 平均首字 {group.firstMs == null ? '未知' : group.firstMs.toLocaleString() + ' ms'} · 平均总耗时 {group.durationMs.toLocaleString()} ms</small></span>
        <span>{formatTokens(group.items.reduce((sum, item) => sum + (item.usage?.totalTokens || 0), 0))} token</span></div>)}</details>
      <details><summary>失败原因 · {failures.reduce((sum, [, count]) => sum + count, 0)}</summary>{failures.length ? failures.map(([reason, count]) => <div className="mc-line" key={reason}><span>{reason}</span><span>{count} 次</span></div>) : <p>当前范围没有失败请求。</p>}</details>
      <details open={filteredTurn ? true : undefined}><summary>最近请求</summary>{rows.slice(0, 30).map((row, index) => <div key={row.callId || index} className="mc-line">
        <span>{row.model}<small>{new Date(row.at).toLocaleString()} · {requestKindLabel(row)} · {row.durationMs} ms
          {row.retry && ' · 重试'}{row.transportFallback && ' · 切换传输'}</small>
          {row.budget?.sentTokens != null && <small>输入估算 {contextBudget.inputBudgetLabel(row.budget)}
            {row.usage && ' · 回报输入 ' + formatTokens(row.usage.inputTokens)}</small>}
          {row.status !== 'succeeded' && <small>{callFailureLabels[row.failureStage] || row.networkErrorCode || '未完成'}{row.httpStatus && ` · HTTP ${row.httpStatus}`}</small>}
          {recoveryDetails(row) && <small>{recoveryDetails(row)}</small>}</span>
        <span>{row.usage ? formatTokens(row.usage.totalTokens) + ' token' : '用量未知'}
          {estimatedCost(row) !== null && <small>估算 ¥{estimatedCost(row).toFixed(4)}{row.costBasis === 'cache-rates' ? ' · 按缓存单价分项' : ' · 按统一输入价'}</small>}</span>
      </div>)}</details></>}
      {blocked.length > 0 && <details className="model-blocked-contexts" open={filteredTurn ? true : undefined}>
        <summary>本地拦截 · {blocked.length}</summary>
        {blocked.slice(0, 30).map(row => <div key={row.callId} className="mc-line">
          <span>{row.model}<small>输入估算 {contextBudget.inputBudgetLabel(row.budget)} · {contextBudget.inputBudgetOverage(row.budget)}</small>
            <small>输出预留 {formatTokens(row.budget.reservedOutputTokens)} · 配置窗口 {formatTokens(row.budget.windowTokens)}</small></span>
          <span>主请求未发送</span>
        </div>)}
      </details>}
    </>}
  </section>;
}

export function Diagnostics({ config, saved, selected, setMode, edit, dirty, check, checks, perform, accept, busy, diagnosticTurnId }) {
  const [benchmark, setBenchmark] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [group, setGroup] = useState(() => modes.filter(({ id }) => enabled(config, id)).map(item => item.id));
  const target = { modelChannel: selected, address: field(config, selected, 'baseUrl'), model: field(config, selected, 'model'),
    reasoningEffort: field(config, selected, 'reasoningEffort'), previewOnly: true };
  const measure = protocolsOnly => perform(protocolsOnly ? '协议对比' : '性能测试', async () => {
    setBenchmark(null);
    const result = protocolsOnly ? await window.scodex.benchmarkModelChannels(target) : await window.scodex.benchmarkModelChat(target);
    setBenchmark(result);
  });
  const compare = () => perform('多模型任务对比', async () => {
    setComparison(null);
    setComparison(await window.scodex.benchmarkModelArchitecture({ previewOnly: true, modes: group }));
  });
  const apply = () => perform('应用对比结果', async () => {
    accept(await window.scodex.applyModelComparison(comparison.id));
    setComparison(null);
    return '已应用对比结果，自动匹配可参考同类任务表现。';
  });
  const entries = comparison?.entries || saved.architectureBenchmark?.entries;
  return <>
    <label className="mc-line">检测模型<select value={selected} onChange={e => { setMode(e.target.value); setBenchmark(null); }}><ModelOptions config={config} /></select></label>
    <p className="mc-line" aria-label="当前检测连接"><span>{serviceFor(config.directory, selected).name} · {target.model || '未选择模型'}</span>
      <span>{protocols[field(config, selected, 'apiProtocol')] || '自动识别协议'}</span></p>
    <div className="mc-actions">
      <button onClick={() => check(selected)} disabled={!target.model}>快速检测</button>
      <button onClick={() => check(selected, true)} disabled={!target.model}>完整检测</button>
      <button disabled={dirty || !target.model} onClick={() => measure(false)}>测速 3 次</button>
      <button disabled={dirty || !target.model} onClick={() => measure(true)}>对比协议</button>
    </div>
    <small>完整检测至少执行对话、工具、压缩和图片四项。工具与压缩可能产生多轮模型请求。测速与任务对比使用已保存的配置。</small>
    {diagnosticProbes.map(label => {
      const item = checks[selected]?.find(result => result.label === label);
      return <div key={label} className="mc-line">
        <span>{label}<small>{item ? (item.ok ? '通过' : item.category) + ' · ' + item.text : '尚未检测'}</small>
          {item?.advice && <small>{item.advice}</small>}</span>
        <button disabled={!target.model} aria-label={'检测' + label} onClick={() => check(selected, label !== '对话', label)}>
          {item ? item.ok ? '重新检测' : '重试此项' : '检测此项'}
        </button>
      </div>;
    })}
    {benchmark && <section className="mc-section">
      {(benchmark.results || [benchmark]).map(item => <div key={item.apiProtocol} className="mc-line"><span>{protocols[item.apiProtocol]} · {item.succeeded}/{item.samples.length} 次成功</span>
        <span>{item.succeeded ? '首字 ' + item.firstTextMs + ' ms · 总计 ' + item.durationMs + ' ms' : '无有效响应'}</span></div>)}
      {benchmark.winningProtocol && (benchmark.winningProtocol === benchmark.selectedProtocol ? <p>当前协议表现最优。</p> :
        <button onClick={() => {
          edit(next => { next[modeField(selected, 'apiProtocol')] = benchmark.winningProtocol; });
          setBenchmark(null);
        }}>采用 {protocols[benchmark.winningProtocol]}，保存后生效</button>)}
    </section>}
    <details><summary>多模型任务对比</summary>
      <div className="mc-actions">{modes.filter(({ id }) => enabled(config, id)).map(({ id, label }) => <label className="mc-choice" key={id}>
        <input type="checkbox" checked={group.includes(id)} onChange={e => setGroup(e.target.checked ? [...group, id] : group.filter(mode => mode !== id))} />{label} · {modelName(config, id)}
      </label>)}</div>
      <button disabled={dirty || group.length < 2} onClick={compare}>运行对比</button>
      {entries?.map(entry => <div key={entry.mode} className="mc-line"><span>{entry.model}</span><span>
        {['general', 'office', 'code', 'text'].map((key, i) => {
          const item = entry[key];
          const ok = item && (key === 'code' ? item.passed === item.total : item.passed);
          return <small key={key}>{['对话', '办公', '代码', '摘要'][i]} · {item ? (ok ? '通过' : '未通过') + ' · ' + item.durationMs + ' ms' : '未测'}</small>;
        })}</span></div>)}
      {comparison && <button onClick={apply} disabled={dirty || busy}>应用对比结果</button>}
    </details>
    <Budget {...{ config, selected }} />
    <Usage config={config} turnId={diagnosticTurnId} />
  </>;
}
