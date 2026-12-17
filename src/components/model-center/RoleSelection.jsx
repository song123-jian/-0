import React, { useLayoutEffect, useRef, useState } from 'react';
import setup from '../../../electron/role-collaboration.cjs';
import { labelForMode, serviceFor } from '../../lib/model-center.js';

const { ROLE_COUNTS, ROLE_DEFINITIONS, ROLE_DETAILS, ROLE_INPUT_CHARS, ROLE_OUTPUT_TOKENS, ROLE_CONCURRENCY, ROLE_TIMEOUT_MS,
  rolePreset, roleLimit, roleTargets, resolveRolePlan, sameRoleTarget, roleConfirmationKey } = setup;

export const roleCountLabel = count => count === 'auto' ? '自动协作' : count + ' 模型';
export const primaryRoleTarget = (connection, mode, model) => ({
  mode, model, serviceId: connection?.directory?.bindings?.[mode],
  protocol: connection?.[mode === 'main' ? 'apiProtocol' : mode + 'ApiProtocol'] || 'chat',
});
const accountName = (config, id) => config.directory?.services?.find(service => service.id === id)?.name || id;
const targetLabel = (config, target) => target ? `${target.model} · ${accountName(config, target.serviceId) || labelForMode(target.mode)}` : '';
const auto = { enabled: false, required: false, target: null };

export function RoleSelection({ config, profile, primary, onChange, onChoosePrimary, disabled = false, unselected = false }) {
  const plan = resolveRolePlan(config, primary, profile);
  const enabledCount = plan.assignments.length;
  const targets = roleTargets(config);
  const main = targets.find(target => sameRoleTarget(target, primary));
  const changeRole = (role, changes) => {
    onChange({ ...profile, roles: { ...profile.roles, [role]: { ...(profile.roles[role] || auto), ...changes } } });
  };
  return <section className="mc-role-selection" aria-label="角色选择">
    <label className="mc-role-field">参与上限
      <select aria-label="协作模型数量" value={unselected ? '' : profile.count} disabled={disabled} onChange={event => {
        const count = event.target.value === 'auto' ? 'auto' : Number(event.target.value);
        onChange({ ...rolePreset(count), withAttachments: profile.withAttachments });
      }}>
        {unselected && <option value="" disabled>选择本轮协作档位</option>}
        {ROLE_COUNTS.map(count => <option key={count} value={count}>{roleCountLabel(count)}{count === 'auto' && '（最多 3 模型）'}</option>)}
      </select>
    </label>
    {onChoosePrimary ? <label className="mc-role-field">主控模型
      <select value={main?.mode || ''} disabled={disabled || !targets.length} onChange={event => {
        const target = targets.find(item => item.mode === event.target.value);
        if (target) onChoosePrimary(target.mode, target.model);
      }}>
        {!main && <option value="">{primary?.model || '跟随聊天选模'}</option>}
        {targets.map(target => <option key={target.mode} value={target.mode}>{targetLabel(config, target)}</option>)}
      </select>
    </label> : <small>主控跟随聊天选模。主控负责最终答复和获准的项目操作。</small>}
    {profile.count !== 1 && <>
      <small>已选 {enabledCount} 个辅助角色，最多 {roleLimit(profile.count)} 个。更换档位会载入该档的角色预设。</small>
      <div className="mc-role-rows">
        {Object.entries(ROLE_DEFINITIONS).map(([id, definition]) => {
          const role = profile.roles[id] || auto;
          const planned = plan.assignments.find(item => item.role === id);
          const manual = targets.find(target => sameRoleTarget(target, role.target));
          return <div className="mc-role-row" key={id}>
            <label><input type="checkbox" checked={role.enabled} disabled={disabled || !role.enabled && enabledCount >= roleLimit(profile.count)}
              onChange={event => changeRole(id, { enabled: event.target.checked })} aria-label={`参加${definition.label}`} />{definition.label}</label>
            <label title="开启后，此角色的有效结果是本轮交付验收条件">
              <input type="checkbox" checked={role.required} disabled={disabled} aria-label={`必需${definition.label}`}
                onChange={event => changeRole(id, { required: event.target.checked })} />交付前必需
            </label>
            <select aria-label={`${definition.label}模型`} value={manual?.mode || (role.target ? 'unavailable' : '')}
              disabled={disabled || !role.enabled} onChange={event => changeRole(id, { target: targets.find(item => item.mode === event.target.value) || null })}>
              <option value="">自动匹配</option>
              {role.target && !manual && <option value="unavailable" disabled>{role.target.model}（已失效）</option>}
              {targets.map(target => <option key={target.mode} value={target.mode} disabled={target.model.toLowerCase() === primary?.model?.toLowerCase()}>
                {targetLabel(config, target)}
              </option>)}
            </select>
            {planned && <small className="mc-role-result">{planned.detail ? ROLE_DETAILS[planned.detail] : targetLabel(config, planned.target)}</small>}
          </div>;
        })}
      </div>
      <label className="mc-role-check"><input type="checkbox" checked={profile.withAttachments} disabled={disabled}
        onChange={event => onChange({ ...profile, withAttachments: event.target.checked })} />允许向取证角色发送本轮附件的文字摘录</label>
      <small>辅助角色只读。最多并发 {ROLE_CONCURRENCY} 个，每个最多 1 次请求。自动档优先在主控账号内分配。</small>
    </>}
  </section>;
}

