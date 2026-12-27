import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import knowledgeSearch from '../electron/knowledge-search.cjs';

const { createKnowledgeSearch, knowledgeScope } = knowledgeSearch;

test('a requested subtitle timestamp survives low rerank scores within the authorized sources', async t => {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, 'scodex-knowledge-time-'));
  const vector = [1, ...Array(1023).fill(0)];
  const search = createKnowledgeSearch(directory, {
    version: 'fixture-model',
    embed: async texts => texts.map(() => vector),
    rerank: async (_, texts) => texts.map((_, index) => ({ index, relevance_score: -10 })),
  });
  t.after(async () => {
    await search.close();
    assert.equal(path.dirname(await realpath(directory)), temp);
    await rm(directory, { recursive: true });
  });
  const subtitle = (id, start, end, text) => {
    const body = `WEBVTT\n\n${start} --> ${end}\n${text}\n`;
    return { id, kind: 'project', location: id + '.vtt', text: body, hash: createHash('sha256').update(body).digest('hex') };
  };
  const wanted = subtitle('tail', '00:09:34.000', '00:09:35.000', '是否确认先实施第 1、2 项？');
  const previous = subtitle('earlier', '00:09:33.000', '00:09:34.000', '此前讨论的事项已经核对。');
  const scope = knowledgeScope('isolated-project', directory);
  const ask = (question, sources) => search.search({ scope, question, sources, guard: async () => {} });

  const result = await ask('录屏 09:34 出现的具体实施确认文字是什么？', [wanted, previous]);
  assert.equal(result.mode, 'hybrid');
  assert.equal(result.reranked, true);
  assert.equal(result.timed, 1);
  assert.deepEqual(result.results.map(item => [item.source, item.locator.startMs]), [['tail', 574000]]);

  const revoked = await ask('09:34 显示什么？', [previous]);
  assert.equal(revoked.timed, 0);
  assert.deepEqual(revoked.results, []);
});

test('dense retrieval retains moderate similarities for the reranker to assess', async t => {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, 'scodex-knowledge-similarity-'));
  const documentVector = Array(1024).fill(0);
  documentVector[0] = 1;
  const queryVector = Array(1024).fill(0);
  queryVector[0] = 0.3;
  queryVector[1] = Math.sqrt(1 - queryVector[0] ** 2);
  const search = createKnowledgeSearch(directory, {
    version: 'fixture-model',
    embed: async texts => texts.map(text => text === 'moderate similarity question' ? queryVector : documentVector),
    rerank: async (_, texts) => texts.map((_, index) => ({ index, relevance_score: 0 })),
  });
  t.after(async () => {
    await search.close();
    assert.equal(path.dirname(await realpath(directory)), temp);
    await rm(directory, { recursive: true });
  });

  const body = '## Evidence\nA passage supported by the source.\n';
  const source = { id: 'moderate-source', kind: 'project', location: 'moderate-source.md', text: body,
    hash: createHash('sha256').update(body).digest('hex') };
  const result = await search.search({ scope: knowledgeScope('moderate-project', directory),
    question: 'moderate similarity question', sources: [source], guard: async () => {} });

  assert.equal(result.mode, 'hybrid');
  assert.ok(result.vector > 0);
  assert.deepEqual(result.results.map(item => item.locator.label), ['Evidence']);
});

test('reranking keeps answer evidence below zero while filtering lower-confidence matches', async t => {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, 'scodex-knowledge-rerank-floor-'));
  const vector = [1, ...Array(1023).fill(0)];
  const search = createKnowledgeSearch(directory, {
    version: 'fixture-model',
    embed: async texts => texts.map(() => vector),
    rerank: async (_, texts) => texts.map((text, index) => ({ index,
      relevance_score: text.includes('## Evidence') ? -5.62 : -6.01 })),
  });
  t.after(async () => {
    await search.close();
    assert.equal(path.dirname(await realpath(directory)), temp);
    await rm(directory, { recursive: true });
  });

  const body = '## Evidence\nAn answer passage with direct support.\n## Weak\nA weaker unrelated passage.\n';
  const source = { id: 'rerank-source', kind: 'project', location: 'rerank-source.md', text: body,
    hash: createHash('sha256').update(body).digest('hex') };
  const result = await search.search({ scope: knowledgeScope('rerank-project', directory),
    question: 'What passage supports the answer?', sources: [source], guard: async () => {} });

  assert.equal(result.reranked, true);
  assert.deepEqual(result.results.map(item => item.locator.label), ['Evidence']);
  assert.equal(result.results[0].relevance, -5.62);
});

