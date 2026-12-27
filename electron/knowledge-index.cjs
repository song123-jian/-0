'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { Worker, parentPort, workerData } = require('node:worker_threads');

const INDEX_VERSION = 1;
const DIMENSIONS = 1024;
const MIN_VECTOR_SIMILARITY = 0.25;
const digest = /^[a-f\d]{64}$/u;
const RECORD_IDENTIFIER = /(?<![a-z0-9_.-])[a-z][a-z0-9]{0,15}-\d[a-z0-9]{1,11}(?:[-.][a-z0-9]{1,12})*(?![a-z0-9_-])/gu;
const recordIdentifiers = value => value.normalize('NFKC').toLowerCase().matchAll(RECORD_IDENTIFIER);

function hasIdentifier(row, identifier) {
  return [row.text, row.locator.label || ''].some(text => {
    for (const match of recordIdentifiers(text)) if (match[0] === identifier) return true;
    return false;
  });
}

function openIndex(directory, scope) {
  if (!digest.test(scope)) throw Error('知识索引范围无效。');
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(directory, { recursive: true });
  const name = path.join(directory, scope + '.sqlite');
  if (fs.existsSync(name) && !fs.lstatSync(name).isFile()) throw Error('知识索引目标不是普通文件。');
  const db = new DatabaseSync(name);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version === 0) db.exec(
      'BEGIN IMMEDIATE;'
      + 'CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, hash TEXT NOT NULL, model TEXT NOT NULL, clipped INTEGER NOT NULL);'
      + 'CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY, source TEXT NOT NULL, part INTEGER NOT NULL, text TEXT NOT NULL,'
      + ' locator TEXT NOT NULL, vector BLOB);'
      + 'CREATE INDEX IF NOT EXISTS chunks_by_source ON chunks(source);'
      + 'CREATE VIRTUAL TABLE IF NOT EXISTS chunk_terms USING fts5(words, tokenize="unicode61 remove_diacritics 2");'
      + 'PRAGMA user_version=' + INDEX_VERSION + '; COMMIT;');
    else if (version !== INDEX_VERSION) throw Error('本机知识索引版本不兼容。');
    return db;
  } catch (error) { db.close(); throw error; }
}

