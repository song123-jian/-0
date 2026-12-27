'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { createKnowledgeIndex, recordIdentifiers } = require('./knowledge-index.cjs');
const { estimateTokens } = require('./context-compression.cjs');
const { requestedVideoTimes } = require('./chat-video-format.cjs');

const MAX_CHUNKS = 96;
const MAX_CHARS = 1800;
const OVERLAP = 180;
const MAX_CHUNK_TOKENS = 700;
const PARSER_VERSION = '3:';
// The shipped model returns raw relevance logits. Relevant paraphrases can score below zero.
// This floor selects evidence to inspect. The report still needs to establish an answer with citations.
const MIN_RERANK_LOGIT = -5.7;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stopWords = new Set('的 了 和 与 是 这 那 有 在 请 为什么 什么 哪个 哪些 是否 可以 多少 如何 怎么 一个 查找 资料 报告 a an and in of on or the to what which why how is'.split(' '));
const compact = text => text.replace(/\s+/gu, ' ').trim();

function terms(text) {
  const normalized = text.normalize('NFKC').toLowerCase();
  const words = [...segmenter.segment(normalized)].filter(item => item.isWordLike)
    .map(item => item.segment).filter(word => /^[\p{L}\p{N}_]+$/u.test(word) && !stopWords.has(word) && word.length <= 80);
  return words;
}

