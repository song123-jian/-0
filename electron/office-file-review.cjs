const path = require('node:path');
const { SaxesParser } = require('saxes');
const { archive } = require('./document-text.cjs');

const mainParts = { '.docx': 'word/document.xml', '.pptx': 'ppt/presentation.xml', '.xlsx': 'xl/workbook.xml' };
const maxEvidenceBytes = 128 * 1024;

function supportedOfficeFile(name) {
  return Object.hasOwn(mainParts, path.extname(name).toLowerCase());
}

function partText(name, bytes) {
  if (bytes === null) return null;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw Error('Binary Office part');
  if (name === 'scodex/content.json') JSON.parse(text);
  else {
    const parser = new SaxesParser({ xmlns: true });
    parser.on('doctype', () => { throw Error('Office XML cannot contain a DTD'); });
    parser.write(text).close();
  }
  return text;
}

async function officeReviewDiff(name, before, after) {
  const main = mainParts[path.extname(name).toLowerCase()];
  const unreadable = { reviewable: false, diff: '办公文件的变更部件无法完整复审，或超出证据大小上限。' };
  let prior, current;
  try {
    if (before !== null) prior = await archive(before);
    if (after !== null) current = await archive(after);
    for (const pkg of [prior, current]) {
      if (pkg && (!pkg.entries.has(main) || !pkg.entries.has('[Content_Types].xml'))) return unreadable;
    }
    const names = [...new Set([...(prior?.entries.keys() || []), ...(current?.entries.keys() || [])])].sort();
    const parts = [];
    let size = 2;
    for (const part of names) {
      if (part.endsWith('/')) continue;
      const old = prior?.entries.has(part) ? await prior.readBytes(part) : null;
      const next = current?.entries.has(part) ? await current.readBytes(part) : null;
      if (old && next && old.equals(next)) continue;
      if ((!/\.(?:xml|rels)$/i.test(part) && part !== 'scodex/content.json') || (old?.length || 0) + (next?.length || 0) > maxEvidenceBytes - size) return unreadable;
      const entry = JSON.stringify({ part, before: partText(part, old), after: partText(part, next) });
      size += Buffer.byteLength(entry, 'utf8') + Number(parts.length > 0);
      if (size > maxEvidenceBytes) return unreadable;
      parts.push(entry);
    }
    return parts.length ? { reviewable: true, diffFormat: 'ooxml-parts', diff: '[' + parts.join(',') + ']' } : unreadable;
  } catch {
    return unreadable;
  } finally {
    prior?.close();
    current?.close();
  }
}

module.exports = { officeReviewDiff, supportedOfficeFile };
