import React, { useEffect, useState } from 'react';
import { ContactRound, Pencil, Plus, Save, Trash2 } from 'lucide-react';

const FIELDS = [
  ['name', '姓名'], ['email', '电子邮箱', 'email'], ['tel', '电话', 'tel'],
  ['address-line1', '街道地址'], ['address-line2', '详细地址'], ['address-level2', '城市'],
  ['address-level1', '省份或州'], ['postal-code', '邮政编码'], ['country-name', '国家或地区'],
];
const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function BrowserContactSettings() {
  const [book, setBook] = useState(null);
  const [draft, setDraft] = useState(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    window.scodex.getBrowserContacts().then(value => { if (active) setBook(value); }).catch(reason => { if (active) setError(errorText(reason)); });
    return () => { active = false; };
  }, []);
  const run = async task => {
    setWorking(true); setError('');
    try { await task(); } catch (reason) { setError(errorText(reason)); }
    finally { setWorking(false); }
  };
  const save = event => {
    event.preventDefault();
    if (working || !draft) return;
    run(async () => {
      const entries = await window.scodex.saveBrowserContact(draft);
      setBook({ available: true, entries }); setDraft(null);
    });
  };
  return <div className="browser-contact-manager" aria-label="管理联系信息">
    {error && <p className="integration-status" role="alert">{error}</p>}
    {book?.available === false && <p role="status">系统加密不可用</p>}
    {!book && !error && <p role="status">正在读取联系信息…</p>}
    {book?.available && <>
      {!book.entries.length && !draft && <p>暂无联系信息</p>}
      {!!book.entries.length && <ul className="browser-contact-list">{book.entries.map(entry => <li key={entry.id}>
        <span>{entry.label}</span><div className="integration-actions">
          <button type="button" className="icon-button" aria-label={'编辑联系信息 ' + entry.label} title="编辑" disabled={working || !!draft}
            onClick={() => run(async () => setDraft(await window.scodex.readBrowserContact(entry.id)))}><Pencil size={16} /></button>
          <button type="button" className="icon-button" aria-label={'移除联系信息 ' + entry.label} title="移除" disabled={working || !!draft}
            onClick={() => { if (window.confirm('移除“' + entry.label + '”的联系信息？')) run(async () => setBook({ available: true, entries: await window.scodex.removeBrowserContact(entry.id) })); }}><Trash2 size={16} /></button>
        </div>
      </li>)}</ul>}
      {!draft && <button className="secondary-button" type="button" disabled={working} onClick={() => { setError(''); setDraft({ label: '', fields: {} }); }}><Plus size={16} />新增联系信息</button>}
      {draft && <form className="browser-contact-form" aria-label="联系信息表单" autoComplete="off" onSubmit={save}>
        <div className="browser-contact-fields">
          <label>记录名称<input name="label" autoFocus required maxLength={80} disabled={working} value={draft.label} onChange={event => setDraft({ ...draft, label: event.target.value })} /></label>
          {FIELDS.map(([key, label, type]) => <label key={key}>{label}<input name={key} type={type || 'text'} maxLength={256} disabled={working} value={draft.fields[key] || ''}
            onChange={event => setDraft({ ...draft, fields: { ...draft.fields, [key]: event.target.value } })} /></label>)}
        </div>
        <div className="integration-actions"><button type="button" className="secondary-button" disabled={working} onClick={() => { setDraft(null); setError(''); }}>取消</button>
          <button type="submit" className="secondary-button" disabled={working}><Save size={16} />保存联系信息</button></div>
      </form>}
    </>}
  </div>;
}

export function BrowserContactPicker({ tabId, url, onDone, onCancel }) {
  const [choices, setChoices] = useState(null);
  const [entryId, setEntryId] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let active = true;
    window.scodex.getBrowserContactChoices(tabId, url).then(value => {
      if (active) { setChoices(value); setEntryId(value.entries[0]?.id || ''); }
    }).catch(reason => { if (active) setError(errorText(reason)); });
    return () => { active = false; };
  }, [tabId, url]);
  const apply = async event => {
    event.preventDefault();
    if (!choices || !entryId || working) return;
    setWorking(true); setError('');
    try { await window.scodex.fillBrowserContact(choices.token, entryId); onDone(); }
    catch (reason) { setChoices(null); setError(errorText(reason)); }
    finally { setWorking(false); }
  };
  return <form className="browser-options browser-contact-picker" aria-label="填写联系信息" onSubmit={apply}>
    <h2><ContactRound size={18} />填写联系信息</h2>
    {choices && <p className="browser-contact-origin">{choices.origin}</p>}
    {error && <p role="alert">{error}</p>}
    {!choices && !error && <p role="status">正在读取联系信息…</p>}
    {choices?.available === false && <p role="status">系统加密不可用</p>}
    {choices?.available && !choices.entries.length && <p>暂无联系信息</p>}
    {!!choices?.entries.length && <label>联系信息<select value={entryId} disabled={working} onChange={event => setEntryId(event.target.value)}>
      {choices.entries.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
    </select></label>}
    <div className="integration-actions"><button type="button" className="secondary-button" disabled={working} onClick={onCancel}>返回</button>
      <button type="submit" className="secondary-button" disabled={!entryId || !choices || working}>填写</button></div>
  </form>;
}
