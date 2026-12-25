import React, { useId, useMemo } from 'react';
import { deliveryProgress, parseDeliveryReport } from '../lib/delivery-report.js';

export function DeliveryReport({ answer, evidence, renderText, artifacts }) {
  const report = useMemo(() => parseDeliveryReport(answer), [answer]);
  const id = useId();
  const progress = deliveryProgress(evidence, answer);
  return <div className="delivery-report" aria-label="交付报告">
    {report ? <>
      {report.preamble && renderText(report.preamble)}
      {report.sections.map(({ title, body, present }, index) => present && <section key={title} className="delivery-report-section" aria-labelledby={`${id}-section-${index}`}>
        <h3 id={`${id}-section-${index}`}>{title}</h3>
        {body && renderText(body)}
        {index === 0 && artifacts}
        {index === 4 && evidence.issues.length > 0 && <ul className="delivery-issues" aria-label="核对提示">
          {evidence.issues.map((issue, i) => <li key={i}>{issue}</li>)}
          {evidence.checks.missing.length > 0 && <li>缺少验证的文件包括 {evidence.checks.missing.join('、')}</li>}
        </ul>}
      </section>)}
    </> : <>
      {answer && renderText(answer)}
      {artifacts}
      {!answer && <p className="delivery-section-empty">本轮未生成最终答复。</p>}
      {evidence.issues.length > 0 && <ul className="delivery-issues" aria-label="核对提示">{evidence.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
    </>}
    {progress.length > 0 && <section className="delivery-report-section delivery-progress" aria-label="已记录的本地进度">
      <h3>已记录的本地进度</h3>
      <ul>{progress.map(line => <li key={line}>{line}</li>)}</ul>
    </section>}
    <section className="delivery-report-section" aria-label="交付状态">
    <h3>交付状态</h3>
    <p className="delivery-status" data-status={evidence.status}>
      <strong>{evidence.label}</strong>
    </p>
    {report?.statusBody && report.statusBody.replace(/^[*_\s]+/u, '').startsWith(evidence.label)
      && renderText(report.statusBody.replace(/^[*_\s]*(?:尚未完成交付|部分交付|交付使用(?:[（(]只读方案[）)])?|待验收)[*_\s。]*/u, '').trim())}
    </section>
    {report?.footer && renderText(report.footer)}
  </div>;
}
