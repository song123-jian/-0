import React, { useEffect, useRef, useState } from 'react';
import { Check, Plus, Settings2, Sparkles, Star } from 'lucide-react';
import { chatModel, connectionModels, modelModeError } from '../../lib/model-list.js';
import { modes, field, protocols, routeNames, serviceFor, preview, quickCollaborationTargets, QUICK_INPUT_CHARS, QUICK_OUTPUT_TOKENS } from '../../lib/model-center.js';
import setup from '../../../electron/role-collaboration.cjs';
import { RoleSelection, primaryRoleTarget, roleCountLabel } from './RoleSelection.jsx';

export function Chooser({ appState, currentChat, currentRequest, modelMode, selectedModel, reasoningEffort, automaticModel,
  modelArchitecture, selectChatExecution, automaticFallbackMode, availableReasoningEfforts, labels, storageBusy, openSettings, onPicked, draft,
  quickCollaboration, setQuickCollaboration, roleOverride, setRoleOverride }) {
  const [search, setSearch] = useState('');
  const [visible, setVisible] = useState(false);
  const picker = useRef(null);
  useEffect(() => {
    const menu = picker.current.closest('.composer-execution-options');
    const reset = () => {
      setVisible(menu.open);
      if (menu.open) return;
      setSearch('');
      const more = menu.querySelector('.mc-execution-more');
      if (more) more.open = false;
      const roles = menu.querySelector('.mc-chat-roles');
      if (roles) roles.open = false;
      const list = menu.querySelector('.mc-quick-list');
      if (list) list.scrollTop = 0;
      if (picker.current) picker.current.scrollTop = 0;
    };
    // A native toggle event can merge a quick Escape + Enter into a single open event.
    const clearOnEscape = event => {
      if (event.key === 'Escape' && !event.isComposing) setSearch('');
    };
    menu.addEventListener('keydown', clearOnEscape);
    menu.addEventListener('toggle', reset);
    return () => {
      menu.removeEventListener('keydown', clearOnEscape);
      menu.removeEventListener('toggle', reset);
    };
  }, []);
  const connection = appState?.connection;
  const directory = connection?.directory;
  const useRoles = directory && !appState.localModelActive && !currentChat?.teamTask && !appState.taskIntentPreviewEnabled;
  const roleProfile = useRoles && (roleOverride || setup.savedRoleProfile(connection, currentChat?.projectId));
  const planned = visible && !roleProfile && draft?.prompt.trim() && connection && !appState.localModelActive && !appState.taskIntentPreviewEnabled
    && preview(connection, draft.prompt, { ...draft,
    selectedMode: modelMode, model: selectedModel, modelArchitecture, compactOnly: draft.prompt.trim() === '/compact' });
  const blocked = !currentChat || storageBusy;
  const previewMode = planned?.mode || modelMode;
  const quickTargets = visible && !roleProfile && !appState?.localModelActive && draft?.prompt.trim() !== '/compact'
    ? quickCollaborationTargets(connection, { model: planned?.model || selectedModel, serviceId: directory?.bindings[previewMode],
      protocol: connection && field(connection, previewMode, 'apiProtocol') || 'chat' }).filter(item => item.serviceId === directory?.bindings[previewMode]
        && setup.modelIdentity(item.model) !== setup.modelIdentity(planned?.model || selectedModel)) : [];
  const selectedQuick = quickTargets.find(item => item.mode === quickCollaboration?.mode && item.model === quickCollaboration?.model
    && item.serviceId === quickCollaboration?.serviceId && item.protocol === quickCollaboration?.protocol);
  const quickTarget = selectedQuick || quickTargets[0];
  const pickQuick = (kind, target = quickTarget) => {
    if (target) setQuickCollaboration({ ...target, kind });
  };
  const close = () => {
    picker.current.closest('.composer-execution-options').open = false;
    setSearch('');
  };
  const choose = (mode, model) => {
    if (selectChatExecution(mode, model, reasoningEffort, 'manual', '')) {
      close();
      onPicked();
    }
  };
  const chooseAutomatic = () => {
    const model = chatModel(appState, currentChat, automaticFallbackMode);
    if (selectChatExecution(automaticFallbackMode, model, reasoningEffort, 'auto', '')) { close(); onPicked(); }
  };
  const manage = add => { close(); openSettings(add); };
  const defaultMode = directory?.defaultMode || 'main';
  const defaultModel = connection && field(connection, defaultMode, 'model');
  const account = id => directory?.bindings[id] || id;
  const distinct = new Set();
  const entries = !visible ? [] : modes.flatMap(({ id, label }) => {
    if (!connection || modelModeError(appState, id)) return [];
    const pref = directory?.preferences[id];
    const service = directory && serviceFor(directory, id)?.name;
    const configured = field(connection, id, 'model');
    const current = chatModel(appState, currentChat, id);
    const protocol = field(connection, id, 'apiProtocol');
    return connectionModels(appState, id).flatMap(model => {
      const alias = configured === model && pref?.alias;
      const detail = [service, label, alias && model, protocols[protocol]].filter(Boolean).join(' · ');
      if (![model, alias, label, service].join(' ').toLowerCase().includes(search.trim().toLowerCase())) return [];
      return [{ id, model, title: alias || model, detail, protocol, configured: model === configured,
        rank: model === selectedModel && id === modelMode ? 3 : model === configured ? 2 : model === current ? 1 : 0,
        favorite: !!pref?.favorite && configured === model }];
    });
  }).sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.rank - a.rank).filter(item => {
    const key = JSON.stringify([account(item.id), item.protocol, item.model]);
    if (distinct.has(key) && !item.configured && item.rank < 3) return false;
    distinct.add(key);
    return true;
  });
  return <div ref={picker} className="composer-execution-popover mc-chooser" role="group" aria-label="模型与执行设置" onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !event.target.closest('.mc-quick-list')) return;
      const options = [...picker.current.querySelectorAll('.mc-quick-list button:enabled')];
      const index = options.indexOf(event.target);
      event.preventDefault();
      options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
    }} data-pending-mode={currentRequest?.pendingModelMode}>
    <div className="composer-execution-heading"><strong>{currentRequest ? '下一条消息使用' : '本轮执行'}</strong>
      <button type="button" className="icon-button" aria-label="模型与连接" title="模型与连接" disabled={storageBusy} onClick={() => manage(false)}><Settings2 size={17} /></button>
    </div>
    {currentRequest && <small>当前任务继续运行，点“接续当前任务”才会切换。</small>}
    {!appState?.localModelActive && !appState?.taskIntentPreviewEnabled && <button type="button" className="mc-auto-choice"
      aria-label="自动选路" aria-pressed={automaticModel} disabled={blocked || Boolean(modelModeError(appState, automaticFallbackMode))} onClick={chooseAutomatic}>
      <Sparkles size={16} aria-hidden="true" /><span><strong>自动</strong><small>按任务和已配置的模型能力选择</small></span>
      {automaticModel && <Check size={16} aria-hidden="true" />}
    </button>}
    {availableReasoningEfforts.length > 1 && <label className="mc-reasoning-control">
      <span>回答深度 <strong>{labels[reasoningEffort] || '默认'}</strong></span>
      <input type="range" aria-label="回答深度" aria-valuetext={labels[reasoningEffort] || '默认'}
        min={0} max={availableReasoningEfforts.length - 1} step={1}
        value={Math.max(0, availableReasoningEfforts.indexOf(reasoningEffort))} disabled={blocked}
        onChange={event => selectChatExecution(modelMode, selectedModel, availableReasoningEfforts[Number(event.target.value)], automaticModel ? 'auto' : 'manual')} />
      <small><span>{labels[availableReasoningEfforts[0]] || '默认'}</span><span>{labels[availableReasoningEfforts.at(-1)] || availableReasoningEfforts.at(-1)}</span></small>
    </label>}
    {useRoles && <details className="mc-chat-roles">
      <summary>本轮协作{roleProfile && ' · ' + roleCountLabel(roleProfile.count)}</summary>
      {visible && <RoleSelection config={connection} profile={roleProfile || setup.rolePreset(1)} unselected={!roleProfile} primary={primaryRoleTarget(connection, modelMode, selectedModel)}
        onChange={value => { setQuickCollaboration(null); setRoleOverride(value); }} disabled={blocked}
        onChoosePrimary={(mode, model) => selectChatExecution(mode, model, reasoningEffort, 'manual', '')} />}
      {roleOverride && <button type="button" className="mc-role-reset" onClick={() => setRoleOverride(null)}>恢复已保存的协作默认</button>}
    </details>}
    {planned?.model && <small className="mc-turn-preview">预计 {planned.model} · {planned.task} · {planned.reason}</small>}
    <input type="search" placeholder="搜索全部模型、别名或服务" aria-label="快速搜索模型" value={search}
      onChange={e => setSearch(e.target.value)} onKeyDown={event => {
        if (event.nativeEvent.isComposing || blocked) return;
        if (event.key === 'Enter' && entries.length) { event.preventDefault(); choose(entries[0].id, entries[0].model); }
        if (event.key === 'ArrowDown') { event.preventDefault(); picker.current.querySelector('.mc-quick-list button')?.focus(); }
      }} />
    <div className="mc-quick-list" key={search}>
      {!search && defaultModel && (defaultModel !== selectedModel || defaultMode !== modelMode) && !modelModeError(appState, defaultMode) && <button type="button" disabled={blocked} className="mc-follow" onClick={() => choose(defaultMode, defaultModel)}>
        <span><strong>使用默认模型</strong><small>{defaultModel}</small></span>
      </button>}
      {!entries.length && <small>{search ? '没有匹配的模型' : '添加连接后即可选择模型'}</small>}
      {entries.slice(0, 80).map(item => <button type="button" key={item.id + '/' + item.model} disabled={blocked} data-mode={item.id} data-id={item.model}
        aria-pressed={!automaticModel && item.id === modelMode && item.model === selectedModel} onClick={() => choose(item.id, item.model)}>
        <span><strong>{item.favorite && <Star size={12} fill="currentColor" />} {item.title}</strong><small>{item.detail}</small></span>
        {!automaticModel && item.id === modelMode && item.model === selectedModel && <Check size={16} aria-hidden="true" />}
      </button>)}
      {entries.length > 80 && <small>请继续输入以缩小范围</small>}
    </div>
    {!roleProfile && (quickTarget || quickCollaboration) && <section className="mc-quick-collaboration" aria-label="本轮只读协作">
      <div className="mc-actions">
        <button type="button" disabled={blocked || !quickTarget} aria-pressed={Boolean(selectedQuick && quickCollaboration?.kind === 'review')} onClick={() => pickQuick('review')}>加复核</button>
        <button type="button" disabled={blocked || !quickTarget} aria-pressed={Boolean(selectedQuick && quickCollaboration?.kind === 'compare')} onClick={() => pickQuick('compare')}>并行对比</button>
        {quickCollaboration && <button type="button" onClick={() => setQuickCollaboration(null)}>取消协作</button>}
      </div>
      {quickTarget && <small>{quickTarget.model} · {serviceFor(directory, quickTarget.mode)?.name} · 只读 · 额外 1 次 · 输出上限 {QUICK_OUTPUT_TOKENS} token</small>}
      {quickCollaboration && <>
        {!selectedQuick && <small>之前选中的参与模型已不可用，请重新选择。</small>}
        {quickTargets.length > 1 && <label>参与模型<select aria-label="参与模型" value={selectedQuick?.mode || ''}
          onChange={event => pickQuick(quickCollaboration.kind, quickTargets.find(item => item.mode === event.target.value))}>
          <option value="" disabled>请选择可用的参与模型</option>
          {quickTargets.map(item => <option key={item.mode} value={item.mode}>{item.model} · {serviceFor(directory, item.mode)?.name}</option>)}
        </select></label>}
        <small>{quickCollaboration.kind === 'review' ? '只发送本轮输入和主回复节选，回复可能包含引用资料。' : '只发送本轮输入文字。'}每段最多 {QUICK_INPUT_CHARS.toLocaleString()} 字符。参与模型不会收到原始历史、附件或工具结果。</small>
      </>}
    </section>}
    <button type="button" className="mc-add-shortcut" disabled={storageBusy || directory?.services?.length >= 100} onClick={() => manage(true)}><Plus size={14} />添加连接</button>
    <details className="mc-execution-more"><summary>更多选项</summary>
    <label className="composer-execution-option">执行路线<select className="composer-architecture" aria-label="执行路线" disabled={blocked}
      value={automaticModel ? 'auto' : modelArchitecture || 'configured'} onChange={e => {
        const route = e.target.value;
        const mode = route === 'auto' ? automaticFallbackMode : modelMode;
        selectChatExecution(mode, chatModel(appState, currentChat, mode), reasoningEffort, route === 'auto' ? 'auto' : 'manual',
          Object.hasOwn(routeNames, route) ? route : '');
      }}><option value="auto">自动选路</option><option value="configured">按模型配置</option>
      {Object.entries(routeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    </details>
  </div>;
}
