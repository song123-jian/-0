import React, { useEffect, useRef, useState } from 'react';
import { Download, Plus, RefreshCw, Upload } from 'lucide-react';
import './team-panel.css';

const emptyPage = { items: [], nextCursor: null };
const statusLabels = { open: '待处理', submitted: '待审批', approved: '已通过' };
const eventLabels = { created: '创建任务', reassigned: '重新指派', submitted: '提交成果', returned: '退回修改', approved: '审批通过' };

async function request(action, input) {
  const response = await window.scodex.teamRequest(action, input);
  if (!response.ok) throw Object.assign(new Error(response.message), { status: response.status });
  return response.value;
}

const values = form => Object.fromEntries(new FormData(form));
const date = timestamp => new Date(timestamp).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export function TeamPanel({ onContinue }) {
  const [identity, setIdentity] = useState(undefined);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    let mounted = true;
    request('session').then(value => { if (mounted) setIdentity(value); }).catch(failure => {
      if (!mounted) return;
      setIdentity(null);
      setError(failure.message);
    });
    return () => { mounted = false; };
  }, []);

  async function signIn(event) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const token = values(form).token.trim();
    form.reset();
    submitting.current = true;
    setPending(true);
    setError('');
    try { setIdentity(await request('signIn', { token })); }
    catch (failure) { setError(failure.message); }
    finally { submitting.current = false; setPending(false); }
  }

  const endSession = message => { setIdentity(null); setError(message || ''); };

  return <section className="team-panel" aria-label="团队任务工作台">
    {identity === undefined && <p role="status">正在读取团队会话…</p>}
    {identity === null && <form className="team-login team-card" onSubmit={signIn}>
      <h1>登录团队账号</h1>
      <p>使用管理员签发的成员凭据进入项目。</p>
      <label>成员凭据<input type="password" name="token" autoComplete="off" spellCheck={false} required maxLength={128} /></label>
      <button type="submit" className="primary-button" disabled={pending}>{pending ? '正在登录…' : '登录'}</button>
      {error && <p role="alert" className="team-error">{error}</p>}
    </form>}
    {identity && <TeamWorkspace key={identity.account} identity={identity} endSession={endSession} onContinue={onContinue} />}
  </section>;
}

