'use strict';

const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { address, range, loadSpreadsheet, MAX_CELLS } = require('./spreadsheet-tools.cjs');
const { withFileCommit } = require('./file-commit.cjs');

const integer = /^-?(?:0|[1-9]\d{0,14})$/u;
const maxExcelInteger = 999_999_999_999_999;
const literalFilename = name => /^\s*[=+@-]/u.test(name) ? "'" + name : name;

function tabularPlan(format, goal, sources) {
  if (format === 'csv') {
    if (!/(?:档案|附件)索引/u.test(goal) || !sources.length) {
      throw new Error('CSV 办公计划需明确请求附件或档案索引，并确认至少一个完整的文字附件。');
    }
    return [['来源', '附件名称', '提取正文 UTF-8 字节数', '提取正文 SHA-256'],
      ...sources.map(({ name, text }, index) => [
        '附件 ' + (index + 1), literalFilename(name), Buffer.byteLength(text, 'utf8'),
        createHash('sha256').update(text).digest('hex'),
      ])];
  }
  if (format !== 'xlsx') return null;
  if (!/(?:整数列|数值)概览/u.test(goal) || sources.length !== 1 || sources[0].format !== 'xlsx'
    || !/\.xlsx$/iu.test(sources[0].name)) {
    throw new Error('XLSX 办公计划需明确请求整数列概览，并确认一个完整提取的 XLSX 附件。');
  }
  const [sheetLine, headings, ...lines] = sources[0].text.replace(/\r\n/gu, '\n').replace(/\n$/u, '').split('\n');
  const label = /^\[工作表：([^\[\]\t]{1,31})\]$/u.exec(sheetLine)?.[1];
  const columns = headings?.split('\t').map(heading => heading.trim()) || [];
  const rows = lines.map(line => line.split('\t'));
  if (!label || !columns.length || columns.length > 16 || columns.some(name => !name || name.length > 160)
    || new Set(columns).size !== columns.length || !rows.length || rows.length > 500
    || lines.some(line => line.startsWith('[工作表：')) || rows.some(row => row.length !== columns.length)) {
    throw new Error('整数列概览需单个工作表、唯一且非空的表头和 1 至 500 行同宽数据，最多 16 列。');
  }
  const summaries = columns.map((name, index) => {
    const values = rows.map(row => row[index].trim()).filter(Boolean);
    if (!values.length || values.some(value => !integer.test(value))) return [name, values.length, null, null, null];
    const numbers = values.map(Number);
    const total = numbers.reduce((sum, value) => sum + BigInt(value), 0n);
    if (total > BigInt(maxExcelInteger) || total < -BigInt(maxExcelInteger)) throw new Error('整数列合计超出 Excel 的 15 位精度边界。');
    return [name, values.length, Math.min(...numbers), Math.max(...numbers), Number(total)];
  });
  if (summaries.every(row => row[4] === null)) throw new Error('所选工作表没有可统计的整数列。');
  return [
    ['来源附件', sources[0].name], ['工作表', label], ['提取的数据行数', rows.length],
    ['统计范围', '按已提取文本统计。缺值忽略，含非整数值的列仅计非空数。'],
    ['列名', '非空数', '最小值', '最大值', '合计'],
    ...summaries,
  ];
}

async function buildTabular(format, rows) {
  if (format === 'csv') {
    const { parseCsv, stringifyCsv } = await import('./csv.mjs');
    const text = stringifyCsv(rows) + '\r\n';
    const reopened = parseCsv(text);
    if (JSON.stringify(reopened) !== JSON.stringify(rows.map(row => row.map(String)))) {
      throw new Error('CSV 索引未通过回读校验。');
    }
    return Buffer.from(text, 'utf8');
  }
  const { Workbook } = require('exceljs');
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('整数列概览');
  sheet.columns = [{ width: 26 }, { width: 42 }, { width: 21 }, { width: 21 }, { width: 21 }];
  sheet.addRows(rows);
  sheet.getRow(5).font = { bold: true };
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const reopened = new Workbook();
  await reopened.xlsx.load(bytes);
  const result = reopened.getWorksheet('整数列概览');
  if (!result || result.rowCount !== rows.length
    || !rows.every((row, i) => row.every((value, j) => result.getCell(i + 1, j + 1).value === value))) {
    throw new Error('XLSX 概览未通过回读校验。');
  }
  return bytes;
}

function summaryColumn(value, bounds) {
  if (typeof value !== 'string' || !/^[a-z]{1,3}$/iu.test(value)) throw Error('请选择有效的汇总列。');
  const column = address(value + '1').col;
  if (column < bounds.a.col || column > bounds.b.col) throw Error('分组列和金额列必须位于所选范围内。');
  return column;
}