function requestedIdentifier(question) {
  const normalized = question.normalize('NFKC').toLowerCase();
  const matches = [...recordIdentifiers(normalized)];
  if (new Set(matches.map(match => match[0])).size !== 1) return null;

  // Apply literal lookup only when the question names the identifier as such.
  const match = matches.find(item =>
    /(?:编号|单号|批号|\b(?:id|serial|ticket))\s*(?:[为是:#]\s*)?["“']?$/u.test(normalized.slice(0, item.index)));
  return match?.[0] || null;
}

function splitRange(text, start) {
  let end = Math.min(text.length, start + MAX_CHARS);
  while (estimateTokens(text.slice(start, end)) > MAX_CHUNK_TOKENS) {
    end = start + Math.floor((end - start) * 0.8);
  }
  if (end < text.length) {
    const boundaryStart = start + Math.floor((end - start) * 0.6);
    const window = text.slice(boundaryStart, end);
    const boundary = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('。'), window.lastIndexOf('. '));
    if (boundary >= 0) end = boundaryStart + boundary + 1;
    if (/[\ud800-\udbff]/u.test(text[end - 1])) end--;
  }
  return end;
}

function subtitleSections(text) {
  const cues = [];
  const times = /^(\d{2}:\d{2}:\d{2}\.\d{3}) --> (\d{2}:\d{2}:\d{2}\.\d{3})[^\r\n]*\r?\n/gmu;
  const toMilliseconds = value => {
    const [hours, minutes, seconds] = value.split(':').map(Number);
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
  };
  for (const match of text.matchAll(times)) {
    const start = match.index + match[0].length;
    const next = /\r?\n[ \t]*\r?\n/u.exec(text.slice(start));
    const startMs = toMilliseconds(match[1]), endMs = toMilliseconds(match[2]);
    if (endMs > startMs) cues.push({ start, end: next ? start + next.index : text.length,
      label: match[1] + '–' + match[2], startMs, endMs });
  }
  return cues;
}

function chunkSource({ text, sections, kind, location }) {
  if (!sections?.length && /\.vtt$/iu.test(location || '')) sections = subtitleSections(text);
  const headings = !sections?.length && /\.md$/iu.test(location || '') ? [...text.matchAll(/^#{1,6}[ \t]+(.+)$/gmu)] : [];
  const divisions = sections?.length ? sections : [
    { start: 0, end: headings[0]?.index ?? text.length },
    ...headings.map((match, index) => ({ start: match.index, end: headings[index + 1]?.index ?? text.length, label: match[1].trim() })),
  ];
  const chunks = [];
  let clipped = false, fileLine = 1, lastOffset = 0;
  for (const section of divisions) {
    fileLine += (text.slice(lastOffset, section.start).match(/\n/gu) || []).length;
    lastOffset = section.start;
    const body = text.slice(section.start, section.end);
    let line = section.line || fileLine, lastStart = 0, firstRow = 0, lastRow = 0;
    for (let start = 0; start < body.length;) {
      if (chunks.length >= MAX_CHUNKS) { clipped = true; break; }
      const end = splitRange(body, start);
      const raw = body.slice(start, end), content = compact(raw);
      line += (body.slice(lastStart, start).match(/\n/gu) || []).length;
      lastStart = start;
      if (content) {
        const { label, page, slide, sheet, startMs, endMs, rows, ocr } = section;
        while (rows?.[firstRow + 1]?.offset <= section.start + start) firstRow++;
        while (rows?.[lastRow + 1]?.offset < section.start + end) lastRow++;
        chunks.push({ text: content, terms: terms(content).join(' '), locator: {
          kind: kind || 'text', line, endLine: line + (raw.trimEnd().match(/\n/gu) || []).length,
          ...(label && { label: label.slice(0, 140) }), ...(page && { page }), ...(slide && { slide }),
          ...(sheet && { sheet, ...(rows?.length && { row: rows[firstRow].number, endRow: rows[lastRow].number }) }),
          ...(ocr === true && { ocr: true }),
          ...(Number.isFinite(startMs) && { startMs, endMs }),
        } });
      }
      if (end === body.length) break;
      start = end - Math.min(OVERLAP, Math.floor((end - start) * 0.12));
      if (/[\udc00-\udfff]/u.test(body[start])) start++;
    }
    if (clipped) break;
  }
  return { chunks, clipped };
}

function fuse(lexical, dense) {
  const candidates = new Map();
  const collect = (rows, lane) => rows.forEach((item, index) => {
    const current = candidates.get(item.id) || { ...item, score: 0 };
    current.score += 1 / (61 + index);
    current[lane] = index + 1;
    candidates.set(item.id, current);
  });
  collect(lexical, 'lexicalRank');
  collect(dense, 'vectorRank');
  return [...candidates.values()].sort((a, b) => b.score - a.score || a.id - b.id);
}

const knowledgeScope = (projectId, root) => createHash('sha256').update(JSON.stringify([projectId, root])).digest('hex');

function indexSourceHash({ hash, location, text, sections }) {
  if (!/\.(?:mp4|webm)$/iu.test(location || '')) return hash;
  // A different requested time can add a new OCR frame for the same video bytes.
  return createHash('sha256').update(JSON.stringify([hash, text, sections])).digest('hex');
}

function createKnowledgeSearch(directory, models) {
  const index = createKnowledgeIndex(directory);
  return {
    async search({ scope, question, sources, guard, signal, limit = 8 }) {
      const startedAt = performance.now(), id = randomUUID();
      const check = async () => { signal?.throwIfAborted(); await guard(); signal?.throwIfAborted(); };
      await check();
      const cached = new Map((await index.run(scope, 'list')).map(source => [source.id, source]));
      const model = models?.version || '';
      let query = null, warnings = [], cacheHits = 0, clipping = 0;
      const refs = sources.map(source => ({ id: source.id, hash: indexSourceHash(source) }));
      const unreadablePages = sources.reduce((total, source) => total + (source.unreadablePages || 0), 0);
      try { if (models && sources.length) [query] = await models.embed([question], signal); }
      catch { await check(); warnings.push('本地向量模型不可用，本次使用关键词召回。'); }
      for (const [position, source] of sources.entries()) {
        await check();
        const ref = refs[position];
        const expected = PARSER_VERSION + (query ? model : '');
        const previous = cached.get(source.id);
        if (previous?.hash === ref.hash && (previous.model === expected || !query && previous.model.startsWith(PARSER_VERSION))) {
          cacheHits++;
          clipping += previous.clipped;
          continue;
        }
        const { chunks, clipped } = chunkSource(source);
        let vectors = null;
        if (query && chunks.length) {
          try {
            vectors = [];
            for (let at = 0; at < chunks.length; at += 6) {
              await check();
              vectors.push(...await models.embed(chunks.slice(at, at + 6).map(chunk => chunk.text), signal));
            }
          } catch {
            await check();
            query = null;
            vectors = null;
            warnings.push('向量索引更新中断，本次使用关键词召回。');
          }
        }
        await check();
        await index.run(scope, 'replace', { source: ref, chunks, model: PARSER_VERSION + (vectors ? model : ''), vectors, clipped });
        clipping += Number(clipped);
      }
      await check();
      const tokens = [...new Set(terms(question))].slice(0, 24);
      const times = requestedVideoTimes(question);
      const identifier = times.length ? null : requestedIdentifier(question);
      const recall = await index.run(scope, 'recall', { refs, words: tokens, query, model: PARSER_VERSION + model, times, identifier });
      const timedIds = new Set(recall.timed.map(item => item.id));
      // Explicit time references identify subtitle evidence independently of its semantic score.
      const fused = fuse(recall.lexical, recall.dense);
      let ranked = (fused.length ? fused : recall.exact).filter(item => !timedIds.has(item.id)).slice(0, 16), reranked = false;
      if (query && ranked.length) {
        try {
          const scores = await models.rerank(question, ranked.map(item => item.text), signal);
          ranked = scores.filter(row => row.relevance_score >= MIN_RERANK_LOGIT)
            .sort((a, b) => b.relevance_score - a.relevance_score || a.index - b.index)
            .map(row => ({ ...ranked[row.index], relevance: row.relevance_score }));
          reranked = true;
        } catch { await check(); warnings.push('本地重排不可用，保留融合排序。'); }
      }
      if (clipping) warnings.push(clipping + ' 份资料超过单次索引范围，已标出部分覆盖。');
      if (unreadablePages) warnings.push(unreadablePages + ' 页 PDF 没有可用文字，请对照原件。');
      await check();
      return { id, mode: query ? 'hybrid' : 'keyword', reranked, cacheHits, warnings, elapsedMs: Math.round(performance.now() - startedAt),
        lexical: recall.lexical.length, vector: recall.dense.length, timed: recall.timed.length,
        results: [...recall.timed, ...ranked].slice(0, Math.max(1, Math.min(10, limit))) };
    },
    async remove(scope, ids) { if (ids.length) await index.run(scope, 'remove', ids); },
    close: () => index.close(),
  };
}

module.exports = { createKnowledgeSearch, knowledgeScope, chunkSource, terms, fuse };
