import React, { useState } from 'react';

const fields = { id: '技能标识', name: '名称', displayName: '显示名', description: '用途', shortDescription: '简述' };
const lines = value => value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);

export function SkillMatchPanel({ skillId }) {
  const [positive, setPositive] = useState('');
  const [negative, setNegative] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const evaluate = async event => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setResult(null); setError('');
    try { setResult(await window.scodex.evaluateSkillMatches({ skillId, positive: lines(positive), negative: lines(negative) })); }
    catch (err) { setError(String(err.message || err).replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '')); }
    finally { setBusy(false); }
  };
  return <details className="skill-match-panel">
    <summary>匹配评测</summary>
    <p>每行填一条测试请求。此评测使用当前自动搜索的候选和规则，在本机计算排名。用例不发送给模型。</p>
    <form onSubmit={evaluate}>
      <label>应匹配的请求<textarea value={positive} rows={3} maxLength={4020} disabled={busy} onChange={event => { setPositive(event.target.value); setResult(null); }} /></label>
      <label>不应匹配的请求<textarea value={negative} rows={3} maxLength={4020} disabled={busy} onChange={event => { setNegative(event.target.value); setResult(null); }} /></label>
      <button className="secondary-button" disabled={busy || !positive.trim() && !negative.trim()}>{busy ? '评测中…' : '运行匹配评测'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <div aria-label="技能匹配评测结果">
      <p role="status">正例首位 {result.positiveTop1}/{result.positiveTotal} · 前三 {result.positiveTop3}/{result.positiveTotal} · 反例误入前三 {result.falsePositives}/{result.negativeTotal}</p>
      <ul>{result.cases.map((row, index) => <li key={index}>
        <details><summary>{row.passed ? '通过' : '未通过'} · {row.shouldMatch ? '正例' : '反例'} · {row.query}</summary>
          {row.candidates.length ? <ol>{row.candidates.map(candidate => <li key={candidate.id}>
            <strong>{candidate.name}</strong>{candidate.source && ` · ${candidate.source}`} · {candidate.score} 分
            <small>{candidate.reasons.map(reason => `${fields[reason.field]}${reason.exact ? '完全一致' : reason.phrase ? '包含完整词组' : '命中'}${reason.terms.length ? '（' + reason.terms.join('、') + '）' : ''}`).join('，')}</small>
          </li>)}</ol> : <p>没有可自动匹配的技能。</p>}
        </details>
      </li>)}</ul>
    </div>}
  </details>;
}
