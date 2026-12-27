import React, { useRef } from 'react';
import { field, modeField, EXECUTION_FIELDS, RELIABILITY_DEFAULTS, DEFAULT_FAILOVER, validateModelExecution, validExecutionValue, importSettings, exportSettings, restoreParameters } from '../../lib/model-center.js';
import { Budget } from './Diagnostics.jsx';

const executionLabels = { initialResponseTimeoutSec: '流式首字节超时（秒）', responseChunkTimeoutSec: '流式静默超时（秒）',
  requestTotalTimeoutSec: '非流式总超时（秒）', subagentStallTimeoutSec: '子任务停滞（秒）',
  sameTaskAttempts: '单个子任务最大尝试次数', subagentMaxConcurrent: '子任务并发数',
  reconnectInitialDelaySec: '首次重连等待（秒）', reconnectMaxDelaySec: '最大重连等待（秒）' };

const executionHelp = { initialResponseTimeoutSec: '从发起流式请求到收到首个数据块的最长等待时间。',
  responseChunkTimeoutSec: '流式数据块之间的最长间隔，填 0 禁用。收到心跳数据时重新计时。',
  requestTotalTimeoutSec: '非流式请求从发送到读取完成的总时限。',
  subagentStallTimeoutSec: '只作用于子任务，没有有效进展时停止等待。', sameTaskAttempts: '子任务执行尝试上限，不是网络重连次数。',
  subagentMaxConcurrent: '同时执行的子任务数，不会扩大同轮网络恢复预算。',
  reconnectInitialDelaySec: '第一次恢复前的等待时间，首次请求不计入恢复次数。',
  reconnectMaxDelaySec: '单次自动重连的等待上限。服务建议等待更久时，本轮停止自动重连，可在等待后继续原任务。' };

