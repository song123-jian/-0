export function parseCsv(input, delimiter = ',', { maxRows = Infinity, maxColumns = Infinity, maxCells = Infinity } = {}) {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || delimiter === '"' || /[\r\n]/.test(delimiter)) {
    throw new Error('CSV 分隔符必须是单个有效字符。');
  }
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let width = 0;

  function finishCell() {
    if (row.length >= maxColumns) throw new Error('CSV／TSV 超出允许的列数。');
    row.push(cell);
    cell = '';
  }

  function finishRow() {
    finishCell();
    width = Math.max(width, row.length);
    if (rows.length >= maxRows || (rows.length + 1) * width > maxCells) {
      throw new Error('CSV／TSV 超出允许的行数或总格数。');
    }
    rows.push(row);
    row = [];
  }

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell.length === 0) {
      quoted = true;
    } else if (character === delimiter) {
      finishCell();
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      finishRow();
    } else {
      cell += character;
    }
  }

  if (quoted) throw new Error('CSV 文件包含未闭合的引号。');
  if (cell.length || row.length || (text.length && !/[\r\n]$/.test(text))) finishRow();
  return rows.map((entry) => [...entry, ...Array(Math.max(0, width - entry.length)).fill('')]);
}

export function stringifyCsv(rows, delimiter = ',') {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || delimiter === '"' || /[\r\n]/.test(delimiter)) {
    throw new Error('CSV 分隔符必须是单个有效字符。');
  }
  return rows.map((row) => row.map((value) => {
    const text = String(value ?? '');
    return text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(delimiter)).join('\r\n');
}
