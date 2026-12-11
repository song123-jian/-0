const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_GROUPS = 50;
const MAX_GROUP_LABEL = 120;

function originalCell(row, column) {
  const cell = row?.findCell(column.index);
  // A merged range holds one value at its anchor.
  return cell?.isMerged && cell.master !== cell ? undefined : cell;
}

function measure(cell, delimited) {
  const formula = Boolean(cell?.formula);
  const value = formula ? cell.result : cell?.value;
  if (value == null) return { status: formula ? 'formula_without_cache' : 'blank' };
  let number = value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text && !formula) return { status: 'blank' };
    if (delimited && DECIMAL.test(text)) number = Number(text);
  }
  return Number.isFinite(number) ? { status: 'count', number, formula } : { status: 'non_numeric' };
}

function groupKey(cell, address) {
  const formula = Boolean(cell?.formula);
  const value = formula ? cell.result : cell?.value;
  if (value == null || typeof value === 'string' && !value.trim()) {
    if (formula && value == null) throw new Error(`分组单元格缺少公式缓存：${address}。`);
    return { key: null, key_type: 'blank' };
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) return { key: value.toISOString(), key_type: 'date' };
  if ((typeof value === 'string' && value.length <= MAX_GROUP_LABEL) || typeof value === 'boolean' || Number.isFinite(value)) {
    return { key: value, key_type: typeof value };
  }
  throw new Error(`分组单元格内容不受支持或超过120字符：${address}。`);
}

function totals() {
  return { count: 0, blank: 0, non_numeric: 0, formula_without_cache: 0, cached_numeric: 0,
    sum: 0, correction: 0, min: null, max: null };
}

function record(stats, { status, number, formula }) {
  stats[status] += 1;
  if (status !== 'count') return;
  if (formula) stats.cached_numeric += 1;
  // Keep low-order terms when differently sized numbers are added together.
  const next = stats.sum + number;
  if (!Number.isFinite(next)) throw new Error('汇总超出可表示的数值范围。');
  stats.correction += Math.abs(stats.sum) >= Math.abs(number)
    ? (stats.sum - next) + number : (number - next) + stats.sum;
  stats.sum = next;
  stats.min = stats.min === null ? number : Math.min(stats.min, number);
  stats.max = stats.max === null ? number : Math.max(stats.max, number);
}

function summary({ sum, correction, ...stats }) {
  const total = sum + correction;
  if (!Number.isFinite(total)) throw new Error('汇总超出可表示的数值范围。');
  return { ...stats, sum: total, average: stats.count ? total / stats.count : null };
}

function resolveHeader(sheet, column, headerRow) {
  if (!column?.header) return column;
  const matches = [];
  sheet.findRow(headerRow)?.eachCell((cell, index) => {
    if (cell.isMerged && cell.master !== cell) return;
    const value = cell.value;
    if (typeof value === 'string' && value.trim() === column.header) {
      matches.push({ index, label: cell.address.replace(/\d+$/, ''), header: column.header });
    }
  });
  const header = JSON.stringify(column.header);
  if (!matches.length) throw new Error(`表头不存在：第 ${headerRow} 行的 ${header}。请用 spreadsheet_read 核对表头和所在列。`);
  if (matches.length > 1) throw new Error(`表头 ${header} 匹配多列（${matches.map(match => match.label).join('、')}），请指定列字母。`);
  return matches[0];
}

function analyzeSheet(sheet, options, delimited) {
  const { headerRow, firstRow, lastRow: requestedLastRow } = options;
  const valueColumn = resolveHeader(sheet, options.valueColumn, headerRow);
  const groupColumn = resolveHeader(sheet, options.groupColumn, headerRow);
  for (const column of [valueColumn, groupColumn]) {
    if (sheet.rowCount && column && column.index > sheet.columnCount) throw new Error('工作表没有所选分析列：' + column.label + '。');
  }
  const lastRow = Math.min(requestedLastRow ?? sheet.rowCount, sheet.rowCount);
  const overall = totals();
  const groups = new Map();
  let cachedGroupRows = 0;
  for (let index = firstRow; index <= lastRow; index += 1) {
    const row = sheet.findRow(index);
    const measurement = measure(originalCell(row, valueColumn), delimited);
    record(overall, measurement);
    if (!groupColumn) continue;
    const groupCell = originalCell(row, groupColumn);
    const label = groupKey(groupCell, groupColumn.label + index);
    if (groupCell?.formula) cachedGroupRows += 1;
    const key = JSON.stringify(label);
    let group = groups.get(key);
    if (!group) {
      if (groups.size === MAX_GROUPS) throw new Error('分组超过50项，请缩小行范围或选择类别较少的列。');
      group = { label, stats: totals() };
      groups.set(key, group);
    }
    record(group.stats, measurement);
  }
  return {
    range: { first_row: firstRow, last_row: lastRow >= firstRow ? lastRow : null },
    scanned_rows: Math.max(0, lastRow - firstRow + 1),
    value_column: valueColumn.label,
    group_by_column: groupColumn?.label ?? null,
    ...((valueColumn.header || groupColumn?.header) && { header_row: headerRow }),
    ...(valueColumn.header && { value_header: valueColumn.header }),
    ...(groupColumn?.header && { group_by_header: groupColumn.header }),
    cached_group_rows: cachedGroupRows,
    overall: summary(overall),
    groups: Array.from(groups.values(), ({ label, stats }) => ({ ...label, ...summary(stats) })),
    source: 'saved_file',
    formula_values: delimited ? 'literal_text' : 'saved_cache',
  };
}

module.exports = { analyzeSheet };
