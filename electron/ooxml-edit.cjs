const JSZip = require('jszip');
const path = require('node:path');
const { SaxesParser } = require('saxes');
const { archive } = require('./document-text.cjs');
const textSegments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const escapeXml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
function validateXml(xml) { if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('不支持含DTD的办公XML。'); const parser = new SaxesParser(); parser.on('error', error => { throw error; }); parser.write(xml).close(); }
function textXml(xml) { let result = ''; const parser = new SaxesParser(); parser.on('text', text => { result += text; }); parser.write('<root>' + xml + '</root>').close(); return result; }
async function loadZip(bytes) {
  const inspected = await archive(bytes); inspected.close();
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  if (Object.keys(zip.files).some(name => /(?:^_xmlsignatures\/|vbaProject\.bin$)/i.test(name))) throw Error('含签名或宏的文件暂不自动修改。');
  return zip;
}
async function patchOffice(bytes, type, replacements) {
  if (!['docx', 'pptx'].includes(type) || !Array.isArray(replacements) || !replacements.length || replacements.length > 50) throw Error('模板补丁须为DOCX/PPTX和1–50项精确替换。');
  for (const item of replacements) if (!item || typeof item.old_text !== 'string' || !item.old_text || item.old_text.length > 20000 || typeof item.new_text !== 'string' || item.new_text.length > 20000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\r\n]/.test(item.old_text + item.new_text) || !Number.isInteger(item.expected_count) || item.expected_count < 1 || item.expected_count > 100) throw Error('替换须包含单段旧文、新文和1–100次预期匹配。');
  const zip = await loadZip(bytes), counts = replacements.map(() => 0), changed = [];
  const prefix = type === 'docx' ? 'w' : 'a';
  for (const name of Object.keys(zip.files)) {
    if (!(type === 'docx' ? /^word\/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml$/ : /^ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/).test(name)) continue;
    const original = await zip.file(name).async('string'); validateXml(original);
    const pattern = new RegExp('<' + prefix + ':p(?:\\s[^>]*)?>[\\s\\S]*?<\\/' + prefix + ':p>', 'g');
    const next = original.replace(pattern, paragraph => {
      const tags = [...paragraph.matchAll(new RegExp('(<'+prefix+':t(?:\\s[^>]*)?>)([\\s\\S]*?)(<\\/'+prefix+':t>)', 'g'))];
      if (!tags.length) return paragraph;
      let values = tags.map(tag => textXml(tag[2]));
      for (const [index, item] of replacements.entries()) {
        const joined = values.join(''), offsets = []; let cursor = 0;
        for (const value of values) { offsets.push(cursor); cursor += value.length; }
        const matches = []; let from = 0, found;
        while ((found = joined.indexOf(item.old_text, from)) >= 0) { matches.push(found); from = found + item.old_text.length; }
        counts[index] += matches.length;
        for (const start of matches.reverse()) {
          const end = start + item.old_text.length;
          const first = offsets.findIndex((offset, i) => start >= offset && start < offset + values[i].length);
          let last = first; while (last + 1 < values.length && offsets[last + 1] < end) last++;
          if (first < 0) throw Error('模板文字定位不完整。');
          if (first === last) values[first] = values[first].slice(0, start - offsets[first]) + item.new_text + values[first].slice(end - offsets[first]);
          else {
            const replacement = Array.from(textSegments.segment(item.new_text), part => part.segment);
            let consumed = 0;
            for (let i = first; i <= last; i++) {
              const value = values[i];
              const left = i === first ? start - offsets[i] : 0;
              const right = i === last ? end - offsets[i] : value.length;
              // Keep each run's formatting. Any extra replacement text belongs to the last run.
              const capacity = i === last
                ? replacement.length - consumed
                : Array.from(textSegments.segment(value.slice(left, right))).length;
              const written = replacement.slice(consumed, consumed + capacity);
              values[i] = value.slice(0, left) + written.join('') + value.slice(right);
              consumed += written.length;
            }
          }
        }
      }
      let result = paragraph;
      for (let i = tags.length - 1; i >= 0; i--) if (values[i] !== textXml(tags[i][2])) {
        const tag = tags[i], open = tag[1].includes('xml:space=') ? tag[1] : tag[1].replace(/>$/, ' xml:space="preserve">');
        result = result.slice(0, tag.index) + open + escapeXml(values[i]) + tag[3] + result.slice(tag.index + tag[0].length);
      }
      return result;
    });
    if (next !== original) { validateXml(next); zip.file(name, next); changed.push(name); }
  }
  for (let i = 0; i < replacements.length; i++) if (counts[i] !== replacements[i].expected_count) throw Error('模板文字匹配次数不符：第' + (i + 1) + '项预期' + replacements[i].expected_count + '，实际' + counts[i] + '；原文件保留。');
  // A fixed creation spec no longer describes a patched external layout.
  zip.remove('scodex/content.json');
  return { bytes: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), counts, changed };
}
function attributes(xml) { const result = {}; for (const match of xml.matchAll(/([\w:.-]+)="([^"]*)"/g)) result[match[1]] = textXml(match[2]); return result; }
function cellXml(cell, oldTag, keepFormula) {
  const attrs = oldTag.match(/^<c\b([^>]*)/)[1].replace(/\s+t="[^"]*"/g, '').replace(/\/\s*$/, ''); let value = cell.value, body = '', type = '';
  if (cell.formula) {
    const f = keepFormula ? oldTag.match(/<f\b[^>]*(?:\/>|>[\s\S]*?<\/f>)/)?.[0] : null;
    body = f || '<f>' + escapeXml(cell.formula) + '</f>'; value = cell.result;
  }
  if (value?.error) { type = 'e'; body += '<v>' + escapeXml(value.error) + '</v>'; }
  else if (typeof value === 'boolean') { type = 'b'; body += '<v>' + (value ? '1' : '0') + '</v>'; }
  else if (typeof value === 'number') body += '<v>' + value + '</v>';
  else if (value !== null && value !== undefined) { type = cell.formula ? 'str' : 'inlineStr'; body += cell.formula ? '<v>' + escapeXml(value) + '</v>' : '<is><t xml:space="preserve">' + escapeXml(value) + '</t></is>'; }
  return '<c' + attrs + (type ? ' t="' + type + '"' : '') + '>' + body + '</c>';
}
async function patchWorkbook(bytes, workbook, operations) {
  if (operations.some(op => op.type !== 'set_cells' || op.cells.some(c => c.style))) throw Error('复杂模板只支持现有单元格的值或公式补丁，不修改工作表结构和样式。');
  const zip = await loadZip(bytes), book = await zip.file('xl/workbook.xml').async('string'), rels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
  if (/workbookProtection/.test(book)) throw Error('受保护工作簿不自动修改。');
  const relationships = new Map([...rels.matchAll(/<Relationship\b[^>]*\/>/g)].map(m => { const a = attributes(m[0]); return [a.Id, a.Target]; }));
  const sheets = [...book.matchAll(/<sheet\b[^>]*\/>/g)].map(m => attributes(m[0]));
  for (const sheet of workbook.worksheets) {
    const record = sheets.find(s => s.name === sheet.name); if (!record) throw Error('工作表映射不完整。');
    const target = relationships.get(record['r:id']); if (!target) throw Error('工作表关系缺失。');
    const name = path.posix.normalize(target.startsWith('/') ? target.slice(1) : path.posix.join('xl', target));
    if (!/^xl\/worksheets\/[\w.-]+\.xml$/.test(name) || !zip.file(name)) throw Error('工作表关系超出支持范围。');
    const original = await zip.file(name).async('string'); validateXml(original);
    if (/sheetProtection/.test(original)) throw Error('受保护工作表不自动修改。');
    const changes = new Set(operations.filter(op => (op.sheet || workbook.worksheets[0].name) === sheet.name).flatMap(op => op.cells.map(c => c.address.toUpperCase())));
    const seen = new Set();
    const next = original.replace(/<c\b[^>]*(?:\/>|>[\s\S]*?<\/c>)/g, tag => {
      const address = attributes(tag.match(/^<c\b[^>]*/)[0]).r; if (!address) return tag;
      const cell = sheet.getCell(address), changing = changes.has(address);
      if (changing) seen.add(address);
      if (!changing && !cell.formula) return tag;
      return cellXml(cell, tag, !changing);
    });
    if ([...changes].some(address => !seen.has(address))) throw Error('复杂模板补丁须定位到现有单元格；新增单元格请在Excel中处理。');
    if (next !== original) { validateXml(next); zip.file(name, next); }
  }
  const calc = /<calcPr\b[^>]*\/>/.test(book) ? book.replace(/<calcPr\b([^>]*)\/>/, (_m, a) => '<calcPr' + a.replace(/\s+fullCalcOnLoad="[^"]*"/g, '') + ' fullCalcOnLoad="1"/>') : book.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  if (calc !== book) { validateXml(calc); zip.file('xl/workbook.xml', calc); }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
module.exports = { patchOffice, patchWorkbook, validateXml, escapeXml };