function Reliability({ config, set, dirty, directory, edit }) {
  let validation = '';
  try { validateModelExecution(config); } catch (error) { validation = error.message; }
  const updateFailover = (key, value) => edit((_, dir) => {
    const failover = { ...(dir.failover || {}), [key]: value };
    if (key === 'errorRateWindow' && Number.isSafeInteger(value)
      && Number.isSafeInteger(failover.minimumSamples) && failover.minimumSamples > value) failover.minimumSamples = value;
    dir.failover = failover;
  });
  const restoreRecommendations = () => {
    for (const [key, value] of Object.entries(RELIABILITY_DEFAULTS)) set(key, value);
    for (const [key, field] of Object.entries(EXECUTION_FIELDS)) set(key, field.default);
    edit((_, dir) => { dir.failover = { ...DEFAULT_FAILOVER, order: dir.failover?.order || [] }; });
  };
  const numeric = keys => <div className="mc-grid">{keys.map(key => {
    const { min, max, allowZero, default: recommended } = EXECUTION_FIELDS[key];
    const invalid = !validExecutionValue(EXECUTION_FIELDS[key], config[key]);
    return <label key={key}>{executionLabels[key]}
      <input aria-label={executionLabels[key]} type="number" min={allowZero ? 0 : min} max={max} step="1" value={config[key] ?? ''} aria-invalid={invalid || undefined}
        onChange={event => set(key, event.target.value === '' ? null : Number(event.target.value))} />
      <small>{executionHelp[key]} 范围 {min}—{max}，推荐 {recommended}。<button type="button" onClick={() => set(key, recommended)}>恢复此项推荐值</button></small>
    </label>;
  })}</div>;
  const fieldNumber = event => event.target.value === '' ? null : Number(event.target.value);
  const failoverValue = key => Object.hasOwn(directory.failover || {}, key) ? directory.failover[key] : DEFAULT_FAILOVER[key];
  const retryRecommendation = RELIABILITY_DEFAULTS.retryLimit;
  const delays = Array.from({ length: Math.min(10, Math.max(0, config.retryLimit || 0)) }, (_, index) =>
    Math.min(config.reconnectMaxDelaySec, config.reconnectInitialDelaySec * (config.reconnectStrategy === 'fixed' ? 1 : 2 ** index)) + 's').join(' → ');
  return <section className="mc-reliability" aria-label="连接与可靠性">
    <h3>连接与可靠性</h3>
    <p role="status">{dirty ? '存在未保存修改；保存并回读后生效' : '已保存配置；新请求按此策略执行'}</p>
    <small>作用范围：全局在线请求，普通 API 与 App Server 共用同一轮恢复预算。结果未知的请求不自动重发；更换供应商不能额外获得恢复次数。</small>
    {validation && <p role="alert">{validation}</p>}
    <section className="mc-section"><h4>重试与超时设置</h4>
      <label className="mc-line">异常后自动恢复<input className="mc-switch" role="switch" type="checkbox" checked={config.autoReconnect === true} onChange={event => set('autoReconnect', event.target.checked)} /></label>
      <div className="mc-grid"><label>最大自动重连次数<input aria-label="最大自动重连次数" type="number" min="0" max="10" step="1" value={config.retryLimit ?? ''} aria-invalid={!Number.isSafeInteger(config.retryLimit) || config.retryLimit < 0 || config.retryLimit > 10 || undefined} onChange={event => set('retryLimit', event.target.value === '' ? null : Number(event.target.value))} /><small>允许 0—10 次，默认 {retryRecommendation} 次。首次请求不计入。<button type="button" onClick={() => set('retryLimit', retryRecommendation)}>恢复此项推荐值</button></small></label>
      <label>连续失败阈值<input aria-label="备用线路连续失败阈值" type="number" min="1" max="10" value={failoverValue('failureThreshold') ?? ''} onChange={e => updateFailover('failureThreshold', fieldNumber(e))} /><small>默认 9 次，建议 3—10 次。</small></label>
      <label>重连间隔策略<select aria-label="重连间隔策略" value={config.reconnectStrategy} onChange={event => set('reconnectStrategy', event.target.value)}><option value="exponential">指数退避</option><option value="fixed">固定间隔</option></select></label></div>
      {numeric(['reconnectInitialDelaySec', 'reconnectMaxDelaySec'])}<small>预计间隔：{delays || '不自动重连'}。用户停止后立即取消等待及后续恢复。</small>
    </section>
    <section className="mc-section"><h4>超时配置</h4>{numeric(['initialResponseTimeoutSec', 'responseChunkTimeoutSec', 'requestTotalTimeoutSec'])}</section>
    <section className="mc-section"><h4>任务恢复</h4><p>自动保存已确认的上下文与工具结果。继续按钮、输入“继续”和重启后的继续均恢复同一任务。</p><small>已完成且仍有效的操作不重放；工作区、权限或规则变化时先核对。结果未知先查询实际状态，不把恢复连接当成重复执行写入的许可。</small></section>
    <section className="mc-section"><h4>子任务调度</h4>{numeric(['subagentStallTimeoutSec', 'sameTaskAttempts', 'subagentMaxConcurrent'])}</section>
    <section className="mc-section"><h4>备用线路与熔断</h4><small>备用线路切换默认关闭。熔断用于控制已授权的备用线路。只有显式配置、兼容并获准的线路才能进入队列。结果未知、认证、取消和参数错误不会触发切换。</small><label className="mc-line">允许已授权备用线路<input className="mc-switch" role="switch" type="checkbox" checked={config.failoverEnabled === true} onChange={event => { const enabled = event.target.checked; set('failoverEnabled', enabled); edit((_, dir) => { dir.failover = { ...(dir.failover || {}), enabled }; }); }} /></label>
      <div className="mc-grid"><label>恢复成功阈值<input aria-label="备用线路探测成功次数" type="number" min="1" max="3" value={failoverValue('probeSuccesses') ?? ''} onChange={e => updateFailover('probeSuccesses', fieldNumber(e))} /><small>半开后默认连续成功 3 次恢复。</small></label>
      <label>恢复等待时间（秒）<input aria-label="备用线路熔断冷却秒数" type="number" min="5" max="3600" value={failoverValue('cooldownSec') ?? ''} onChange={e => updateFailover('cooldownSec', fieldNumber(e))} /><small>默认 60 秒，建议 30—120 秒。</small></label>
      <label>错误率阈值（%）<input aria-label="备用线路错误率阈值百分比" type="number" min="10" max="100" value={failoverValue('errorRateThreshold') == null ? '' : Math.round(failoverValue('errorRateThreshold') * 100)} onChange={e => updateFailover('errorRateThreshold', e.target.value === '' ? null : Number(e.target.value) / 100)} /></label>
      <label>最小请求数<input aria-label="备用线路最小统计样本数" type="number" min="10" max={failoverValue('errorRateWindow') ?? 20} value={failoverValue('minimumSamples') ?? ''} onChange={e => updateFailover('minimumSamples', fieldNumber(e))} /></label>
      <label>错误率统计窗口（请求数）<input aria-label="备用线路错误率统计窗口请求数" type="number" min="10" max="100" value={failoverValue('errorRateWindow') ?? ''} onChange={e => updateFailover('errorRateWindow', fieldNumber(e))} /></label></div>
      <small>连续失败达到阈值或统计窗口内错误率超过阈值时熔断。达到最小请求数后才判断错误率。</small>
      <fieldset><legend>备用线路顺序（仅勾选且兼容当前模型的服务参与）</legend>{directory.services.filter(item => item.id !== directory.bindings?.main).map(item => { const checked = (directory.failover?.order || []).includes(item.id); return <label className="mc-line" key={item.id}>{item.name}<input type="checkbox" checked={checked} onChange={e => edit((_, dir) => { const current = dir.failover?.order || []; dir.failover = { ...(dir.failover || {}), enabled: config.failoverEnabled === true, order: e.target.checked ? [...current, item.id] : current.filter(id => id !== item.id) }; })} /></label>; })}</fieldset>
    </section>
    <button type="button" onClick={restoreRecommendations}>恢复可靠性推荐值</button>
  </section>;
}