function TeamWorkspace({ identity, endSession, onContinue }) {
  const [projects, setProjects] = useState(emptyPage);
  const [project, setProject] = useState(null);
  const [tasks, setTasks] = useState(emptyPage);
  const [task, setTask] = useState(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const running = useRef(true);

  useEffect(() => {
    let mounted = true;
    request('projects').then(page => { if (mounted) setProjects(page); }).catch(failure => {
      if (!mounted) return;
      if (failure.status === 401) endSession(failure.message);
      else setError(failure.message);
    }).finally(() => {
      if (mounted) { running.current = false; setBusy(false); }
    });
    return () => { mounted = false; };
  }, []);

  async function run(action) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (failure) {
      if (failure.status === 401) endSession(failure.message);
      else {
        setError(failure.message);
        if (failure.status === 404) {
          setProject(null);
          setTask(null);
          setTasks(emptyPage);
          try { setProjects(await request('projects')); }
          catch (refreshError) { if (refreshError.status === 401) endSession(refreshError.message); }
        }
      }
    } finally { running.current = false; setBusy(false); }
  }

  async function loadProject(projectId, filter, taskId) {
    const [record, page, detail] = await Promise.all([
      request('project', { projectId }), request('tasks', { projectId, status: filter }),
      taskId ? request('task', { projectId, taskId }) : null,
    ]);
    setProject(record);
    setTasks(page);
    setTask(detail);
    setStatus(filter);
  }

  function reload() {
    return run(async () => {
      setProjects(await request('projects'));
      if (project) await loadProject(project.id, status, task?.id);
    });
  }

  function submitForm(event, operation) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = values(form);
    const button = event.nativeEvent.submitter?.value;
    void run(async () => { await operation(input, button); form.reset(); });
  }

  const projectId = project?.id;
  const taskId = task?.id;
  const owner = project?.role === 'owner';
  const assignee = task?.assignee === identity.account;
  const open = task?.status === 'open';
  const change = (action, input) => request(action, { projectId, taskId, version: task?.version, ...input });

  return <>
    <header className="team-toolbar">
      <div className="team-identity"><strong>{identity.account}</strong><span>成员凭据有效至 {date(identity.expiresAtMs)}</span></div>
      <div className="team-actions">
        <button type="button" className="secondary-button" aria-label="刷新团队任务" disabled={busy} onClick={reload}><RefreshCw size={16} />刷新</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => run(async () => { await request('signOut'); endSession(); })}>退出登录</button>
      </div>
    </header>
    {error && <p role="alert" className="team-error">{error}</p>}
    <p role="status" className={notice || busy ? 'team-status-message' : 'visually-hidden'}>{notice || (busy ? '正在处理团队任务…' : '')}</p>
    <div className="team-layout" aria-busy={busy}>
      <aside className="team-card team-projects" aria-label="团队项目">
        <h2>项目</h2>
        <form className="team-inline" onSubmit={event => submitForm(event, async input => {
          const created = await request('createProject', input);
          setProjects(await request('projects'));
          await loadProject(created.id, '');
        })}>
          <label className="visually-hidden" htmlFor="team-project-name">项目名称</label>
          <input id="team-project-name" name="name" placeholder="项目名称" required maxLength={80} disabled={busy} />
          <button type="submit" className="primary-button" disabled={busy}><Plus size={16} />新建项目</button>
        </form>
        {projects.items.length === 0 && !busy && <p className="team-muted">还没有可访问的项目。加入项目后可在这里查看任务。</p>}
        <ul className="team-list">
          {projects.items.map(item => <li key={item.id}><button type="button" className="team-row" disabled={busy} aria-pressed={projectId === item.id}
            onClick={() => run(() => loadProject(item.id, ''))}><strong>{item.name}</strong><span>{item.role === 'owner' ? '负责人' : '成员'}</span></button></li>)}
        </ul>
        {projects.nextCursor && <button type="button" className="secondary-button" disabled={busy} onClick={() => run(async () => {
          const page = await request('projects', { after: projects.nextCursor });
          setProjects({ ...page, items: [...projects.items, ...page.items] });
        })}>更多项目</button>}
      </aside>
      {project && <div className="team-project-content" key={projectId}>
        <section className="team-card" aria-label="项目任务">
          <div className="team-heading"><h2>{project.name}</h2><label>任务状态<select value={status} disabled={busy}
            onChange={event => { const filter = event.target.value; void run(() => loadProject(projectId, filter)); }}>
            <option value="">全部</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label></div>
          {owner && <details className="team-form-section">
            <summary>管理成员</summary>
            <form className="team-inline" onSubmit={event => submitForm(event, async input => {
              await change('addMember', input);
              setProject(await request('project', { projectId }));
            })}>
              <label className="visually-hidden" htmlFor="team-member-account">成员账号</label>
              <input id="team-member-account" name="account" placeholder="成员账号" autoComplete="off" required maxLength={40} disabled={busy} />
              <button type="submit" className="secondary-button" disabled={busy}>添加成员</button>
            </form>
            <ul className="team-list team-members" aria-label="项目成员">
              {project.members.map(account => <li key={account}><span>{account}</span><button type="button" className="secondary-button" disabled={busy}
                aria-label={`移除成员 ${account}`} onClick={() => run(async () => {
                  await change('removeMember', { account });
                  setProject(await request('project', { projectId }));
                })}>移除</button></li>)}
            </ul>
          </details>}
          {owner && <details className="team-form-section">
            <summary>指派任务</summary>
            {project.members.length ? <form className="team-form" onSubmit={event => submitForm(event, async input => {
              const created = await change('createTask', input);
              await loadProject(projectId, '', created.id);
            })}>
              <label>任务标题<input name="title" required maxLength={160} disabled={busy} /></label>
              <label>任务要求<textarea name="instructions" rows={3} maxLength={16000} disabled={busy} /></label>
              <label>负责成员<select name="assignee" required disabled={busy}><option value="">选择成员</option>{project.members.map(account => <option key={account}>{account}</option>)}</select></label>
              <button type="submit" className="primary-button" disabled={busy}>创建并指派</button>
            </form> : <p className="team-muted">添加成员后可指派任务。</p>}
          </details>}
          {tasks.items.length === 0 && !busy && <p className="team-muted">当前状态下没有任务。</p>}
          <ul className="team-list" aria-label="任务列表">
            {tasks.items.map(item => <li key={item.id}><button type="button" className="team-row" disabled={busy} aria-pressed={taskId === item.id}
              onClick={() => run(async () => setTask(await request('task', { projectId, taskId: item.id })))}>
              <strong>{item.title}</strong><span>{statusLabels[item.status]} · {item.assignee}</span>
            </button></li>)}
          </ul>
          {tasks.nextCursor && <button type="button" className="secondary-button" disabled={busy} onClick={() => run(async () => {
            const page = await request('tasks', { projectId, status, after: tasks.nextCursor });
            setTasks({ ...page, items: [...tasks.items, ...page.items] });
          })}>更多任务</button>}
        </section>

        {task && <section className="team-card" key={task.id} aria-label="任务详情">
          <div className="team-heading"><h2>{task.title}</h2><span className="team-task-state">{statusLabels[task.status]}</span></div>
          <p className="team-muted">{task.assignee} · 任务版本 {task.version}</p>
          {task.instructions && <p className="team-instructions">{task.instructions}</p>}
          {assignee && open && <div className="team-actions">
            <button type="button" className="secondary-button" disabled={busy} onClick={() => run(async () => {
              const current = await request('task', { projectId, taskId });
              if (current.assignee !== identity.account || current.status !== 'open') { setTask(current); return; }
              await onContinue(current, project.name, identity.account);
            })}>在聊天中处理</button>
            <button type="button" className="primary-button" disabled={busy} onClick={() => run(async () => {
              const submitted = await change('submit');
              if (!submitted) return;
              await loadProject(projectId, status, taskId);
              setNotice('已提交成果，等待审批。');
            })}><Upload size={16} />提交成果</button>
          </div>}
          {owner && open && project.members.length > 0 && <form className="team-inline" key={`assign-${task.version}`}
            onSubmit={event => submitForm(event, async input => { await change('reassign', input); await loadProject(projectId, status, taskId); })}>
            <label>接手成员<select name="assignee" defaultValue={project.members.includes(task.assignee) ? task.assignee : ''} required disabled={busy}>
              <option value="">选择成员</option>{project.members.map(account => <option key={account}>{account}</option>)}
            </select></label><button className="secondary-button" type="submit" disabled={busy}>重新指派</button>
          </form>}
          {owner && task.status === 'submitted' && <form className="team-form" onSubmit={event => submitForm(event, async (input, action) => {
            await change('review', { action, ...input });
            await loadProject(projectId, status, taskId);
            setNotice(action === 'return' ? '已退回给指派成员。' : '成果已通过审批。');
          })}>
            <label>审批意见<textarea name="note" rows={2} maxLength={2000} disabled={busy} /></label>
            <div className="team-actions"><button type="submit" value="approve" className="primary-button" disabled={busy}>通过审批</button>
              <button type="submit" value="return" className="secondary-button" disabled={busy}>退回修改</button></div>
          </form>}

          <h3>变更与成果</h3>
          <ol className="team-history" aria-label="变更与成果">
            {task.history.map(event => <li key={event.version}>
              <div className="team-event"><strong>{eventLabels[event.action] || event.action}</strong><span>{event.actor} · {date(event.atMs)}</span></div>
              {event.note && <p className="team-instructions">{event.note}</p>}
              {event.action === 'submitted' && event.artifactId && <button type="button" className="secondary-button team-artifact" disabled={busy}
                aria-label={`下载成果 ${event.artifactName} 第 ${event.artifactTaskVersion} 版`} onClick={() => run(async () => {
                  const saved = await change('download', { artifactId: event.artifactId });
                  if (saved) setNotice(saved.cleanupPending ? `已另存 ${saved.path}。暂存文件待清理 ${saved.cleanupPending}` : `已另存 ${saved.path}`);
                })}><Download size={15} /><span>{event.artifactName}</span></button>}
            </li>)}
          </ol>
          {task.nextBefore && <button type="button" className="secondary-button" disabled={busy} onClick={() => run(async () => {
            const page = await request('task', { projectId, taskId, before: task.nextBefore });
            if (page.version !== task.version) setTask(await request('task', { projectId, taskId }));
            else setTask({ ...page, history: [...task.history, ...page.history] });
          })}>更早记录</button>}
        </section>}
      </div>}
    </div>
  </>;
}
