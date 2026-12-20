import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { boundModes, discoveryPayload, field, modeField, modes, modelName, protocols } from '../../lib/model-center.js';
import { prepareSetup, setupService, startSetup, tryAndSave } from '../../lib/model-setup.js';
import { diagnoseModelFailure } from '../../lib/model-diagnostics.js';
import { KeyInput } from './ConnectionFields.jsx';

export function ConnectionEditor({ saved, intent, onChange, perform, disabled, onCancel, onVerified, onRemove }) {
  const [form, setForm] = useState(() => startSetup(saved, intent));
  const [listed, setListed] = useState(false);
  const [filter, setFilter] = useState('');
  const [failure, setFailure] = useState(intent.error || '');
  const active = useRef(true);
  const address = useRef(null);
  const keyField = useRef(null);
  const modelField = useRef(null);
  const { service, mode, model, newAccount } = form;
  const original = saved.directory.services.find(item => item.id === service.id);
  const hasKey = original?.baseUrl === service.baseUrl && !!saved.serviceRevisions[service.id];
  const linked = boundModes(saved.directory, service.id).filter(item => field(saved, item.id, 'model'));
  const protectedService = boundModes(saved.directory, service.id).length > 0 || saved.directory.imageService === service.id;
  const diagnosis = failure && diagnoseModelFailure(failure, '对话');
  const isAuth = diagnosis?.category === '服务授权';
  const choices = service.models.filter(item => item.toLowerCase().includes(filter.trim().toLowerCase()));
  useEffect(() => {
    active.current = true;
    const target = isAuth ? keyField : intent.error && /模型配置/.test(diagnosis?.category) ? modelField : address;
    const frame = requestAnimationFrame(() => target.current?.focus());
    return () => { active.current = false; cancelAnimationFrame(frame); };
  }, []);
  const update = patch => {
    onChange();
    setFailure('');
    setForm(prev => ({ ...prev, ...patch }));
  };
  const changeService = (name, value) => {
    const changedAddress = name === 'baseUrl';
    if (changedAddress || name === 'proxyUrl') setListed(false);
    update({ service: { ...service, [name]: value, ...(changedAddress && { models: [] }) },
      ...(changedAddress && { key: '' }) });
  };
  const run = (label, job) => perform(label, async () => {
    setFailure('');
    try {
      return await job();
    } catch (error) {
      if (active.current) setFailure(error.message || String(error));
      throw error;
    }
  });
  const discover = () => run('获取模型', async () => {
    const item = setupService(form);
    if (!hasKey && !form.key.trim()) throw Error('请为此连接填写 API 密钥。');
    const id = mode || saved.directory.defaultMode;
    const input = discoveryPayload({ ...saved, [modeField(id, 'apiProtocol')]: form.protocol }, { [item.id]: form.key }, id, item);
    const result = await window.scodex.fetchModels(input);
    if (!active.current) return;
    update({ service: { ...service, models: result.models } });
    setListed(true);
    setFilter('');
    return '已获取 ' + result.models.length + ' 个模型，请选择或填写模型 ID';
  });
  const probe = () => run('检查网络', async () => {
    const result = await window.scodex.probeModelNetwork({ address: service.baseUrl, proxyUrl: service.proxyUrl, proxyId: service.id });
    return '仅检查网络 · HTTP ' + result.httpStatus + ' · ' + result.responseHeadersMs + ' ms' + (service.proxyUrl ? ' · 独立代理' : '');
  });
  const submit = () => run('试发并保存', async () => {
    const candidate = prepareSetup(saved, form);
    if (form.replace && !window.confirm('将“' + modelName(saved, mode) + '”的位置改为“' + model.trim() + '”？关联用途将使用新连接，原服务仍保留。')) return;
    const result = await tryAndSave(window.scodex, candidate, () => active.current);
    if (result && active.current) {
      onVerified(result);
      return '对话试发通过，已保存配置';
    }
  });
  return <section className="mc-setup" data-service={service.id} aria-label={intent.error ? '修复连接' : newAccount ? '添加连接' : '管理连接'}>
    <div className="mc-setup-title">
      <strong>{intent.error ? '修复连接 · ' + service.name : newAccount ? '添加连接' : service.name}</strong>
      <button type="button" onClick={onCancel}>取消</button>
    </div>
    {diagnosis && <div className="mc-advice" role="status">
      {/推理强度/.test(failure) && mode && field(saved, mode, 'reasoningEffort')
        ? <button type="button" onClick={() => update({ resetEffort: true })}>推理强度改用服务默认</button>
        : <><strong>{diagnosis.category}</strong> {diagnosis.advice}</>}
    </div>}
    {form.resetEffort && <small>下次试发将使用服务默认的推理强度，成功后才会保存。</small>}
    <div className="mc-grid">
      <label>服务地址<input type="url" ref={address} placeholder="https://example.com/v1" value={service.baseUrl}
        maxLength={2048} onChange={e => changeService('baseUrl', e.target.value)} /></label>
      <KeyInput key={service.id + service.baseUrl} saved={saved} service={service} inputRef={keyField} invalid={!!isAuth}
        label="API 密钥" value={form.key} disabled={disabled} onChange={value => {
          setListed(false);
          update({ key: value });
        }} />
    </div>
    {hasKey && form.key && <small>试发和保存成功后才会替换旧密钥。</small>}
    {linked.length > 0 && <small>这条连接供 {linked.map(item => modelName(saved, item.id)).join('、')} 使用。</small>}
    <details className="mc-connection-options" open={intent.showOptions || undefined}>
      <summary>连接选项 · {protocols[form.protocol]}{service.proxyUrl ? ' · 独立代理已配置' : ''}</summary>
      <div className="mc-grid">
        <label>服务名称<input value={service.name} maxLength={80} placeholder="留空使用域名" onChange={e => changeService('name', e.target.value)} /></label>
        <label>API 协议<select value={form.protocol} onChange={e => { setListed(false); update({ protocol: e.target.value }); }}>
          {Object.entries(protocols).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>独立代理<input type="url" value={service.proxyUrl || ''} placeholder="留空跟随网络设置" onChange={e => changeService('proxyUrl', e.target.value)} /></label>
        <div className="mc-actions"><button disabled={!service.baseUrl} onClick={probe}>检查网络</button>
          {!newAccount && <button className="mc-danger" disabled={protectedService || saved.directory.services.length === 1}
            title={protectedService ? '请先切换关联的模型或图像服务' : ''} onClick={() => onRemove(service)}>移除连接</button>}
        </div>
      </div>
      <small>代理支持无账号密码的 HTTP、HTTPS、SOCKS4 和 SOCKS5，失败时不会绕过代理直连。</small>
    </details>
    {form.alternate && <small>本次试发使用聊天所选模型，保留已配置的主模型 {form.original}。</small>}
    {form.replace && <label>六个位置均已配置，请选择要更换的位置
      <select value={mode} onChange={e => update({ mode: e.target.value })}><option value="">请选择</option>
        {modes.map(({ id, label }) => <option key={id} value={id}>{label} · {modelName(saved, id)}</option>)}</select>
    </label>}
    <div className="mc-model-input">
      <label>模型 ID<input ref={modelField} placeholder="从列表选择，或手动输入" maxLength={200} value={model}
        onChange={e => update({ model: e.target.value })} /></label>
      <button disabled={!service.baseUrl} onClick={discover}>获取模型</button>
    </div>
    {listed && <div className="mc-catalog">
      {service.models.length > 8 && <input type="search" aria-label="在目录内搜索" placeholder="搜索可选模型" value={filter} onChange={e => setFilter(e.target.value)} />}
      <div className="mc-choices" role="group" aria-label="可选模型">
        {choices.map(id => <button key={id} type="button" data-choice={id} aria-pressed={model === id} onClick={() => update({ model: id })}>
          <span>{id}</span>{model === id && <Check size={15} />}</button>)}
        {!choices.length && <small>没有匹配的模型，可在上方手动输入。</small>}
      </div>
    </div>}
    <div className="mc-setup-footer">
      <label className="mc-choice"><input type="checkbox" checked={form.makeDefault || mode === saved.directory.defaultMode}
        disabled={form.mustDefault || mode === saved.directory.defaultMode} onChange={e => update({ makeDefault: e.target.checked })} />设为新聊天默认模型</label>
      <button className="mc-primary" disabled={disabled || !mode || !model.trim() || !service.baseUrl.trim()} onClick={submit}>
        {intent.error ? '试发并返回聊天' : intent.useInChat || newAccount ? '试发并使用' : '试发并保存'}
      </button>
    </div>
    <small>试发会向所选服务发送“你好”，可能产生用量。不会发送聊天记录或附件。</small>
  </section>;
}
