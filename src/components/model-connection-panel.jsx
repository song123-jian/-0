import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, CircleHelp, Download, Eye, EyeOff, LoaderCircle, Plus, Save, X, Zap } from 'lucide-react';
import './model-connection.css';
import { replaceModelList } from '../lib/model-list.js';
import { ModelTeamSettings } from './model-team-settings.jsx';
import { ModelChannelSettings } from './model-channel-settings.jsx';
import { ArchitectureRoutingSettings } from './architecture-routing-settings.jsx';
import { ModelApiChannelFields } from './model-api-channel-fields.jsx';
import modeDefinitions from '../../electron/model-modes.cjs';
import { mergeConnectionDraft, roleFields, roleKey, roleSavePayload } from '../lib/model-connection-draft.js';
import modelCapabilities from '../../electron/model-capabilities.cjs';
import executionPolicy from '../../electron/model-execution-policy.cjs';
const { connectionCapability, compatibleEffort } = modelCapabilities;
const { MODEL_MODES, labelForMode } = modeDefinitions;
const EXTRA_MODES = MODEL_MODES.slice(3);

const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': /, '');
const requestOutcome = record => executionPolicy.MODEL_TIMEOUT_LABELS[record.networkErrorCode]
  || (record.httpStatus ? 'HTTP ' + record.httpStatus : record.status === 'cancelled' ? '手动停止' : '网络错误');

const latencyText = value => Number.isFinite(value) ? `${value} ms` : '—';
const tokenDetails = usage => usage ? `输入 ${usage.inputTokens.toLocaleString()} / 输出 ${usage.outputTokens.toLocaleString()} tokens${Number.isFinite(usage.cachedInputTokens) ? ` · 缓存命中 ${usage.cachedInputTokens.toLocaleString()}` : ''}${Number.isFinite(usage.reasoningOutputTokens) ? ` · 推理 ${usage.reasoningOutputTokens.toLocaleString()}` : ''}` : '用量未知';
const addressOrigin = value => { try { return new URL(value).origin; } catch { return ''; } };

function ChatBenchmarkResult({ result }) {
  const failures = result.samples.filter(sample => sample.status !== 'succeeded').map(sample => {
    if (sample.status === 'http-error') return `HTTP ${sample.httpStatus}`;
    if (sample.status === 'timeout') return '超时';
    if (sample.status === 'incomplete') return '未完整返回正文';
    return '网络或响应异常';
  });
  const successRate = Math.round(100 * result.succeeded / result.samples.length);
  return <>
    <span>首段正文 {latencyText(result.firstTextMs)}</span>
    <span>总耗时 {latencyText(result.durationMs)}</span>
    <span>成功率 {successRate}%（{result.succeeded}/{result.samples.length}）</span>
    {failures.length > 0 && <span>异常 {Array.from(new Set(failures)).join('、')}</span>}
  </>;
}

const apiProtocolLabel = protocol => protocol === 'responses' ? 'Responses API' : protocol === 'anthropic' ? 'Messages' : 'Chat Completions';

function ApiChannelBenchmarkResult({ result }) {
  const winner = result.winningProtocol ? apiProtocolLabel(result.winningProtocol) : '';
  const applied = result.winningProtocol && result.selectedProtocol === result.winningProtocol;
  return <>
    {result.results.map(route => <span key={route.apiProtocol}>{apiProtocolLabel(route.apiProtocol)}：完整响应中位 {latencyText(route.durationMs)} · 首段正文中位 {latencyText(route.firstTextMs)} · 完整成功 {route.succeeded}/{result.trialsPerProtocol}</span>)}
    <span>以完整响应耗时选择（非首段正文）；仅完整成功样本参与比较。</span>
    <span>{!winner ? '两种通道均无完整成功样本；已保存通道保持不变。'
      : applied ? `${winner}最快${result.autoSaved ? '，已自动保存并立即生效。' : '；当前已是最快通道，无需改写设置。'}`
        : `${winner}测速最快，但${apiProtocolLabel(result.selectedProtocol)}仍为已保存通道；本次未能自动保存。`}</span>
    {result.saveError && <span>保存失败：{result.saveError}</span>}
  </>;
}

function Help({ text }) { return <span className="model-help" title={text} aria-label={text}><CircleHelp size={14} /></span>; }

function EffortPicker({ label, value, onChange, capability }) {
  const EFFORTS = ['', ...(capability?.efforts || [])];
  value = compatibleEffort(value, capability || { supported: null, efforts: [] });
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const root = useRef(null);
  useEffect(() => { setOpen(false); setCursor(0); }, [capability?.efforts?.join(',')]);
  const choose = (next) => { onChange(next); setOpen(false); root.current?.querySelector('button')?.focus(); };
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const keydown = (event) => {
    if (event.key === 'Escape') { if (open) { event.stopPropagation(); event.preventDefault(); setOpen(false); } return; }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); setOpen(true);
      const current = open ? cursor : Math.max(0, EFFORTS.indexOf(value));
      setCursor(event.key === 'Home' ? 0 : event.key === 'End' ? EFFORTS.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + EFFORTS.length) % EFFORTS.length);
    } else if (open && ['Enter', ' '].includes(event.key)) { event.preventDefault(); choose(EFFORTS[cursor]); }
  };
  if (capability?.supported !== true || EFFORTS.length === 1) return null;
  return <div className="model-effort" ref={root} onKeyDown={keydown} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button type="button" role="combobox" aria-label={label} aria-expanded={open} aria-haspopup="listbox" aria-controls={'effort-' + label} aria-activedescendant={open ? label + '-' + cursor : undefined} onClick={() => { setCursor(Math.max(0, EFFORTS.indexOf(value))); setOpen(!open); }}><span>{value || '默认强度'}</span><ChevronDown size={16} /></button>
    {open && <div className="model-effort-menu" role="listbox" id={'effort-' + label} aria-label={label + '选项'}>{EFFORTS.map((effort, index) => <div key={effort} id={label + '-' + index} role="option" aria-selected={value === effort} className={index === cursor ? 'highlighted' : ''} onPointerMove={() => setCursor(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(effort)}><span className="model-effort-check">{value === effort && <Check size={15} />}</span>{effort || '默认强度'}</div>)}</div>}
  </div>;
}

