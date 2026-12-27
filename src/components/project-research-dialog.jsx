import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

const defaultPlan = '逐项读取已选择的资料。核对其中能回答研究问题的事实。汇总可验证的结论，并标出无法读取的来源。';
const sourceStatus = { pending: '待读取', read: '已读取', unavailable: '无法读取' };
const runStatus = { running: '研究中', complete: '已完成', stopped: '已停止', failed: '未完成', stale: '资料已失效' };
const readableError = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
const range = (first, last) => last && last !== first ? first + '–' + last : String(first);
function describeLocator(locator) {
  if (Number.isFinite(locator?.startMs)) return locator.label;
  if (locator?.page || locator?.slide) return locator.label + (locator.ocr ? ' · 本地 OCR' : '');
  if (locator?.sheet) return locator.sheet + (locator.row ? ' · 第 ' + range(locator.row, locator.endRow) + ' 行' : '');
  if (locator?.kind === 'web') return '';
  return [locator?.label, locator?.line && '第 ' + range(locator.line, locator.endLine) + ' 行'].filter(Boolean).join(' · ');
}

export function ProjectResearchDialog({ project, onClose }) {
  const dialog = useRef(null);
  const sourceRows = useRef(new Map());
  const pending = useRef(false);
  const [initialized, setInitialized] = useState(false);
  const [registered, setRegistered] = useState([]);
  const [record, setRecord] = useState(null);
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState(null);
  const [question, setQuestion] = useState('');
  const [plan, setPlan] = useState(defaultPlan);
  const [urls, setUrls] = useState('');
  const [localIds, setLocalIds] = useState([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const running = record?.status === 'running';
  const projectId = project.id;
  useLayoutEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    let current = true;
    Promise.all([window.scodex.getProjectResearch(projectId), window.scodex.listProjectSources(projectId)]).then(([record, sources]) => {
      if (!current) return;
      setRecord(record); setRegistered(sources.filter(source => source.enabled)); setInitialized(true);
    }).catch(failure => { if (current) setError(readableError(failure)); });
    return () => { current = false; };
  }, [projectId]);
  useEffect(() => {
    if (!running) return undefined;
    let current = true, timer;
    const poll = async () => {
      try {
        const next = await window.scodex.getProjectResearch(projectId);
        if (!current) return;
        setRecord(next);
        if (next?.status === 'running') timer = setTimeout(poll, 550);
      } catch (failure) { if (current) setError(readableError(failure)); }
    };
    timer = setTimeout(poll, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [projectId, running]);

  const run = async action => {
    if (pending.current) return;
    pending.current = true;
    setWorking(true); setError(''); setNotice('');
    try { await action(); }
    catch (failure) { setError(readableError(failure)); }
    finally { pending.current = false; setWorking(false); }
  };
  const prepare = event => {
    event.preventDefault();
    setError('');
    const pages = urls.split(/\r?\n/u).map(value => value.trim()).filter(Boolean);
    if (!question.trim() || !plan.trim() || !localIds.length && !pages.length || pages.length > 8) {
      setError('请填写研究问题与计划，并至少选择一份资料或网页。最多 8 个网页。'); return;
    }
    try {
      const domains = [...new Set(pages.map(value => {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password) throw Error('invalid');
        return url.hostname;
      }))];
      setReview({ question: question.trim(), plan: plan.trim(), localIds, urls: pages, domains });
    } catch { setError('请填写完整的公开 HTTPS 网页地址。'); }
  };
  const start = () => run(async () => {
    const next = await window.scodex.startProjectResearch(projectId, review);
    setRecord(next); setEditing(false); setReview(null);
  });
  const resume = () => run(async () => setRecord(await window.scodex.resumeProjectResearch(projectId, record.id)));
  const copyReport = () => run(async () => {
    const findings = record.findings.map((finding, index) => [
      (index + 1) + '. ' + finding.text,
      ...finding.citations.map(citation => '[' + (citation.sourceId || citation.id) + '] '
        + [describeLocator(citation.locator), citation.quote].filter(Boolean).join(' · ')),
    ].join('\n')).join('\n\n');
    const sources = record.sources.map(source => '[' + source.id + '] ' + (source.location || source.key)
      + ' · ' + sourceStatus[source.status] + (source.error ? ' · ' + source.error : '')).join('\n');
    await navigator.clipboard.writeText(record.plan.question + '\n\n' + findings + '\n\n' + sources);
    setNotice('研究报告已复制。');
  });
  const openSource = id => {
    const target = sourceRows.current.get(id);
    if (!target) return;
    target.closest('details').open = true;
    target.scrollIntoView({ block: 'nearest' });
    (target.querySelector('summary') || target).focus({ preventScroll: true });
  };
  const editingPlan = initialized && (editing || !record);
  const location = source => source.location || (source.kind === 'web' ? source.key
    : registered.find(item => item.id === source.key)?.relative || '项目资料');

  return <dialog ref={dialog} className="project-create-dialog project-sources-dialog project-research-dialog" aria-labelledby="project-research-title"
    onCancel={event => { event.preventDefault(); if (!pending.current) onClose(); }}>
    <div className="project-editor">
      <div className="project-editor-heading">
        <div><h2 id="project-research-title">项目研究</h2><p>{project.name}</p></div>
        <button type="button" className="icon-button" aria-label="关闭项目研究" onClick={onClose} disabled={working}><X size={17} /></button>
      </div>
      {!initialized && !error && <p role="status">正在读取项目研究记录…</p>}
      {editingPlan && !review && <form className="research-form" onSubmit={prepare}>
        <label className="task-field"><span>研究问题</span><textarea aria-label="研究问题" maxLength={2000} rows={2} value={question} onChange={event => setQuestion(event.target.value)} required /></label>
        {registered.length > 0 && <fieldset className="research-materials"><legend>选择项目资料</legend>{registered.map(source => <label key={source.id}>
          <input type="checkbox" checked={localIds.includes(source.id)} disabled={localIds.length >= 6 && !localIds.includes(source.id)}
            onChange={event => setLocalIds(event.target.checked ? [...localIds, source.id] : localIds.filter(id => id !== source.id))} />
          <span>{source.relative}</span>
        </label>)}</fieldset>}
        <label className="task-field"><span>允许读取的网址</span><textarea aria-label="允许读取的网址" rows={3} maxLength={12_050}
          placeholder="每行一个公开 HTTPS 网页" value={urls} onChange={event => setUrls(event.target.value)} /></label>
        <label className="task-field"><span>研究计划</span><textarea aria-label="研究计划" rows={3} maxLength={4000} value={plan} onChange={event => setPlan(event.target.value)} required /></label>
        <div className="project-editor-actions">{record && <button type="button" className="secondary-button" onClick={() => setEditing(false)}>返回研究记录</button>}
          <button type="submit" className="primary-button">审阅计划</button></div>
      </form>}
      {editingPlan && review && <section className="research-review" aria-label="待确认研究计划">
        <h3>{review.question}</h3><p>{review.plan}</p>
        <ul>{[...review.localIds.map(id => registered.find(source => source.id === id)?.relative), ...review.urls].map((item, index) => <li key={index}>{item}</li>)}</ul>
        {review.domains.length > 0 && <p>允许访问的域名为 {review.domains.join('、')}。</p>}
        <p>本地检索后，相关证据片段将提交给当前配置的模型生成报告。</p>
        <div className="project-editor-actions"><button type="button" className="secondary-button" disabled={working} onClick={() => setReview(null)}>修改计划</button>
          <button type="button" className="primary-button" disabled={working} onClick={start}>开始研究</button></div>
      </section>}
      {record && !editingPlan && <>
        <section className="research-review"><h3>{record.plan.question}</h3>
          <p role="status">{runStatus[record.status]} · {record.sources.filter(source => source.status === 'read').length}/{record.sources.length} 已读取
            {running && record.phase === 'retrieving' && ' · 正在检索证据'}
            {running && record.phase === 'writing' && ' · 正在生成报告'}</p>
          {record.status === 'complete' && record.outcome === 'insufficient-evidence' && <p>已选资料中没有足够的证据回答这个问题。</p>}
          {record.retrieval && record.status !== 'stale' && <details>
            <summary>{record.retrieval.mode === 'hybrid' ? '混合检索' : '关键词检索'}{record.retrieval.reranked && ' · 已重排'}</summary>
            <p>关键词 {record.retrieval.lexical} 段，向量 {record.retrieval.vector} 段，复用 {record.retrieval.cacheHits} 份索引。</p>
            {record.retrieval.warnings.map(warning => <p key={warning}>{warning}</p>)}
          </details>}
          {record.error && <p role="alert">{record.error}</p>}
        </section>
        {record.findings.length > 0 && <section className="research-report" aria-label="研究报告"><h3>研究报告</h3>
          <ol>{record.findings.map((finding, index) => <li key={index}>
            <p>{finding.text}</p>
            {finding.citations.map((citation, i) => <blockquote key={i}><button className="text-tool" type="button"
              aria-label={'查看研究来源 ' + (citation.sourceId || citation.id)} onClick={() => openSource(citation.id)}>
              [{citation.sourceId || citation.id}] {describeLocator(citation.locator)}</button> {citation.quote}</blockquote>)}
          </li>)}</ol>
        </section>}
        <section className="research-sources" aria-label="研究来源"><h3>研究来源</h3>
          {record.sources.map(source => <details key={source.id} ref={node => {
            if (node) sourceRows.current.set(source.id, node); else sourceRows.current.delete(source.id);
          }} data-source-id={source.id}>
            <summary>[{source.id}] {location(source)} · {sourceStatus[source.status]}</summary>
            {source.error && <p>{source.error}</p>}
            {source.readAt && <p>{new Date(source.readAt).toLocaleString('zh-CN')}{source.clipped && ' · 正文较长，仅显示本次读取的摘录'}</p>}
            {source.text && <p className="research-source-text">{source.text}</p>}
            {record.evidence?.filter(evidence => evidence.sourceId === source.id).map(evidence => (
              <div key={evidence.id} ref={node => {
                if (node) sourceRows.current.set(evidence.id, node);
                else sourceRows.current.delete(evidence.id);
              }} tabIndex={-1}><p>{describeLocator(evidence.locator)}</p><p className="research-source-text">{evidence.text}</p></div>
            ))}
          </details>)}
        </section>
        <div className="project-editor-actions">
          {running ? <button type="button" className="secondary-button" disabled={working}
            onClick={() => run(() => window.scodex.stopProjectResearch(projectId, record.id))}>停止研究</button> : <>
            {record.findings.length > 0 && <button type="button" className="secondary-button" disabled={working} onClick={copyReport}>复制报告</button>}
            {!['complete', 'stale'].includes(record.status) && <button type="button" className="secondary-button" disabled={working} onClick={resume}>继续研究</button>}
            <button type="button" className="secondary-button" disabled={working} onClick={() => setEditing(true)}>新建研究</button>
          </>}
        </div>
      </>}
      {error && <p className="project-create-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
  </dialog>;
}
