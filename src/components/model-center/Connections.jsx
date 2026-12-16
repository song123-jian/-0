import React from 'react';
import { ChevronDown, Plus, Server } from 'lucide-react';
import { boundModes, field, modelName, newServiceId, routeNames } from '../../lib/model-center.js';

export function Connections({ config, directory, saved, keys, setKey, verificationTokens, edit, serviceId, setService, sync, perform, check, checks }) {
  const add = () => {
    const id = newServiceId();
    edit((_, dir) => { dir.services.push({ id, name: '服务 ' + (dir.services.length + 1), baseUrl: '', models: [] }); });
    setService(id);
  };
  const remove = item => {
    if (!window.confirm('移除“' + item.name + '”及其凭据？保存后生效。')) return;
    edit((_, dir) => { dir.services = dir.services.filter(service => service.id !== item.id); });
    setKey(item.id, '');
    setService('');
  };
  const probe = item => perform('检查网络', async () => {
    const result = await window.scodex.probeModelNetwork({ address: item.baseUrl, proxyUrl: item.proxyUrl, proxyId: item.id });
    return item.name + ' · HTTP ' + result.httpStatus + ' · ' + result.responseHeadersMs + ' ms · ' + (item.proxyUrl ? '独立代理' : '当前网络路径') + ' · 仅检查网络';
  });
  const active = directory.services.some(item => item.id === serviceId) ? serviceId : directory.services[0].id;
  return <>
    <div className="mc-bar"><h3>已配置的服务</h3><button disabled={directory.services.length >= 100} onClick={add}><Plus size={15} />添加连接</button></div>
    {directory.services.map(item => {
      const { id } = item;
      const bound = boundModes(directory, id);
      const linked = bound.map(mode => mode.label + ' ' + modelName(config, mode.id));
      const purposes = Object.entries(directory.routes).filter(([, mode]) => directory.bindings[mode] === id).map(([key]) => routeNames[key]);
      if (directory.bindings[directory.defaultMode] === id && !directory.routes.current) purposes.unshift('默认');
      if (directory.imageService === id) linked.push('图像生成');
      const changed = saved.directory.services.some(service => service.id === id && service.baseUrl !== item.baseUrl);
      const hasKey = Boolean(config.serviceRevisions[id]);
      const keyStatus = keys[id]?.trim() ? verificationTokens[id] ? '新密钥验证通过，可保存' : '新密钥待验证'
        : hasKey ? '密钥已保存' : changed ? '地址已变更，请重新填写密钥' : '待填写密钥';
      const update = (key, value) => {
        if (key === 'baseUrl') setKey(id, '');
        edit((_, dir) => {
          const target = dir.services.find(service => service.id === id);
          target[key] = value;
          if (key === 'baseUrl') target.models = [];
        });
      };
      return <section className="mc-item" key={id} data-service={id}>
        <div className="mc-row"><Server size={17} />
          <button className="mc-expand" aria-expanded={active === id} onClick={() => setService(id)}>
            <span className="mc-title"><strong>{item.name || '未命名服务'}</strong><small>{item.baseUrl || '待填写服务地址'}</small></span><ChevronDown size={16} />
          </button><span className="mc-status">{keyStatus}</span>
        </div>
        {active === id && <div className="mc-editor">
          <div className="mc-grid">
            <label>服务名称<input maxLength={80} value={item.name} onChange={e => update('name', e.target.value)} /></label>
            <label>服务地址<input type="url" placeholder="https://example.com/v1" value={item.baseUrl} onChange={e => update('baseUrl', e.target.value)} /></label>
            <label>独立代理<input type="url" placeholder="留空跟随当前网络策略" value={item.proxyUrl || ''} onChange={e => update('proxyUrl', e.target.value)} /></label>
          </div>
          <small>支持无账号密码的 HTTP、HTTPS、SOCKS4 和 SOCKS5 代理。保存后此服务的模型请求、目录验证、测速和图片生成使用该代理；不自动回退直连。</small>
          <label>API 密钥<input autoComplete="new-password" type="password" maxLength={8192} value={keys[id] || ''}
            onChange={e => setKey(id, e.target.value)} placeholder={hasKey ? '已加密保存，填写新密钥可替换' : '填写此服务的密钥'} /></label>
          <small>{linked.length ? '使用此密钥的模型 · ' + linked.join('、') : '尚未绑定模型'}{purposes.length ? '　用途 · ' + purposes.join('、') : ''}{item.proxyUrl ? '　独立代理已配置' : ''}</small>
          {keys[id]?.trim() && hasKey && <small>验证并保存前，已保存密钥仍然有效。</small>}
          <div className="mc-actions">
            <button disabled={!item.baseUrl} onClick={() => probe(item)}>检查网络</button>
            <button disabled={!item.baseUrl} onClick={() => sync(item, bound[0]?.id || directory.defaultMode)}>验证并获取模型</button>
            <button className="mc-danger" title={linked.length ? '请先将关联模型切换到其他服务' : '移除服务'} disabled={!!linked.length || directory.services.length === 1} onClick={() => remove(item)}>移除连接</button>
          </div>
          {bound.filter(mode => field(config, mode.id, 'model')).map(mode => <div className="mc-line" key={mode.id}>
            <span>{mode.label} · {modelName(config, mode.id)}<small>{checks[mode.id]?.[0]?.text}</small></span>
            <button disabled={!item.baseUrl} onClick={() => check(mode.id)}>验证模型</button>
          </div>)}
          {item.models.length > 0 && <details><summary>可选模型 · {item.models.length}</summary><p>{item.models.join('、')}</p></details>}
        </div>}
      </section>;
    })}
  </>;
}
