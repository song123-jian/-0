import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');
const { createSpreadsheetTools, validate } = require('../electron/spreadsheet-tools.cjs');
const { createAgentTools } = require('../electron/agent-tools.cjs');
const { NON_IMPLEMENTATION_TOOLS } = require('../electron/agent-runtime.cjs');
const digest = data => createHash('sha256').update(data).digest('hex');
const operation = 'spreadsheet_analyze';

async function fixture(t, options = {}, project = {}) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-sheet-analysis-'));
  const root = path.join(parent, 'project');
  await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const tools = createSpreadsheetTools({ projectFiles: createAgentTools({ workspaceRoot: root, ...project }).projectFiles, ...options });
  const analyze = (file, args = {}, context = {}) => tools.execute(operation, { path: file, value_column: 'B', ...args }, context);
  return { root, parent, tools, analyze };
}

function totals(count, sum, min, max, excluded = {}) {
  return { count, blank: 0, non_numeric: 0, formula_without_cache: 0, cached_numeric: 0, min, max, sum, average: count ? sum / count : null, ...excluded };
}

async function workbook(root, build) {
  const wb = new ExcelJS.Workbook();
  build(wb);
  const bytes = Buffer.from(await wb.xlsx.writeBuffer());
  await fs.writeFile(path.join(root, '样本.xlsx'), bytes);
  return bytes;
}

test('CSV groups saved rows by exact key without returning raw rows or modifying bytes', async t => {
  const authorizations = [];
  const f = await fixture(t, { readOnly: true, approve: () => assert.fail('requested modification'),
    onFileChanged: () => assert.fail('changed file'), authorize: async (operation, input) => authorizations.push([operation, input.path]) });
  const source = '\uFEFF地区,销售额,备注\r\n华东,10,不应返回\r\n华东,2.5e1,也不返回\r\n华北,-4,不应返回\r\n华北,=1+1,公式样文本\r\n,0,零\r\n华东,,空\r\n';
  const input = path.join(f.root, '销量.csv');
  await fs.writeFile(input, source);
  const result = await f.analyze('销量.csv', { group_by_column: 'a' });
  assert.deepEqual(result.range, { first_row: 2, last_row: 7 });
  assert.equal(result.scanned_rows, 6);
  assert.deepEqual(result.overall, totals(4, 31, -4, 25, { blank: 1, non_numeric: 1 }));
  assert.deepEqual(result.groups, [
    { key: '华东', key_type: 'string', ...totals(2, 35, 10, 25, { blank: 1 }) },
    { key: '华北', key_type: 'string', ...totals(1, -4, -4, -4, { non_numeric: 1 }) },
    { key: null, key_type: 'blank', ...totals(1, 0, 0, 0) },
  ]);
  assert.equal(result.hash, digest(Buffer.from(source)));
  assert.equal(JSON.parse(result.activity.output).hash, result.hash);
  assert.equal(result.formula_values, 'literal_text');
  assert.equal(result.source, 'saved_file');
  assert.doesNotMatch(JSON.stringify(result), /不应返回|也不返回|=1\+1/);
  assert.deepEqual(authorizations, [['file-read', input]]);
  assert.deepEqual(await fs.readFile(input), Buffer.from(source));
  assert.deepEqual(await fs.readdir(f.root), ['销量.csv']);
  assert.ok(f.tools.definitions.some(d => d.function.name === operation));
  assert.ok(!f.tools.definitions.some(d => d.function.name === 'spreadsheet_edit'));
  assert.ok(NON_IMPLEMENTATION_TOOLS.has(operation));
});

