import React from 'react';
import { ChevronRight, Server } from 'lucide-react';
import { boundModes, field, modelName, routeNames } from '../../lib/model-center.js';

export function Connections({ config, directory, dirty, disabled, openSetup }) {
  const services = directory.services.filter(item => item.baseUrl || config.serviceRevisions[item.id]);
  return <section className="mc-services" aria-label="服务连接">
    <h3>服务连接</h3>
    {!services.length && <small>添加连接后，可以在这里更换密钥或调整代理。</small>}
    {services.map(item => {
      const { id } = item;
      const linked = boundModes(directory, id).filter(mode => field(config, mode.id, 'model')).map(mode => modelName(config, mode.id));
      const purposes = Object.entries(directory.routes).filter(([, mode]) => directory.bindings[mode] === id).map(([key]) => routeNames[key]);
      if (directory.bindings[directory.defaultMode] === id && !directory.routes.current) purposes.unshift('默认');
      if (directory.imageService === id) linked.push('图像生成');
      const detail = [item.baseUrl, item.proxyUrl && '独立代理', ...linked, ...purposes].filter(Boolean).join(' · ');
      return <div className="mc-item mc-row" key={id} data-service={id}>
        <Server size={17} />
        <button className="mc-expand" disabled={disabled || dirty} onClick={() => openSetup({ serviceId: id })}>
          <span className="mc-title"><strong>{item.name}</strong><small title={detail}>{detail}</small></span>
          <span className="mc-status">{config.serviceRevisions[id] ? '密钥已保存' : '待填写密钥'}</span>
          <ChevronRight size={16} />
        </button>
      </div>;
    })}
  </section>;
}
