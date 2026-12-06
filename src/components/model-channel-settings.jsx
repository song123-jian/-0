import React, { useState } from 'react';
import { Check, Download, Eye, EyeOff, LoaderCircle, Plus, Save, X } from 'lucide-react';
import modeDefinitions from '../../electron/model-modes.cjs';
import { ModelApiChannelFields } from './model-api-channel-fields.jsx';

const { modeField, credentialField, credentialSourceField } = modeDefinitions;

export function ModelChannelSettings({ mode, form, connection, update, apiKey, onApiKeyChange, onSave, disabled, onFetch, working, EffortPicker, capability }) {
  const [visible, setVisible] = useState(false), [manual, setManual] = useState(''), [manualOpen, setManualOpen] = useState(false), [error, setError] = useState('');
  const field = name => modeField(mode.id, name);
  const models = form[field('models')] || [], selected = form[field('model')] || '';
  const endpoint = form[field('baseUrl')] || form.baseUrl;
  const follows = endpoint === form.baseUrl;
  const source = form[credentialSourceField(mode.id)];
  const saved = form[credentialField(mode.id)] && endpoint === connection?.[field('baseUrl')]
    && (source !== '跟随模型1凭据' || follows && form.baseUrl === connection?.baseUrl);
  const add = () => {
    const id = manual.trim();
    if (!id || /[\s\x00-\x1f\x7f]/.test(id) || models.length >= 500) { setError('请填写不含空格的模型 ID；列表最多 500 项。'); return; }
    update({ [field('models')]: [...new Set([...models, id])] }); setManual(''); setManualOpen(false); setError('');
  };
  return <section className="model-subagent-section" aria-label={mode.label + '服务配置'}>
    <div className="model-subagent-heading"><div><h2>{mode.label}服务</h2><p>通用独立通道，可选择为唯一实施者或参与只读候选与归属复审。</p></div><span className={saved ? 'model-key-state' : 'model-subagent-fallback'}>{saved ? <><Check size={13} />已配置凭据</> : follows ? '同地址可复用模型1凭据' : '不同地址需要独立凭据'}</span></div>
    <div className="model-field"><label htmlFor={mode.id + '-base-url'}>{mode.label} API 请求地址</label><input id={mode.id + '-base-url'} type="url" value={endpoint} spellCheck={false} onChange={event => update({ [field('baseUrl')]: event.target.value })} /></div>
    <div className="model-field"><label htmlFor={mode.id + '-api-key'}>{mode.label} API Key{saved && <span className="model-key-state"><Check size={13} />已配置</span>}</label><div className="model-key-input"><input id={mode.id + '-api-key'} disabled={Boolean(form[field('credentialMode')])} type={visible ? 'text' : 'password'} value={apiKey} autoComplete="new-password" spellCheck={false} maxLength={8192} placeholder={saved ? '已保存，留空沿用' : follows ? '留空使用模型1同地址凭据' : '填写此地址的独立 API Key'} onChange={event => onApiKeyChange(event.target.value)} /><button type="button" className="model-icon-button" aria-label={(visible ? '隐藏' : '显示') + mode.label + '密钥'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button><button type="button" className="model-small-button model-role-save" disabled={disabled} onClick={onSave}><Save size={15} />保存{mode.label}</button></div></div>
    <div className="model-field"><div className="model-field-heading"><label>{mode.label}模型列表</label><div className="model-actions"><button type="button" className="model-small-button" onClick={onFetch}>{working === mode.id + '-models' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}获取{mode.label}列表</button><button type="button" className="model-small-button" aria-expanded={manualOpen} onClick={() => setManualOpen(!manualOpen)}><Plus size={15} />手动添加</button></div></div>
      {manualOpen && <div className="model-inline-add"><input autoFocus aria-label={'手动添加' + mode.label + ' ID'} value={manual} onChange={event => setManual(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} /><button type="button" className="model-small-button" onClick={add}>添加</button><button type="button" className="model-icon-button" aria-label={'取消添加' + mode.label} onClick={() => setManualOpen(false)}><X size={17} /></button></div>}
      {error && <p role="alert">{error}</p>}
      <div className="model-list" aria-label={'已添加的' + mode.label}>{models.map(model => <span className="model-chip" key={model}>{model}<button type="button" aria-label={'移除' + mode.label + ' ' + model} disabled={model === selected} onClick={() => update({ [field('models')]: models.filter(item => item !== model) })}><X size={13} /></button></span>)}</div>
    </div>
    <div className="model-field"><label htmlFor={mode.id + '-model'}>{mode.label}默认模型</label><div className="model-and-effort"><select id={mode.id + '-model'} value={selected} onChange={event => update({ [field('model')]: event.target.value })}><option value="">未配置</option>{models.map(model => <option key={model} value={model}>{model}</option>)}</select><EffortPicker capability={capability} label={mode.label + '推理强度'} value={form[field('reasoningEffort')] || ''} onChange={value => update({ [field('reasoningEffort')]: value })} /></div></div>
    <details className="model-config-details"><summary>执行通道与上下文</summary><ModelApiChannelFields mode={mode.id} form={form} connection={connection} update={update} onCredentialSourceChange={() => onApiKeyChange('')} /><div className="model-field"><label htmlFor={mode.id + '-protocol'}>{mode.label}工具执行通道</label><select id={mode.id + '-protocol'} value={form[field('toolProtocol')] || ''} onChange={event => update({ [field('toolProtocol')]: event.target.value })}><option value="">使用通用默认协议</option><option value="auto">自动适配（推荐）</option><option value="native">原生工具优先</option><option value="json">兼容 JSON</option></select></div><div className="model-field"><label htmlFor={mode.id + '-context'}>{mode.label}上下文窗口（tokens）</label><input id={mode.id + '-context'} type="number" min="1" step="1" value={form[field('contextWindowTokens')] || ''} placeholder="留空按服务反馈自动压缩" onChange={event => update({ [field('contextWindowTokens')]: Number(event.target.value) || 0 })} /></div></details>
  </section>;
}
