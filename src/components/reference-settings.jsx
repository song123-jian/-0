import React, { useEffect, useState } from 'react';
import { applyReferenceIntegration } from '../../electron/reference-application.mjs';

const labels = { browserCdpEnabled: '完整网页调试访问', browserApprovalMode: '浏览器操作审批', browserAskBeforeDownload: '下载前询问', browserAiEnabled: 'AI 网页操作', computerControlEnabled: '电脑操控', computerAccentColor: '操控提示颜色', computerLocale: '操控提示语言', codexReferenceDirectory: '技能来源目录', approvalPolicy: '审批策略', sandboxMode: '文件访问范围', webSearch: '网页搜索', outputDetail: '回复详细程度', reasoningSummary: '推理摘要', defaultReasoningEffort: '默认推理强度', availableReasoningEfforts: '可用推理强度' };
const choices = { true: '开启', false: '关闭', never_ask: '遵循项目权限，不额外询问', always_ask: '每次询问', never: '从不询问', 'on-request': '按需询问', 'danger-full-access': '完整访问', 'workspace-write': '工作区写入', 'read-only': '只读', live: '实时搜索', cached: '缓存搜索', indexed: '索引搜索', disabled: '停用', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最大', ultra: '最高', auto: '自动', concise: '简洁', detailed: '详细', none: '关闭', 'zh-CN': '简体中文', 'en-US': '英语' };
const display = value => Array.isArray(value) ? value.map(item => choices[String(item)] || String(item)).join('、') : choices[String(value)] || String(value);
const ruleScope = { 'codex-personal': '现有个人规则', personal: 'Scodex 个人规则', ancestor: '项目上级规则', project: '当前项目规则', path: '目标路径规则', directory: '子目录规则' };
const ruleReason = { excluded: '命中排除路径', unmatched: '路径未命中', shadowed: '被同目录 AGENTS.override.md 覆盖', empty: '文件内容为空' };

export function ReferenceSettings({ category, projectId, preferences, onPreference, onAgentSetting, onIntegrationUpdate, onRefreshSkills, busy }) {
  const [root, setRoot] = useState(preferences.codexReferenceDirectory || 'E:\\GDP\\.codex');
  const [snapshot, setSnapshot] = useState(null);
  const [working, setWorking] = useState(false);
  const [rulePreview, setRulePreview] = useState(null);
  const [ruleTarget, setRuleTarget] = useState('');
  const [ruleDirectory, setRuleDirectory] = useState(false);
  const [projectSources, setProjectSources] = useState(null);
  useEffect(() => {
    let current = true;
    setProjectSources(null);
    if (category === 'skills' && projectId) window.scodex.projectSkillSources(projectId)
      .then(rows => { if (current) setProjectSources({ projectId, rows }); })
      .catch(() => { if (current) setProjectSources({ projectId, rows: [], error: true }); });
    return () => { current = false; };
  }, [category, projectId]);
  const [feedback, setFeedback] = useState('');
  const run = async operation => { setWorking(true); setFeedback(''); try { await operation(); } catch (error) { setFeedback(String(error.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); } finally { setWorking(false); } };
  const read = async () => { const result = await window.scodex.readReferenceSettings(root); setSnapshot(result); setRoot(result.root); return result; };
  const apply = () => run(async () => {
    const result = await read(); const values = result.categories[category];
    if (!values || !Object.keys(values).length) throw Error('参考目录没有此项的兼容配置。');
    if (category === 'browser' || category === 'computer') {
      const feedback = await applyReferenceIntegration(category, values, {
        saveIntegration: update => onIntegrationUpdate(update, { referenceRoot: result.root, withStatus: true }),
        savePreferences: onPreference, followsTheme: preferences.computerFollowTheme !== false,
      });
      setFeedback(feedback);
      return;
    }
    if (category === 'agent') { if (!await onAgentSetting(values, 'workspace')) throw Error('配置保存失败。'); }
    else if (!await onPreference(values)) throw Error('设置保存失败。');
    if (category === 'skills') {
      try { await onRefreshSkills(); }
      catch { setFeedback('参考目录已保存，技能列表尚未刷新。请重新打开技能设置。'); return; }
    }
    setFeedback('已应用参考配置。原目录保持只读。');
  });
  return <section className="settings-section reference-settings" aria-label="Codex 参考配置">
    <h2>Codex 参考配置</h2><p>读取本机 .codex 中此项的兼容设置；不会导入个人 AGENTS.md、密钥或聊天记录。</p>
    <label>参考目录<input aria-label="Codex 参考目录" value={root} onChange={event => { setRoot(event.target.value); setSnapshot(null); }} disabled={working} /></label>
    <div className="integration-actions"><button type="button" className="secondary-button" disabled={working} onClick={() => run(read)}>读取参考配置</button><button type="button" className="primary-button" disabled={working || busy} onClick={apply}>应用此项配置</button></div>
    {snapshot && <><dl>{Object.entries(snapshot.categories[category] || {}).map(([key, value]) => <React.Fragment key={key}><dt>{labels[key] || key}</dt><dd>{display(value)}</dd></React.Fragment>)}</dl>{!Object.keys(snapshot.categories[category] || {}).length && <p>此目录没有当前分类的兼容配置。</p>}</>}
    {category === 'skills' && <div className="settings-section">
      <h3>项目专属技能目录</h3>
      <p>登记只影响当前项目，不安装技能，也不允许它自行运行脚本。输入框添加的目录默认只用于当轮。</p>
      {!projectId ? <p>请先打开一个项目。</p> : <>
        <button type="button" className="secondary-button" disabled={working || busy} onClick={() => run(async () => {
          const rows = await window.scodex.updateProjectSkillSources({ projectId });
          if (rows === null) return;
          setProjectSources({ projectId, rows }); await onRefreshSkills();
          setFeedback('已登记到当前项目。');
        })}>登记当前项目的技能文件夹</button>
        {projectSources?.projectId === projectId && (projectSources.error ? <p>未能查看目录，请重新打开技能设置。</p> : <ul>{projectSources.rows.map(directory => <li key={directory}>
          <details><summary>查看登记目录</summary><code>{directory}</code></details>
          <button type="button" className="secondary-button" disabled={working || busy} onClick={() => run(async () => {
            const rows = await window.scodex.updateProjectSkillSources({ projectId, remove: directory });
            setProjectSources({ projectId, rows }); await onRefreshSkills();
            setFeedback('已从当前项目取消登记，未删除本机文件。');
          })}>取消登记</button>
        </li>)}</ul>)}
      </>}
    </div>}
    {category === 'agent' && <div className="settings-section">
      <h3>现有个人规则</h3>
      <p>仅在显式启用后作为任务指引读取。规则依次按个人、项目、匹配的路径规则和子目录应用。规则无法扩大本轮授权。</p>
      <div className="integration-actions">
        <button type="button" className="secondary-button" disabled={working || busy} onClick={() => run(async () => {
          const file = await window.scodex.choosePersonalRules();
          if (!file) return;
          if (!await onPreference({ codexPersonalRulesFile: file, codexPersonalRulesEnabled: false })) throw Error('未能保存个人规则来源。');
          setRulePreview(null); setFeedback('已选择个人规则，启用后才会用于任务。');
        })}>选择个人规则文件</button>
        <label><input type="checkbox" checked={preferences.codexPersonalRulesEnabled === true} disabled={!preferences.codexPersonalRulesFile || working || busy} onChange={event => {
          const enabled = event.target.checked;
          void run(async () => {
            if (!await onPreference({ codexPersonalRulesEnabled: enabled })) throw Error('未能保存个人规则启用设置。');
            setRulePreview(null); setFeedback(enabled ? '已启用只读个人规则。' : '已停用现有个人规则。');
          });
        }} />在任务中使用个人规则</label>
      </div>
      {preferences.codexPersonalRulesFile && <details><summary>已选文件详情</summary><code>{preferences.codexPersonalRulesFile}</code></details>}
      <h3>规则生效诊断</h3>
      <p>查看目标会采用哪些规则及未生效原因。项目可在 <code>.scodex/rules</code> 下添加带 <code>paths</code> 的 Markdown 规则。</p>
      {projectId && <label>规则诊断目标路径<input value={ruleTarget} disabled={working} placeholder="例如 src/index.js" onChange={event => { setRuleTarget(event.target.value); setRulePreview(null); }} /></label>}
      <div className="integration-actions">
        {projectId && <label><input type="checkbox" checked={ruleDirectory} disabled={working} onChange={event => { setRuleDirectory(event.target.checked); setRulePreview(null); }} />按目录检查</label>}
        <button type="button" className="secondary-button" disabled={working} onClick={() => run(async () => {
          setRulePreview(null);
          const result = await window.scodex.previewEffectiveRules({ target: projectId ? ruleTarget.trim() || '.' : '.', directory: ruleDirectory });
          setRulePreview({ ...result, projectId });
        })}>查看当前生效规则</button>
      </div>
      {rulePreview && rulePreview.projectId === projectId && <div className="rules-preview" aria-label="规则诊断结果">
        <p>目标 <code>{rulePreview.target}</code></p>
        {rulePreview.applied.length ? <ol>{rulePreview.applied.map(({ scope, path, hash, sharedBody, bodySource, matched }) => <li key={path}>
          <details><summary>{ruleScope[scope]}{matched && <> · <code>{matched}</code></>}</summary><code>{path}</code><br /><code>{hash}</code></details>
          {sharedBody && <p>相同正文已合并加载。正文来源 <code>{bodySource}</code></p>}
        </li>)}</ol> : <p>当前没有可用规则。</p>}
        {rulePreview.skipped.length > 0 && <details><summary>{rulePreview.skipped.length} 项规则未生效</summary><ul>{rulePreview.skipped.map(row => <li key={row.path}>
          <code>{row.path}</code> · {ruleReason[row.reason]}{row.excluded && <> · <code>{row.excluded}</code></>}
        </li>)}</ul></details>}
      </div>}
    </div>}
    {feedback && <p role="status">{feedback}</p>}
  </section>;
}