const isBlank = value => value == null || typeof value === 'string' && !value.trim();
const cellValue = cell => cell.formula ? cell.result : cell.value;
const decimalFactor = exponent => 10n ** BigInt(exponent);

function decimalAmount(cell) {
  const value = cellValue(cell);
  if (isBlank(value) && !cell.formula) return null;
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  const match = text.length <= 64 && /^([+-]?)(\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/iu.exec(text);
  const exponent = Number(match?.[4] || 0);
  if (!match || !(match[2] || match[3]) || !Number.isInteger(exponent) || Math.abs(exponent) > 330) {
    throw Error('金额 ' + cell.address + ' 需要有限数字或可用的公式缓存。');
  }
  return { units: BigInt(match[1] + (match[2] || '0') + (match[3] || '')), scale: (match[3]?.length || 0) - exponent };
}

function summaryRows(sheet, input) {
  const precision = input.precision;
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) throw Error('金额精度应为 0 至 6 位小数。');
  if (typeof input.range !== 'string' || !input.range) throw Error('请指定包含表头的汇总范围。');
  const bounds = range(input.range.trim(), MAX_CELLS);
  if (bounds.b.row > sheet.rowCount || bounds.b.col > sheet.columnCount || bounds.a.row === bounds.b.row) {
    throw Error('汇总范围应在所选工作表内，包含一行表头和至少一行数据。');
  }
  const group = summaryColumn(input.groupColumn, bounds);
  const amount = summaryColumn(input.amountColumn, bounds);
  if (group === amount) throw Error('分组列和金额列应分别选择。');
  const header = (column) => String(cellValue(sheet.getCell(bounds.a.row, column)) ?? '').trim();
  if (!header(group) || !header(amount)) throw Error('所选范围的首行应包含分组列和金额列的表头。');
  const records = [];
  let scale = precision;
  for (let row = bounds.a.row + 1; row <= bounds.b.row; row += 1) {
    const sourceRow = sheet.getRow(row);
    let hasData = false;
    for (let column = bounds.a.col; column <= bounds.b.col && !hasData; column += 1) {
      hasData = !isBlank(sourceRow.getCell(column).value);
    }
    if (!hasData) continue;
    const groupCell = sourceRow.getCell(group);
    const groupValue = cellValue(groupCell);
    if (groupCell.formula && groupValue == null || !isBlank(groupValue) && !['string', 'number', 'boolean'].includes(typeof groupValue)) {
      throw Error('分组 ' + groupCell.address + ' 需要文本、数值、布尔值或可用的公式缓存。');
    }
    const value = decimalAmount(sourceRow.getCell(amount));
    if (value) scale = Math.max(scale, value.scale);
    records.push({ label: String(groupValue ?? '').trim(), value });
  }
  if (!records.length) throw Error('所选范围没有数据可汇总。');
  const groups = new Map();
  const total = { count: 0, amounts: 0, units: 0n };
  for (const { label, value } of records) {
    if (!groups.has(label)) groups.set(label, { count: 0, amounts: 0, units: 0n });
    const units = value ? value.units * decimalFactor(scale - value.scale) : 0n;
    for (const row of [groups.get(label), total]) {
      row.count += 1;
      row.amounts += Number(Boolean(value));
      row.units += units;
    }
  }
  const divisor = decimalFactor(scale - precision);
  const toRow = (label, { count, amounts, units }) => {
    const positive = units < 0n ? -units : units;
    const rounded = ((positive + divisor / 2n) / divisor) * (units < 0n ? -1n : 1n);
    if (rounded > BigInt(maxExcelInteger) || rounded < -BigInt(maxExcelInteger)) {
      throw Error('汇总金额超出 Excel 的 15 位精度边界。');
    }
    return [label, count, amounts, count - amounts, Number(rounded) / 10 ** precision];
  };
  return {
    rows: [...groups].map(([label, row]) => toRow(label, row)),
    total: toRow('合计', total),
    columns: [header(group), header(amount)],
    bounds: bounds.a.text + ':' + bounds.b.text,
  };
}

