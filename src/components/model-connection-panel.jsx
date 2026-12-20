import React, { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Plus } from 'lucide-react';
import { diagnoseModelFailure } from '../lib/model-diagnostics.js';
import { boundModes, draftFor, field, modes, project } from '../lib/model-center.js';
import { checkIdentity, defaultChoice, saveAndRead } from '../lib/model-setup.js';
import { changeConnection, connectionTrials, saveConnectionDraft } from '../lib/model-connection-draft.js';
import { DefaultModel, Models } from './model-center/Models.jsx';
import { ConnectionEditor } from './model-center/ConnectionEditor.jsx';
import { Connections } from './model-center/Connections.jsx';
import { Routing } from './model-center/Routing.jsx';
import { Diagnostics } from './model-center/Diagnostics.jsx';
import { Advanced, ModelParameters } from './model-center/Advanced.jsx';
import './model-center/center.css';

const more = { '选路与协作': Routing, '用量与诊断': Diagnostics, '请求与配置': Advanced };
// Retain only the most recent trial status per slot for this window. Never cache the key or the reply.
const latestTrials = new Map();
const messageOf = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function ModelConnectionPanel({ connection, onSaved, busy, onDirty, onWorking, initialIntent, onUse, onReturn, permission, projectId }) {
  const [saved, setSaved] = useState(() => connection && draftFor(connection));
  const [draft, setDraft] = useState(null);
  const [roleDrafts, setRoleDrafts] = useState({});
  const [setup, setSetup] = useState(initialIntent?.editor || null);
  const [changed, setChanged] = useState(false);
  const [expanded, setExpanded] = useState(Boolean(initialIntent?.image || initialIntent?.diagnosticTurnId));
  const [page, setPage] = useState(initialIntent?.image ? '请求与配置' : initialIntent?.diagnosticTurnId ? '用量与诊断' : '');
  const [mode, setMode] = useState('');
  const entry = useRef(null);
  const home = useRef(null);
  const [working, setWorking] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const [notice, setNotice] = useState(null);
  const [resultsByMode, setChecks] = useState({});
  const [records, setRecords] = useState(null);
  const lock = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const dirty = Boolean(draft) || changed || Object.keys(roleDrafts).length > 0;
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    let active = true;
    if (!connection) {
      if (saved) return () => { active = false; };
      window.scodex.getModelConnection().then(value => {
        if (active) setSaved(draftFor(value));
      }).catch(error => { if (active) setNotice({ error: true, text: messageOf(error) }); });
    } else if (!dirty && !setup && !lock.current && (!saved || connection.revision > saved.revision || connection.roleProfilesRevision > saved.roleProfilesRevision)) {
      setSaved(draftFor(connection));
      setChecks({});
    }
    return () => { active = false; };
  }, [connection, saved, dirty, setup, working]);
  useEffect(() => window.scodex.onModelCapabilities(setRecords), []);

  const perform = async (label, job) => {
    if (lock.current) return;
    lock.current = true;
    onWorking?.(true);
    setWorking(label);
    setNotice(null);
    try {
      const text = await job();
      if (active.current && text) setNotice({ text });
    } catch (error) {
      if (active.current) {
        const text = messageOf(error);
        if (/重新载入|重新读取服务目录/.test(text)) setNeedsReload(true);
        setNotice({ text, error: true });
      }
    } finally { lock.current = false; onWorking?.(false); if (active.current) setWorking(''); }
  };
  if (!saved) return <p role="status">{notice?.text || '正在读取模型配置…'}</p>;
  const config = project(draft || saved, saved, draft?.serviceKeys || {});
  if (records) config.reasoningCapabilities = records;
  const directory = config.directory;
  const selected = mode || directory.defaultMode;
  const conflict = needsReload || connection?.revision > saved.revision || connection?.roleProfilesRevision > saved.roleProfilesRevision;
  const disabled = !!busy || !!working || conflict || !!saved.error;
  const checks = Object.fromEntries(modes.map(({ id }) => [id,
    resultsByMode[id]?.identity === checkIdentity(config, id) ? resultsByMode[id].items : []]));
  const defaultId = directory.defaultMode;
  const chat = checks[defaultId].find(item => item.label === '对话');
  const tools = checks[defaultId].find(item => item.label === '工具调用');
  const trial = latestTrials.get(defaultId) === checkIdentity(config, defaultId);
  const status = chat?.ok === false ? '对话失败' : chat?.ok || trial ? '对话已试发' : '对话待验证';
  const toolStatus = tools?.capabilities?.tools ? '工具已验证' : tools?.ok === false ? '工具检测失败' : '工具待验证';
  const openSetup = intent => {
    if (disabled || dirty) return;
    entry.current = document.activeElement?.closest('[data-service]')?.dataset.service || 'add';
    setNotice(null);
    setSetup({ ...intent, useInChat: !intent.serviceId && Boolean(initialIntent?.conversationId) });
  };
  const finishSetup = () => {
    setChanged(false);
    setNotice(null);
    setSetup(null);
    if (initialIntent?.editor) onReturn?.();
    else requestAnimationFrame(() => {
      const panel = home.current;
      const previous = panel?.querySelector('[data-service="' + entry.current + '"] .mc-expand');
      (previous || panel?.querySelector('.mc-add'))?.focus({ preventScroll: true });
    });
  };
  const changeDefault = id => perform('更换默认模型', async () => {
    accept(await saveAndRead(window.scodex, defaultChoice(saved, id)));
    return '新聊天默认模型已更新，现有聊天保持原选择';
  });
  const edit = change => {
    setNotice(null);
    setDraft(previous => {
      const next = structuredClone(previous || saved);
      change(next, next.directory);
      return next;
    });
  };
  const editConnection = (serviceId, patch) => edit(next => changeConnection(next, serviceId, patch));
  const pendingTrials = connectionTrials(config, saved, selected);
  const accept = value => {
    setSaved(draftFor(value));
    setNeedsReload(false);
    setDraft(null);
    setChanged(false);
    setRecords(null);
    onSaved?.(value);
  };
  const refresh = () => perform('重新读取', async () => {
    accept(await window.scodex.getModelConnection());
    setRoleDrafts({});
    if (setup) finishSetup();
    return '已恢复到保存的配置';
  });
  const save = () => perform('保存配置', async () => {
    const result = await saveConnectionDraft(window.scodex, config, saved, selected, () => active.current);
    if (!result) return;
    accept(result.verified);
    for (const trial of result.trials) latestTrials.set(trial.mode, checkIdentity(result.verified, trial.mode));
    return result.trials.length ? '对话试发通过，已保存配置' : '已保存配置';
  });
  const saveRoleProfile = (id, profile) => perform('保存协作默认', async () => {
    const revision = saved.roleProfilesRevision ?? 0;
    const result = await window.scodex.saveRoleProfile({ projectId: id, profile, revision });
    const readback = await window.scodex.getModelConnection();
    if (readback.roleProfilesRevision !== result.roleProfilesRevision) throw Error('协作默认已变化，请重新载入。');
    accept(readback);
    setRoleDrafts(drafts => {
      const { [id]: applied, ...rest } = drafts;
      return rest;
    });
    return id ? '已保存当前项目的协作默认' : '已保存全局协作默认';
  });
  const remove = service => perform('移除连接', async () => {
    if (busy || conflict || directory.services.length === 1 || boundModes(directory, service.id).length || directory.imageService === service.id) {
      throw Error('此连接仍在使用，请先切换关联的模型或图像服务。');
    }
    if (!window.confirm('移除“' + service.name + '”及其保存在本机的密钥？')) return;
    const next = structuredClone(saved);
    next.directory.services = next.directory.services.filter(item => item.id !== service.id);
    accept(await saveAndRead(window.scodex, project(next, saved)));
    finishSetup();
    return '连接已移除';
  });
  const verified = result => {
    const { verified: value, mode: id, model, delivery, latencyMs } = result;
    accept(value);
    if (field(value, id, 'model') === model) {
      const identity = checkIdentity(value, id);
      latestTrials.set(id, identity);
      setChecks(current => ({ ...current, [id]: { identity, items: [
        { label: '对话', ok: true, text: latencyMs + ' ms', capabilities: { streaming: delivery } },
      ] } }));
    }
    setMode(id);
    if (setup.useInChat || setup.error) onUse?.(result, setup);
    else finishSetup();
  };
  const check = (id, full = false, only = '') => perform(only ? only + '重测' : full ? '完整检测' : '快速检测', async () => {
    const results = [];
    const sample = async (label, options, describe) => {
      try {
        const data = await window.scodex.testModelConnection({ ...config, modelChannel: id, ...options });
        results.push({ label, text: describe(data), ok: true, capabilities: {
          ...(label === '对话' && data.delivery ? { streaming: data.delivery } : {}),
          ...(label === '工具调用' ? { tools: data.toolVerified === true } : {}),
          ...(label === '上下文压缩' ? { compaction: data.engine || '' } : {}),
          ...(label === '图片识别' ? { vision: true } : {}),
          ...(data.reasoningSupport ? { reasoning: data.reasoningSupport } : {}),
        } });
      } catch (error) {
        const text = messageOf(error);
        results.push({ label, text, ok: false, ...diagnoseModelFailure(text, label) });
      }
      const identity = checkIdentity(config, id);
      if (label === '对话') {
        if (results.at(-1).ok) latestTrials.set(id, identity);
        else latestTrials.delete(id);
      }
      setChecks(current => {
        const next = current[id]?.identity === identity ? [...current[id].items] : [];
        for (const result of results) {
          const index = next.findIndex(item => item.label === result.label);
          if (index < 0) next.push(result);
          else next[index] = result;
        }
        return { ...current, [id]: { identity, items: next } };
      });
    };
    if (!only || only === '对话') await sample('对话', { probeReasoning: full }, data => [data.latencyMs + ' ms', data.delivery === 'stream' ? '流式' : data.delivery === 'buffered' ? '整段返回' : '',
      data.transport, data.reasoningProbeError, data.reasoningSupport?.efforts?.join(' / ')].filter(Boolean).join(' · '));
    if (full && (!only || only === '工具调用') && (only === '工具调用' || results[0]?.ok)) {
      await sample('工具调用', { verifyTools: true }, data => data.toolProtocol || '通过');
    }
    if (full && (!only || only === '上下文压缩') && (!only ? results[0]?.ok : true)) {
      await sample('上下文压缩', { checkCompact: true }, data => data.engine === 'responses' ? 'Responses 原生压缩' : '文本摘要');
    }
    if (full && (!only || only === '图片识别') && (!only ? results[0]?.ok : true)) {
      await sample('图片识别', { checkVision: true }, data => '样例通过 · ' + data.latencyMs + ' ms');
      if (!draft && !setup) {
        const current = await window.scodex.getModelConnection();
        if (current.revision === saved.revision && current.roleProfilesRevision === saved.roleProfilesRevision) {
          setSaved(previous => ({ ...previous, visionModels: current.visionModels }));
          onSaved?.(current);
        }
      }
    }
    const failure = results.find(item => !item.ok);
    if (failure) throw Error(failure.label + ' · ' + failure.category + ' · ' + failure.text);
    return field(config, id, 'model') + ' · 检测通过 ' + results.filter(item => item.ok).length + ' / ' + results.length;
  });
  const props = { ModelParameters, config, directory, saved, edit, editConnection, dirty, selected, setMode, perform, accept, check, checks, busy, openSetup, disabled,
    permission, projectId, roleDrafts, setRoleDrafts, saveRoleProfile, roleSavingDisabled: disabled || Boolean(draft) || changed };
  return <div ref={home} className="mc" data-page={setup ? '连接编辑' : page || '模型与连接'}>
    {(draft || conflict) && <div className="mc-head">
      <span>{conflict ? '已有更新' : pendingTrials.length ? '连接修改需试发成功后保存' : '有未保存的修改'}</span>
      <div className="mc-actions">
        <button disabled={!!working} onClick={refresh}>{conflict ? '重新载入' : '放弃修改'}</button>
        {draft && <button className="mc-primary" disabled={disabled} onClick={save}>{pendingTrials.length ? '试发并保存配置' : '保存配置'}</button>}
      </div>
    </div>}
    {draft && pendingTrials.length > 0 && <small className="mc-trial-notice">将向 {pendingTrials.length} 条修改过的连接各发送一次“你好”，可能产生用量。全部通过后保存。</small>}
    {(working || notice || conflict || saved.error) && <div className="mc-feedback" role={notice?.error || conflict || saved.error ? 'alert' : 'status'}>
      {working && <LoaderCircle size={15} className="mc-spin" />}
      {saved.error || (conflict ? '其他窗口更新了配置，请重新载入。' : working ? working + '…' : notice?.text)}
    </div>}
    <fieldset disabled={!!working || !!saved.error || conflict} className="mc-body">
      {setup ? <ConnectionEditor saved={saved} intent={setup} onChange={() => { setChanged(true); setNotice(null); }}
        {...{ perform, disabled }} onCancel={finishSetup} onVerified={verified} onRemove={remove} /> : <>
        <DefaultModel config={config} changeDefault={changeDefault} disabled={dirty || disabled} status={status + ' · ' + toolStatus} />
        <div className="mc-bar"><h3>我的模型</h3>
          <button className="mc-primary mc-add" disabled={dirty || disabled || directory.services.length >= 100} onClick={() => openSetup({})}>
            <Plus size={15} />添加连接</button>
        </div>
        <Models {...props} />
        <Connections {...props} />
        <section className="mc-more">
          <button className="mc-more-trigger" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>更多设置</button>
          {expanded && Object.entries(more).map(([name, Component]) => <div key={name}>
            <button className="mc-more-trigger" aria-expanded={name === page} onClick={() => {
              setPage(name === page ? '' : name);
              setNotice(null);
            }}>{name}</button>
            {name === page && <section className="mc-more-content" aria-label={name}>
              <Component {...props} image={initialIntent?.image} diagnosticTurnId={initialIntent?.diagnosticTurnId} />
            </section>}
          </div>)}
        </section>
      </>}
    </fieldset>
  </div>;
}
