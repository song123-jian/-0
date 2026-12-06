// A local, bounded formula interpreter. No eval, macros, network or external links.
const fault = (code, reason = '') => Object.assign(new Error(reason || code), { code });
const flat = value => Array.isArray(value) ? value.flat(Infinity) : [value];
const number = value => { if (value === null || value === undefined || value === '') return 0; const n = Number(value); if (!Number.isFinite(n)) throw fault('#VALUE!'); return n; };
function parseFormula(text) {
  const tokens = []; let offset = 0;
  const pattern = /\s*(?:(\$?(?:[A-Za-z]{1,3})\$?[1-9]\d*)(?![\w!.])|((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!\$?[A-Za-z]{1,3}\$?[1-9]\d*)|((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|("(?:[^"]|"")*")|([A-Za-z_][A-Za-z0-9_.]*)|(<=|>=|<>|[()+\-*/^%,:&=<>]))/uy;
  while (offset < text.length) {
    if (!text.slice(offset).trim()) break;
    pattern.lastIndex = offset; const m = pattern.exec(text); if (!m) throw fault('#NAME?', '不支持的公式语法');
    tokens.push(m[1] ? { type: 'ref', value: m[1] } : m[2] ? { type: 'ref', value: m[2] } : m[3] ? { type: 'value', value: Number(m[3]) } : m[4] ? { type: 'value', value: m[4].slice(1, -1).replaceAll('""', '"') } : m[5] ? { type: 'id', value: m[5].toUpperCase() } : { type: m[6], value: m[6] });
    offset = pattern.lastIndex; if (tokens.length > 4096) throw fault('#NUM!', '公式过长');
  }
  let index = 0; const peek = type => tokens[index]?.type === type;
  const take = type => { if (!peek(type)) throw fault('#NAME?', '不支持的公式语法'); return tokens[index++]; };
  const ref = value => { const mark = value.lastIndexOf('!'); let sheet = mark < 0 ? null : value.slice(0, mark); if (sheet?.startsWith("'")) sheet = sheet.slice(1, -1).replaceAll("''", "'"); return { type: 'ref', sheet, address: value.slice(mark + 1).replaceAll('$', '').toUpperCase() }; };
  const power = { '=': 1, '<>': 1, '>': 1, '<': 1, '>=': 1, '<=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
  function expression(min = 0, depth = 0) {
    if (depth > 80) throw fault('#NUM!', '公式嵌套过深');
    const token = tokens[index++]; if (!token) throw fault('#NAME?', '公式不完整'); let node;
    if (token.type === 'value') node = token;
    else if (token.type === 'ref') {
      node = ref(token.value);
      if (peek(':')) { index++; node = { type: 'range', from: node, to: ref(take('ref').value) }; }
    } else if (token.type === 'id') {
      if (!peek('(')) { if (!['TRUE', 'FALSE'].includes(token.value)) throw fault('#NAME?', '不支持命名引用'); node = { type: 'value', value: token.value === 'TRUE' }; }
      else { index++; const args = []; if (!peek(')')) { do { args.push(expression(0, depth + 1)); if (!peek(',')) break; index++; } while (true); } take(')'); node = { type: 'call', name: token.value, args }; }
    } else if (token.type === '(') { node = expression(0, depth + 1); take(')'); }
    else if (['+', '-'].includes(token.type)) node = { type: 'unary', op: token.type, value: expression(5, depth + 1) };
    else throw fault('#NAME?', '不支持的公式语法');
    if (peek('%')) { index++; node = { type: 'binary', op: '/', left: node, right: { type: 'value', value: 100 } }; }
    while (power[tokens[index]?.type] >= min) { const op = tokens[index++].type, priority = power[op]; node = { type: 'binary', op, left: node, right: expression(priority + (op === '^' ? 0 : 1), depth + 1) }; }
    return node;
  }
  const ast = expression(); if (index !== tokens.length) throw fault('#NAME?', '公式含不支持的后缀'); return ast;
}
function recalculateWorkbook(workbook) {
  const cache = new Map(), active = new Set(), formulas = [], issues = []; let visits = 0;
  for (const sheet of workbook.worksheets) sheet.eachRow(row => row.eachCell(cell => { if (cell.formula) formulas.push({ sheet, cell, formula: cell.formula }); }));
  function evaluateCell(sheet, address) {
    if (!sheet) throw fault('#REF!'); const key = sheet.id + '!' + address;
    if (cache.has(key)) { const value = cache.get(key); if (value?.error) throw fault(value.error); return value; }
    const cell = sheet.getCell(address), value = cell.value;
    if (!cell.formula) { if (value?.error) throw fault(value.error); if (value && typeof value === 'object') { if ('richText' in value) return value.richText.map(p => p.text).join(''); if ('text' in value) return value.text; throw fault('#VALUE!'); } return value ?? null; }
    if (active.has(key)) throw fault('#REF!', '循环引用'); if (active.size > 100 || ++visits > 200000) throw fault('#NUM!', '计算范围超限');
    active.add(key);
    try { const result = evaluate(parseFormula(cell.formula), sheet) ?? 0; if (Array.isArray(result)) throw fault('#VALUE!', '不支持溢出数组'); if (typeof result === 'number' && !Number.isFinite(result)) throw fault('#NUM!'); cache.set(key, result); return result; }
    catch (error) { const result = { error: error.code || '#VALUE!' }; cache.set(key, result); issues.push({ sheet: sheet.name, address, code: result.error, reason: error.message }); throw error; }
    finally { active.delete(key); }
  }
  function evaluate(node, sheet) {
    if (node.type === 'value') return node.value;
    if (node.type === 'ref') return evaluateCell(node.sheet ? workbook.getWorksheet(node.sheet) : sheet, node.address);
    if (node.type === 'range') {
      const target = node.from.sheet ? workbook.getWorksheet(node.from.sheet) : sheet;
      if (!target || node.to.sheet && node.to.sheet !== target.name) throw fault('#REF!');
      const a = target.getCell(node.from.address), b = target.getCell(node.to.address);
      if (a.row > b.row || a.col > b.col || (b.row - a.row + 1) * (b.col - a.col + 1) > 10000) throw fault('#NUM!', '引用范围过大');
      return Array.from({ length: b.row - a.row + 1 }, (_, r) => Array.from({ length: b.col - a.col + 1 }, (_, c) => evaluateCell(target, target.getCell(a.row + r, a.col + c).address)));
    }
    if (node.type === 'unary') return (node.op === '-' ? -1 : 1) * number(evaluate(node.value, sheet));
    if (node.type === 'binary') {
      const a = evaluate(node.left, sheet), b = evaluate(node.right, sheet);
      if (node.op === '&') return String(a ?? '') + String(b ?? '');
      if (['=', '<>', '>', '<', '>=', '<='].includes(node.op)) { const left = typeof a === 'string' ? a.toLowerCase() : a, right = typeof b === 'string' ? b.toLowerCase() : b; return node.op === '=' ? left === right : node.op === '<>' ? left !== right : node.op === '>' ? left > right : node.op === '<' ? left < right : node.op === '>=' ? left >= right : left <= right; }
      const left = number(a), right = number(b);
      if (node.op === '/' && right === 0) throw fault('#DIV/0!');
      return node.op === '+' ? left + right : node.op === '-' ? left - right : node.op === '*' ? left * right : node.op === '/' ? left / right : left ** right;
    }
    const arg = i => node.args[i] ? evaluate(node.args[i], sheet) : 0;
    if (node.name === 'IF') return arg(0) ? arg(1) : arg(2);
    if (node.name === 'IFERROR') { try { return arg(0); } catch { return arg(1); } }
    const values = node.args.flatMap(a => flat(evaluate(a, sheet))), nums = values.filter(v => typeof v === 'number');
    switch (node.name) {
      case 'SUM': return nums.reduce((a, b) => a + b, 0);
      case 'COUNT': return nums.length;
      case 'COUNTA': return values.filter(v => v !== null && v !== '').length;
      case 'AVERAGE': if (!nums.length) throw fault('#DIV/0!'); return nums.reduce((a, b) => a + b, 0) / nums.length;
      case 'MIN': return nums.length ? Math.min(...nums) : 0;
      case 'MAX': return nums.length ? Math.max(...nums) : 0;
      case 'ABS': return Math.abs(number(arg(0)));
      case 'ROUND': case 'ROUNDUP': case 'ROUNDDOWN': {
        const value = number(arg(0)), digits = number(arg(1)); if (!Number.isInteger(digits) || Math.abs(digits) > 15) throw fault('#NUM!'); const scale = 10 ** digits, abs = Math.abs(value) * scale;
        return Math.sign(value) * (node.name === 'ROUND' ? Math.floor(abs + 0.5 + Number.EPSILON * abs) : node.name === 'ROUNDUP' ? Math.ceil(abs) : Math.floor(abs)) / scale;
      }
      case 'AND': return values.every(Boolean);
      case 'OR': return values.some(Boolean);
      case 'NOT': return !arg(0);
      case 'CONCAT': case 'CONCATENATE': return values.join('');
      case 'LEN': return String(arg(0)).length;
      case 'TRUE': return true;
      case 'FALSE': return false;
      default: throw fault('#NAME?', '不支持函数 ' + node.name);
    }
  }
  for (const { sheet, cell } of formulas) { try { evaluateCell(sheet, cell.address); } catch {} }
  for (const { sheet, cell, formula } of formulas) cell.value = { formula, result: cache.get(sheet.id + '!' + cell.address) ?? { error: '#VALUE!' } };
  return { formulas: formulas.length, calculated: formulas.length - issues.filter(i => i.code === '#NAME?').length, issues, unsupported: issues.filter(i => i.code === '#NAME?') };
}
module.exports = { parseFormula, recalculateWorkbook };