test('video OCR indexing uses the current sampled frames even when the original file hash is unchanged', async t => {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, 'scodex-knowledge-video-'));
  const search = createKnowledgeSearch(directory);
  t.after(async () => {
    await search.close();
    assert.equal(path.dirname(await realpath(directory)), temp);
    await rm(directory, { recursive: true });
  });
  const scope = knowledgeScope('isolated-video-project', directory);
  const source = { id: 'recording', kind: 'project', location: 'recording.mp4', hash: 'a'.repeat(64) };
  const ask = (question, startMs, text) => search.search({ scope, question, guard: async () => {}, sources: [
    { ...source, text, sections: [{ start: 0, end: text.length, ocr: true, startMs, endMs: startMs + 1000 }] },
  ] });
  const initial = await ask('05:00 画面', 300000, '最初的测试画面');
  assert.equal(initial.results[0]?.locator.startMs, 300000);
  const followUp = await ask('09:34 画面', 574000, '明确的实施确认');
  assert.equal(followUp.cacheHits, 0);
  assert.equal(followUp.timed, 1);
  assert.deepEqual(followUp.results.map(item => [item.text, item.locator.startMs, item.locator.ocr]),
    [['明确的实施确认', 574000, true]]);
  const repeat = await ask('09:34 显示什么？', 574000, '明确的实施确认');
  assert.equal(repeat.cacheHits, 1);
  assert.equal(repeat.timed, 1);
});

test('an explicit record identifier restricts results before reranking', async t => {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, 'scodex-knowledge-identifier-'));
  const vector = [1, ...Array(1023).fill(0)];
  const search = createKnowledgeSearch(directory, {
    version: 'fixture-model',
    embed: async texts => texts.map(() => vector),
    rerank: async (_, texts) => texts.map((text, index) => ({ index,
      relevance_score: text.includes('1.8 MPa') ? -1 : 3 })),
  });
  t.after(async () => {
    await search.close();
    assert.equal(path.dirname(await realpath(directory)), temp);
    await rm(directory, { recursive: true });
  });
  const source = (id, label, text) => ({ id, kind: 'project', location: id + '.md', text,
    hash: createHash('sha256').update(text).digest('hex'),
    sections: [{ start: 0, end: text.length, label }] });
  const wrong = source('neighbor', 'QF-4017', '编号 QF-4017 的检验压力为 3.6 MPa。');
  const right = source('requested', '记录 QF-401', '额定检验压力 1.8 MPa。');
  const sources = [wrong, right];
  const scope = knowledgeScope('identifier-project', directory);
  const ask = (question, documents = sources, project = scope) =>
    search.search({ scope: project, question, sources: documents, guard: async () => {} });

  const matched = await ask('编号：ＱＦ－４０１ 的检验压力是多少？');
  assert.deepEqual(matched.results.map(item => item.source), ['requested']);
  assert.equal(matched.results[0].text, right.text);
  assert.deepEqual((await ask('编号 QF-405 的检验压力是多少？')).results, []);
  assert.deepEqual((await ask('编号 QF-401 的检验压力是多少？', [wrong])).results, []);
  const otherProject = knowledgeScope('another-project', directory);
  assert.deepEqual((await ask('编号 QF-401 的检验压力是多少？', [wrong], otherProject)).results, []);
  assert.equal((await ask('比较编号 QF-401 和 QF-4017 的检验压力')).results.length, 2);
});