test('spreadsheet discovery: exact CSV and TSV headers produce traceable grouping', async t => {
  const f = await fixture(t, { readOnly: true });
  for (const [file, separator, sheet] of [['库存.csv', ',', '工作表1'], ['库存.tsv', '\t', '库存']]) {
    const target = path.join(f.root, file);
    const source = ['库区' + separator + '可用量', '东库' + separator + '7', '西库' + separator + '18'].join('\n');
    await fs.writeFile(target, source);
    const result = await f.analyze(file, { sheet, value_column: '可用量', group_by_column: '库区' });
    assert.equal(result.sheet, 'Sheet1');
    assert.equal(result.value_column, 'B');
    assert.equal(result.group_by_column, 'A');
    assert.deepEqual([result.header_row, result.value_header, result.group_by_header], [1, '可用量', '库区']);
    assert.deepEqual(result.range, { first_row: 2, last_row: 3 });
    assert.deepEqual(result.groups.map(group => [group.key, group.sum]), [['东库', 7], ['西库', 18]]);
    assert.equal(result.overall.sum, 25);
    assert.equal(result.hash, digest(source));
    assert.deepEqual(await fs.readFile(target), Buffer.from(source));
  }
});

test('spreadsheet discovery: a custom XLSX header row resolves even column-like names explicitly', async t => {
  const f = await fixture(t);
  const bytes = await workbook(f.root, wb => {
    wb.addWorksheet('其他').addRow(['区', 'B', 100]);
    wb.addWorksheet('明细').addRows([['库存明细'], ['单位：件'], ['库区', '旧值', 'B'], ['东库', 99, 7], ['西库', 99, 18]]);
  });
  const options = { sheet: '明细', header_row: 3, value_column: 'header:B', group_by_column: '库区' };
  const result = await f.analyze('样本.xlsx', options);
  assert.deepEqual(result.range, { first_row: 4, last_row: 5 });
  assert.deepEqual([result.value_column, result.value_header, result.header_row], ['C', 'B', 3]);
  assert.equal(result.overall.sum, 25);
  assert.equal(result.hash, digest(bytes));
  assert.equal((await f.analyze('样本.xlsx', { ...options, value_column: 'B' })).overall.sum, 198);
  await assert.rejects(f.analyze('样本.xlsx', { ...options, first_row: 3 }), /起始行.*表头行/);
});

test('spreadsheet discovery: duplicate and absent headers stop instead of guessing', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, '样本.csv'), '地区,金额, 金额 \n东库,7,18\n');
  await assert.rejects(f.analyze('样本.csv', { value_column: '金额' }), /表头.*匹配多列.*列字母/);
  await assert.rejects(f.analyze('样本.csv', { value_column: '余额' }), /表头不存在.*spreadsheet_read/);
  const byPosition = await f.analyze('样本.csv', { value_column: 'C' });
  assert.equal(byPosition.overall.sum, 18);
  assert.throws(() => validate(operation, { path: '样本.csv', value_column: 'header:', header_row: 1 }), /表头/);
});

test('spreadsheet discovery: read accepts delimited aliases and reports actual sheet names on a mismatch', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, '库存.csv'), '库区,可用量\n东库,7\n');
  const read = (file, sheet) => f.tools.execute('spreadsheet_read', { path: file, sheet });
  const data = await read('库存.csv', '库存.csv');
  assert.equal(data.sheet, 'Sheet1');
  assert.ok(data.cells.some(cell => cell.address === 'B2' && cell.value === '7'));
  await assert.rejects(read('库存.csv', '错误'), /工作表不存在.*省略 sheet.*Sheet1/);
  await workbook(f.root, wb => {
    wb.addWorksheet('目录').addRow(['这一页不参与']);
    wb.addWorksheet('实际库存').addRows([['数量'], [25]]);
  });
  await assert.rejects(read('样本.xlsx', '库存'), /工作表不存在.*目录.*实际库存/);
  assert.equal((await read('样本.xlsx', '实际库存')).sheet, '实际库存');
});