export function ModelParameters({ config, selected, directory, edit }) {
  const pref = directory.preferences[selected];
  const set = (key, value) => edit(next => { next[key] = value; });
  const preference = (key, value) => edit((_, dir) => { dir.preferences[selected][key] = value; });
  return <>
    <div className="mc-grid">
      <label>工具调用<select value={field(config, selected, 'toolProtocol')} onChange={e => set(modeField(selected, 'toolProtocol'), e.target.value)}>
        {selected !== 'main' && <option value="">跟随模型1</option>}<option value="auto">自动</option><option value="native">原生工具</option><option value="json">JSON</option>
      </select></label>
      <label>上下文窗口<input type="number" min="0" value={field(config, selected, 'contextWindowTokens') || ''} placeholder="自动" onChange={e => set(modeField(selected, 'contextWindowTokens'), Number(e.target.value))} /></label>
      <label>自动压缩阈值<input type="number" min="0" value={pref.threshold || ''} placeholder="自动" onChange={e => preference('threshold', Number(e.target.value))} /></label>
      {Object.entries({ inputRate: '输入', outputRate: '输出', cacheReadRate: '缓存读取', cacheWriteRate: '缓存写入' }).map(([key, label]) => <label key={key}>{label}单价（元 / 百万 token）
        <input type="number" step="any" min="0" placeholder="未设置" value={pref[key] ?? ''} onChange={e => preference(key, e.target.value === '' ? null : Number(e.target.value))} /></label>)}
    </div>
    <Budget {...{ config, selected }} />
  </>;
}

export function Advanced({ config, directory, edit, perform, dirty, image }) {
  const input = useRef(null);
  const set = (key, value) => edit(next => { next[key] = value; });
  const exportFile = () => perform('导出配置', async () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([exportSettings(config)], { type: 'application/json' }));
    link.download = 'Scodex-models.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  });
  const importFile = event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    perform('导入配置', async () => {
      if (file.size > 4 * 1024 * 1024) throw Error('配置文件超过 4 MB。');
      const value = importSettings(await file.text(), config);
      edit(next => Object.assign(next, value));
      return '已载入草稿，请核对服务地址、模型和凭据后保存。';
    });
  };
  return <>
    <h3>全局请求设置</h3>
    <div className="mc-grid">
      <label>网络策略<select value={directory.network} onChange={e => {
        const value = e.target.value;
        edit((_, dir) => { dir.network = value; });
      }}><option value="auto">自动</option><option value="system">系统网络</option><option value="direct">直连</option></select></label>
      <label>最大输出 token<input type="number" min="128" value={config.maxOutputTokens || ''} placeholder="服务默认" onChange={e => set('maxOutputTokens', Number(e.target.value))} /></label>
    </div>
    <label className="mc-line">请求用量回报<input className="mc-switch" role="switch" type="checkbox" checked={config.reportUsage} onChange={e => set('reportUsage', e.target.checked)} /></label>
    <Reliability {...{ config, set, dirty, directory, edit }} />
    <details open={image || undefined}><summary>图像生成</summary><div className="mc-grid">
      <label>图像服务<select value={directory.imageService} onChange={e => {
        const value = e.target.value;
        edit((_, dir) => { dir.imageService = value; });
      }}><option value="">跟随执行模型</option>{directory.services.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>图片模型 ID<input className="mc-image-id" value={config.imageModel} onChange={e => set('imageModel', e.target.value)} /></label>
    </div></details>
    <details><summary>配置管理</summary>
      <small>导出模型、连接地址和参数，密钥单独保存在本机。恢复参数会重置推理、工具、预算、路由、网络和超时设置。</small>
      <div className="mc-actions"><button onClick={exportFile}>导出配置</button>
        <button disabled={dirty} title={dirty ? '请先保存或放弃修改' : ''} onClick={() => input.current.click()}>导入配置</button>
        <input type="file" hidden ref={input} accept=".json" onChange={importFile} />
        <button onClick={() => edit(next => Object.assign(next, restoreParameters(next)))}>恢复默认参数</button>
      </div>
    </details>
  </>;
}
