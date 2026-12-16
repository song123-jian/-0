import React, { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { discoveryPayload, draftFor, field, project, serviceFor } from '../lib/model-center.js';
import { Models } from './model-center/Models.jsx';
import { Connections } from './model-center/Connections.jsx';
import { Routing } from './model-center/Routing.jsx';
import { Diagnostics } from './model-center/Diagnostics.jsx';
import { Advanced } from './model-center/Advanced.jsx';
import './model-center/center.css';

const pages = { 模型管理: Models, 服务连接: Connections, 智能路由: Routing, 用量与诊断: Diagnostics, 高级设置: Advanced };
const messageOf = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function ModelConnectionPanel({ connection, onSaved, busy, onDirty }) {
  const [saved, setSaved] = useState(() => connection && draftFor(connection));
  const [draft, setDraft] = useState(null);
  const [keys, setKeys] = useState({});
  const [verificationTokens, setVerificationTokens] = useState({});
  const [page, setPage] = useState('模型管理');
  const [focusDefault, setFocusDefault] = useState(false);
  const [mode, setMode] = useState('');
  const [serviceId, setService] = useState('');
  const [working, setWorking] = useState('');
  const [notice, setNotice] = useState(null);
  const [checks, setChecks] = useState({});
  const [records, setRecords] = useState(null);
  const lock = useRef(false);
  const dirty = Boolean(draft) || Object.values(keys).some(Boolean);
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    let active = true;
    if (!connection) {
      if (saved) return () => { active = false; };
      window.scodex.getModelConnection().then(value => {
        if (active) setSaved(draftFor(value));
      }).catch(error => { if (active) setNotice({ error: true, text: messageOf(error) }); });
    } else if (!dirty && !lock.current && (!saved || connection.revision > saved.revision)) {
      setSaved(draftFor(connection));
      setChecks({});
    }
    return () => { active = false; };
  }, [connection, saved, dirty]);
  useEffect(() => window.scodex.onModelCapabilities(setRecords), []);

  const perform = async (label, job) => {
    if (lock.current) return;
    lock.current = true;
    setWorking(label);
    setNotice(null);
    try {
      const text = await job();
      if (text) setNotice({ text });
    } catch (error) {
      setNotice({ text: messageOf(error), error: true });
    } finally { lock.current = false; setWorking(''); }
  };
  if (!saved) return <p role="status">{notice?.text || '正在读取模型配置…'}</p>;
  const config = project(draft || saved, saved, keys);
  if (records) config.reasoningCapabilities = records;
  const directory = config.directory;
  const selected = mode || directory.defaultMode;
  const selectPage = (next, id) => {
    setNotice(null);
    setFocusDefault(false);
    if (id) setMode(id);
    setPage(next);
  };
  const openDefaultRouting = () => {
    selectPage('智能路由');
    setFocusDefault(true);
  };
  const edit = (change, preserveVerifications = false) => {
    setNotice(null);
    setChecks({});
    if (!preserveVerifications) setVerificationTokens({});
    setDraft(previous => {
      const next = structuredClone(previous || saved);
      change(next, next.directory);
      return next;
    });
  };
  const accept = value => {
    setSaved(draftFor(value));
    setDraft(null);
    setKeys({});
    setVerificationTokens({});
    setChecks({});
    setRecords(null);
    onSaved?.(value);
  };
  const refresh = () => perform('重新读取', async () => {
    accept(await window.scodex.getModelConnection());
    return '已恢复到保存的配置';
  });
  const save = () => perform('保存配置', async () => {
    const result = await window.scodex.saveModelConnection({ ...config, serviceKeys: keys, serviceVerificationTokens: verificationTokens });
    const verified = await window.scodex.getModelConnection();
    if (verified.revision !== result.revision) throw Error('配置已再次更新，请重新载入。');
    accept(verified);
    return '已保存配置';
  });
  const setKey = (id, value) => {
    setNotice(null);
    setChecks({});
    setVerificationTokens(previous => ({ ...previous, [id]: '' }));
    setKeys(previous => ({ ...previous, [id]: value }));
  };
  const payload = (id, service = serviceFor(directory, id)) => {
    const target = { ...config, directory: { ...directory, bindings: { ...directory.bindings, [id]: service.id } } };
    return { ...project(target, saved, keys), modelChannel: id, serviceKeys: { [service.id]: keys[service.id] } };
  };

  const sync = (service, id = 'main') => perform('获取模型列表', async () => {
    setVerificationTokens(previous => ({ ...previous, [service.id]: '' }));
    const result = await window.scodex.fetchModels(discoveryPayload(config, keys, id, service));
    setVerificationTokens(previous => ({ ...previous, [service.id]: result.verificationToken || '' }));
    edit((_, dir) => { dir.services.find(item => item.id === service.id).models = result.models; }, true);
    return service.name + ' · 已获取 ' + result.models.length + ' 个模型，' + result.latencyMs + ' ms';
  });
  const check = (id, full = false, only = '') => perform(only ? only + '重测' : full ? '完整检测' : '快速检测', async () => {
    const results = [];
    const sample = async (label, options, describe) => {
      try {
        const data = await window.scodex.testModelConnection({ ...payload(id), ...options });
        results.push({ label, text: describe(data), ok: true, capabilities: {
          ...(label === '对话' && data.delivery ? { streaming: data.delivery } : {}),
          ...(label === '工具调用' ? { tools: data.toolVerified === true } : {}),
          ...(label === '上下文压缩' ? { compaction: data.engine || '' } : {}),
          ...(label === '图片识别' ? { vision: true } : {}),
          ...(data.reasoningSupport ? { reasoning: data.reasoningSupport } : {}),
        } });
      } catch (error) { results.push({ label, text: messageOf(error), ok: false }); }
      setChecks(current => {
        const next = [...(current[id] || [])];
        for (const result of results) {
          const index = next.findIndex(item => item.label === result.label);
          if (index < 0) next.push(result);
          else next[index] = result;
        }
        return { ...current, [id]: next };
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
    }
    const failure = results.find(item => !item.ok);
    if (failure) throw Error(failure.text);
    return field(config, id, 'model') + ' · 检测通过 ' + results.filter(item => item.ok).length + ' / ' + results.length;
  });
  const Page = pages[page];
  const conflict = connection?.revision > saved.revision;
  return <div className="mc" data-page={page}>
    <div className="mc-head">
      <nav aria-label="模型设置">{Object.keys(pages).map(name => <button key={name} aria-current={page === name ? 'page' : undefined}
        disabled={!!working} onClick={() => selectPage(name)}>{name}</button>)}</nav>
      <div className="mc-actions">
        {(dirty || conflict) && <button disabled={!!working} onClick={refresh}>{conflict ? '重新载入' : '放弃修改'}</button>}
        <button className="mc-primary" disabled={!dirty || !!working || busy || conflict || !!saved.error} onClick={save}>保存配置</button>
      </div>
    </div>
    {(working || notice || conflict || saved.error) && <div className="mc-feedback" role={notice?.error || conflict || saved.error ? 'alert' : 'status'}>
      {working && <LoaderCircle size={15} className="mc-spin" />}
      {saved.error || (conflict ? '其他窗口更新了配置，请重新载入。' : working ? working + '…' : notice?.text)}
    </div>}
    <fieldset disabled={!!working || !!saved.error} className="mc-body">
      <Page {...{ config, directory, saved, edit, dirty, selected, setMode, serviceId, setService, keys, setKey, verificationTokens, perform, accept,
        selectPage, openDefaultRouting, focusDefault, sync, check, checks, busy, payload }} />
    </fieldset>
  </div>;
}
