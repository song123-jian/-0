'use strict';

const { createReadStream } = require('node:fs');
const { constants: bufferConstants } = require('node:buffer');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');
const { createGzip, createGunzip } = require('node:zlib');
const { stageAtomicFile } = require('./atomic-file.cjs');

function fileBytes(file, compressed, highWaterMark) {
  const input = createReadStream(file, { highWaterMark });
  return compressed ? input.compose(createGunzip()) : input;
}

function sizeError() {
  return Object.assign(new Error('聊天文件超过容量上限。'), { code: 'SCODEX_BACKUP_SIZE' });
}

function recordSizeError() {
  return Object.assign(new Error('备份中的单条记录过大，无法读取。'), { code: 'SCODEX_BACKUP_RECORD_SIZE' });
}

class ConversationJsonReader {
  constructor(chunks, { onConversation, maxValueChars, maxRecordBytes, maxMetadataBytes }) {
    this.chunks = chunks[Symbol.asyncIterator]();
    this.onConversation = onConversation;
    this.maxValueChars = maxValueChars;
    this.maxRecordBytes = maxRecordBytes;
    this.remainingMetadata = maxMetadataBytes;
    this.chunk = '';
    this.offset = 0;
    this.stringPart = /["\\]/g;
    this.structural = /[\[\]{}",:]/g;
  }

  async more() {
    while (this.offset >= this.chunk.length) {
      const next = await this.chunks.next();
      if (next.done) return false;
      this.chunk = next.value;
      this.offset = 0;
    }
    return true;
  }

  async peek() {
    while (await this.more()) {
      while (this.offset < this.chunk.length && ' \t\r\n'.includes(this.chunk[this.offset])) this.offset++;
      if (this.offset < this.chunk.length) return this.chunk[this.offset];
    }
    return '';
  }

  async take(character) {
    if (await this.peek() !== character) throw new SyntaxError('聊天 JSON 的结构无效。');
    this.offset++;
  }

  async value(delimiters, { record = false, metadata = false } = {}) {
    let depth = 0, string = false, escaped = false, chars = 0, bytes = 0;
    const maxBytes = record ? this.maxRecordBytes : metadata ? this.remainingMetadata : Infinity;
    const chunks = [];
    const append = start => {
      chars += this.offset - start;
      if (chars > this.maxValueChars) throw recordSizeError();
      const part = this.chunk.slice(start, this.offset);
      if (Number.isFinite(maxBytes) && (bytes += Buffer.byteLength(part)) > maxBytes) {
        if (metadata) throw new Error('备份的描述信息过大。');
        throw recordSizeError();
      }
      chunks.push(part);
    };
    const finish = () => {
      if (metadata) this.remainingMetadata -= bytes;
      return JSON.parse(chunks.join(''));
    };
    while (await this.more()) {
      const start = this.offset;
      while (this.offset < this.chunk.length) {
        if (escaped) { this.offset++; escaped = false; continue; }
        const pattern = string ? this.stringPart : this.structural;
        pattern.lastIndex = this.offset;
        const match = pattern.exec(this.chunk);
        if (!match) { this.offset = this.chunk.length; break; }
        const token = match[0];
        if (!string && !depth && delimiters.includes(token)) {
          this.offset = match.index;
          append(start);
          return finish();
        }
        this.offset = match.index + 1;
        if (token === '"') string = !string;
        else if (string && token === '\\') escaped = true;
        else if (token === '[' || token === '{') depth++;
        else if (token === ']' || token === '}') depth--;
      }
      append(start);
    }
    return finish();
  }

  async array(onItem) {
    await this.take('[');
    const result = [];
    if (await this.peek() !== ']') {
      for (;;) {
        const item = await this.value(',]', { record: Boolean(onItem) });
        if (onItem) await onItem(item); else result.push(item);
        if (await this.peek() !== ',') break;
        this.offset++;
      }
    }
    await this.take(']');
    return result;
  }

  async object() {
    await this.take('{');
    const result = Object.create(null);
    if (await this.peek() !== '}') {
      for (;;) {
        const key = await this.value(':', { metadata: true });
        if (typeof key !== 'string') throw new SyntaxError('聊天 JSON 字段名无效。');
        await this.take(':');
        if (this.onConversation && Object.hasOwn(result, key)) throw new SyntaxError('备份包含重复字段。');
        result[key] = key === 'conversations' && await this.peek() === '[' ? await this.array(this.onConversation) : await this.value(',}', { metadata: true });
        if (await this.peek() !== ',') break;
        this.offset++;
      }
    }
    await this.take('}');
    return result;
  }

  async read() {
    const first = await this.peek();
    if (this.onConversation && first !== '{') throw new SyntaxError('聊天备份必须是 JSON 对象。');
    const value = first === '{' ? await this.object() : first === '[' ? await this.array() : await this.value('');
    if (await this.peek()) throw new SyntaxError('聊天 JSON 有多余内容。');
    return value;
  }
}

async function readConversationJson(file, { compressed = false, maxBytes = Infinity, chunkBytes = 128 * 1024,
  maxValueChars = bufferConstants.MAX_STRING_LENGTH, maxRecordBytes = Infinity, maxMetadataBytes = Infinity, onConversation, onBytes } = {}) {
  const input = fileBytes(file, compressed, chunkBytes);
  const decoder = new StringDecoder('utf8');
  async function* textChunks() {
    let bytes = 0;
    for await (const chunk of input) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw sizeError();
      onBytes?.(chunk);
      yield decoder.write(chunk);
    }
    yield decoder.end();
  }
  try { return await new ConversationJsonReader(textChunks(), { onConversation, maxValueChars, maxRecordBytes, maxMetadataBytes }).read(); }
  finally { input.destroy(); }
}

async function* jsonChunks(value, maxRecordBytes) {
  yield '{';
  let first = true;
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (!first) yield ',';
    first = false;
    yield JSON.stringify(key) + ':';
    if (key !== 'conversations' || !item || !(Array.isArray(item) || item[Symbol.asyncIterator])) { yield JSON.stringify(item); continue; }
    yield '[';
    let firstChat = true;
    for await (const chat of item) {
      if (!firstChat) yield ',';
      firstChat = false;
      const record = JSON.stringify(chat) ?? 'null';
      if (Number.isFinite(maxRecordBytes) && Buffer.byteLength(record) > maxRecordBytes) throw recordSizeError();
      yield record;
    }
    yield ']';
  }
  yield '}';
}

async function writeConversationJson(file, value, { compressed = false, maxBytes = Infinity, maxRecordBytes = Infinity } = {}) {
  let bytes = 0;
  const hash = createHash('sha256');
  async function* encoded() {
    for await (const part of jsonChunks(value, maxRecordBytes)) {
      const chunk = Buffer.from(part, 'utf8');
      bytes += chunk.length;
      if (bytes > maxBytes) throw sizeError();
      hash.update(chunk);
      yield chunk;
    }
  }
  await stageAtomicFile(file, async handle => {
    const chunks = compressed ? Readable.from(encoded()).compose(createGzip()) : encoded();
    for await (const chunk of chunks) await handle.writeFile(chunk);
  }, { verify: async staged => {
    const actual = createHash('sha256');
    let written = 0;
    for await (const chunk of fileBytes(staged, compressed, 128 * 1024)) {
      actual.update(chunk);
      written += chunk.length;
    }
    if (written !== bytes || actual.digest('hex') !== hash.digest('hex')) {
      throw new Error('聊天文件写入核对失败，原文件已保留。');
    }
  } });
  return bytes;
}

module.exports = { readConversationJson, writeConversationJson };
