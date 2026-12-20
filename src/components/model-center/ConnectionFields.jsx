import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, Download, Eye, EyeOff, Plus, Search, Zap } from 'lucide-react';
import { boundModes, discoveryPayload, field, modelName, modeField } from '../../lib/model-center.js';
import { addConnectionModel, validModelId } from '../../lib/model-connection-draft.js';

const messageOf = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function KeyInput({ saved, service, value, onChange, label = 'API Key', inputRef, invalid, disabled }) {
  const inputId = useId();
  const noticeId = inputId + '-notice';
  const [revealed, setRevealed] = useState(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState(null);
  const sequence = useRef(0);
  const original = saved.directory.services.find(item => item.id === service.id);
  const hasKey = original?.baseUrl === service.baseUrl && Boolean(saved.serviceRevisions[service.id]);
  const identity = JSON.stringify([service.id, service.baseUrl, saved.revision, saved.serviceRevisions[service.id]]);
  const current = useRef(identity);
  current.current = identity;
  const visible = revealed?.identity === identity;
  useEffect(() => {
    sequence.current++;
    setRevealed(null);
    setPending(false);
    setNotice(null);
    return () => { sequence.current++; };
  }, [identity]);
  const reference = { serviceId: service.id, baseUrl: service.baseUrl,
    keyRevision: saved.serviceRevisions[service.id], revision: saved.revision };
  const operate = async copy => {
    const ticket = ++sequence.current;
    setNotice(null);
    if (!copy && visible) { setRevealed(null); return; }
    setPending(true);
    try {
      if (copy) {
        if (value.trim()) await navigator.clipboard.writeText(value.trim());
        else await window.scodex.copyModelServiceKey(reference);
        if (ticket === sequence.current && current.current === identity) setNotice({ text: '密钥已复制' });
      } else {
        const key = value.trim() ? null : await window.scodex.revealModelServiceKey(reference);
        if (ticket === sequence.current && current.current === identity) setRevealed({ identity, value: key });
      }
    } catch (error) {
      if (ticket === sequence.current && current.current === identity) setNotice({ error: true, text: messageOf(error) });
    } finally { if (ticket === sequence.current) setPending(false); }
  };
  return <div className="mc-key-field">
    <div className="mc-field-heading">
      <label htmlFor={inputId}>{label}<span aria-hidden="true"> *</span></label>
      <div className="mc-actions">
        <button type="button" disabled={disabled || pending || (!hasKey && !value.trim())}
          aria-label={visible ? '隐藏 API Key' : '显示 API Key'} aria-pressed={visible} onClick={() => operate(false)}>
          {visible ? <EyeOff size={15} /> : <Eye size={15} />}<span>{visible ? '隐藏' : '显示'}</span>
        </button>
        <button type="button" aria-label="复制 API Key" disabled={disabled || pending || (!hasKey && !value.trim())} onClick={() => operate(true)}>
          <Copy size={14} /><span>复制</span></button>
      </div>
    </div>
    <input id={inputId} ref={inputRef} aria-invalid={invalid || notice?.error || undefined}
      aria-describedby={notice ? noticeId : undefined} autoComplete="new-password" spellCheck={false}
      type={visible ? 'text' : 'password'} maxLength={8192} value={value || (visible ? revealed.value || '' : '')}
      placeholder={hasKey ? '已加密保存，留空继续使用' : '粘贴此连接的密钥'} disabled={disabled}
      onChange={event => {
        sequence.current++;
        setPending(false);
        setNotice(null);
        setRevealed(previous => previous && { identity, value: null });
        onChange(event.target.value);
      }} />
    {notice && <small id={noticeId} role={notice.error ? 'alert' : 'status'}>{notice.text}</small>}
  </div>;
}

export function ConnectionFields({ config, saved, id, service, editConnection, edit, perform, disabled }) {
  const [options, setOptions] = useState(false);
  const [filter, setFilter] = useState('');
  const [manual, setManual] = useState(false);
  const [newModel, setNewModel] = useState('');
  const [notice, setNotice] = useState(null);
  const manualButton = useRef(null);
  const manualId = useId();
  const noticeId = manualId + '-notice';
  const key = config.serviceKeys?.[service.id] || '';
  const fingerprint = JSON.stringify([service.id, service.baseUrl, service.proxyUrl, key, saved.revision, config.serviceRevisions[service.id],
    field(config, id, 'apiProtocol'), config.directory.network]);
  const current = useRef(fingerprint);
  const generation = useRef(0);
  if (current.current !== fingerprint) generation.current++;
  current.current = fingerprint;
  const active = useRef(true);
  useEffect(() => {
    setNotice(null);
    setFilter('');
  }, [fingerprint]);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; generation.current++; };
  }, []);
  const linked = boundModes(config.directory, service.id).filter(item => field(config, item.id, 'model'));
  const hasKey = Boolean(config.serviceRevisions[service.id] || key.trim());
  const choose = model => edit(next => { next[modeField(id, 'model')] = model; });
  const discover = () => perform('获取模型列表', async () => {
    if (!hasKey) throw Error('请为此连接填写 API 密钥。');
    const ticket = generation.current;
    const input = discoveryPayload(config, { [service.id]: key }, id, service);
    const result = await window.scodex.fetchModels(input);
    if (!active.current || current.current !== fingerprint || generation.current !== ticket) return;
    editConnection(service.id, { models: result.models });
    setNotice({ text: '已获取 ' + result.models.length + ' 个模型，保存前仅用于当前草稿' });
    return '已获取 ' + result.models.length + ' 个模型';
  });
  const probe = () => perform('检查网络', async () => {
    const ticket = generation.current;
    const result = await window.scodex.probeModelNetwork({ address: service.baseUrl, proxyUrl: service.proxyUrl, proxyId: service.id });
    if (!active.current || current.current !== fingerprint || generation.current !== ticket) return;
    return '仅检查网络 · HTTP ' + result.httpStatus + ' · ' + result.responseHeadersMs + ' ms';
  });
  const add = event => {
    event.preventDefault();
    try {
      const model = validModelId(newModel);
      if (!service.models.includes(model) && service.models.length >= 500) throw Error('模型目录最多保留 500 个 ID。');
      edit(next => {
        addConnectionModel(next, service.id, model);
        next[modeField(id, 'model')] = model;
      });
      setNewModel('');
      setManual(false);
      requestAnimationFrame(() => manualButton.current?.focus());
      setNotice({ text: '模型已加入当前连接目录，保存后生效' });
    } catch (error) { setNotice({ error: true, text: messageOf(error) }); }
  };
  const choices = service.models.filter(model => model.toLowerCase().includes(filter.trim().toLowerCase()));
  return <section className="mc-connection-fields" aria-label="当前模型的连接与目录">
    <KeyInput key={service.id + service.baseUrl} saved={saved} service={service} value={key}
      onChange={value => editConnection(service.id, { key: value })} disabled={disabled} />
    <div className="mc-address-field">
      <div className="mc-field-heading"><label htmlFor={'mc-address-' + id}>API 请求地址<span aria-hidden="true"> *</span></label>
        <button type="button" aria-expanded={options} aria-controls={'mc-options-' + id} onClick={() => setOptions(!options)}>
          <Zap size={15} />管理与测速</button></div>
      <input id={'mc-address-' + id} type="url" value={service.baseUrl} maxLength={2048}
        placeholder="https://example.com/v1" onChange={event => editConnection(service.id, { baseUrl: event.target.value })} />
    </div>
    {linked.length > 1 && <small className="mc-shared-service">此连接供 {linked.map(item => modelName(config, item.id)).join('、')} 使用，修改地址或密钥将影响这些模型。</small>}
    {options && <div className="mc-connection-options mc-grid" id={'mc-options-' + id}>
      <label>服务名称<input value={service.name} maxLength={80} onChange={event => editConnection(service.id, { name: event.target.value })} /></label>
      <label>独立代理<input type="url" value={service.proxyUrl || ''} placeholder="留空跟随网络设置"
        onChange={event => editConnection(service.id, { proxyUrl: event.target.value })} /></label>
      <div className="mc-actions"><button type="button" disabled={!service.baseUrl.trim()} onClick={probe}>检查网络</button></div>
      <small>代理支持无账号密码的 HTTP、HTTPS、SOCKS4 和 SOCKS5，失败时不会绕过代理直连。</small>
    </div>}
    <div className="mc-field-heading"><strong>模型列表 <span className="mc-catalog-count">{service.models.length}</span></strong>
      <div className="mc-actions">
        <button type="button" disabled={!service.baseUrl.trim() || !hasKey} onClick={discover}><Download size={14} />获取模型列表</button>
        <button type="button" ref={manualButton} aria-expanded={manual} aria-controls={manualId}
          onClick={() => { setNotice(null); setManual(!manual); }}><Plus size={15} />手动添加</button>
      </div>
    </div>
    {manual && <form className="mc-model-manual" id={manualId} onSubmit={add} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); setManual(false);
        requestAnimationFrame(() => manualButton.current?.focus());
      }
    }}>
      <label>手动模型 ID<input autoFocus value={newModel} maxLength={201} placeholder="输入模型 ID"
        aria-invalid={notice?.error || undefined} aria-describedby={notice ? noticeId : undefined}
        onChange={event => { setNotice(null); setNewModel(event.target.value); }} /></label>
      <button type="submit">添加并选择</button><button type="button" onClick={() => {
        setManual(false); setNotice(null); requestAnimationFrame(() => manualButton.current?.focus());
      }}>取消添加</button>
    </form>}
    {!!service.models.length && <div className="mc-catalog">
      <label className="mc-search"><Search size={15} /><input type="search" aria-label="搜索连接模型" placeholder="搜索可选模型"
        value={filter} onChange={event => setFilter(event.target.value)} /></label>
      <div className="mc-choices" role="group" aria-label="连接模型列表">
        {choices.map(model => <button key={model} type="button" data-choice={model}
          aria-pressed={field(config, id, 'model') === model} onClick={() => choose(model)}>
          <span>{model}</span>{field(config, id, 'model') === model && <Check size={15} />}</button>)}
        {!choices.length && <small>没有匹配的模型，可清空搜索或手动添加。</small>}
      </div>
    </div>}
    {!service.models.length && <small>获取模型列表后选择，也可以手动添加模型 ID。</small>}
    {notice && <small id={noticeId} role={notice.error ? 'alert' : 'status'}>{notice.text}</small>}
  </section>;
}
