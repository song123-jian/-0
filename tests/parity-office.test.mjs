import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), JSZip = require('jszip'), ExcelJS = require('exceljs');
const { createAgentTools } = require('../electron/agent-tools.cjs');
const { createArtifactTools } = require('../electron/artifact-tools.cjs');
const { buildOffice } = require('../electron/office-artifacts.cjs');
const { createSpreadsheetTools } = require('../electron/spreadsheet-tools.cjs');
async function fixture(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-parity-office-')); t.after(() => fs.rm(root, { recursive: true, force: true })); const projectFiles = createAgentTools({ workspaceRoot: root }).projectFiles; const opts = { projectFiles, approve: async () => {}, policy: () => 'never', fullAccess: () => true }; return { root, artifacts: createArtifactTools(opts), sheets: createSpreadsheetTools(opts) }; }
test('external Word template text patch spans runs and preserves styles, images and unrelated parts', async t => {
  const f = await fixture(t), zip = await JSZip.loadAsync(await buildOffice({ title: '模板', sections: [{ heading: '正文', paragraphs: ['原始内容'] }] }, 'docx'));
  zip.remove('scodex/content.json');
  const xml = await zip.file('word/document.xml').async('string');
  zip.file('word/document.xml', xml.replace('<w:t xml:space="preserve">原始内容</w:t>', '<w:t xml:space="preserve">原始</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>内容</w:t>'));
  zip.file('word/media/keep.bin', Buffer.from([3, 9, 7]));
  const original = await zip.generateAsync({ type: 'nodebuffer' }); await fs.writeFile(path.join(f.root, 'template.docx'), original);
  const read = await f.artifacts.execute('artifact_read', { path: 'template.docx' });
  await f.artifacts.execute('artifact_patch', { path: 'template.docx', expected_hash: read.hash, replacements: [{ old_text: '原始内容', new_text: '正式替换结果', expected_count: 1 }] });
  const actual = await JSZip.loadAsync(await fs.readFile(path.join(f.root, 'template.docx')));
  const updated = await f.artifacts.execute('artifact_read', { path: 'template.docx' });
  assert.match(updated.text, /正式替换结果/);
  assert.match(await actual.file('word/document.xml').async('string'), /<w:t[^>]*>正式<\/w:t><\/w:r><w:r><w:rPr><w:b\/><\/w:rPr><w:t[^>]*>替换结果<\/w:t>/);
  for (const name of Object.keys(zip.files).filter(n => !zip.files[n].dir && n !== 'word/document.xml')) assert.deepEqual(await actual.file(name).async('nodebuffer'), await zip.file(name).async('nodebuffer'));
  await f.artifacts.execute('artifact_patch', {
    path: 'template.docx', expected_hash: updated.hash,
    replacements: [{ old_text: '正式替换结果', new_text: 'a\u0301👩‍💻蓝', expected_count: 1 }],
  });
  const combined = await JSZip.loadAsync(await fs.readFile(path.join(f.root, 'template.docx')));
  assert.match(await combined.file('word/document.xml').async('string'), /<w:t[^>]*>a\u0301👩‍💻<\/w:t><\/w:r><w:r><w:rPr><w:b\/><\/w:rPr><w:t[^>]*>蓝<\/w:t>/);
});
test('Office patch occurrence mismatch and changed hashes preserve the original', async t => {
  const f = await fixture(t), bytes = await buildOffice({ title: '演示模板', sections: [{ heading: '标题', paragraphs: ['模板占位'] }] }, 'pptx');
  await fs.writeFile(path.join(f.root, 'template.pptx'), bytes); const read = await f.artifacts.execute('artifact_read', { path: 'template.pptx' });
  await assert.rejects(f.artifacts.execute('artifact_patch', { path: 'template.pptx', expected_hash: read.hash, replacements: [{ old_text: '模板占位', new_text: '新文案', expected_count: 2 }] }), /次数|匹配/);
  assert.deepEqual(await fs.readFile(path.join(f.root, 'template.pptx')), bytes);
  await f.artifacts.execute('artifact_patch', { path: 'template.pptx', expected_hash: read.hash, replacements: [{ old_text: '模板占位', new_text: '新文案', expected_count: 1 }] });
  assert.match((await f.artifacts.execute('artifact_read', { path: 'template.pptx' })).text, /新文案/);
});
test('spreadsheet recalculates dependencies, cross sheet ranges and lazy conditionals with cached results', async t => {
  const f = await fixture(t), operations = [{ type: 'add_sheet', name: '参数' }, { type: 'set_cells', sheet: '参数', cells: [{ address: 'A1', value: 4 }] }, { type: 'set_cells', cells: [{ address: 'A1', value: 6 }, { address: 'A2', value: 8 }, { address: 'B1', formula: "SUM(A1:A2)+'参数'!A1" }, { address: 'B2', formula: 'IF(B1>10,ROUND(B1/3,2),1/0)' }] }];
  const result = await f.sheets.execute('spreadsheet_edit', { path: 'calc.xlsx', expected_hash: 'new', operations }); assert.equal(result.formula_calculated, true);
  const read = await f.sheets.execute('spreadsheet_read', { path: 'calc.xlsx', range: 'A1:B2' }); assert.equal(read.cells.find(c => c.address === 'B1').cached_result, 18); assert.equal(read.cells.find(c => c.address === 'B2').cached_result, 6);
  await f.sheets.execute('spreadsheet_edit', { path: 'calc.xlsx', expected_hash: read.hash, operations: [{ type: 'set_cells', cells: [{ address: 'A1', value: 9 }, { address: 'C1', formula: 'UNKNOWN(A1)' }] }] });
  const next = await f.sheets.execute('spreadsheet_read', { path: 'calc.xlsx', range: 'A1:C2' }); assert.equal(next.cells.find(c => c.address === 'B1').cached_result, 21); assert.deepEqual(next.cells.find(c => c.address === 'C1').cached_result, { error: '#NAME?' });
});
test('formula blanks and empty string concatenation follow spreadsheet semantics', async t => {
  const f = await fixture(t);
  await f.sheets.execute('spreadsheet_edit', { path: 'blanks.xlsx', expected_hash: 'new', operations: [{ type: 'set_cells', cells: [{ address: 'A1', formula: 'COUNTA(B1:B2)' }, { address: 'A2', formula: 'B1&"后缀"' }] }] });
  const r = await f.sheets.execute('spreadsheet_read', { path: 'blanks.xlsx', range: 'A1:B2' });
  assert.equal(r.cells.find(c => c.address === 'A1').cached_result, 0); assert.equal(r.cells.find(c => c.address === 'A2').cached_result, '后缀');
});
test('workbook images and drawings survive a targeted existing cell patch', async t => {
  const f = await fixture(t), wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('带图表'); sheet.getCell('A1').value = 2; sheet.getCell('B1').value = { formula: 'A1*3', result: 6 };
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT1kAAAAASUVORK5CYII=';
  const image = wb.addImage({ base64: png, extension: 'png' }); sheet.addImage(image, 'D1:E3'); const original = Buffer.from(await wb.xlsx.writeBuffer()); await fs.writeFile(path.join(f.root, 'complex.xlsx'), original);
  const read = await f.sheets.execute('spreadsheet_read', { path: 'complex.xlsx' });
  await f.sheets.execute('spreadsheet_edit', { path: 'complex.xlsx', expected_hash: read.hash, operations: [{ type: 'set_cells', cells: [{ address: 'A1', value: 5 }] }] });
  const a = await JSZip.loadAsync(original), b = await JSZip.loadAsync(await fs.readFile(path.join(f.root, 'complex.xlsx')));
  for (const name of Object.keys(a.files).filter(n => !a.files[n].dir && !/^xl\/(?:worksheets\/sheet\d+\.xml|workbook\.xml)$/.test(n))) assert.deepEqual(await a.file(name).async('nodebuffer'), await b.file(name).async('nodebuffer'));
  const actual = await f.sheets.execute('spreadsheet_read', { path: 'complex.xlsx', range: 'A1:B1' }); assert.equal(actual.cells.find(c => c.address === 'A1').value, 5); assert.equal(actual.cells.find(c => c.address === 'B1').cached_result, 15);
});