export function ModelConnectionPanel({ connection, onSaved, busy }) {
  const [tab, setTab] = useState('main');
  const tabId = useId();
  const tabs = [...MODEL_MODES.map(mode => [mode.id, mode.label]), ['routing', '路由管控'], ['general', '通用设置'], ['diagnostics', '用量与诊断']];
  const [usage, setUsage] = useState(null);
  useEffect(() => { window.scodex.getModelUsage().then(setUsage).catch(() => {}); }, [busy]);
  const [form, setForm] = useState(null);
  const [apiKey, setApiKey] = useState('');
  const [subagentApiKey, setSubagentApiKey] = useState('');
  const [advisorApiKey, setAdvisorApiKey] = useState('');
  const [extraKeys, setExtraKeys] = useState({});
  const [visibleKey, setVisibleKey] = useState(false);
  const [visibleSubagentKey, setVisibleSubagentKey] = useState(false);
  const [working, setWorking] = useState('');
  const [message, setMessage] = useState(null);
  const [dirty, setDirty] = useState(false);
  const dirtyFields = useRef(new Set());
  const [manualOpen, setManualOpen] = useState(false);
  const [manualModel, setManualModel] = useState('');
  const [subagentManualOpen, setSubagentManualOpen] = useState(false);
  const [subagentManualModel, setSubagentManualModel] = useState('');
  const [addressesOpen, setAddressesOpen] = useState(false);
  const [newAddress, setNewAddress] = useState('');
  const [speeds, setSpeeds] = useState({});
  const [benchmarks, setBenchmarks] = useState({});
  const [channelBenchmark, setChannelBenchmark] = useState(null);
  const draftKeyOrigin = useRef('');
  const [testResults, setTestResults] = useState({});
  useEffect(() => window.scodex.onModelCapabilities(records => setForm(current => current ? { ...current, reasoningCapabilities: records } : current)), []);
  useEffect(() => {
    let active = true;
    const receive = saved => { if (active) { setForm(current => current ? mergeConnectionDraft(current, saved, dirtyFields.current) : saved); setDirty(dirtyFields.current.size > 0); } };
    if (connection) receive(connection);
    else window.scodex.getModelConnection().then(receive).catch(error => { if (active) setMessage({ error: true, text: errorText(error) }); });
    return () => { active = false; };
  }, [connection]);
  const markDirty = field => { dirtyFields.current.add(field); setDirty(true); setMessage(null); };
  const update = (patch) => { setTestResults({}); setChannelBenchmark(null); Object.keys(patch).forEach(markDirty); setForm((current) => ({ ...current, ...patch })); };
  if (!form) return <p role="status">正在读取模型配置…</p>;
  const separateSubagentService = form.subagentBaseUrl !== form.baseUrl;
  const savedSubagentCredential = form.hasSubagentCredential && form.subagentBaseUrl === connection?.subagentBaseUrl
    && (form.subagentCredentialSource !== '跟随主模型凭据' || !separateSubagentService && form.baseUrl === connection.baseUrl);
  const payload = () => ({ ...form, apiKey, subagentApiKey, advisorApiKey, ...Object.fromEntries(EXTRA_MODES.map(mode => [mode.id + 'ApiKey', extraKeys[mode.id] || ''])) });
  const act = async (kind, action) => { setWorking(kind); setMessage(null); try { await action(); } catch (error) { setMessage({ error: true, text: errorText(error) }); } finally { setWorking(''); } };
  const fetchList = (channel = 'main') => act(channel === 'main' ? 'models' : channel + '-models', async () => {
    const result = await window.scodex.fetchModels({ ...payload(), modelChannel: channel });
    if (channel === 'subagent') {
      const models = result.models; update({ subagentModels: models, subagentModel: models.includes(form.subagentModel) ? form.subagentModel : models[0] });
    } else if (channel === 'advisor') update({ advisorModels: result.models, advisorModel: result.models.includes(form.advisorModel) ? form.advisorModel : '' });
    else update(replaceModelList(form, result.models, channel));
    setMessage({ text: `${labelForMode(channel)}已获取 ${result.models.length} 个模型，耗时 ${result.latencyMs} ms。保存后生效。` });
  });
  const save = (event) => { event.preventDefault(); if (working || busy) return; act('save', async () => { const saved = await window.scodex.saveModelConnection(payload()); dirtyFields.current.clear(); setForm(saved); setApiKey(''); setSubagentApiKey(''); setAdvisorApiKey(''); setExtraKeys({}); setVisibleKey(false); setVisibleSubagentKey(false); setDirty(false); onSaved(saved); setMessage({ text: '连接和模型配置已保存。' }); }); };
  const transportLabel = (result) => result.transport === 'direct' ? '直连' : result.transport === 'system' ? '系统网络' : '';
  const probeNetwork = role => act('network-' + role, async () => {
    setTestResults(current => ({ ...current, [role]: '正在探测网络（不发送密钥或模型输入）…' }));
    try {
      const result = await window.scodex.probeModelNetwork(form[modeDefinitions.modeField(role, 'baseUrl')]);
      const channel = transportLabel(result);
      setTestResults(current => ({ ...current, [role]: `网络探测收到 HTTP ${result.httpStatus} · 响应头 ${latencyText(result.responseHeadersMs)}${channel ? ' · ' + channel : ''}（不含模型推理，不等同于纯建连耗时）` }));
    } catch (error) { setTestResults(current => ({ ...current, [role]: errorText(error) })); }
  });
  const testConnection = (role, kind) => act(kind + '-' + role, async () => {
    const verifyTools = kind === 'tools', detectEfforts = kind === 'effort';
    setTestResults(current => ({ ...current, [role]: verifyTools ? '正在验证工具调用…' : detectEfforts ? '正在测试连接并识别推理档位…' : '正在发送短问候…' }));
    try {
      const result = await window.scodex.testModelConnection({ ...payload(), modelChannel: role, verifyTools, probeReasoning: detectEfforts });
      setForm(current => ({ ...current, reasoningCapabilities: result.reasoningCapabilities }));
      if (verifyTools && result.toolVerified && ['native', 'json'].includes(result.toolProtocol)) {
        update({ [modeDefinitions.modeField(role, 'toolProtocol')]: result.toolProtocol });
      }
      const channel = transportLabel(result);
      const network = channel ? ` · ${channel}${result.fallbacks.length ? '（已自动切换）' : ''}` : '';
      const connection = `连接成功 · HTTP ${result.httpStatus}${network}`;
      if (verifyTools) {
        setTestResults(current => ({ ...current, [role]: `${connection} · 工具调用已验证 · 往返总耗时 ${latencyText(result.latencyMs)} · ${result.toolProtocol === 'json' ? '兼容 JSON' : '原生调用'} · 已回填通道，保存后生效` }));
        return;
      }
      const timing = result.timing || {};
      const greeting = `${connection} · 响应头 ${latencyText(timing.responseHeadersMs)} · 首段正文 ${latencyText(timing.firstVisibleTextMs)} · 问候完成 ${latencyText(timing.durationMs ?? result.latencyMs)}`;
      const fallback = result.requestedReasoningEffort && !result.reasoningEffort ? ' · 所选档位被拒绝，仅本次问候改用服务默认' : '';
      const support = result.reasoningSupport, probe = result.reasoningProbe;
      const effortState = !detectEfforts ? '' : !support && result.reasoningProbeError
        ? `；档位识别未完成${probe?.httpStatus ? '（HTTP ' + probe.httpStatus + '）' : '：' + result.reasoningProbeError}，不影响问候结果`
        : `；${support?.supported ? '可用档位：' + support.efforts.join('、') : '未识别到可用推理档位'}${result.reasoningProbeError ? ' · ' + result.reasoningProbeError : ''}`;
      const effortTiming = detectEfforts && Number.isFinite(probe?.durationMs) ? ` · 识别额外耗时 ${latencyText(probe.durationMs)}（${probe.attempts} 次请求）` : '';
      setTestResults(current => ({ ...current, [role]: greeting + fallback + effortState + effortTiming }));
    } catch (error) { setTestResults(current => ({ ...current, [role]: (verifyTools ? '工具调用未验证：' : '连接失败：') + errorText(error) })); }
  });
  const testControl = role => {
    const support = connectionCapability(form, role);
    return <div className="model-field">
      <div className="model-actions">
        <button type="button" className="model-small-button" onClick={() => testConnection(role, 'quick')}>
          {working === 'quick-' + role ? <LoaderCircle size={15} className="spin" /> : <Zap size={15} />}快速测试连接
        </button>
        <button type="button" className="model-small-button" aria-label={'测试' + labelForMode(role) + '连接并识别档位'} onClick={() => testConnection(role, 'effort')}>
          {working === 'effort-' + role && <LoaderCircle size={15} className="spin" />}测试连接并识别档位
        </button>
        <button type="button" className="model-small-button" onClick={() => testConnection(role, 'tools')}>
          {working === 'tools-' + role && <LoaderCircle size={15} className="spin" />}验证工具调用
        </button>
        <button type="button" className="model-small-button" onClick={() => probeNetwork(role)}>
          {working === 'network-' + role && <LoaderCircle size={15} className="spin" />}探测网络
        </button>
      </div>
      <p className="model-field-hint" role="status">{testResults[role] || (support.supported === false ? '此模型不支持推理强度，已隐藏该选项。' : support.efforts.length ? `可用推理强度：${support.efforts.join('、')}${support.complete ? '' : '（已验证）'}。` : '推理档位尚未确认，当前使用服务默认。')}</p>
      <p className="model-field-hint">日常使用快速测试：只发短问候，不扫描档位。网络探测只发不带密钥的 HEAD 请求；收到 HTTP 响应不代表模型或档位可用。</p>
    </div>;
  };
  const saveRole = role => {
    if (working || busy) return;
    act('save-' + role, async () => {
      const latest = await window.scodex.getModelConnection();
      const sourceField = modeDefinitions.modeField(role, 'credentialMode');
      const key = form[sourceField] ? '' : ({ main: apiKey, subagent: subagentApiKey, advisor: advisorApiKey, ...extraKeys }[role] || '');
      const saved = await window.scodex.saveModelConnection(roleSavePayload(latest, form, role, key));
      for (const field of [...roleFields(role), roleKey(role)]) dirtyFields.current.delete(field);
      setForm(current => mergeConnectionDraft(current, saved, dirtyFields.current));
      if (role === 'main') { setApiKey(''); setVisibleKey(false); }
      else if (role === 'subagent') { setSubagentApiKey(''); setVisibleSubagentKey(false); }
      else if (role === 'advisor') setAdvisorApiKey('');
      else setExtraKeys(current => ({ ...current, [role]: '' }));
      setDirty(dirtyFields.current.size > 0); onSaved(saved);
      setMessage({ text: labelForMode(role) + '配置和密钥已单独保存，其他未保存输入已保留。' });
    });
  };
  const addModel = () => { const id = manualModel.trim(); if (!id || /[\s\x00-\x1f\x7f]/.test(id)) { setMessage({ error: true, text: '请填写不含空格或控制字符的模型 ID。' }); return; } if (form.models.length >= 500) { setMessage({ error: true, text: '模型列表最多保存 500 项。' }); return; } update({ models: [...new Set([...form.models, id])] }); setManualModel(''); setManualOpen(false); };
  const addSubagentModel = () => { const id = subagentManualModel.trim(); const models = form.subagentModels || form.models || []; if (!id || /[\s\x00-\x1f\x7f]/.test(id)) { setMessage({ error: true, text: '请填写不含空格或控制字符的模型2 ID。' }); return; } if (models.length >= 500) { setMessage({ error: true, text: '模型2列表最多保存 500 项。' }); return; } update({ subagentModels: [...new Set([...models, id])] }); setSubagentManualModel(''); setSubagentManualOpen(false); };
  const addressTestKey = address => address === form.baseUrl
    && (!draftKeyOrigin.current || addressOrigin(address) === draftKeyOrigin.current) ? apiKey : '';
  const testAddress = address => act(address, async () => {
    try {
      const result = await window.scodex.fetchModels({ ...payload(), apiKey: addressTestKey(address), baseUrl: address, addresses: [address] });
      setSpeeds(current => ({ ...current, [address]: latencyText(result.latencyMs) }));
    } catch (error) {
      setSpeeds(current => ({ ...current, [address]: '连接失败' }));
      throw error;
    }
  });
  const benchmarkEffort = form.reasoningEffort || '';
  const runChatBenchmark = address => act('benchmark:' + address, async () => {
    setBenchmarks(current => ({ ...current, [address]: null }));
    const result = await window.scodex.benchmarkModelChat({
      address, baseUrl: form.baseUrl, model: form.model, reasoningEffort: benchmarkEffort, apiKey: addressTestKey(address),
    });
    setBenchmarks(current => ({ ...current, [address]: result }));
  });
  const runApiChannelBenchmark = address => act('channel-benchmark:' + address, async () => {
    if (apiKey.trim()) throw new Error('请先保存模型1的 API Key，再测速并自动选择通道。');
    setChannelBenchmark(null);
    const result = await window.scodex.benchmarkModelChannels({ address, model: form.model, reasoningEffort: benchmarkEffort });
    if (result.winningProtocol && result.selectedProtocol === result.winningProtocol && result.connection) {
      dirtyFields.current.delete(modeDefinitions.modeField('main', 'apiProtocol'));
      setForm(current => mergeConnectionDraft(current, result.connection, dirtyFields.current));
      setDirty(dirtyFields.current.size > 0);
      onSaved(result.connection);
    }
    setChannelBenchmark(result);
  });
  const compareArchitecture = () => act('architecture-benchmark', async () => {
    if (dirtyFields.current.size) throw new Error('请先保存模型配置，再比较任务。');
    const saved = await window.scodex.benchmarkModelArchitecture();
    setForm(current => mergeConnectionDraft(current, saved, dirtyFields.current));
    onSaved(saved);
  });
  const disabled = Boolean(working) || busy;
  return <form className="model-connection-form" noValidate onSubmit={save} aria-label="模型服务配置" aria-busy={Boolean(working)}>
    <div className="model-config-tabs" role="tablist" aria-label="模型配置分类">{tabs.map(([id, label], index) => <button key={id} type="button" role="tab" className={id === 'general' || id === 'diagnostics' ? 'model-config-utility-tab' : undefined} id={tabId + '-' + id} aria-controls={tabId + '-panel-' + id} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} disabled={Boolean(working)} onClick={() => setTab(id)} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      setTab(tabs[next][0]); event.currentTarget.parentElement.children[next].focus();
    }}>{label}</button>)}</div>
    <fieldset disabled={Boolean(working)}>
      <section className="model-config-panel" role="tabpanel" id={tabId + '-panel-main'} aria-labelledby={tabId + '-main'} hidden={tab !== 'main'}>
      <div className="model-config-intro"><h3>模型1</h3></div>
      <details className="model-config-details"><summary>服务信息</summary>
      <div className="model-name-row">
        <div className="model-field"><label htmlFor="model-service-name">名称<span className="model-required">*</span></label><div className="model-name-input"><span className="model-service-avatar" aria-hidden="true">{(form.name.match(/[A-Za-z0-9]/g)?.slice(0, 2).join('') || form.name.slice(0, 1)).toUpperCase()}</span><input id="model-service-name" required value={form.name} maxLength={80} onChange={(event) => update({ name: event.target.value })} /></div></div>
        <div className="model-field"><label htmlFor="model-service-note">备注</label><input id="model-service-note" value={form.note} maxLength={500} placeholder="例如：公司专用账号" onChange={(event) => update({ note: event.target.value })} /></div>
      </div>
      <div className="model-field"><label htmlFor="model-website">官网链接</label><input id="model-website" type="url" value={form.website} placeholder="https://example.com" spellCheck={false} onChange={(event) => update({ website: event.target.value })} /></div>
      </details>
      <div className="model-field"><label htmlFor="model-api-key">API Key<span className="model-required">*</span>{form.hasCredential && <span className="model-key-state"><Check size={13} />已配置</span>}</label><div className="model-key-input"><input id="model-api-key" disabled={Boolean(form.credentialMode)} type={visibleKey ? 'text' : 'password'} value={apiKey} autoComplete="new-password" spellCheck={false} maxLength={8192} placeholder={form.hasCredential ? '•••••••••••••••••••••••• · 已保存，留空沿用' : '输入 API Key'} onChange={(event) => { draftKeyOrigin.current = addressOrigin(form.baseUrl); setApiKey(event.target.value); markDirty('apiKey'); }} /><button type="button" className="model-icon-button" aria-label={visibleKey ? '隐藏新输入的密钥' : '显示新输入的密钥'} title={visibleKey ? '隐藏密钥' : '查看本次输入'} onClick={() => setVisibleKey(!visibleKey)}>{visibleKey ? <EyeOff size={17} /> : <Eye size={17} />}</button><button type="button" className="model-small-button model-role-save" disabled={disabled} onClick={() => saveRole('main')}><Save size={15} />保存模型1</button></div></div>
      <div className="model-field"><div className="model-field-heading"><label htmlFor="model-base-url">API 请求地址<span className="model-required">*</span><Help text="支持 OpenAI 兼容服务；根地址会补上 /v1，也可填写自定义 API 前缀。" /></label><button type="button" className="model-link-button" aria-expanded={addressesOpen} onClick={() => setAddressesOpen(!addressesOpen)}><Zap size={15} />管理与测速</button></div><input id="model-base-url" type="url" required value={form.baseUrl} spellCheck={false} onChange={(event) => update({ baseUrl: event.target.value })} /></div>
      {addressesOpen && <section className="model-address-manager" aria-label="API 地址管理">
        <p>列表测速检查模型目录；聊天测速对每条线路发送 3 次短请求。另可对当前已保存地址比较 Chat Completions 与 Responses，各最多 3 次、交替顺序、最多输出 64 tokens；可能产生 6 次模型用量。</p>
        <p>通道测速使用同一已保存模型、推理强度和凭据，仅完整成功的问候参与比较，并按完整响应耗时中位数选择；完成后只自动保存模型1的 API 协议，不覆盖其他未保存输入。需先保存当前地址、模型与强度。</p>
        <p>当前比较 {form.model || '未选模型'} · {benchmarkEffort || '服务默认强度'}。跨主机请先选中并保存该地址及对应密钥。</p>
        {[...new Set([form.baseUrl, ...form.addresses])].filter(Boolean).map(address => {
          const result = benchmarks[address];
          const running = working === 'benchmark:' + address;
          const matches = result && result.model === form.model && result.reasoningEffort === benchmarkEffort;
          return <div className="model-address-entry" key={address}>
            <div className="model-address-row">
              <label><input type="radio" name="model-address" aria-label={'使用地址 ' + address} checked={form.baseUrl === address} onChange={() => update({ baseUrl: address })} /><span>{address}</span></label>
              <span className="model-latency" role="status">{speeds[address]}</span>
              <button type="button" className="model-small-button" onClick={() => testAddress(address)}>
                {working === address ? <LoaderCircle size={14} className="spin" /> : <Zap size={14} />}列表测速
              </button>
              <button type="button" className="model-small-button" disabled={busy || !form.model} aria-label={'聊天测速 ' + address} onClick={() => runChatBenchmark(address)}>
                {running && <LoaderCircle size={14} className="spin" />}聊天测速
              </button>
              {address === form.baseUrl && <button type="button" className="model-small-button" disabled={busy || !form.model} title="比较 Chat Completions 与 Responses，并自动保存最快的 API 协议" aria-label={'API 通道测速 ' + address} onClick={() => runApiChannelBenchmark(address)}>
                {working === 'channel-benchmark:' + address ? <LoaderCircle size={14} className="spin" /> : <Zap size={14} />}通道测速并自动保存
              </button>}
              {address !== form.baseUrl && <button type="button" className="model-icon-button" aria-label={'移除地址 ' + address} onClick={() => {
                setBenchmarks(current => { const next = { ...current }; delete next[address]; return next; });
                update({ addresses: form.addresses.filter(item => item !== address) });
              }}><X size={15} /></button>}
            </div>
            <div className="model-benchmark-result" role="status">{running ? '正在发送 3 次短请求…' : matches ? <ChatBenchmarkResult result={result} /> : null}
              {address === form.baseUrl && channelBenchmark?.address === address && <ApiChannelBenchmarkResult result={channelBenchmark} />}
            </div>
          </div>;
        })}
        <div className="model-inline-add">
          <input aria-label="新增 API 地址" placeholder="https://api.example.com/v1" value={newAddress} onChange={event => setNewAddress(event.target.value)} />
          <button type="button" className="model-small-button" disabled={!newAddress.trim() || form.addresses.length >= 20} onClick={() => {
            update({ addresses: [...new Set([...form.addresses, newAddress.trim()])] }); setNewAddress('');
          }}><Plus size={15} />添加地址</button>
        </div>
      </section>}
      <div className="model-field"><div className="model-field-heading"><label>模型列表<Help text="从服务获取模型，或填写提供方给出的完整模型 ID。列表不代表每个模型都支持相同能力。" /></label><div className="model-actions"><button type="button" className="model-small-button" onClick={() => fetchList()}>{working === 'models' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}获取模型列表</button><button type="button" className="model-small-button" aria-expanded={manualOpen} onClick={() => setManualOpen(!manualOpen)}><Plus size={15} />手动添加</button></div></div><p className="model-field-hint">保存后立即生效，无需重启 Scodex。</p>
        {manualOpen && <div className="model-inline-add"><input autoFocus aria-label="手动添加模型 ID" placeholder="输入模型 ID，例如 gpt-6.1-sol" value={manualModel} onChange={(event) => setManualModel(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addModel(); } }} /><button type="button" className="model-small-button" disabled={!manualModel.trim()} onClick={addModel}>添加</button><button type="button" className="model-icon-button" aria-label="取消添加模型" onClick={() => setManualOpen(false)}><X size={17} /></button></div>}
        <div className="model-list" aria-label="已添加的模型">{form.models.map((model) => <span className="model-chip" key={model}>{model}<button type="button" aria-label={'移除模型 ' + model} title={model === form.model || model === form.subagentModel ? '先更换正在使用的模型' : '移除模型'} disabled={model === form.model || model === form.subagentModel} onClick={() => update({ models: form.models.filter((item) => item !== model) })}><X size={13} /></button></span>)}</div>
      </div>
      <div className="model-field"><label htmlFor="model-default">模型1<Help text="用于主聊天。默认强度表示不向服务发送 reasoning_effort 参数；显式强度需模型支持。" /></label><div className="model-and-effort"><select id="model-default" required value={form.model} onChange={(event) => update({ model: event.target.value })}>{form.models.map((model) => <option key={model} value={model}>{model}</option>)}</select><EffortPicker capability={connectionCapability(form)} label="模型1推理强度" value={form.reasoningEffort} onChange={(value) => update({ reasoningEffort: value })} /></div></div>
      {testControl('main')}
      <details className="model-config-details"><summary>执行通道与上下文</summary>
      <ModelApiChannelFields mode="main" form={form} connection={connection} update={update} onCredentialSourceChange={() => { setApiKey(''); markDirty('apiKey'); }} />
      <div className="model-field"><label htmlFor="model-tool-protocol">任务执行通道</label><select id="model-tool-protocol" aria-label="任务执行通道" value={form.toolProtocol || 'auto'} onChange={(event) => update({ toolProtocol: event.target.value })}><option value="auto">自动适配（推荐）</option><option value="native">原生工具优先</option><option value="json">中转兼容</option></select><p className="model-field-hint">六个模型共用通道。原生工具明确不兼容且尚未执行工具时自动切换兼容 JSON；系统网络和直连在连接或网关故障时自动切换，保留已完成操作。</p></div>
      <div className="model-field"><label htmlFor="model-context-window">模型1上下文窗口（tokens）</label><input id="model-context-window" type="number" min="1" step="1" placeholder="留空使用 Codex 默认窗口" value={form.contextWindowTokens || ''} onChange={event => update({ contextWindowTokens: Number(event.target.value) || 0 })} /><p className="model-field-hint">留空使用可取得的模型默认窗口。设置窗口会影响自动压缩阈值，完整聊天记录仍可查看。</p></div>
      </details></section>
      <section className="model-config-panel model-subagent-section" role="tabpanel" id={tabId + '-panel-subagent'} aria-labelledby={tabId + '-subagent'} hidden={tab !== 'subagent'} aria-label="模型2服务配置">
        <div className="model-subagent-heading"><div><h2>模型2服务</h2><p>探索与分工执行，可配置独立服务和密钥。</p></div><span className={savedSubagentCredential ? 'model-key-state' : 'model-subagent-fallback'}>{savedSubagentCredential ? <><Check size={13} />已配置模型2凭据</> : separateSubagentService ? '不同地址需要独立凭据' : '未单独配置时跟随模型1凭据'}</span></div>
        <div className="model-field"><label htmlFor="model-subagent-base-url">模型2 API 请求地址<Help text="模型2可使用不同的 OpenAI 兼容服务；更换地址后应填写对应的独立 API Key。" /></label><input id="model-subagent-base-url" type="url" required value={form.subagentBaseUrl || form.baseUrl} spellCheck={false} onChange={(event) => update({ subagentBaseUrl: event.target.value })} /></div>
        <div className="model-field"><label htmlFor="model-subagent-api-key">模型2 API Key{savedSubagentCredential && <span className="model-key-state"><Check size={13} />已配置</span>}</label><div className="model-key-input"><input id="model-subagent-api-key" disabled={Boolean(form.subagentCredentialMode)} type={visibleSubagentKey ? 'text' : 'password'} value={subagentApiKey} autoComplete="new-password" spellCheck={false} maxLength={8192} placeholder={savedSubagentCredential ? '•••••••••••••••••••••••• · 已保存，留空沿用' : separateSubagentService ? '输入此地址的独立 API Key' : '输入独立模型2 API Key；留空跟随模型1'} onChange={(event) => { setSubagentApiKey(event.target.value); markDirty('subagentApiKey'); }} /><button type="button" className="model-icon-button" aria-label={visibleSubagentKey ? '隐藏模型2密钥' : '显示模型2密钥'} title={visibleSubagentKey ? '隐藏密钥' : '查看本次输入'} onClick={() => setVisibleSubagentKey(!visibleSubagentKey)}>{visibleSubagentKey ? <EyeOff size={17} /> : <Eye size={17} />}</button><button type="button" className="model-small-button model-role-save" disabled={disabled} onClick={() => saveRole('subagent')}><Save size={15} />保存模型2</button></div></div>
        <div className="model-field"><div className="model-field-heading"><label>模型2列表<Help text="模型1通过 subagent_start 分配任务时使用此列表中的默认模型2。" /></label><div className="model-actions"><button type="button" className="model-small-button" onClick={() => fetchList('subagent')}>{working === 'subagent-models' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}获取模型2列表</button><button type="button" className="model-small-button" aria-expanded={subagentManualOpen} onClick={() => setSubagentManualOpen(!subagentManualOpen)}><Plus size={15} />手动添加</button></div></div>
          {subagentManualOpen && <div className="model-inline-add"><input autoFocus aria-label="手动添加模型2 ID" placeholder="输入模型2 ID，例如 claude-sonnet-5" value={subagentManualModel} onChange={(event) => setSubagentManualModel(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addSubagentModel(); } }} /><button type="button" className="model-small-button" disabled={!subagentManualModel.trim()} onClick={addSubagentModel}>添加</button><button type="button" className="model-icon-button" aria-label="取消添加模型2" onClick={() => setSubagentManualOpen(false)}><X size={17} /></button></div>}
          <div className="model-list" aria-label="已添加的模型2">{(form.subagentModels || form.models || []).map((model) => <span className="model-chip" key={model}>{model}<button type="button" aria-label={'移除模型2 ' + model} title={model === form.subagentModel ? '先更换正在使用的模型2' : '移除模型2'} disabled={model === form.subagentModel} onClick={() => update({ subagentModels: (form.subagentModels || form.models).filter((item) => item !== model) })}><X size={13} /></button></span>)}</div>
        </div>
        <div className="model-field"><label htmlFor="model-subagent">默认模型2<Help text="模型1分配子任务时使用；同地址留空可跟随模型1，不同地址须选择模型2。" /></label><div className="model-and-effort"><select id="model-subagent" value={form.subagentModel || ''} onChange={(event) => update({ subagentModel: event.target.value })}><option value="" disabled={separateSubagentService}>{separateSubagentService ? '请选择模型2' : '跟随模型1'}</option>{(form.subagentModels || form.models || []).map((model) => <option key={model} value={model}>{model}</option>)}</select><EffortPicker capability={connectionCapability(form, 'subagent')} label="模型2推理强度" value={form.subagentReasoningEffort} onChange={(value) => update({ subagentReasoningEffort: value })} /></div></div>
      {testControl('subagent')}
        <details className="model-config-details"><summary>执行通道与上下文</summary>
        <ModelApiChannelFields mode="subagent" form={form} connection={connection} update={update} onCredentialSourceChange={() => { setSubagentApiKey(''); markDirty('subagentApiKey'); }} />
        <div className="model-field"><label htmlFor="model-subagent-tool-protocol">模型2任务执行通道</label><select id="model-subagent-tool-protocol" value={form.subagentToolProtocol || ''} onChange={(event) => update({ subagentToolProtocol: event.target.value })}><option value="">跟随模型1</option><option value="auto">自动适配（推荐）</option><option value="native">原生工具优先</option><option value="json">中转兼容</option></select></div>
        <div className="model-field"><label htmlFor="model-subagent-context-window">模型2上下文窗口（tokens）</label><input id="model-subagent-context-window" type="number" min="1" step="1" placeholder="留空使用 Codex 默认窗口" value={form.subagentContextWindowTokens || ''} onChange={event => update({ subagentContextWindowTokens: Number(event.target.value) || 0 })} /><p className="model-field-hint">填写模型2服务公布的实际容量，或留空使用 Codex 模型默认窗口。</p></div>
        </details>
      </section>
      <section className="model-config-panel" role="tabpanel" id={tabId + '-panel-advisor'} aria-labelledby={tabId + '-advisor'} hidden={tab !== 'advisor'}>
      <ModelTeamSettings section="advisor" form={form} connection={connection} update={update} apiKey={advisorApiKey} onApiKeyChange={value => { setAdvisorApiKey(value); markDirty('advisorApiKey'); }} onSave={() => saveRole('advisor')} saveDisabled={disabled} onFetch={() => fetchList('advisor')} working={working} EffortPicker={EffortPicker} capability={connectionCapability(form, 'advisor')} />
      {testControl('advisor')}
      </section>
      {EXTRA_MODES.map(mode => <section key={mode.id} className="model-config-panel" role="tabpanel" id={tabId + '-panel-' + mode.id} aria-labelledby={tabId + '-' + mode.id} hidden={tab !== mode.id}>
        <ModelChannelSettings mode={mode} form={form} connection={connection} update={update} apiKey={extraKeys[mode.id] || ''} onApiKeyChange={value => { setExtraKeys(current => ({ ...current, [mode.id]: value })); markDirty(mode.id + 'ApiKey'); }} onSave={() => saveRole(mode.id)} disabled={disabled} onFetch={() => fetchList(mode.id)} working={working} EffortPicker={EffortPicker} capability={connectionCapability(form, mode.id)} />
        {testControl(mode.id)}
      </section>)}
      <section className="model-config-panel" role="tabpanel" id={tabId + '-panel-routing'} aria-labelledby={tabId + '-routing'} hidden={tab !== 'routing'}>
      <ModelTeamSettings section="routing" form={form} update={update} />
      <ArchitectureRoutingSettings form={form} update={update} working={working === 'architecture-benchmark'}
        disabled={disabled || dirty} onCompare={compareArchitecture} />
      </section>
      <section className="model-config-panel" role="tabpanel" id={tabId + '-panel-general'} aria-labelledby={tabId + '-general'} hidden={tab !== 'general'}>
      <div className="model-config-intro"><h3>通用设置</h3></div>
      <p className="model-field-hint">六个模型共用自动通道机制：连接或网关故障切换系统网络／直连；原生工具明确不兼容时改用兼容 JSON。推理选项按所选模型和服务自动适配。</p>
      <div className="model-name-row"><div className="model-field"><label htmlFor="model-retry">临时服务错误重试</label><input id="model-retry" type="number" min="0" step="1" placeholder="留空或填 0 表示不重试" value={form.retryLimit ?? ''} onChange={event => update({ retryLimit: event.target.value === '' ? 0 : Math.max(0, Number(event.target.value) || 0) })} /><p className="model-field-hint">候选阶段按「同题尝试次数」计。单次请求可按设置重试 HTTP 429/502/503/504。HTTP 524 单独处理，有可安全压缩的旧历史时尝试缩短请求并接续一次。</p></div><div className="model-field"><label htmlFor="model-token-limit">单次输出 token 上限</label><input id="model-token-limit" type="number" min="128" step="1" placeholder="留空由服务决定" value={form.maxOutputTokens || ''} onChange={event => update({ maxOutputTokens: Number(event.target.value) || 0 })} /></div></div>
      <div className="model-field"><label><input type="checkbox" checked={Boolean(form.reportUsage)} onChange={event => update({ reportUsage: event.target.checked })} />请求服务返回流式 token 用量</label><p className="model-field-hint">服务须支持 stream_options；不支持时关闭。未返回的用量显示为未知，不估算账单。</p></div>
      <div className="model-field"><label htmlFor="model-image">图像生成模型 ID</label><input id="model-image" value={form.imageModel || ''} placeholder="可选，须支持 images/generations" onChange={event => update({ imageModel: event.target.value })} /><p className="model-field-hint">仅配置独立图像模型时开放生成工具，文字聊天模型不会自动视作图像模型。</p></div>
      </section>
    </fieldset>
    <section className="model-config-panel" role="tabpanel" id={tabId + '-panel-diagnostics'} aria-labelledby={tabId + '-diagnostics'} hidden={tab !== 'diagnostics'}>
    <div className="model-config-intro"><h3>用量与诊断</h3><p>查看实际请求状态和用量；未返回的用量显示为未知。</p></div>
    {usage && <section className="model-address-manager" aria-label="模型用量与诊断"><strong>最近 {usage.requests} 次请求 · 成功 {usage.succeeded}</strong><p>输入 {usage.inputTokens.toLocaleString()} / 输出 {usage.outputTokens.toLocaleString()} tokens；{usage.unknownUsage} 次用量未知。保留最近 1,000 次，不包含提示词或密钥。</p><details><summary>最近请求</summary>{usage.records.map((record, index) => <p key={index}>{MODEL_MODES.find(mode => mode.role === record.role)?.label || '模型1'}{record.stage ? ' · ' + ({ plan: '计划确认', 'repeated-error': '重复错误', completion: '完成核验', 'independent-work': '只读候选', 'candidate-scoring': '候选评分', 'implementation-review': '归属复审', 'owner-takeover': '负责人接手' })[record.stage] : ''} · {record.model}{record.requestKind === 'compact' ? ' · 上下文压缩' : ''} · {record.status === 'succeeded' ? '成功' : record.status === 'cancelled' ? '已停止' : '失败'} · {record.durationMs} ms · {requestOutcome(record)} · 本地准备 {latencyText(record.preparationMs)} · 响应头 {latencyText(record.responseHeadersMs)} · 首个模型内容 {latencyText(record.firstTokenMs)} · 首段正文 {latencyText(record.firstVisibleTextMs)} · 工具首包 {latencyText(record.firstToolCallMs)} · {tokenDetails(record.usage)}</p>)}</details></section>}
    {!usage && <p className="model-field-hint">暂无请求记录。</p>}
    </section>
    {(message || form.error) && <div className={'model-message ' + (message?.error || form.error ? 'error' : '')} role={message?.error || form.error ? 'alert' : 'status'}>{message?.text || form.error}</div>}
    <footer className="model-form-footer"><span>{busy ? '正在更新本机存储' : dirty ? '有未保存的修改' : form.credentialSource || '密钥使用 Windows 用户加密保存'}</span><button type="submit" className="model-save-button" disabled={disabled || !dirty || Boolean(form.error)}>{working === 'save' ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}保存配置</button></footer>
  </form>;
}
