'use strict';

const { createHash } = require('node:crypto');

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

module.exports = { tabularPlan, buildTabular };
