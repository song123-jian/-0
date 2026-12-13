import React from 'react';
import { LoaderCircle } from 'lucide-react';
import modeDefinitions from '../../electron/model-modes.cjs';
import routing from '../../electron/architecture-routing.cjs';

const { MODEL_MODES, labelForMode, modeField } = modeDefinitions;
const { ARCHITECTURE_NAMES, ARCHITECTURE_OPTIONS, architectureProfiles } = routing;
const resumeLabel = { passed: '完成原任务', failed: '续接后未通过', 'no-tool': '未建立断点', unavailable: '未取得断点' };
const latency = value => Number.isFinite(value) ? value + ' ms' : '—';

function ResponseTiming({ sample }) {
  if (!sample?.delivery) return '—';
  const delivery = { stream: '流式', buffered: '整段', 'single-chunk': '单段' }[sample.delivery];
  return <>{delivery} · {latency(sample.firstTextMs)} / {latency(sample.durationMs)}
    {Number.isFinite(sample.charsPerSecond) && <> · {sample.charsPerSecond} 字符/秒</>}</>;
}

export function ArchitectureRoutingSettings({ form, update, disabled, working, onCompare }) {
  const profiles = architectureProfiles(form, { requireCredential: false });
  const usable = architectureProfiles(form);
  const results = form.architectureBenchmark?.entries || [];
  const changeArchitecture = (profile, type) => {
    const assignments = { ...form.modelArchitectures };
    if (type === 'current') delete assignments[profile.mode];
    else assignments[profile.mode] = { type, model: profile.model, baseUrl: form[modeField(profile.mode, 'baseUrl')] };
    update({ modelArchitectures: assignments });
  };
  return <section className="model-address-manager" aria-labelledby="architecture-settings-title">
    <h3 id="architecture-settings-title">模型架构与任务对比</h3>
    <p>编码和工具任务优先使用 Decoder-Only。带原文的纯文本翻译、摘要优先使用 Encoder-Decoder。自动选路会使用所选路线已保存的模型服务。</p>
    <div className="model-field">
      <label><input type="checkbox" checked={form.architectureRoutingEnabled === true}
        onChange={event => update({ architectureRoutingEnabled: event.target.checked })} />按任务自动选模型</label>
    </div>
    {profiles.map(profile => <div className="model-field" key={profile.mode}>
      <label htmlFor={'architecture-' + profile.mode}>{labelForMode(profile.mode)} · {profile.model} 的任务路线</label>
      <select id={'architecture-' + profile.mode} value={profile.type} onChange={event => changeArchitecture(profile, event.target.value)}>
        {ARCHITECTURE_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </div>)}
    <p>任务对比向每条已保存路线发送相同的代码和摘要样例。代码质量按用例通过数计算。时延从执行开始计到首段可见正文和本次响应结束。多段流式正文显示字符/秒。</p>
    <button type="button" className="model-small-button" disabled={disabled || usable.length < 2} onClick={onCompare}>
      {working && <LoaderCircle size={15} className="spin" />}比较模型任务
    </button>
    <p role="status">{working ? '正在比较已保存模型的工具、续接、代码与响应。'
      : usable.length < 2 ? '保存至少两个启用且已配置凭据的模型后可比较。'
      : results.length ? '上次结果对应当前已保存的模型配置。' : '保存配置后可运行对比。'}</p>
    {results.length > 0 && <div className="model-architecture-results">
      <table aria-label="模型任务对比结果">
        <thead><tr><th scope="col">模型路线</th><th scope="col">工具成功／调用</th><th scope="col">续接</th><th scope="col">代码用例</th>
          <th scope="col">代码响应</th><th scope="col">摘要与响应</th></tr></thead>
        <tbody>{results.map(entry => <tr key={entry.mode}>
          <th scope="row">{MODEL_MODES.find(mode => mode.id === entry.mode)?.label} · {entry.model}<br />{ARCHITECTURE_NAMES[entry.type]}</th>
          <td>{entry.tools.attempted ? entry.tools.succeeded + ' / ' + entry.tools.attempted : '未调用'}</td>
          <td>{resumeLabel[entry.resume] || '—'}</td>
          <td>{entry.code.passed} / {entry.code.total}</td>
          <td><ResponseTiming sample={entry.code} /></td>
          <td>{entry.text.passed ? '符合要求' : '未通过'}<br /><ResponseTiming sample={entry.text} /></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
