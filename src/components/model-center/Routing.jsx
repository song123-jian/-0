import React, { useState } from 'react';
import { assignPurpose, modes, modeField, enabled, field, modelName, routeNames, preview, DELEGATE_ROLES, protocols, serviceFor } from '../../lib/model-center.js';
import { ModelOptions } from './Models.jsx';
import { RoleDefaults } from './RoleSelection.jsx';
import { ArchitectureRoutingSettings } from '../architecture-routing-settings.jsx';

export function Routing({ config, directory, edit, permission, projectId, roleDrafts, setRoleDrafts, saveRoleProfile,
  roleSavingDisabled, dirty, disabled, working, perform, accept }) {
  const [prompt, setPrompt] = useState('');
  const route = prompt.trim() && preview(config, prompt, { permission });
  const set = (key, value) => edit(next => { next[key] = value; });
  const update = changes => edit(next => { Object.assign(next, changes); });
  const automatic = config.architectureRoutingEnabled;
  const roles = config.collaborationMode === 'roles';
  const assign = (purpose, id) => edit((_, dir) => assignPurpose(dir, purpose, id));
  const compare = () => perform('比较模型任务', async () => {
    const comparison = await window.scodex.benchmarkModelArchitecture({ previewOnly: true });
    const saved = await window.scodex.applyModelComparison(comparison.id);
    accept(saved);
    return `已保存 ${comparison.entries.length} 条模型路线的任务对比结果`;
  });
  return <>
    <label className="mc-line"><strong>自动选路</strong><input type="checkbox" role="switch" className="mc-switch" checked={automatic}
      onChange={e => set('architectureRoutingEnabled', e.target.checked)} /></label>
    {Object.entries(routeNames).map(([purpose, name]) => {
      if (purpose === 'current') return null;
      const legacy = modes.filter(({ id }) => config.modelArchitectures[id]?.type === purpose && enabled(config, id));
      const label = name;
      return <label className="mc-line" key={purpose}>
        <span>{label}{!directory.routes[purpose] && !!legacy.length && <small>候选 · {legacy.map(({ id }) => modelName(config, id)).join('、')}</small>}</span>
        <select value={directory.routes[purpose] || ''} aria-label={label} onChange={e => assign(purpose, e.target.value)}>
          <option value="">自动匹配</option><ModelOptions config={config} onlyEnabled />
        </select>
      </label>;
    })}
    <ArchitectureRoutingSettings form={config} update={update} disabled={disabled || dirty}
      working={working === '比较模型任务'} onCompare={compare} />
    <section className="mc-section"><h3>选路预览</h3>
      <label>输入示例任务，在本机预览新聊天的选择<input placeholder="例如，翻译：Hello world" value={prompt} onChange={e => setPrompt(e.target.value)} /></label>
      {route && <p role="status">{route.task} → {route.purpose} → <strong>{modelName(config, route.mode)}</strong> · {route.reason}
        <small>{serviceFor(directory, route.mode).name} · {protocols[field(config, route.mode, 'apiProtocol')]} · 推理强度 {field(config, route.mode, 'reasoningEffort') || '服务默认'}</small></p>}
      <small>手动指定模型、续接和带图片的消息沿用当前会话的选择。</small>
    </section>
    <RoleDefaults config={config} projectId={projectId} drafts={roleDrafts} setDrafts={setRoleDrafts} save={saveRoleProfile} disabled={roleSavingDisabled} />
    <label className="mc-line"><strong>多模型协作</strong><input type="checkbox" className="mc-switch" role="switch" checked={config.multiModelEnabled} onChange={e => set('multiModelEnabled', e.target.checked)} /></label>
    <small>下面的高级设置在本轮未选择角色协作、且没有角色默认时使用。</small>
    {config.multiModelEnabled && <>
      <label className="mc-line">协作方式<select value={config.collaborationMode} onChange={e => set('collaborationMode', e.target.value)}>
        <option value="candidates">独立候选与评判</option><option value="roles">按角色委派</option></select></label>
      {roles && <small>模型1负责主控，其他启用的模型按角色参加。</small>}
      {modes.filter(item => enabled(config, item.id)).map(({ id, label }) => <div className="mc-line" key={id}>
        <span>{label} · {modelName(config, id)}<small>{serviceFor(directory, id).name} · {protocols[field(config, id, 'apiProtocol')]}</small></span>
        {roles ? <span>{Object.values(DELEGATE_ROLES).find(role => role.mode === id)?.label || '主控'}</span> : <div className="mc-actions">
          {['independentEnabled', 'judgeEnabled'].map(key => <label className="mc-choice" key={key}>
            <input type="checkbox" checked={field(config, id, key)} onChange={e => set(modeField(id, key), e.target.checked)} />{key === 'judgeEnabled' ? '评判' : '候选'}
          </label>)}
        </div>}
      </div>)}
      <label className="mc-line">实施模型<select value={config.implementationMode} onChange={e => set('implementationMode', e.target.value)}>
        <option value="">跟随当前选择</option><ModelOptions config={config} onlyEnabled /></select></label>
    </>}
    <label className="mc-line">顾问模型 · 模型3<input className="mc-switch" type="checkbox" role="switch" checked={config.advisorEnabled}
      disabled={!enabled(config, 'advisor') && !config.advisorEnabled} onChange={e => set('advisorEnabled', e.target.checked)} /></label>
    <label className="mc-line">按等级自动接力<input className="mc-switch" type="checkbox" role="switch" checked={config.autoHandoffEnabled} onChange={e => set('autoHandoffEnabled', e.target.checked)} /></label>
  </>;
}