async function buildSpreadsheetSummary(workbook, input, source) {
  const sheet = typeof input.sheet === 'string' && workbook.worksheets.find(item => item.name === input.sheet);
  if (!sheet) throw Error('请选择有效的源工作表。');
  const { rows, total, columns, bounds } = summaryRows(sheet, input);
  const { Workbook } = require('exceljs');
  const result = new Workbook();
  const summary = result.addWorksheet('分组汇总');
  summary.columns = [{ width: 32 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 20 }];
  summary.getColumn(5).numFmt = input.precision ? '0.' + '0'.repeat(input.precision) : '0';
  const summaryData = [[columns[0], '数据行数', '有金额行数', '空金额行数', columns[1] + '合计'], ...rows, total];
  summary.addRows(summaryData);
  summary.getRow(1).font = summary.getRow(summaryData.length).font = { bold: true };
  const metadata = result.addWorksheet('统计口径');
  metadata.columns = [{ width: 18 }, { width: 86 }];
  const sourceData = [
    ['源工作簿', source.relative], ['源 SHA-256', source.hash], ['工作表', sheet.name], ['范围（含表头）', bounds],
    ['分组列', input.groupColumn.toUpperCase() + ' · ' + columns[0]],
    ['金额列', input.amountColumn.toUpperCase() + ' · ' + columns[1]], ['金额小数位', input.precision],
    ['数据行', total[1]], ['有金额行', total[2]], ['空金额行', total[3]],
    ['行与空值', '范围内完全空行略过。空分组单独归组，空金额计入行数，合计时略过。'],
    ['金额计算', '按原金额精确相加，各组与总计分别四舍五入。公式取工作簿内已有缓存值。'],
  ];
  metadata.addRows(sourceData);
  metadata.getColumn(2).alignment = { vertical: 'middle', wrapText: true };
  const bytes = Buffer.from(await result.xlsx.writeBuffer());
  const reopened = new Workbook();
  await reopened.xlsx.load(bytes);
  for (const [name, expected] of [[summary.name, summaryData], [metadata.name, sourceData]]) {
    const table = reopened.getWorksheet(name);
    if (!table || table.rowCount !== expected.length || !expected.every((row, i) =>
      row.every((value, j) => (table.getCell(i + 1, j + 1).value ?? '') === value))) {
      throw Error('汇总工作簿未通过回读校验。');
    }
  }
  return { bytes, rows: total[1], groups: rows.length, total: total[4] };
}

function createSpreadsheetSummary({ projectFiles, guard, authorize, isDirty }) {
  async function open(requestedPath) {
    const source = await projectFiles.resolve(requestedPath);
    if (path.extname(source.target).toLowerCase() !== '.xlsx') throw Error('请选择 XLSX 源工作簿。');
    if (isDirty(source.target)) throw Error('请先保存源工作簿的修改。');
    await authorize('file-read', source.target);
    await guard();
    const { hash, workbook } = await loadSpreadsheet(source.target);
    await guard();
    return { source, hash, workbook };
  }
  return {
    async describe(requestedPath) {
      const { source, hash, workbook } = await open(requestedPath);
      return { path: source.target, hash, worksheets: workbook.worksheets.map(sheet => ({
        name: sheet.name, rows: sheet.rowCount, columns: sheet.columnCount,
      })) };
    },
    async save(input) {
      const name = typeof input?.name === 'string' ? input.name.trim() : '';
      if (typeof name !== 'string' || !/^[^<>:"/\\|?*\x00-\x1f.][^<>:"/\\|?*\x00-\x1f]{0,114}\.xlsx$/iu.test(name)
        || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) {
        throw Error('请输入有效的 XLSX 汇总文件名。');
      }
      const { source, hash, workbook } = await open(input.source);
      if (hash !== input.hash) throw Error('源工作簿已变化，请重新打开汇总。');
      const target = (await projectFiles.resolve(path.join(path.dirname(source.target), name), true)).target;
      const { bytes, ...metrics } = await buildSpreadsheetSummary(workbook, input, { relative: source.relative, hash });
      await guard();
      await authorize('file-write', target);
      const digest = value => createHash('sha256').update(value).digest('hex');
      return withFileCommit(target, async () => {
        await guard();
        if (isDirty(source.target) || isDirty(target)) throw Error('工作簿有未保存修改。');
        await projectFiles.resolve(source.target);
        await projectFiles.resolve(target, true);
        const fresh = await fs.stat(source.target);
        if (!fresh.isFile() || fresh.size > 8 * 1024 * 1024 || digest(await fs.readFile(source.target)) !== hash) {
          throw Error('保存前源工作簿已变化，请重新打开汇总。');
        }
        const temporary = target + '.scodex-' + randomUUID() + '.tmp';
        await fs.writeFile(temporary, bytes, { flag: 'wx' });
        try {
          await guard();
          await projectFiles.resolve(target, true);
          try { await fs.link(temporary, target); }
          catch (error) { if (error.code === 'EEXIST') throw Error('汇总文件已存在，请使用其他文件名。'); throw error; }
          const savedHash = digest(await fs.readFile(target));
          if (savedHash !== digest(bytes)) throw Error('汇总保存之后发生变化，请重新打开。');
          return { path: target, sha256: savedHash, ...metrics };
        } finally { await fs.unlink(temporary); }
      });
    },
  };
}

module.exports = { tabularPlan, buildTabular, createSpreadsheetSummary };
