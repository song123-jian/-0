import { useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export function SpreadsheetSummaryDialog({ source, columnLabel, onSave, onOpen, onClose }) {
  const dialog = useRef(null);
  const sheetField = useRef(null);
  const saving = useRef(false);
  const firstSheet = source.worksheets.find(sheet => sheet.name === source.selectedSheet) || source.worksheets[0];
  const defaultRange = sheet => sheet.columns && sheet.rows ? 'A1:' + columnLabel(sheet.columns) + sheet.rows : '';
  const [sheet, setSheet] = useState(firstSheet);
  const [range, setRange] = useState(defaultRange(firstSheet));
  const [groupColumn, setGroupColumn] = useState('A');
  const [amountColumn, setAmountColumn] = useState('B');
  const [precision, setPrecision] = useState(2);
  const sourceName = source.path.split(/[\\/]/).pop();
  const [name, setName] = useState(sourceName.replace(/\.xlsx$/iu, '').slice(0, 112) + '-汇总.xlsx');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const columns = Array.from({ length: sheet.columns }, (_, index) => columnLabel(index + 1));
  const eligible = sheet.columns >= 2 && sheet.rows >= 2;

  useLayoutEffect(() => { dialog.current?.showModal(); sheetField.current?.focus(); }, []);
  const close = () => { if (!saving.current) onClose(); };
  const chooseSheet = (event) => {
    const next = source.worksheets.find(item => item.name === event.target.value);
    setSheet(next); setRange(defaultRange(next)); setGroupColumn('A'); setAmountColumn('B'); setError('');
  };
  const save = async (event) => {
    event.preventDefault();
    if (saving.current || result || !eligible) return;
    saving.current = true;
    setBusy(true); setError('');
    try {
      setResult(await onSave({ source: source.path, hash: source.hash, sheet: sheet.name, range, groupColumn, amountColumn, precision, name }));
    } catch (failure) {
      setError(String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return <dialog ref={dialog} className="project-create-dialog spreadsheet-summary-dialog" aria-labelledby="spreadsheet-summary-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <form className="project-editor" onSubmit={save}>
      <div className="project-editor-heading"><h2 id="spreadsheet-summary-title">Excel 分组汇总</h2>
        <button type="button" className="icon-button" aria-label="关闭汇总" disabled={busy} onClick={close}><X size={16} /></button>
      </div>
      <p className="spreadsheet-summary-source" title={source.path}>{sourceName}</p>
      <fieldset className="spreadsheet-summary-fields" disabled={busy || Boolean(result)}>
        <label>工作表<select ref={sheetField} value={sheet.name} onChange={chooseSheet}>
          {source.worksheets.map(item => <option key={item.name}>{item.name}</option>)}
        </select></label>
        <label>范围（含表头）<input required value={range} onChange={event => setRange(event.target.value)} placeholder="A1:D20" maxLength={20} /></label>
        <label>分组列<select value={groupColumn} onChange={event => setGroupColumn(event.target.value)}>
          {columns.map(column => <option key={column}>{column}</option>)}
        </select></label>
        <label>金额列<select value={amountColumn} onChange={event => setAmountColumn(event.target.value)}>
          {columns.map(column => <option key={column}>{column}</option>)}
        </select></label>
        <label>金额小数位<select value={precision} onChange={event => setPrecision(Number(event.target.value))}>
          {Array.from({ length: 7 }, (_, index) => <option key={index} value={index}>{index}</option>)}
        </select></label>
        <label>汇总文件名<input required value={name} onChange={event => setName(event.target.value)} maxLength={120} /></label>
      </fieldset>
      {!eligible && <p role="status">工作表至少需要两列和一行表头下的数据。</p>}
      {error && <p className="project-create-error" role="alert">{error}</p>}
      {result && <p role="status">已生成 {result.groups} 组，汇总 {result.rows} 行，合计 {result.total.toFixed(precision)}。</p>}
      <div className="project-editor-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>{result ? '关闭' : '取消'}</button>
        {result
          ? <button type="button" className="primary-button" onClick={() => onOpen(result.path)}>打开汇总</button>
          : <button type="submit" className="primary-button" disabled={busy || !eligible}>{busy ? '正在保存' : '生成汇总'}</button>}
      </div>
    </form>
  </dialog>;
}