test('XLSX counts saved numeric formula caches, excludes errors, text and missing caches, and handles merged cells once', async t => {
  const f = await fixture(t, { policy: () => 'on-request', approve: () => assert.fail('analysis must not authorize edit') });
  const bytes = await workbook(f.root, wb => {
    wb.addWorksheet('其他').getCell('A1').value = '不得读取';
    const sheet = wb.addWorksheet('统计');
    sheet.addRows([['产品', '数值'], ['标准', 12], ['结果', { formula: 'B2*2', result: 24 }],
      ['无缓存', { formula: '99*99' }], ['错误', { formula: '1/0', result: { error: '#DIV/0!' } }],
      ['数字文本', '42'], ['布尔', true], ['合并锚点', 7], ['合并副格'], ['缺失']]);
    sheet.mergeCells('B8:B9');
    sheet.getRow(3).hidden = true;
  });
  const result = await f.analyze('样本.xlsx', { sheet: '统计', last_row: 20 });
  assert.equal(result.sheet, '统计');
  assert.equal(result.formula_values, 'saved_cache');
  assert.deepEqual(result.range, { first_row: 2, last_row: 10 });
  assert.deepEqual(result.overall, totals(3, 43, 7, 24, { blank: 2, non_numeric: 3, formula_without_cache: 1, cached_numeric: 1 }));
  assert.deepEqual(result.groups, []);
  assert.equal(result.hash, digest(bytes));
  const input = path.join(f.root, '样本.xlsx');
  assert.deepEqual(await fs.readFile(input), bytes);
  await assert.rejects(f.tools.execute('spreadsheet_edit', { path: '样本.xlsx', expected_hash: result.hash,
    operations: [{ type: 'set_cells', cells: [{ address: 'B2', value: 20 }] }] }), /尚未读取/);
});

test('XLSX group labels keep date and lookalike text separate, and identify cached category values', async t => {
  const f = await fixture(t);
  const date = new Date('2026-11-15T00:00:00.000Z');
  await workbook(f.root, wb => wb.addWorksheet('标签').addRows([['类别', '值'], [date, 3], [date.toISOString(), 5],
    [true, 7], ['true', 11], [42, 13], ['42', 17], [{ formula: 'B8', result: 19 }, 19]]));
  const result = await f.analyze('样本.xlsx', { group_by_column: 'A' });
  assert.deepEqual(result.groups.map(g => [g.key, g.key_type, g.sum]), [
    [date.toISOString(), 'date', 3], [date.toISOString(), 'string', 5], [true, 'boolean', 7], ['true', 'string', 11],
    [42, 'number', 13], ['42', 'string', 17], [19, 'number', 19],
  ]);
  assert.equal(result.cached_group_rows, 1);
  assert.equal(result.overall.sum, 75);
  await workbook(f.root, wb => wb.addWorksheet('无可用缓存').addRows([['类别','值'], [{ formula: 'B2' }, 7]]));
  await assert.rejects(f.analyze('样本.xlsx', { group_by_column: 'A' }), /分组单元格缺少公式缓存：A2/);
});

test('TSV retains numeric precision during summation and supports bounded ranges beyond preview rows', async t => {
  const f = await fixture(t);
  const rows = ['项目\t金额', ...Array.from({ length: 2050 }, () => '同组\t1'),
    '同组\t10000000000000000', '同组\t0.5', '同组\t-10000000000000000'];
  await fs.writeFile(path.join(f.root, '明细.tsv'), rows.join('\n'));
  const total = await f.analyze('明细.tsv', { group_by_column: 'A' });
  assert.equal(total.scanned_rows, 2053);
  assert.deepEqual(total.overall, totals(2053, 2050.5, -1e16, 1e16));
  const slice = await f.analyze('明细.tsv', { first_row: 2052, last_row: 2054 });
  assert.deepEqual(slice.overall, totals(3, 0.5, -1e16, 1e16));
  const empty = await f.analyze('明细.tsv', { first_row: 2060 });
  assert.equal(empty.scanned_rows, 0);
  assert.deepEqual(empty.range, { first_row: 2060, last_row: null });
  assert.deepEqual(empty.overall, totals(0, 0, null, null));
});

