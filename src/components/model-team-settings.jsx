import React, { useState } from 'react';
import modeDefinitions from '../../electron/model-modes.cjs';
import executionPolicy from '../../electron/model-execution-policy.cjs';
import { ModelApiChannelFields } from './model-api-channel-fields.jsx';
import { Check, Download, Eye, EyeOff, LoaderCircle, Plus, Save, X } from 'lucide-react';

const EXECUTION_INPUTS = [
  ['sameTaskAttempts', '同题尝试次数', '次', '每路上限，计入首次。只续跑暂时失败的路线，已完成路线不会重跑。'],
  ['subagentMaxConcurrent', '子代理并发数', '路', '模型1–6 共用。独立候选和委派子代理共用名额，排队不计入停滞时间。'],
  ['responseHeaderTimeoutSec', '等待 HTTP 响应头', '秒', '发出请求后等待响应头的时限。'],
  ['responseChunkTimeoutSec', 'HTTP 数据块间隔', '秒', '收到响应头后，等待首个或下一个数据块的时限。'],
  ['sseIdleTimeoutSec', 'SSE 流空闲', '秒', '没有有效正文、推理或工具数据时计时。心跳不算进展。'],
  ['subagentStallTimeoutSec', '子任务停滞保护', '秒', '独立候选或委派子代理无进展的时限，不是总运行时限。'],
  ['requestTotalTimeoutSec', 'HTTP 单次总时限', '秒', '设为 0 表示不设总时限；其他等待保护仍生效。'],
];

