'use strict';

const { createHash, randomUUID } = require('node:crypto');
const dns = require('node:dns/promises');
const https = require('node:https');
const { BlockList } = require('node:net');
const { createJsonStore } = require('./storage.cjs');

const MAX_PAGE_BYTES = 768 * 1024;
const blocked = new BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(address, bits);
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) blocked.addSubnet(address, bits, 'ipv6');

function publicPage(value) {
  let url;
  try { url = new URL(typeof value === 'string' && value.length <= 1500 ? value.trim() : ''); }
  catch { throw Error('请填写完整的公开 HTTPS 网页地址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/iu.test(url.hostname)) {
    throw Error('研究网页须为标准 HTTPS 地址，使用公开域名。');
  }
  url.hash = '';
  return url;
}

const compactText = value => (typeof value === 'string' ? value : '').replaceAll('\0', '').replace(/\s+/gu, ' ').trim();

function normalizeResearchPlan(input) {
  const question = typeof input?.question === 'string' ? input.question.trim() : '';
  const plan = typeof input?.plan === 'string' ? input.plan.trim() : '';
  if (!question || question.length > 2000 || !plan || plan.length > 4000) throw Error('请填写研究问题和计划，问题最多 2000 字，计划最多 4000 字。');
  if (!Array.isArray(input.localIds) || input.localIds.length > 6 || input.localIds.some(id => !/^[a-f0-9-]{36}$/iu.test(id))
      || !Array.isArray(input.urls) || input.urls.length > 8) throw Error('最多选择 6 份项目资料和 8 个公开网页。');
  const localIds = [...new Set(input.localIds)];
  const urls = [...new Set(input.urls.map(url => publicPage(url).href))];
  if (!localIds.length && !urls.length) throw Error('请选择项目资料或填写公开网页。');
  return { question, plan, localIds, urls };
}

function pageText(html) {
  const entities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"', nbsp: ' ' };
  return html.replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ')
    .replace(/<[^>]*>/gu, ' ').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot|nbsp);/giu, (_, code) => {
      if (!code.startsWith('#')) return entities[code.toLowerCase()];
      const value = code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
      return value > 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff) ? String.fromCodePoint(value) : ' ';
    });
}

