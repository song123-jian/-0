import React, { useEffect, useState } from 'react';
import { KeyRound, Pencil, Plus, Save, Trash2 } from 'lucide-react';

const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function BrowserLoginSettings() {
  const [book, setBook] = useState(null);
  const [draft, setDraft] = useState(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    window.scodex.getBrowserLogins().then(value => { if (active) setBook(value); }).catch(reason => { if (active) setError(errorText(reason)); });
    return () => { active = false; };
  }, []);
  const run = async task => {
    setWorking(true); setError('');
    try { setBook({ available: true, entries: await task() }); setDraft(null); }
    catch (reason) { setError(errorText(reason)); }
    finally { setWorking(false); }
  };
  const save = event => {
    event.preventDefault();
    if (draft && !working) run(() => window.scodex.saveBrowserLogin(draft));
  };
  const edit = entry => { setError(''); setDraft({ id: entry.id, site: entry.origin, username: entry.username, password: '' }); };
  const update = event => setDraft({ ...draft, [event.target.name]: event.target.value });
  return <div className="browser-contact-manager browser-login-manager" aria-label="管理密码">
    {error && <p className="integration-status" role="alert">{error}</p>}
    {book?.available === false && <p role="status">系统加密不可用</p>}
    {!book && !error && <p role="status">正在读取登录记录…</p>}
    {book?.available && <>
      {!book.entries.length && !draft && <p>暂无登录记录</p>}
      {!!book.entries.length && <ul className="browser-contact-list">{book.entries.map(entry => <li key={entry.id}>
        <span>{entry.username} · {entry.origin}</span><div className="integration-actions">
          <button type="button" className="icon-button" aria-label={'编辑登录记录 ' + entry.username + ' · ' + entry.origin} title="编辑" disabled={working || !!draft}
            onClick={() => edit(entry)}><Pencil size={16} /></button>
          <button type="button" className="icon-button" aria-label={'移除登录记录 ' + entry.username + ' · ' + entry.origin} title="移除" disabled={working || !!draft}
            onClick={() => { if (window.confirm('移除此网站的登录记录？')) run(() => window.scodex.removeBrowserLogin(entry.id)); }}><Trash2 size={16} /></button>
        </div>
      </li>)}</ul>}
      {!draft && <button className="secondary-button" type="button" disabled={working} onClick={() => { setError(''); setDraft({ site: '', username: '', password: '' }); }}><Plus size={16} />新增登录记录</button>}
      {draft && <form className="browser-contact-form browser-login-form" aria-label="登录记录表单" autoComplete="off" onSubmit={save}>
        <div className="browser-contact-fields">
          <label>网站地址<input name="site" type="url" autoFocus required placeholder="https://example.com" maxLength={4096} disabled={working} value={draft.site} onChange={update} /></label>
          <label>用户名<input name="username" required maxLength={256} disabled={working} value={draft.username} onChange={update} /></label>
          <label>{draft.id ? '新密码（留空保留）' : '密码'}<input name="password" type="password" autoComplete="new-password" required={!draft.id} maxLength={1024} disabled={working} value={draft.password} onChange={update} /></label>
        </div>
        <div className="integration-actions"><button type="button" className="secondary-button" disabled={working} onClick={() => { setDraft(null); setError(''); }}>取消</button>
          <button type="submit" className="secondary-button" disabled={working}><Save size={16} />保存登录记录</button></div>
      </form>}
    </>}
  </div>;
}

export function BrowserLoginPicker({ tabId, url, onDone, onCancel }) {
  const [choices, setChoices] = useState(null);
  const [entryId, setEntryId] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let active = true;
    let ticket;
    const cancel = () => { if (ticket) window.scodex.cancelBrowserLoginChoice(ticket).catch(() => {}); };
    window.scodex.getBrowserLoginChoices(tabId, url).then(value => {
      ticket = value.token;
      if (active) { setChoices(value); setEntryId(value.entries[0]?.id || ''); }
      else cancel();
    }).catch(reason => { if (active) setError(errorText(reason)); });
    return () => { active = false; cancel(); };
  }, [tabId, url]);
  const apply = async event => {
    event.preventDefault();
    if (!choices || !entryId || working) return;
    setWorking(true); setError('');
    try { await window.scodex.fillBrowserLogin(choices.token, entryId); onDone(); }
    catch (reason) { setChoices(null); setError(errorText(reason)); }
    finally { setWorking(false); }
  };
  return <form className="browser-options browser-contact-picker browser-login-picker" aria-label="填写登录信息" onSubmit={apply}>
    <h2><KeyRound size={18} />填写登录信息</h2>
    {choices && <p className="browser-contact-origin">{choices.origin}</p>}
    {error && <p role="alert">{error}</p>}
    {!choices && !error && <p role="status">正在读取登录记录…</p>}
    {choices?.available === false && <p role="status">系统加密不可用</p>}
    {choices?.available && !choices.entries.length && <p>没有为此网站保存的登录记录。</p>}
    {!!choices?.entries.length && <label>登录记录<select value={entryId} disabled={working} onChange={event => setEntryId(event.target.value)}>
      {choices.entries.map(entry => <option key={entry.id} value={entry.id}>{entry.username}</option>)}
    </select></label>}
    <div className="integration-actions"><button type="button" className="secondary-button" disabled={working} onClick={onCancel}>返回</button>
      <button type="submit" className="secondary-button" disabled={!entryId || !choices || working}>填写</button></div>
  </form>;
}