function removeSource(db, id) {
  db.prepare('DELETE FROM chunk_terms WHERE rowid IN (SELECT id FROM chunks WHERE source=?)').run(id);
  db.prepare('DELETE FROM chunks WHERE source=?').run(id);
  db.prepare('DELETE FROM sources WHERE id=?').run(id);
}

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try { action(); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function unitVector(values) {
  if (!Array.isArray(values) || values.length !== DIMENSIONS || values.some(x => !Number.isFinite(x))) return null;
  const norm = Math.sqrt(values.reduce((sum, val) => sum + val * val, 0));
  if (!Number.isFinite(norm) || norm === 0) return null;
  return values.map(value => value / norm);
}

function encodeVector(values) {
  const unit = unitVector(values);
  if (!unit) return null;
  const bytes = Buffer.alloc(DIMENSIONS * 4);
  unit.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return bytes;
}

function replaceSource(db, { source, chunks, model, vectors, clipped }) {
  transaction(db, () => {
    removeSource(db, source.id);
    db.prepare('INSERT INTO sources(id,hash,model,clipped) VALUES(?,?,?,?)').run(source.id, source.hash, model, clipped ? 1 : 0);
    const write = db.prepare('INSERT INTO chunks(source,part,text,locator,vector) VALUES(?,?,?,?,?)');
    const addTerms = db.prepare('INSERT INTO chunk_terms(rowid,words) VALUES(?,?)');
    chunks.forEach((chunk, index) => {
      const { lastInsertRowid } = write.run(source.id, index + 1, chunk.text, JSON.stringify(chunk.locator), encodeVector(vectors?.[index]));
      addTerms.run(lastInsertRowid, chunk.terms);
    });
  });
}

function recall(db, { refs, words, query, model, identifier, times = [] }) {
  if (!refs.length) return { lexical: [], dense: [], timed: [], exact: [] };
  const allow = refs.map(({ id, hash }) => id + ':' + hash);
  const queryVector = unitVector(query);
  const rows = db.prepare('SELECT chunks.*, sources.model FROM chunks JOIN sources ON chunks.source=sources.id'
    + " WHERE sources.id || ':' || sources.hash IN (SELECT value FROM json_each(?))").all(JSON.stringify(allow));
  const byId = new Map(rows.map(({ vector, model, locator, ...row }) => [row.id, { ...row, locator: JSON.parse(locator) }]));
  const timed = times.length ? [...byId.values()].filter(({ locator }) =>
    times.some(time => locator.startMs <= time && time < locator.endMs)).slice(0, 6) : [];
  const candidates = identifier ? rows.filter(row => hasIdentifier(byId.get(row.id), identifier)) : rows;
  const lexical = words.length && candidates.length ? db.prepare(
    'SELECT rowid id, bm25(chunk_terms) AS score FROM chunk_terms WHERE chunk_terms MATCH ?'
    + ' AND rowid IN (SELECT value FROM json_each(?)) ORDER BY score, rowid LIMIT 30'
  ).all(words.map(word => '"' + word + '"').join(' OR '), JSON.stringify(candidates.map(row => row.id))).map(row => byId.get(row.id)) : [];
  const dense = queryVector ? candidates.flatMap(row => {
    if (row.model !== model || row.vector?.byteLength !== DIMENSIONS * 4) return [];
    const view = new DataView(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength);
    let similarity = 0;
    for (let i = 0; i < DIMENSIONS; i++) similarity += view.getFloat32(i * 4, true) * queryVector[i];
    return similarity >= MIN_VECTOR_SIMILARITY ? [{ ...byId.get(row.id), similarity }] : [];
  }).sort((a, b) => b.similarity - a.similarity || a.id - b.id).slice(0, 30) : [];
  const exact = identifier && !lexical.length && !dense.length ? candidates.slice(0, 30).map(row => byId.get(row.id)) : [];
  return { lexical, dense, timed, exact };
}

function handle({ scope, action, data }) {
  const db = openIndex(workerData.directory, scope);
  try {
    if (action === 'list') return db.prepare('SELECT id,hash,model,clipped FROM sources').all();
    if (action === 'replace') return replaceSource(db, data);
    if (action === 'remove') return transaction(db, () => data.forEach(id => removeSource(db, id)));
    if (action === 'recall') return recall(db, data);
    throw Error('知识索引操作无效。');
  } finally { db.close(); }
}

if (parentPort && workerData?.kind === 'scodex-knowledge-index') {
  parentPort.on('message', message => {
    try { parentPort.postMessage({ id: message.id, data: handle(message) }); }
    catch (error) { parentPort.postMessage({ id: message.id, error: error.message }); }
  });
}

function createKnowledgeIndex(directory) {
  let worker, nextId = 0, closed = false;
  const pending = new Map();
  function start() {
    if (closed) throw Error('知识索引已关闭。');
    const thread = new Worker(__filename, { workerData: { kind: 'scodex-knowledge-index', directory } });
    const stop = error => {
      if (worker !== thread) return;
      worker = null;
      for (const request of pending.values()) request.reject(error);
      pending.clear();
    };
    thread.on('message', ({ id, data, error }) => {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.reject(Error(error));
      else request.resolve(data);
      if (!pending.size) thread.unref();
    });
    thread.on('error', stop);
    thread.on('exit', () => stop(Error('知识索引进程已退出。')));
    return thread;
  }
  return {
    async run(scope, action, data) {
      const thread = worker ||= start();
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        thread.ref();
        try { thread.postMessage({ id, scope, action, data }); }
        catch (error) { pending.delete(id); if (!pending.size) thread.unref(); reject(error); }
      });
    },
    async close() {
      closed = true;
      if (worker) await worker.terminate();
    },
  };
}

module.exports = { createKnowledgeIndex, recordIdentifiers };
