import React from 'react';
import definitions from '../../electron/model-modes.cjs';

const CHANNELS = [
  ['chat', 'Chat Completions'],
  ['responses', 'Responses API'],
  ['anthropic', 'Messages API'],
];
const label = mode => definitions.MODEL_MODES.find(item => item.id === mode)?.label || mode;

export function ModelApiChannelFields({ mode, form, connection, update, onCredentialSourceChange }) {
  const protocolField = definitions.modeField(mode, 'apiProtocol');
  const sourceField = definitions.modeField(mode, 'credentialMode');
  const selectedSource = form[sourceField] || '';
  const available = new Set(connection?.availableCredentialModes || []);
  return <div className="model-api-channel-fields">
    <div className="model-field"><label htmlFor={mode + '-api-protocol'}>API 协议</label><select id={mode + '-api-protocol'} value={form[protocolField] || 'chat'} onChange={event => update({ [protocolField]: event.target.value })}>{CHANNELS.map(([value, title]) => <option value={value} key={value}>{title}</option>)}</select><p className="model-field-hint">Responses 服务支持压缩时，自动压缩和手动 /compact 可使用加密续接项。服务须支持所选接口。</p></div>
    <div className="model-field"><label htmlFor={mode + '-credential-mode'}>API 凭据来源</label><select id={mode + '-credential-mode'} value={selectedSource} onChange={event => { update({ [sourceField]: event.target.value }); onCredentialSourceChange?.(); }}><option value="">本模式的独立凭据（同地址时兼容跟随模型1）</option>{definitions.MODEL_MODES.filter(item => item.id !== mode).map(item => <option value={item.id} key={item.id}>{item.label} · {available.has(item.id) ? '已保存' : '尚无独立凭据'}</option>)}</select><p className="model-field-hint">来源模式和当前模式的服务根地址必须完全一致；只引用 Windows 加密凭据，不复制或回显密钥。不同地址不共享。{selectedSource ? '当前引用 ' + label(selectedSource) + '。' : ''}</p></div>
  </div>;
}
