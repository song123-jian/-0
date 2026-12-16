import React, { useRef } from 'react';
import { field, modeField, EXECUTION_FIELDS, importSettings, exportSettings, restoreParameters } from '../../lib/model-center.js';
import { ModelOptions, ProtocolSelect } from './Models.jsx';
import { Budget } from './Diagnostics.jsx';

const executionLabels = { responseHeaderTimeoutSec: '等待响应头（秒）', responseChunkTimeoutSec: '数据块间隔（秒）',
  sseIdleTimeoutSec: '流式空闲（秒）', requestTotalTimeoutSec: '请求总时限（秒，0 为不限）', subagentStallTimeoutSec: '子任务停滞（秒）',
  sameTaskAttempts: '同任务尝试次数', subagentMaxConcurrent: '子任务并发数' };

export function Advanced({ config, selected, setMode, directory, edit, perform, dirty }) {
  const input = useRef(null);
  const pref = directory.preferences[selected];
  const set = (key, value) => edit(next => { next[key] = value; });
  const preference = (key, value) => edit((_, dir) => { dir.preferences[selected][key] = value; });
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
    <label className="mc-line">模型参数<select aria-label="参数所属模型" value={selected} onChange={e => setMode(e.target.value)}><ModelOptions config={config} /></select></label>
    <div className="mc-grid">
      <ProtocolSelect config={config} id={selected} edit={edit} />
      <label>工具调用<select value={field(config, selected, 'toolProtocol')} onChange={e => set(modeField(selected, 'toolProtocol'), e.target.value)}>
        {selected !== 'main' && <option value="">跟随模型1</option>}<option value="auto">自动</option><option value="native">原生工具</option><option value="json">JSON</option>
      </select></label>
      <label>上下文窗口<input type="number" min="0" value={field(config, selected, 'contextWindowTokens') || ''} placeholder="自动" onChange={e => set(modeField(selected, 'contextWindowTokens'), Number(e.target.value))} /></label>
      <label>自动压缩阈值<input type="number" min="0" value={pref.threshold || ''} placeholder="自动" onChange={e => preference('threshold', Number(e.target.value))} /></label>
      {['inputRate', 'outputRate'].map((key, i) => <label key={key}>{i ? '输出' : '输入'}单价（元 / 百万 token）
        <input type="number" step="any" min="0" placeholder="未设置" value={pref[key] ?? ''} onChange={e => preference(key, e.target.value === '' ? null : Number(e.target.value))} /></label>)}
    </div>
    <Budget {...{ config, selected }} />
    <h3>全局请求设置</h3>
    <div className="mc-grid">
      <label>网络策略<select value={directory.network} onChange={e => {
        const value = e.target.value;
        edit((_, dir) => { dir.network = value; });
      }}><option value="auto">自动</option><option value="system">系统网络</option><option value="direct">直连</option></select></label>
      <label>最大输出 token<input type="number" min="128" value={config.maxOutputTokens || ''} placeholder="服务默认" onChange={e => set('maxOutputTokens', Number(e.target.value))} /></label>
    </div>
    <label className="mc-line">请求用量回报<input className="mc-switch" role="switch" type="checkbox" checked={config.reportUsage} onChange={e => set('reportUsage', e.target.checked)} /></label>
    <details><summary>超时、重试与并发</summary><div className="mc-grid">
      <label>网络重试次数<input type="number" min="0" value={config.retryLimit} onChange={e => set('retryLimit', Number(e.target.value))} /></label>
      {Object.entries(EXECUTION_FIELDS).map(([key, { min, max }]) => <label key={key}>{executionLabels[key]}
        <input type="number" min={min} max={max} value={config[key]} onChange={e => set(key, Number(e.target.value))} /></label>)}
    </div></details>
    <details><summary>图像生成</summary><div className="mc-grid">
      <label>图像服务<select value={directory.imageService} onChange={e => {
        const value = e.target.value;
        edit((_, dir) => { dir.imageService = value; });
      }}><option value="">跟随执行模型</option>{directory.services.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>图片模型 ID<input value={config.imageModel} onChange={e => set('imageModel', e.target.value)} /></label>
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