async function readPublicResearchPage(value, { hosts, authorize, signal }) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(16_000)]);
  let url = publicPage(value);
  for (let redirects = 0; redirects <= 3; redirects++) {
    deadline.throwIfAborted();
    if (!hosts.has(url.hostname)) throw Error('网页跳转到了计划未授权的域名。');
    await authorize(url);
    const addresses = (await dns.lookup(url.hostname, { all: true })).filter(({ address, family }) => family === 4
      ? !blocked.check(address) : publicV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6'));
    deadline.throwIfAborted();
    const target = addresses.find(item => item.family === 4) || addresses[0];
    if (!target) throw Error('网页域名未解析到可访问的公开地址。');
    const response = await new Promise((resolve, reject) => {
      const request = https.get(url, { agent: false, family: target.family, signal: deadline,
        lookup: (_host, options, done) => options.all ? done(null, [target]) : done(null, target.address, target.family),
        headers: { Accept: 'text/html, text/plain', 'Accept-Encoding': 'identity', 'User-Agent': 'Scodex Research' },
      }, resolve);
      request.on('error', reject);
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
      response.destroy();
      url = publicPage(new URL(response.headers.location, url).href);
      continue;
    }
    const type = String(response.headers['content-type'] || '');
    if (response.statusCode !== 200 || !/^text\/(?:html|plain)(?:;|$)/iu.test(type) || Number(response.headers['content-length']) > MAX_PAGE_BYTES) {
      response.destroy();
      if (response.statusCode !== 200) throw Error('网页返回 HTTP ' + response.statusCode + '。');
      throw Error('网页正文不可读，或超过读取大小限制。');
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response) {
      bytes += chunk.length;
      if (bytes > MAX_PAGE_BYTES) throw Error('网页超过读取大小限制。');
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);
    const charset = /charset\s*=\s*["']?([\w-]+)/iu.exec(type)?.[1] || 'utf-8';
    const text = new TextDecoder(charset, { fatal: true }).decode(buffer);
    return { location: url.href, text: /^text\/html/iu.test(type) ? pageText(text) : text,
      hash: createHash('sha256').update(buffer).digest('hex') };
  }
  throw Error('网页跳转次数超过限制。');
}

function verifyResearchReport(result, sources) {
  const raw = String(result || '').trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu, '$1');
  let report;
  try { report = JSON.parse(raw); } catch { throw Error('模型未返回可核对的研究报告格式。'); }
  if (report?.outcome === 'insufficient-evidence' && Array.isArray(report.findings) && report.findings.length === 0) return [];
  const index = new Map(sources.filter(source => source.status === 'read').map(source => [source.id, source]));
  if (!Array.isArray(report?.findings) || !report.findings.length || report.findings.length > 12) throw Error('研究报告缺少有效结论。');
  return report.findings.map(finding => {
    const text = compactText(finding?.text);
    if (!text || text.length > 1800 || !Array.isArray(finding?.citations) || !finding.citations.length || finding.citations.length > 5) {
      throw Error('每条结论都需要对应的已读来源和原文。');
    }
    const citations = finding.citations.map(citation => {
      const source = index.get(citation?.id);
      const quote = compactText(citation?.quote);
      if (!source || quote.length < 6 || quote.length > 420 || !source.text.includes(quote)) throw Error('模型引文与本轮实际读取的正文不匹配。');
      const bound = source.sourceId ? { sourceId: source.sourceId, hash: source.hash, locator: source.locator } : {};
      return { id: source.id, quote, ...bound };
    });
    return { text, citations };
  });
}

const markError = error => compactText(error?.name === 'TimeoutError' ? '读取超时。' : error?.message || String(error)).slice(0, 320);

function createProjectResearch(file) {
  const store = createJsonStore(file, { projects: {} });
  const active = new Map();

  async function write(row) {
    await store.update(state => ({ ...state, projects: { ...state.projects, [row.projectId]: row } }));
  }
  async function validateInputs(row, access, guard) {
    for (const source of row.sources.filter(item => item.status === 'read')) {
      if (source.kind === 'web') await access.authorizeWeb(new URL(source.location));
      else await access.validateLocal(source.key, source.hash);
      await guard();
    }
  }
  async function run(row, access, signal) {
    const guard = async () => { signal.throwIfAborted(); await access.guard(); signal.throwIfAborted(); };
    try {
      const hosts = new Set(row.plan.urls.map(url => new URL(url).hostname));
      const inputs = [], sourceById = new Map();
      for (const source of row.sources) {
        await guard();
        try {
          const data = source.kind === 'project' ? await access.readLocal(source.key, signal, row.plan.question)
            : await readPublicResearchPage(source.key, { hosts, authorize: access.authorizeWeb, signal });
          await guard();
          if (!data.text?.trim()) throw Error('来源未提供可读的正文。');
          const id = source.kind === 'project' ? source.key : 'web:' + createHash('sha256').update(source.key).digest('hex');
          Object.assign(source, { status: 'read', location: data.location, hash: data.hash, readAt: new Date().toISOString() });
          inputs.push({ ...data, kind: source.kind, id });
          sourceById.set(id, source);
        } catch (error) {
          await guard();
          Object.assign(source, { status: 'unavailable', error: markError(error) });
        }
        await write(row);
      }
      await guard();
      if (!inputs.length) throw Error('没有可用于报告的已读来源。');
      row.phase = 'retrieving';
      await write(row);
      const { results, ...retrieval } = await access.search({ question: row.plan.question, sources: inputs, guard, signal });
      const evidence = results.map(({ source, text, locator }, index) => {
        const entry = sourceById.get(source);
        if (!entry) throw Error('检索结果不属于本次授权资料。');
        return { id: 'E' + (index + 1), sourceId: entry.id, status: 'read', text, locator, hash: entry.hash };
      });
      await validateInputs(row, access, guard);
      row.retrieval = retrieval;
      row.phase = 'writing';
      await write(row);
      const raw = evidence.length ? await access.summarize(row.plan, evidence, signal) : null;
      await guard();
      await validateInputs(row, access, guard);
      row.findings = raw === null ? [] : verifyResearchReport(raw, evidence);
      row.evidence = evidence;
      row.outcome = row.findings.length ? 'supported' : 'insufficient-evidence';
      row.status = 'complete';
    } catch (error) {
      row.status = signal.aborted ? 'stopped' : 'failed';
      row.error = signal.aborted ? '已停止，保留来源和当前进度。' : markError(error);
    }
    row.phase = 'finished';
    row.updatedAt = new Date().toISOString();
    await write(row);
  }

  function launch(projectId, access, input, resumeId) {
    if (active.has(projectId)) throw Error('该项目已有研究正在运行。');
    const plan = resumeId ? null : normalizeResearchPlan(input);
    const controller = new AbortController();
    const job = { controller };
    active.set(projectId, job);
    const started = store.update(async state => {
      await access.guard();
      const previous = Object.hasOwn(state.projects, projectId) ? state.projects[projectId] : null;
      if (resumeId && (previous?.id !== resumeId || previous.status === 'complete')) throw Error('研究记录已变化，请先重新打开。');
      if (plan) await access.verifySelection(plan.localIds);
      await access.guard();
      const sourceEntries = plan ? [...plan.localIds.map(key => ({ kind: 'project', key })), ...plan.urls.map(key => ({ kind: 'web', key }))] : null;
      const row = resumeId ? { projectId, id: previous.id, plan: previous.plan, findings: [],
        sources: previous.sources.map(({ id, key, kind }) => ({ id, key, kind, status: 'pending' })) } : { projectId, id: randomUUID(), plan,
        sources: sourceEntries.map((source, index) => ({ ...source, id: 'S' + (index + 1), status: 'pending' })), findings: [] };
      Object.assign(row, { status: 'running', phase: 'reading', error: '', updatedAt: new Date().toISOString() });
      job.id = row.id;
      return { ...state, projects: { ...state.projects, [projectId]: row } };
    }).then(state => state.projects[projectId]);
    job.finished = started.then(row => run(structuredClone(row), access, controller.signal)).finally(() => active.delete(projectId));
    job.finished.catch(() => {});
    return started;
  }

  return {
    async get(projectId, access) {
      const { projects } = await store.read();
      let row = Object.hasOwn(projects, projectId) ? projects[projectId] : null;
      if (row?.status === 'running' && active.get(projectId)?.id !== row.id) {
        row = { ...row, status: 'stopped', phase: 'finished', error: '上次运行已中断，已保存读取进度。' };
      }
      if (row && row.status !== 'running' && access) {
        const stale = new Set();
        for (const source of row.sources.filter(item => item.kind === 'project' && item.status === 'read')) {
          try { await access.validateLocal(source.key, source.hash); } catch { stale.add(source.id); }
        }
        await access.guard();
        if (stale.size) return { ...row, status: 'stale', findings: [], evidence: [], outcome: undefined,
          error: '原资料已变更或撤权。请更新项目资料后新建研究。',
          sources: row.sources.map(source => stale.has(source.id) ? { id: source.id, key: source.key, kind: source.kind, status: 'unavailable' } : source) };
      }
      return row;
    },
    launch,
    stop(projectId, id) {
      const job = active.get(projectId);
      if (job && (!id || job.id === id)) job.controller.abort();
    },
    async shutdown() {
      const jobs = [...active.values()];
      for (const job of jobs) job.controller.abort();
      await Promise.allSettled(jobs.map(job => job.finished));
    },
  };
}

module.exports = { createProjectResearch, normalizeResearchPlan, readPublicResearchPage, verifyResearchReport };