export function RoleDefaults({ config, projectId, drafts, setDrafts, save, disabled }) {
  const [scope, setScope] = useState('');
  const id = scope && projectId || '';
  const stored = id ? config.roleProfiles?.projects?.[id] : config.roleProfiles?.global;
  const profile = drafts[id] || stored || config.roleProfiles?.global || rolePreset('auto');
  const defaultMode = config.directory.defaultMode;
  const main = roleTargets(config).find(target => target.mode === defaultMode);
  return <section className="mc-section mc-role-defaults">
    <h3>角色协作默认</h3>
    {config.roleProfileError && <p role="alert">{config.roleProfileError}</p>}
    <p><small>项目专用配置优先，其次使用全局默认。聊天可临时覆盖。未设置默认时保留原有协作方式。</small></p>
    <label className="mc-role-field">保存范围<select value={id ? 'project' : ''} onChange={event => setScope(event.target.value)}>
      <option value="">全局默认</option>{projectId && <option value="project">当前项目</option>}
    </select></label>
    <RoleSelection config={config} profile={profile} primary={main} onChange={value => setDrafts(drafts => ({ ...drafts, [id]: value }))} disabled={disabled} />
    <div className="mc-actions">
      <button type="button" className="mc-primary" disabled={disabled || Boolean(config.roleProfileError)} onClick={() => save(id, profile)}>保存协作默认</button>
      {stored && <button type="button" disabled={disabled} onClick={() => save(id, null)}>{id ? '恢复全局默认' : '清除全局协作默认'}</button>}
      {drafts[id] && <button type="button" disabled={disabled} onClick={() => setDrafts(values => {
        const { [id]: discarded, ...rest } = values;
        return rest;
      })}>放弃角色修改</button>}
    </div>
  </section>;
}

export function RoleSendConfirmation({ confirmation, onClose }) {
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);
  const { plan, config, primary, attachments } = confirmation;
  return <dialog className="model-connection-dialog mc-role-confirm" ref={dialog} aria-labelledby="mc-role-confirm-title"
    onCancel={event => { event.preventDefault(); onClose(false); }}>
    <header><h2 id="mc-role-confirm-title">确认本轮协作</h2></header>
    <div className="model-dialog-body">
      <p>主控使用 <strong>{targetLabel(config, primary)}</strong>。</p>
      {plan.crossAccount && <p><strong>本轮会把所列资料发送给以下其他模型账号。请确认接收者。</strong></p>}
      <ul>{plan.assignments.map(item => <li key={item.role}>
        <strong>{ROLE_DEFINITIONS[item.role].label}</strong> · {item.required ? '交付前必需' : '可选'} · {item.detail ? ROLE_DETAILS[item.detail] : targetLabel(config, item.target)}
        {!item.detail && item.target.serviceId !== primary.serviceId && '（其他账号）'}
      </li>)}</ul>
      <p>辅助角色收到本轮输入节选。复核还会收到主回复节选，以及变更数量和产物摘要指纹。每类文字最多 {ROLE_INPUT_CHARS.toLocaleString()} 字符。</p>
      <p>{attachments.length ? `可供取证的文字附件：${attachments.join('、')}。只发送摘录。` : '本轮不直接发送附件内容给辅助角色。'}不会直接发送聊天历史、图片、视频、文件夹或工具输出。主回复节选可能引用资料。</p>
      <p>本轮额外请求上限 {plan.maxRequests} 次，每个角色最多一次、最多输出 {ROLE_OUTPUT_TOKENS} token。并发上限 {ROLE_CONCURRENCY}，每阶段等待上限 {ROLE_TIMEOUT_MS / 1000} 秒。</p>
    </div>
    <footer className="mc-actions">
      <button type="button" autoFocus onClick={() => onClose(false)}>返回修改</button>
      <button type="button" className="mc-primary" onClick={() => onClose(true)}>确认协作并发送</button>
    </footer>
  </dialog>;
}

export { roleConfirmationKey };
