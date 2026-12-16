import React, { useState } from 'react';
import { Check, Settings2, Star } from 'lucide-react';
import { chatModel, connectionModels, modelModeError } from '../../lib/model-list.js';
import { modes, field, routeNames, serviceFor } from '../../lib/model-center.js';

export function Chooser({ appState, currentChat, currentRequest, modelMode, selectedModel, reasoningEffort, automaticModel,
  modelArchitecture, selectChatExecution, automaticFallbackMode, availableReasoningEfforts, labels, storageBusy, openSettings }) {
  const [search, setSearch] = useState('');
  const connection = appState?.connection;
  const directory = connection?.directory;
  const blocked = !currentChat || storageBusy || currentRequest?.switchSubmitting;
  const choose = (mode, model) => selectChatExecution(mode, model, reasoningEffort, 'manual', '');
  const entries = modes.flatMap(({ id, label }) => {
    if (modelModeError(appState, id)) return [];
    const pref = directory?.preferences[id];
    const service = directory && serviceFor(directory, id)?.name;
    const configured = field(connection, id, 'model');
    const models = search ? connectionModels(appState, id) : [chatModel(appState, currentChat, id)];
    return models.flatMap(model => {
      const alias = configured === model && pref?.alias;
      const detail = [label, service, alias && model].filter(Boolean).join(' · ');
      if (![model, alias, detail].join(' ').toLowerCase().includes(search.trim().toLowerCase())) return [];
      return [{ id, model, title: alias || model, detail, favorite: !!pref?.favorite && configured === model }];
    });
  }).sort((a, b) => Number(b.favorite) - Number(a.favorite));
  const available = connectionModels(appState, modelMode);
  return <div className="composer-execution-popover mc-chooser" role="group" aria-label="模型与执行设置" data-pending-mode={currentRequest?.pendingModelMode}>
    <div className="composer-execution-heading"><strong>模型与执行</strong>
      <button className="icon-button" aria-label="模型与连接" title="模型与连接" disabled={storageBusy} onClick={openSettings}><Settings2 size={17} /></button>
    </div>
    <input type="search" placeholder="搜索模型或服务" aria-label="快速搜索模型" value={search} onChange={e => setSearch(e.target.value)} />
    <div className="mc-quick-list">
      {!entries.length && <small>{search ? '没有匹配的模型' : '请先配置模型与连接'}</small>}
      {entries.slice(0, 80).map(item => <button key={item.id + '/' + item.model} disabled={blocked} data-mode={item.id}
        aria-pressed={item.id === modelMode && item.model === selectedModel} onClick={() => choose(item.id, item.model)}>
        <span><strong>{item.favorite && <Star size={12} fill="currentColor" />} {item.title}</strong><small>{item.detail}</small></span>
        {item.id === modelMode && item.model === selectedModel && <Check size={16} />}
      </button>)}
      {entries.length > 80 && <small>请继续输入以缩小范围</small>}
    </div>
    {available.length > 1 && <label className="composer-execution-option">服务模型<select aria-label="选择模型" value={selectedModel}
      disabled={blocked} onChange={e => choose(modelMode, e.target.value)}>{available.map(model => <option key={model}>{model}</option>)}</select></label>}
    <label className="composer-execution-option">执行路线<select className="composer-architecture" aria-label="执行路线" disabled={blocked}
      value={automaticModel ? 'auto' : modelArchitecture || 'configured'} onChange={e => {
        const route = e.target.value;
        const mode = route === 'auto' ? automaticFallbackMode : modelMode;
        selectChatExecution(mode, chatModel(appState, currentChat, mode), reasoningEffort, route === 'auto' ? 'auto' : 'manual',
          Object.hasOwn(routeNames, route) ? route : '');
      }}><option value="auto">自动选路</option><option value="configured">按模型配置</option>
      {Object.entries(routeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    {availableReasoningEfforts.length > 1 && <label className="composer-execution-option">回答深度<select aria-label="回答深度" value={reasoningEffort}
      disabled={blocked} onChange={e => selectChatExecution(modelMode, selectedModel, e.target.value, automaticModel ? 'auto' : 'manual')}>
      {availableReasoningEfforts.map(effort => <option key={effort} value={effort}>{labels[effort] || effort}</option>)}
    </select></label>}
  </div>;
}