export function ModelTeamSettings({ form, connection, update, apiKey, onApiKeyChange, onSave, saveDisabled, onFetch, working, EffortPicker, capability, section = 'all' }) {
  const [visible, setVisible] = useState(false);
  const [manual, setManual] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const models = form.advisorModels || [];
  const separate = (form.advisorBaseUrl || form.baseUrl) !== form.baseUrl;
  const saved = form.hasAdvisorCredential && form.advisorBaseUrl === connection?.advisorBaseUrl
    && (form.advisorCredentialSource !== '跟随主模型凭据' || !separate && form.baseUrl === connection.baseUrl);
  const [error, setError] = useState('');
  const add = () => {
    const id = manual.trim();
    if (!id || /[\s\x00-\x1f\x7f]/.test(id) || models.length >= 500) { setError('请填写不含空格的模型 ID；列表最多 500 项。'); return; }
    update({ advisorModels: [...new Set([...models, id])] }); setManual(''); setManualOpen(false); setError('');
  };
  if (section === 'routing') {
    const enabled = modeDefinitions.enabledRouteModes(form);
    const direct = enabled.length === 1;
    const judges = modeDefinitions.enabledJudgeModes(form);
    const candidates = modeDefinitions.enabledCandidateModes(form);
    const multi = modeDefinitions.usesIndependentCandidates(form);
    const roleMode = modeDefinitions.usesRoleDelegation(form);
    const availableRoles = modeDefinitions.enabledDelegateRoles(form);
    const implementer = enabled.find(mode => mode.id === form.implementationMode)?.label;
    const assignments = multi ? modeDefinitions.candidateReviewAssignments(candidates.map(({ role }) => ({ id: role })), judges.map(({ role }) => role)) : [];
    const missingJudge = assignments.filter(item => !item.reviewer).map(item => modeDefinitions.labelForMode(item.proposalId));
    const missingConnection = multi ? [...new Set([...candidates, ...judges])].filter(mode => !form[modeDefinitions.credentialField(mode.id)]
      || !form[modeDefinitions.modeField(mode.id, 'models')]?.includes(form[modeDefinitions.modeField(mode.id, 'model')])) : [];
    return <>
      <section className="model-route-settings" aria-label="模型路由管控">
        <div className="model-routing-status" role="status" aria-label="路由运行方式">
          <strong>{roleMode ? '角色委派' : multi ? '多模型' : enabled.length ? '单模型直达' : '未启用'}</strong>
          <span>{direct ? enabled[0].label : `已启用 ${enabled.length} / ${modeDefinitions.MODEL_MODES.length}`}</span>
        </div>
        <label className="model-routing-toggle"><input type="checkbox" checked={form.multiModelEnabled === true} disabled={enabled.length < 2 && form.multiModelEnabled !== true}
          onChange={event => update({ multiModelEnabled: event.target.checked })} />启用多模型协作</label>
        {form.multiModelEnabled && <div className="model-field">
          <label htmlFor="model-collaboration-mode">协作方式</label>
          <select id="model-collaboration-mode" value={form.collaborationMode || 'candidates'}
            onChange={event => update({ collaborationMode: event.target.value, ...(event.target.value === 'roles' ? { routeEnabled: true } : {}) })}>
            <option value="candidates">独立候选与评判</option><option value="roles">角色委派</option>
          </select>
        </div>}
        {roleMode ? <dl className="model-routing-preview" aria-label="角色委派席位" aria-live="polite">
          <dt>主控</dt><dd>模型1 · 执行与验证</dd>
          {Object.entries(modeDefinitions.DELEGATE_ROLES).map(([key, { mode, label }]) => <React.Fragment key={key}>
            <dt>{label}</dt><dd>{modeDefinitions.labelForMode(mode)} · {availableRoles.includes(key) ? '可委派' : '未启用或连接未配置'}</dd>
          </React.Fragment>)}
        </dl> : <dl className="model-routing-preview" aria-label="预计模型分工" aria-live="polite">
          <dt>候选</dt><dd>{multi ? candidates.map(mode => mode.label).join('、') : '不生成'}</dd>
          <dt>评判</dt><dd>{assignments.length ? assignments.map(({ proposalId, reviewer }) => `${modeDefinitions.labelForMode(proposalId)}：${reviewer ? modeDefinitions.labelForMode(reviewer) : '无独立评判'}`).join('；') : '不评分'}</dd>
          <dt>实施</dt><dd>{direct ? enabled[0].label : (multi && implementer) || '跟随聊天选择'}</dd>
          {!direct && implementer && !multi && <><dt>确认后实施</dt><dd>{implementer}</dd></>}
        </dl>}
        {missingJudge.length > 0 && <p className="model-routing-warning" role="alert">{missingJudge.join('、')}的候选没有独立评判，不能采用。</p>}
        {missingConnection.length > 0 && <p className="model-routing-warning" role="alert">{missingConnection.map(mode => mode.label).join('、')}缺少模型或已保存的凭据。</p>}
        <div className="model-route-list" role="group" aria-label="模型1至6路由启停">
          <div className="model-route-heading"><span>模型</span><span>路由</span><span>生成候选</span></div>
          {modeDefinitions.MODEL_MODES.map(mode => {
            const routeField = modeDefinitions.modeField(mode.id, 'routeEnabled');
            const independentField = modeDefinitions.modeField(mode.id, 'independentEnabled');
            const active = modeDefinitions.modeRouteEnabled(form, mode.id);
            const locked = direct && active || roleMode && mode.id === 'main';
            const candidate = active && !direct && form[independentField] !== false;
            return <div className="model-route-row" key={mode.id}>
              <strong>{mode.label}</strong>
              <label title={locked ? '至少保留一个启用的路由' : undefined}><input type="checkbox" aria-label={'启动' + mode.label + '路由'} checked={active} disabled={locked} onChange={event => update({ [routeField]: event.target.checked, ...(!event.target.checked && form.implementationMode === mode.id ? { implementationMode: '' } : {}) })} />{active ? '启用' : '关闭'}</label>
              <label><input type="checkbox" aria-label={mode.label + '生成候选'} checked={candidate} disabled={roleMode || direct || !active} onChange={event => update({ [independentField]: event.target.checked })} />{roleMode || direct || !active ? '不参与' : candidate ? '参与' : '关闭'}</label>
            </div>;
          })}
        </div>
        {!roleMode && <div className="model-field"><label htmlFor="model-implementation-mode">实施模型</label>
          <select id="model-implementation-mode" aria-label="多模型实施模型" disabled={enabled.length < 2} value={form.implementationMode || ''} onChange={event => update({ implementationMode: event.target.value })}>
            <option value="">跟随聊天选择</option>{enabled.map(mode => <option key={mode.id} value={mode.id}>{mode.label}{form[modeDefinitions.modeField(mode.id, 'model')] ? ' · ' + form[modeDefinitions.modeField(mode.id, 'model')] : ''}</option>)}
          </select>
        </div>}
      </section>
      {!roleMode && <section className="model-team-roles" aria-labelledby="model-judge-title">
        <div className="model-routing-status"><h2 id="model-judge-title">评判模型</h2><span role="status">{!multi ? '不评分' : judges.length ? `已指定 ${judges.length} 路` : assignments.length ? '自动交叉评分' : '仅一路候选，不评分'}</span></div>
        <p className="model-field-hint">可指定专门的评判路由。未指定时由其他候选路由评分。评判只接收分配的候选，没有工具权限。</p>
        <div className="model-independent-grid" role="group" aria-label="指定评判模型">
          {modeDefinitions.MODEL_MODES.map(mode => {
            const field = modeDefinitions.modeField(mode.id, 'judgeEnabled');
            const active = modeDefinitions.modeRouteEnabled(form, mode.id) && !direct;
            const checked = form[field] === true;
            return <label className="model-independent-row" key={mode.id}>
              <span>{mode.label}</span>
              <span className="model-independent-state">{!active ? '不参与' : checked ? '已指定' : '未指定'}</span>
              <input type="checkbox" aria-label={mode.label + '独立评判'} checked={checked} disabled={!active}
                onChange={event => update({ [field]: event.target.checked })} />
            </label>;
          })}
        </div>
        <p className="model-field-hint">采用门槛为总分 90/100，正确性和一致性各 9/10。未指定评判且只有一路候选有效时，直接进入实施。低分候选由原模型补齐缺口后重新评分一次，保留原评分。</p>
      </section>}
      <section className="model-team-roles" aria-labelledby="model-execution-title">
        <h2 id="model-execution-title">模型1–6 共用限制</h2>
        <div className="model-name-row">{EXECUTION_INPUTS.map(([field, label, unit, description]) => {
          const limits = executionPolicy.EXECUTION_FIELDS[field];
          const id = 'model-execution-' + field;
          return <div className="model-field" key={field} title={description}>
            <label htmlFor={id}>{label}（{field === 'requestTotalTimeoutSec' ? '秒，0＝不限' : unit}）</label>
            <input id={id} type="number" min={limits.min} max={limits.max} step={1} value={form[field] ?? limits.default}
              onChange={event => update({ [field]: event.target.value === '' ? '' : event.target.valueAsNumber })}
              onBlur={event => { const value = executionPolicy.executionValue(field, event.target.valueAsNumber); if (form[field] !== value) update({ [field]: value }); }} />
          </div>;
        })}</div>
      </section>
      {!direct && !candidates.length && <section className="model-team-roles" aria-label="能力不足时自动接力">
        <h2>自动接力</h2>
        <div className="model-field"><label><input id="model-auto-handoff-enabled" type="checkbox" checked={Boolean(form.autoHandoffEnabled)} onChange={event => update({ autoHandoffEnabled: event.target.checked })} />能力不足时自动接力</label></div>
        <div className="model-name-row">{modeDefinitions.MODEL_MODES.map(({ id: mode, label }) => <div className="model-field" key={mode}><label htmlFor={'model-capability-' + mode}>{label}能力等级</label><select id={'model-capability-' + mode} value={form.modelCapabilityLevels?.[mode] || 0} onChange={event => update({ modelCapabilityLevels: { ...form.modelCapabilityLevels, [mode]: Number(event.target.value) } })}><option value="0">未分级</option><option value="1">1 · 基础</option><option value="2">2 · 较强</option><option value="3">3 · 最强</option></select></div>)}</div>
        <p className="model-field-hint">依据实际服务设置等级，程序不按模型名称猜测强弱。仅接力到已配置且等级更高的模型；聊天内容、实际工具结果和已完成操作保留。</p>
      </section>}
    </>;
  }
  return <>
    {section !== 'general' && <section className="model-subagent-section" aria-label="模型3服务配置">
      <div className="model-subagent-heading"><div><h2>模型3服务</h2><p>平等独立工作，可配置独立服务和密钥。</p></div><span className={saved ? 'model-key-state' : 'model-subagent-fallback'}>{saved ? <><Check size={13} />已配置模型3凭据</> : separate ? '不同地址需要独立凭据' : '同地址可复用已保存凭据'}</span></div>
      <div className="model-field"><label htmlFor="model-advisor-base-url">模型3 API 请求地址</label><input id="model-advisor-base-url" type="url" required value={form.advisorBaseUrl || form.baseUrl} spellCheck={false} onChange={event => update({ advisorBaseUrl: event.target.value })} /></div>
      <div className="model-field"><label htmlFor="model-advisor-api-key">模型3 API Key{saved && <span className="model-key-state"><Check size={13} />已配置</span>}</label><div className="model-key-input"><input id="model-advisor-api-key" disabled={Boolean(form.advisorCredentialMode)} type={visible ? 'text' : 'password'} value={apiKey} autoComplete="new-password" spellCheck={false} maxLength={8192} placeholder={saved ? '已保存，留空沿用' : separate ? '填写此地址的独立 API Key' : '留空跟随模型1'} onChange={event => onApiKeyChange(event.target.value)} /><button type="button" className="model-icon-button" aria-label={visible ? '隐藏模型3密钥' : '显示模型3密钥'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button><button type="button" className="model-small-button model-role-save" disabled={saveDisabled} onClick={onSave}><Save size={15} />保存模型3</button></div></div>
      <div className="model-field"><div className="model-field-heading"><label>模型3列表</label><div className="model-actions"><button type="button" className="model-small-button" onClick={onFetch}>{working === 'advisor-models' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}获取模型3列表</button><button type="button" className="model-small-button" aria-expanded={manualOpen} onClick={() => setManualOpen(!manualOpen)}><Plus size={15} />手动添加模型3</button></div></div>
        {manualOpen && <div className="model-inline-add"><input autoFocus aria-label="手动添加模型3 ID" value={manual} placeholder="填写服务实际支持的模型 ID" onChange={event => { setManual(event.target.value); setError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} /><button type="button" className="model-small-button" onClick={add}>添加</button><button type="button" className="model-icon-button" aria-label="取消添加模型3" onClick={() => setManualOpen(false)}><X size={17} /></button></div>}
        {error && <p role="alert">{error}</p>}
        <div className="model-list" aria-label="已添加的模型3">{models.map(model => <span className="model-chip" key={model}>{model}<button type="button" aria-label={'移除模型3 ' + model} disabled={model === form.advisorModel} onClick={() => update({ advisorModels: models.filter(item => item !== model) })}><X size={13} /></button></span>)}</div>
      </div>
      <div className="model-field"><label htmlFor="model-advisor">模型3</label><div className="model-and-effort"><select id="model-advisor" value={form.advisorModel || ''} onChange={event => update({ advisorModel: event.target.value })}><option value="">请选择模型3</option>{models.map(model => <option key={model} value={model}>{model}</option>)}</select><EffortPicker capability={capability} label="模型3推理强度" value={form.advisorReasoningEffort || ''} onChange={value => update({ advisorReasoningEffort: value })} /></div></div>
      <details className="model-config-details"><summary>执行通道与上下文</summary>
      <ModelApiChannelFields mode="advisor" form={form} connection={connection} update={update} onCredentialSourceChange={() => onApiKeyChange('')} />
      <div className="model-field"><label htmlFor="model-advisor-tool-protocol">模型3任务执行通道</label><select id="model-advisor-tool-protocol" value={form.advisorToolProtocol || ''} onChange={event => update({ advisorToolProtocol: event.target.value })}><option value="">使用默认协议</option><option value="auto">自动适配（推荐）</option><option value="native">原生工具优先</option><option value="json">兼容 JSON</option></select><p className="model-field-hint">模型3独立核查与汇总执行按此协议发送；三者遵循相同的当前访问策略。</p></div>
      <div className="model-field"><label htmlFor="model-advisor-context-window">模型3上下文窗口（tokens）</label><input id="model-advisor-context-window" type="number" min="1" step="1" placeholder="留空按服务反馈自动压缩" value={form.advisorContextWindowTokens || ''} onChange={event => update({ advisorContextWindowTokens: Number(event.target.value) || 0 })} /><p className="model-field-hint">填写模型3服务公布的实际容量；留空时服务报错后动态压缩重试。</p></div>
      </details>
    </section>}
  </>;
}
