import React, { useLayoutEffect, useRef, useState } from 'react';
import { readyModes } from '../../lib/model-setup.js';
import { ChevronDown, Check, Search, Star } from 'lucide-react';
import { ConnectionFields } from './ConnectionFields.jsx';
import { assignPurpose, modes, modeField, field, enabled, serviceFor, modelName, credentialField, protocols, routeNames,
  connectionCapability, EFFORT_ORDER, compatibleEffort } from '../../lib/model-center.js';

const effortNames = { none: '无', minimal: '轻量', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: 'Ultra' };
export function ModelOptions({ config, onlyEnabled = false }) {
  return modes.filter(item => !onlyEnabled || enabled(config, item.id)).map(({ id, label }) =>
    <option key={id} value={id}>{label} · {modelName(config, id)}</option>);
}
function ProtocolSelect({ config, id, edit }) {
  return <label>API 协议<select value={field(config, id, 'apiProtocol')} onChange={e => {
    const value = e.target.value;
    edit(next => { next[modeField(id, 'apiProtocol')] = value; });
  }}>{Object.entries(protocols).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>;
}

// The filter uses the check result, independent of translated text or the compression engine name.
function checkedCapability(checks, label, key) {
  const item = checks?.find(result => result.label === label);
  if (!item) return { state: 'pending', text: '待验证' };
  if (!item.ok) return { state: 'failed', text: '验证失败' };
  const value = item.capabilities?.[key];
  const detail = key === 'streaming' ? { stream: '流式', buffered: '整段返回' }[value]
    : key === 'compaction' ? value : '';
  if (!value || (key === 'streaming' && !detail)) return { state: 'unknown', text: '未确认' };
  return { state: 'verified', text: detail ? '已验证 · ' + detail : '已验证' };
}

function reasoningCapability(config, id) {
  const { supported, source } = connectionCapability(config, id);
  if (supported === false) return { state: 'unsupported', text: source === 'metadata' ? '服务声明不支持' : '不支持' };
  if (supported === true) return { state: 'verified', text: source === 'metadata' ? '服务声明' : '已验证' };
  return { state: 'pending', text: '待验证' };
}

function capabilityRows(config, id, checks) {
  return [
    { key: 'reasoning', name: '推理参数', ...reasoningCapability(config, id) },
    { key: 'tools', name: '工具调用', ...checkedCapability(checks, '工具调用', 'tools') },
    { key: 'vision', name: '图片理解', ...checkedCapability(checks, '图片识别', 'vision') },
    { key: 'streaming', name: '流式输出', ...checkedCapability(checks, '对话', 'streaming') },
    { key: 'compaction', name: '上下文压缩', ...checkedCapability(checks, '上下文压缩', 'compaction') },
  ];
}

function Editor({ config, saved, directory, id, edit, editConnection, perform, disabled, check, checks, capabilities, ModelParameters }) {
  const [target, setTarget] = useState('');
  const service = serviceFor(directory, id);
  const capability = connectionCapability(config, id);
  const effort = field(config, id, 'reasoningEffort');
  const model = field(config, id, 'model');
  const set = (key, value) => edit(next => { next[modeField(id, key)] = value; });
  const pref = (key, value) => edit((_, dir) => { dir.preferences[id][key] = value; });
  const copy = () => {
    if (field(config, target, 'model') && !window.confirm('覆盖目标模型的连接、模型 ID、协议和推理参数？')) return;
    edit((next, dir) => {
      for (const key of ['model', 'apiProtocol', 'reasoningEffort', 'contextWindowTokens', 'toolProtocol']) {
        next[modeField(target, key)] = field(config, id, key);
      }
      dir.bindings[target] = service.id;
      dir.preferences[target].threshold = dir.preferences[id].threshold;
    });
    setTarget('');
  };
  const allowed = capability.complete ? capability.efforts : EFFORT_ORDER;
  return <div className="mc-editor">
    <div className="mc-grid">
      <label>模型别名<input value={directory.preferences[id].alias} maxLength={80} placeholder="例如，日常办公" onChange={e => pref('alias', e.target.value)} /></label>
      <label>服务连接<select value={service.id} onChange={e => {
        const value = e.target.value;
        edit((_, dir) => { dir.bindings[id] = value; });
      }}>{directory.services.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    </div>
    <ConnectionFields key={service.id} {...{ config, saved, id, service, editConnection, edit, perform, disabled }} />
    <div className="mc-grid">
      <label>模型 ID<input list={'mc-models-' + id} value={model} maxLength={200} placeholder="选择或手动输入" onChange={e => set('model', e.target.value)} />
        <datalist id={'mc-models-' + id}>{service.models.map(item => <option key={item} value={item} />)}</datalist></label>
      <ProtocolSelect {...{ config, id, edit }} />
      <label>推理强度<select value={compatibleEffort(effort, capability)} disabled={capability.supported === false} onChange={e => set('reasoningEffort', e.target.value)}>
        <option value="">{capability.supported === false ? '模型不支持推理参数' : '服务默认'}</option>
        {allowed.map(value => <option key={value} value={value}>{effortNames[value]}</option>)}</select></label>
      <label>接力等级<select value={config.modelCapabilityLevels[id]} onChange={e => {
        const value = Number(e.target.value);
        edit(next => { next.modelCapabilityLevels[id] = value; });
      }}>{['未分级', '1 · 基础', '2 · 标准', '3 · 高阶'].map((name, level) => <option key={name} value={level}>{name}</option>)}</select></label>
    </div>
    <div className="mc-actions">
      <button onClick={() => check(id)} disabled={!model || !config[credentialField(id)]}>快速检测</button>
    </div>
    <details className="mc-parameters"><summary>更多参数</summary>
      <ModelParameters config={config} selected={id} directory={directory} edit={edit} />
    </details>
    <section className="mc-section" aria-label="模型能力状态"><h4>能力状态</h4>
      <div className="mc-capability-list">{capabilities.map(({ key, name, text }) => <span key={key}>{name} · {text}</span>)}</div>
      <small>服务声明与本机最近一次检测分开展示。其他模型或协议的检测结果不沿用。</small>
    </section>
    {checks[id]?.map(item => <small key={item.label}>{item.label} · {item.text}</small>)}
    <details><summary>复制配置到其他模型</summary><div className="mc-actions">
      <select aria-label="复制目标" value={target} onChange={e => setTarget(e.target.value)}><option value="">选择目标</option>
        {modes.filter(item => item.id !== id).map(item => <option value={item.id} key={item.id}>{item.label}</option>)}</select>
      <button disabled={!target} onClick={copy}>复制配置</button></div></details>
  </div>;
}

export function DefaultModel({ config, changeDefault, disabled, status }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const current = config.directory.defaultMode;
  const options = readyModes(config);
  const restoreFocus = useRef(false);
  const close = () => { restoreFocus.current = true; setOpen(false); };
  // Saving disables the fieldset. Restore focus only once React has re-enabled the button.
  useLayoutEffect(() => {
    if (!restoreFocus.current || open || disabled) return;
    restoreFocus.current = false;
    const active = document.activeElement;
    if (active === document.body || active === trigger.current?.closest('dialog')) {
      trigger.current?.focus({ preventScroll: true });
    }
  }, [open, disabled]);
  return <section className="mc-default-model" aria-label="新聊天默认模型"
    onKeyDown={event => {
      if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
    <div className="mc-line">
      <span><strong>新聊天默认模型</strong>
        <small className="mc-default-name">{field(config, current, 'model') || config.directory.preferences[current].alias ? modelName(config, current) : '尚未设置'}</small>
        {field(config, current, 'model') && <small>{serviceFor(config.directory, current).name} · {status}</small>}
      </span>
      <button type="button" ref={trigger} aria-expanded={open} disabled={disabled || !options.length}
        onClick={() => setOpen(!open)}>更换默认</button>
    </div>
    {open && <div className="mc-choices" role="group" aria-label="选择新聊天默认模型">
      {options.map(({ id, label }) => <button key={id} autoFocus={current === id} data-default={id}
        disabled={disabled} aria-pressed={current === id} onClick={() => {
          close();
          if (id !== current) changeDefault(id);
        }}>
        <span>{modelName(config, id)}<small>{serviceFor(config.directory, id).name} · {label}</small></span>
        {current === id && <Check size={15} />}
      </button>)}
    </div>}
  </section>;
}

export function Models(props) {
  const { config, directory, edit, setMode } = props;
  const [open, setOpen] = useState('');
  const [showSlots, setShowSlots] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [serviceFilter, setServiceFilter] = useState('all');
  const [capabilityFilter, setCapabilityFilter] = useState('all');
  const configured = modes.filter(({ id }) => field(config, id, 'model'));
  const capabilities = Object.fromEntries(modes.map(({ id }) => [id, capabilityRows(config, id, props.checks?.[id])]));
  const list = (showSlots ? modes : modes.filter(item => configured.includes(item) || item.id === open)).filter(({ id, label }) => {
    if (id === open && !field(config, id, 'model')) return true;
    if (filter === 'star' && !directory.preferences[id].favorite) return false;
    if (filter === 'enabled' && !enabled(config, id)) return false;
    const service = serviceFor(directory, id);
    if (serviceFilter !== 'all' && service.id !== serviceFilter) return false;
    if (capabilityFilter !== 'all') {
      const byState = capabilityFilter === 'failed' || capabilityFilter === 'pending';
      if (!capabilities[id].some(item => byState ? item.state === capabilityFilter
        : item.key === capabilityFilter && item.state === 'verified')) return false;
    }
    const values = [label, field(config, id, 'model'), modelName(config, id), service.name];
    return values.join(' ').toLowerCase().includes(query.toLowerCase().trim());
  }).sort((a, b) => Number(directory.preferences[b.id].favorite) - Number(directory.preferences[a.id].favorite));
  const toggle = id => edit((next, dir) => {
    const turningOff = enabled(config, id);
    next[modeField(id, 'routeEnabled')] = !turningOff;
    if (!turningOff) return;
    for (const [purpose, mode] of Object.entries(dir.routes)) if (mode === id) delete dir.routes[purpose];
    if (dir.defaultMode === id) assignPurpose(dir, 'current', modes.find(item => enabled(next, item.id)).id);
    if (next.implementationMode === id) next.implementationMode = '';
    if (id === 'advisor') next.advisorEnabled = false;
  });
  return <>
    {configured.length > 0 && <details className="mc-filters"><summary>搜索与筛选{(query || filter !== 'all' || serviceFilter !== 'all' || capabilityFilter !== 'all') ? ' · 已筛选' : ''}</summary>
    <div className="mc-bar"><label className="mc-search"><Search size={16} /><input type="search" placeholder="搜索模型、别名或服务" aria-label="搜索模型" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <select value={filter} aria-label="筛选模型" onChange={e => setFilter(e.target.value)}><option value="all">全部模型</option><option value="enabled">已启用</option><option value="star">已收藏</option></select>
      <select aria-label="服务筛选" value={serviceFilter} onChange={e => setServiceFilter(e.target.value)}><option value="all">全部服务</option>
        {directory.services.map(service => <option value={service.id} key={service.id}>{service.name}</option>)}</select>
      <select aria-label="能力筛选" value={capabilityFilter} onChange={e => setCapabilityFilter(e.target.value)}><option value="all">全部能力</option>
        <option value="tools">工具调用已确认</option><option value="vision">图片理解已确认</option>
        <option value="streaming">流式状态已检</option><option value="compaction">压缩状态已检</option>
        <option value="reasoning">推理能力已知</option><option value="failed">最近检测失败</option><option value="pending">仍待检测</option></select></div>
    </details>}
    {!showSlots && !open && !configured.length && <p className="mc-empty">填入服务地址和密钥，选好模型即可试发。也可以手动填写模型 ID。</p>}
    {!!configured.length && !list.length && <p>没有匹配的模型。<button onClick={() => { setQuery(''); setFilter('all'); setServiceFilter('all'); setCapabilityFilter('all'); }}>清除筛选</button></p>}
    {list.map(({ id, label }) => {
      const pref = directory.preferences[id];
      const service = serviceFor(directory, id);
      const model = field(config, id, 'model');
      const purposes = Object.entries(directory.routes).filter(([key, mode]) => key !== 'current' && mode === id).map(([key]) => routeNames[key]);
      const status = !model ? '待配置' : !config[credentialField(id)] ? '待填写密钥' : enabled(config, id) ? '已启用' : '已停用';
      const only = enabled(config, id) && !modes.some(item => item.id !== id && enabled(config, item.id));
      return <section className="mc-item" key={id} data-model={id}>
        <div className="mc-row">
          <button className="mc-icon" aria-label={'收藏' + label} aria-pressed={pref.favorite} onClick={() => edit((_, dir) => { dir.preferences[id].favorite = !pref.favorite; })}>
            <Star size={17} fill={pref.favorite ? 'currentColor' : 'none'} /></button>
          <button className="mc-expand" aria-expanded={open === id} onClick={() => { setOpen(open === id ? '' : id); setMode(id); }}>
            <span className="mc-title">
              <span className="mc-title-main"><strong title={modelName(config, id)}>{modelName(config, id)}</strong>{directory.defaultMode === id && <em>默认</em>}</span>
              <small>{[model && label, pref.alias && model, service.name, ...purposes].filter(Boolean).join(' · ')}</small></span>
            <ChevronDown size={16} /></button>
          <span className="mc-status">{status}</span>
          <input className="mc-switch" type="checkbox" role="switch" checked={enabled(config, id)} disabled={only} title={only ? '至少启用一个模型' : label}
            aria-label={'启用' + label} onChange={() => toggle(id)} />
        </div>
        {open === id && <Editor {...props} id={id} capabilities={capabilities[id]} />}
      </section>;
    })}
    {!!configured.length && configured.length < modes.length && <button className="mc-slots" aria-expanded={showSlots}
      onClick={() => { if (open && !field(config, open, 'model')) setOpen(''); setShowSlots(!showSlots); }}>{showSlots ? '收起空位' : '配置其他模型'}</button>}
  </>;
}