test('rejects unknown analysis parameters, invalid or nonexistent columns, and malformed or unsupported inputs', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, '样本.csv'), '甲,乙\n3,4\n');
  for (const invalid of [{ value_column: 'IW' }, { group_by_column: 'A1' }, { first_row: 0 }, { first_row: 3, last_row: 2 }, { range: 'A1:B3' }]) {
    assert.throws(() => validate(operation, { path: '样本.csv', value_column: 'B', ...invalid }), /参数|列|范围/);
  }
  await assert.rejects(f.analyze('样本.csv', { sheet: '未找到' }), /工作表不存在/);
  await assert.rejects(f.analyze('样本.csv', { value_column: 'C' }), /没有所选分析列：C/);
  await fs.writeFile(path.join(f.root, '坏.csv'), '甲,乙\n1,"2');
  await assert.rejects(f.analyze('坏.csv'), /未闭合/);
  await fs.writeFile(path.join(f.root, '样本.txt'), '甲,乙\n3,4\n');
  await assert.rejects(f.analyze('样本.txt'), /只支持/);
});

test('fails instead of returning incomplete group or overflowing totals', async t => {
  const f = await fixture(t);
  const target = path.join(f.root, '边界.csv');
  const rows = ['类别,金额', ...Array.from({ length: 51 }, (_, i) => '组' + i + ',1')];
  await fs.writeFile(target, rows.join('\n'));
  await assert.rejects(f.analyze('边界.csv', { group_by_column: 'A' }), /分组超过50项/);
  const accepted = await f.analyze('边界.csv', { group_by_column: 'A', last_row: 51 });
  assert.equal(accepted.groups.length, 50);
  assert.equal(accepted.overall.sum, 50);
  await fs.writeFile(target, '类别,金额\na,1.7e308\na,1.7e308');
  await assert.rejects(f.analyze('边界.csv'), /超出可表示/);
});

test('rejects delimited input exceeding dimensions without padding or constructing a workbook', async t => {
  const f = await fixture(t);
  const target = path.join(f.root, '边界.csv');
  await fs.writeFile(target, '甲,乙\n' + '1,2\n'.repeat(20000));
  await assert.rejects(f.analyze('边界.csv'), /行数或总格数/);
  await fs.writeFile(target, 'x,'.repeat(256) + 'x');
  await assert.rejects(f.analyze('边界.csv'), /列数/);
  await fs.writeFile(target, 'x,'.repeat(9) + 'x\n' + 'x\n'.repeat(19999));
  const fits = await f.analyze('边界.csv', { value_column: 'A' });
  assert.equal(fits.scanned_rows, 19999);
  await fs.writeFile(target, 'x,'.repeat(10) + 'x\n' + 'x\n'.repeat(19999));
  await assert.rejects(f.analyze('边界.csv'), /行数或总格数/);
});

test('file read authorization, workspace boundaries, cancellation and parsed failure prevent analysis', async t => {
  const operations = [];
  const controller = new AbortController();
  const f = await fixture(t, { authorize: async (operation, input, context) => {
    operations.push(operation);
    if (input.path.endsWith('私有.csv')) throw Error('验收：未授权读取。');
    if (context.cancelAfterPermission) controller.abort();
  } }, { fullAccess: true });
  await fs.writeFile(path.join(f.parent, '外部.csv'), '名称,值\n甲,9');
  await fs.writeFile(path.join(f.root, '私有.csv'), '名称,值\n甲,32');
  await fs.writeFile(path.join(f.root, '取消.csv'), '名称,值\n甲,8');
  await assert.rejects(f.analyze('../外部.csv'), /只能访问当前项目内/);
  await fs.symlink(f.parent, path.join(f.root, '别名'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.analyze('别名/外部.csv'), /符号链接或目录联接/);
  await assert.rejects(f.analyze('私有.csv'), /未授权读取/);
  await assert.rejects(f.analyze('取消.csv', {}, { signal: controller.signal, cancelAfterPermission: true }), /任务已停止/);
  assert.deepEqual(operations, ['file-read', 'file-read']);
});
