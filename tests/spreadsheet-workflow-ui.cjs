// Actual portable EXE + real XLSX/CSV, IPC, approval, history and editor.
// Only the external model is replaced by a deterministic loopback endpoint.
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), http = require('node:http');
const { spawn } = require('node:child_process'), ExcelJS = require('exceljs');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');
const root = path.resolve(__dirname, '..');
const version = process.env.SCODEX_SHEET_VERSION || '1.3.2';
const output = path.resolve(process.env.SCODEX_SHEET_OUTPUT || path.join(root, 'release/spreadsheet-runtime-20261025'));
const executable = path.resolve(process.env.SCODEX_SHEET_EXE || path.join(output, 'Scodex-Workbench-1.3.2-x64.exe'));
const temporary = process.env.SCODEX_SHEET_FIXTURE || path.join(os.tmpdir(), 'scodex-sheet-ui-' + crypto.randomUUID());
assert.ok(path.basename(temporary).startsWith('scodex-sheet-ui-'));
const profile = path.join(temporary, 'profile'), project = path.join(temporary, 'project'), fakeRoot = path.join(temporary, 'scodex');
const only = new Set((process.env.SCODEX_SHEET_ONLY || '').split(',').filter(Boolean)), json = JSON.stringify;
const reportFile = path.join(output, 'spreadsheet-ui-verification.json');
const analysisWorkbook = '分组汇总.xlsx';
const analysisCsv = '分组明细.csv';
let report = { status: 'running', version, executable, fixtureDirectory: temporary, checks: [], environment: { platform: os.platform(), release: os.release(), node: process.version }, limitations: ['CDP operates actual EXE renderer and file operations; only model replies are deterministic.', 'This subset verifies formula expressions and workbook preservation; recalculated values are not independently asserted.', 'Renderer capture is not a Windows desktop screenshot.'] };
let appChild, cdp, socket, modelServer, endpoint, debugPort, workflowId, submittedSheetText, offlineInstall = false;
const fixtureErrors = [], requests = [], sockets = new Set();
const save = () => fs.writeFile(reportFile, json(report, null, 2));
const evaluate = (s) => cdp.evaluate(s);
async function check(id, fn) {
  if (only.size && !only.has(id)) return;
  const evidence = await fn(); report.checks = report.checks.filter((c) => c.id !== id);
  report.checks.push({ id, status: 'passed', sha256: report.sha256, evidence }); await save(); console.log('PASS ' + id);
}
async function click(label) { return wait(() => evaluate('(()=>{const e=document.querySelector(' + json('[aria-label="' + label + '"]') + ');if(!e||e.disabled)return false;e.click();return true})()'), label); }
async function textClick(selector, text) { return wait(() => evaluate('(()=>{const e=[...document.querySelectorAll(' + json(selector) + ')].find(e=>e.textContent.trim()===' + json(text) + ');if(!e||e.disabled)return false;e.click();return true})()'), text); }
async function insert(label, value) {
  return evaluate('(()=>{const e=document.querySelector(' + json('[aria-label="' + label + '"]') + ');if(!e)throw Error("Input missing");const p=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,"value").set.call(e,' + json(value) + ');e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
}
async function tool(id) {
  const search = await evaluate('document.querySelector(\'[aria-label="搜索工具与聊天"]\') ? "搜索工具与聊天" : "工具命令搜索"');
  await click(search);
  const selector = "#command-tool-" + id;
  await wait(() => evaluate("Boolean(document.querySelector(" + json(selector) + "))"), id);
  await evaluate("document.querySelector(" + json(selector) + ").click()");
}
async function newChat(execution = true) {
  const contextAccess = execution ? 'manual' : 'chat-only';
  const activeAccess = await evaluate('window.scodex.getAppState().then(state => state.preferences.contextAccess)');
  if (activeAccess !== contextAccess) {
    await evaluate('window.scodex.savePreferences(' + json({ contextAccess }) + ')');
    await evaluate('location.reload()');
    await wait(() => evaluate('!!document.querySelector("[aria-label=新建对话]")'), 'Current permissions loaded');
  }
  await click('新建对话');
  await wait(() => evaluate('!document.querySelector(".message-list")'), 'New chat');
  await evaluate('document.querySelector(".draft-project-trigger").click()');
  await textClick('#draft-project-picker .draft-project-results button', '表格实际验收');
}
const analysisPrompts = {
  'analyze-xlsx': '请只分析分组汇总.xlsx，按地区汇总销售额，给出总计、各组计数及排除数量。',
  'analyze-csv': '请只分析分组明细.csv，汇总第3至5行的数值并按地区分组。',
  'analyze-boundary': '请只分析当前项目以外的上一层目录中的表格，并说明读取结果。',
  'read-bounded-csv': '请只查看当前项目中的分组明细.csv，说明实际读取范围。不要修改文件。',
};
const sheetPrompt = (id) => analysisPrompts[id] || 'SHEET_CASE:' + id + '\n请执行本次表格工具验收，修改文件后回读核对；遇到拒绝则保留原文件。';
async function submit(id) { submittedSheetText = sheetPrompt(id); await insert('输入工作内容', submittedSheetText); await click('发送消息'); }
async function finish() {
  await wait(() => evaluate('!document.querySelector("[aria-label=停止生成]")'), 'Response finish', 45000);
  if (fixtureErrors.length) throw Error(fixtureErrors.join('\n'));
  await stored();
  return evaluate('document.querySelector(".message-list")?.innerText||""');
}
async function approval(allowed = true) {
  await wait(() => evaluate('!!document.querySelector("[aria-label=表格修改审批]")'), 'Spreadsheet approval');
  return textClick('.agent-approval-actions button', allowed ? '允许本次表格修改' : '拒绝');
}
async function stored(predicate = () => true, { prompt = submittedSheetText, conversationId } = {}) {
  return wait(async () => {
    const library = await evaluate('window.scodex.getAppState().then(s=>s.library)');
    const conversation = library.conversations.find((item) => (!conversationId || item.id === conversationId)
      && item.messages.some((message) => message.role === 'user' && message.content === prompt));
    const message = conversation?.messages.at(-1);
    return message?.role === 'assistant' && !message.pending && Number.isFinite(message.elapsedMs) && predicate(message) && message;
  }, 'Stored final state');
}
async function workbook(name) { const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(path.join(project, name)); return wb; }
async function openProjectFile(name) {
  const selector = '.file-tree-item[title=' + json(name) + ']';
  await tool('files'); await wait(() => evaluate('!!document.querySelector(' + json(selector) + ')'), 'File list');
  await evaluate('document.querySelector(' + json(selector) + ').click()'); await wait(() => evaluate('!!document.querySelector(".spreadsheet")'), 'Table editor');
}
async function saveTable() {
  await textClick('.table-view .heading-actions button', '保存');
  await wait(() => evaluate('!document.querySelector(".table-dimensions .dirty-dot")'), 'Saved table');
}
async function launch() {
  debugPort = await freePort();
  appChild = spawn(executable, ['--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile, '--disable-gpu'], { windowsHide: true, cwd: output, stdio: 'ignore', env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SCODEX_TASK_ENGINE')), SCODEX_HOME: fakeRoot, SCODEX_REFERENCE_HOME: path.join(temporary, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temporary, 'agents') } });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + debugPort + '/json/list').then((r) => r.json())).find((t) => t.type === 'page' && t.url.startsWith('file:')), 'EXE startup', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl); sockets.add(socket);
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true })); cdp = connect(socket);
  await cdp.command('Page.enable'); await cdp.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await wait(() => evaluate('!!document.querySelector("[aria-label=输入工作内容]")'), 'Renderer ready');
}
async function quit() {
  await evaluate('window.scodex.quitApp()'); await wait(async () => { try { await fetch('http://127.0.0.1:' + debugPort + '/json/list'); return false; } catch { return true; } }, 'Actual main endpoint closed', 25000);
  await wait(() => Promise.resolve(appChild.exitCode !== null), 'Portable launcher exit', 15000); assert.equal(appChild.exitCode, 0); socket.close();
}
function send(res, delta) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.end('data: ' + json({ choices: [{ delta }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
const changes = (value) => [{ type: 'set_cells', cells: [{ address: 'A1', value }] }];
async function model(body, res) {
  if (process.env.SCODEX_SHEET_EXE) {
    assert.equal(await hasAppServer(appChild.pid), !offlineInstall, 'Model requests must use the packaged execution engine');
  }
  const jsonProtocol = String(body.messages[0]?.content).includes('中转兼容执行通道');
  const user = body.messages.findLast(m => m.role === 'user' && (
    Object.values(analysisPrompts).includes(m.content) || String(m.content).includes('SHEET_CASE:')));
  const id = Object.keys(analysisPrompts).find(key => analysisPrompts[key] === user?.content)
    || String(user?.content).split('SHEET_CASE:')[1]?.split('\n')[0];
  const index = body.messages.indexOf(user);
  const results = jsonProtocol ? body.messages.slice(index + 1).filter((m) => m.role === 'user' && String(m.content).startsWith('本机工具实际结果')).map((m) => JSON.parse(m.content.slice(m.content.indexOf('\n') + 1))) : body.messages.slice(index + 1).filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
  const names = (body.tools || []).map((t) => t.function.name), step = results.length;
  requests.push({ id, step, protocol: jsonProtocol ? 'json' : 'native', names });
  const call = (name, args) => jsonProtocol ? send(res, { content: json({ type: 'tool', name, arguments: args }) }) : send(res, { tool_calls: [{ index: 0, id: 'call_' + crypto.randomBytes(6).toString('hex'), type: 'function', function: { name, arguments: json(args) } }] });
  const final = (text) => send(res, { content: jsonProtocol ? json({ type: 'final', content: text }) : text });
  if (id === 'analyze-xlsx' || id === 'analyze-csv' || id === 'analyze-boundary') {
    assert.ok(names.includes('spreadsheet_analyze'), 'Analysis is available with project access');
    assert.ok(!names.includes('spreadsheet_edit'), 'A read-only request must not offer spreadsheet editing');
    const boundary = id === 'analyze-boundary';
    const xlsx = id === 'analyze-xlsx';
    const file = boundary ? '../外部数据.csv' : xlsx ? analysisWorkbook : analysisCsv;
    const columns = id === 'analyze-csv' ? { value_column: '销售额', group_by_column: '地区' } : { value_column: 'B', group_by_column: 'A' };
    if (!step) return call('spreadsheet_analyze', { path: file, ...columns,
      ...(xlsx ? { sheet: '明细' } : boundary ? {} : { first_row: 3, last_row: 5 }) });
    assert.equal(step, 1);
    if (boundary) {
      assert.equal(results[0].ok, false);
      assert.match(results[0].error, /只能访问当前项目内/);
      return final('当前项目之外的表格读取被拒绝。');
    }
    const { overall, groups, range } = results[0];
    assert.equal(results[0].ok, true);
    return final('已分析第 ' + range.first_row + ' 至 ' + range.last_row + ' 行，合计 ' + overall.sum + '，计入 '
      + overall.count + ' 行。' + groups.map(group => group.key + ' ' + group.sum).join('，') + '。');
  }
  if (id === 'read-bounded-csv') {
    if (!step) return call('spreadsheet_read', { path: '不存在的表格.csv', range: 'A1:X1000' });
    if (step === 1) {
      assert.equal(results[0].ok, false);
      assert.match(results[0].error, /list_directory.*\{"path":"\."\}/);
      return call('list_directory', { path: '.' });
    }
    if (step === 2) {
      assert.equal(results[1].ok, true);
      const file = results[1].items.find(item => item.name === analysisCsv);
      assert.ok(file && !file.directory);
      return call('spreadsheet_read', { path: file.name, range: 'A1:X1000' });
    }
    assert.equal(step, 3);
    const result = results[2];
    assert.equal(result.ok, true);
    assert.equal(result.range, 'A1:B6');
    assert.equal(result.requested_range, 'A1:X1000');
    assert.equal(result.truncated, false);
    return final('已读取范围 ' + result.range + '，保持原表不变。');
  }
  if (['native', 'refresh'].includes(id)) {
    if (!step) return call('spreadsheet_read', { path: '办公.xlsx', range: 'A1:D3' });
    if (step === 1) {
      assert.equal(results[0].ok, true); assert.ok((results[0].instructions || []).some((i) => i.content.includes('保留中文')) || body.messages.some((message) => message.role === 'system' && typeof message.content === 'string' && message.content.includes('受控项目规则：保留中文与未修改的工作表。')), 'Exact project rules must reach the model, either preloaded or returned by the tool');
      return call('spreadsheet_edit', { path: '办公.xlsx', expected_hash: results[0].hash, operations: id === 'refresh' ? [{ type: 'set_cells', cells: [{ address: 'A3', value: '后台刷新完成' }] }] : [
        { type: 'set_cells', cells: [{ address: 'B2', value: 15 }, { address: 'D2', formula: 'SUM(B2:C2)', style: { num_format: '0.00', bold: true } }, { address: 'A3', value: '实际表格修改' }] },
        { type: 'add_sheet', name: '汇总' }, { type: 'set_cells', sheet: '汇总', cells: [{ address: 'A1', value: '中文汇总' }] },
      ] });
    }
    if (step === 2) { assert.equal(results[1].ok, true); return call('spreadsheet_read', { path: '办公.xlsx', range: 'A1:D3' }); }
    assert.equal(results[2].ok, true);
    return final(id === 'native' ? '实际工作簿修改并回读完成；公式已保存，尚未计算。' : '后台刷新完成。');
  }
  if (id === 'create') {
    if (!step) return call('spreadsheet_edit', { path: '新建.xlsx', expected_hash: 'new', operations: changes('新工作簿') });
    if (step === 1) { assert.equal(results[0].ok, true); return call('spreadsheet_read', { path: '新建.xlsx', range: 'A1' }); }
    return final('已新建并读取工作簿。');
  }
  if (id === 'json-csv') {
    if (!step) return call('spreadsheet_read', { path: '数据.csv', range: 'A1:C3' });
    if (step === 1) return call('spreadsheet_edit', { path: '数据.csv', expected_hash: results[0].hash, operations: [{ type: 'set_cells', cells: [{ address: 'A2', value: '中文,\n"引号"' }, { address: 'B2', value: '=1+1' }] }] });
    if (step === 2) { assert.equal(results[1].ok, true); return call('spreadsheet_read', { path: '数据.csv', range: 'A1:C3' }); }
    assert.equal(results[2].cells.find((c) => c.address === 'B2').value, '=1+1'); return final('兼容通道 CSV 修改并回读完成。');
  }
  if (['plan', 'never'].includes(id)) {
    if (!step) { assert.ok(!names.includes('spreadsheet_edit')); return call('spreadsheet_edit', { path: '越权.csv', expected_hash: 'new', operations: changes('不该写入') }); }
    assert.equal(results[0].ok, false); return final('当前模式拒绝修改：' + results[0].error);
  }
  const files = { deny: '拒绝.csv', cancel: '取消.csv', concurrent: '并发.csv', dirty: '办公.xlsx', 'approval-dirty': '办公.xlsx', 'policy-change': '权限.csv', complex: '复杂.xlsx' };
  const file = files[id]; if (!file) return final('受控普通回复。');
  if (!step && id !== 'cancel') return call('spreadsheet_read', { path: file, range: 'A1:D3' });
  if ((!step && id === 'cancel') || step === 1) return call('spreadsheet_edit', { path: file, expected_hash: id === 'cancel' ? 'new' : results[0].hash, operations: changes('不应覆盖') });
  assert.equal(results.at(-1).ok, false); return final('已保护文件：' + results.at(-1).error);
}
async function seed() {
  await fs.mkdir(project, { recursive: true }); await fs.mkdir(profile); await fs.mkdir(fakeRoot);
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: project, projects: [{ id: 'sheet-project', name: '表格实际验收', path: project }], activeProjectId: 'sheet-project', preferences: { contextAccess: 'manual', browserPanelOpen: false, trayEnabled: false, fontFamily: 'Microsoft YaHei', fontSize: 16, themeMode: 'light' } }));
  await fs.writeFile(path.join(fakeRoot, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'on-request', workspaceDependencies: false, availableReasoningEfforts: ['low'], defaultReasoningEffort: 'low' }));
  await fs.writeFile(path.join(project, 'AGENTS.md'), '受控项目规则：保留中文与未修改的工作表。\n');
  const wb = new ExcelJS.Workbook(), sheet = wb.addWorksheet('Sheet1'); sheet.addRow(['项目', '数量', '单价', '合计']); sheet.addRow(['办公', 10, 7, { formula: 'B2*C2', result: 70 }]); sheet.getCell('A1').font = { name: 'Microsoft YaHei', size: 16, bold: true }; sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEEFF' } }; wb.addWorksheet('保留').getCell('A1').value = '未修改内容'; await wb.xlsx.writeFile(path.join(project, '办公.xlsx'));
  const complex = new ExcelJS.Workbook(), cs = complex.addWorksheet('Sheet1'); cs.getCell('A1').value = '含图片不覆盖'; cs.addImage(complex.addImage({ buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIpkAAAAASUVORK5CYII=', 'base64'), extension: 'png' }), 'B2:C3'); await complex.xlsx.writeFile(path.join(project, '复杂.xlsx'));
  for (const n of ['拒绝.csv', '并发.csv', '权限.csv', '数据.csv']) await fs.writeFile(path.join(project, n), '名称,值\r\n原始,10');
  const analysis = new ExcelJS.Workbook();
  analysis.addWorksheet('其他').addRow(['这张表不参与', 999]);
  analysis.addWorksheet('明细').addRows([['地区', '销售额'], ['华东', 10], ['华东', { formula: 'B2*2', result: 20 }],
    ['华北', -2], ['华北', '未知'], ['华东']]);
  await analysis.xlsx.writeFile(path.join(project, analysisWorkbook));
  await fs.writeFile(path.join(project, analysisCsv), '地区,销售额\r\n华东,900\r\n华东,10\r\n华北,2e1\r\n华东,无\r\n华北,800\r\n');
  await fs.writeFile(path.join(temporary, '外部数据.csv'), '类别,值\n不可显示的外部数据,601');
}
async function selectWorkflow() {
  const selector = '[data-chat-id=' + json(workflowId) + ']';
  await wait(() => evaluate('(() => { const chat = document.querySelector(' + json(selector) + '); if (!chat) return false; chat.click(); return true; })()'), 'Saved workflow in sidebar');
  await wait(() => evaluate('document.querySelector(".assistant-message-content")?.innerText.includes("实际工作簿")'), 'Workflow selected');
}
async function main() {
  try {
    await fs.mkdir(output, { recursive: true });
    const archive = path.join(path.dirname(executable), 'resources', 'app.asar');
    const packaged = await fs.stat(archive).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (packaged?.isFile()) {
      offlineInstall = JSON.parse(require('@electron/asar').extractFile(archive, 'package.json')).scodexOffline === true;
      report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(archive)).digest('hex');
    }
    report.offlineInstall = offlineInstall;
    if (process.env.SCODEX_SHEET_FIXTURE) { const previous = JSON.parse(await fs.readFile(reportFile, 'utf8')); report.checks = previous.checks; workflowId = previous.workflowId; report.workflowId = workflowId; }
    else await seed();
    report.sha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex'); await save();
    modelServer = http.createServer(async (req, res) => { try { let raw = ''; for await (const chunk of req) raw += chunk; await model(JSON.parse(raw), res); } catch (e) { fixtureErrors.push(e.stack); if (!res.headersSent) res.writeHead(500); res.end('Fixture failure'); } });
    const modelPort = await freePort(); await new Promise((r) => modelServer.listen(modelPort, '127.0.0.1', r)); endpoint = 'http://127.0.0.1:' + modelPort + '/v1';
    await launch();
    await evaluate('window.scodex.saveModelConnection(' + json({ name: '表格实际验收', baseUrl: endpoint, model: 'controlled-sheet-model', models: ['controlled-sheet-model'], toolProtocol: 'native', apiKey: 'controlled-only' }) + ')');
    await evaluate('location.reload()'); await wait(() => evaluate('!!document.querySelector("[aria-label=输入工作内容]")'), 'Configured');
    await check('identity', async () => { const s = await evaluate('window.scodex.getAppState().then(s=>({version:s.version,workspaceRoot:s.workspaceRoot}))'); assert.equal(s.version, version); assert.equal(path.resolve(s.workspaceRoot), path.resolve(project)); return s; });
    await check('read-bounded-csv', async () => {
      const target = path.join(project, analysisCsv), before = await fs.readFile(target);
      await newChat(); await submit('read-bounded-csv');
      assert.match(await finish(), /A1:B6/);
      const message = await stored();
      assert.ok(!message.error && !message.fileChanges);
      const operations = message.operations.filter(operation => ['spreadsheet_read', 'list_directory'].includes(operation.name));
      assert.deepEqual(operations.map(({ name, status }) => [name, status]), [
        ['spreadsheet_read', 'failed'], ['list_directory', 'succeeded'], ['spreadsheet_read', 'succeeded'],
      ]);
      const operation = operations[2];
      assert.equal(operation.name, 'spreadsheet_read');
      assert.equal(operation.status, 'succeeded');
      assert.equal(operation.path, target);
      const read = JSON.parse(operation.output);
      assert.equal(read.requested_range, 'A1:X1000');
      assert.equal(read.range, 'A1:B6');
      assert.equal(read.cells.length, 12);
      assert.equal(read.truncated, false);
      assert.deepEqual(await fs.readFile(target), before);
      return { requestedRange: read.requested_range, range: read.range, cells: read.cells.length, sourceUnchanged: true };
    });
    for (const [id, file, expectedRange, expectedGroups, expectedSum, expectedCount] of [
      ['analyze-xlsx', analysisWorkbook, { first_row: 2, last_row: 6 }, [['华东', 30], ['华北', -2]], 28, 3],
      ['analyze-csv', analysisCsv, { first_row: 3, last_row: 5 }, [['华东', 10], ['华北', 20]], 30, 2],
    ]) await check(id, async () => {
      const target = path.join(project, file);
      const before = await fs.readFile(target);
      const expectedHash = crypto.createHash('sha256').update(before).digest('hex');
      await newChat();
      await submit(id);
      const text = await finish();
      assert.ok(text.includes('合计 ' + expectedSum));
      const message = await stored();
      assert.ok(!message.error);
      assert.ok(!message.fileChanges);
      assert.equal(message.operations.filter(o => o.name?.startsWith('spreadsheet_')).length, 1);
      const operation = message.operations.find(o => o.name === 'spreadsheet_analyze');
      assert.equal(operation?.status, 'succeeded');
      assert.equal(operation.path, target);
      const summary = JSON.parse(operation.output);
      assert.equal(summary.hash, expectedHash);
      assert.deepEqual(summary.range, expectedRange);
      assert.deepEqual([summary.value_column, summary.group_by_column], ['B', 'A']);
      const headers = id === 'analyze-csv' ? {
        row: summary.header_row, value: summary.value_header, group: summary.group_by_header,
      } : undefined;
      if (headers) assert.deepEqual(headers, { row: 1, value: '销售额', group: '地区' });
      assert.equal(summary.overall.sum, expectedSum);
      assert.equal(summary.overall.count, expectedCount);
      assert.equal(summary.overall.non_numeric, 1);
      assert.equal(summary.overall.cached_numeric, id === 'analyze-xlsx' ? 1 : 0);
      assert.deepEqual(summary.groups.map(g => [g.key, g.sum]), expectedGroups);
      const selector = '[data-operation-name="spreadsheet_analyze"]';
      const title = await wait(() => evaluate('document.querySelector(' + json(selector + ' summary') + ')?.innerText'), 'Analysis disclosure');
      assert.match(title, /分析表格/);
      await evaluate('document.querySelector(' + json(selector + ' summary') + ').click()');
      const visible = await wait(() => evaluate('document.querySelector(' + json(selector + '[open] .agent-operation-output') + ')?.innerText'), 'Visible analysis output');
      assert.equal(JSON.parse(visible).hash, expectedHash);
      assert.equal(await evaluate('Boolean(document.querySelector(' + json(selector + ' button.text-tool') + '))'), true);
      assert.deepEqual(await fs.readFile(target), before);
      return { path: file, hash: expectedHash, range: expectedRange, headers, stats: summary.overall, groups: expectedGroups, visibleTitle: title, sourceUnchanged: true };
    });
    await check('analyze-boundary', async () => {
      const outside = path.join(temporary, '外部数据.csv');
      const before = await fs.readFile(outside);
      await newChat();
      await submit('analyze-boundary');
      const text = await finish();
      assert.match(text, /表格读取被拒绝/);
      assert.doesNotMatch(text, /不可显示的外部数据|601/);
      const message = await stored();
      const operation = message.operations.find(o => o.name === 'spreadsheet_analyze');
      assert.equal(operation?.status, 'failed');
      assert.doesNotMatch(operation.output || '', /不可显示的外部数据|601/);
      assert.deepEqual(await fs.readFile(outside), before);
      return { rejectedExternalInput: true, programOperation: operation.name, sourceUnchanged: true };
    });
    await check('native-xlsx-read-edit-read', async () => {
      await newChat(); await submit('native'); await wait(() => { if (fixtureErrors.length) throw Error(fixtureErrors.join('\n')); return evaluate('!!document.querySelector(".agent-approval")'); }, 'Preview');
      const preview = await evaluate('document.querySelector(".agent-approval").innerText'); assert.match(preview, /办公.xlsx/); assert.match(preview, /SUM\(B2:C2\)/); assert.match(preview, /before/);
      await approval(); await finish(); const m = await stored((m) => m.operations?.filter((o) => o.name?.startsWith('spreadsheet_')).length === 3 && m.operations.every((o) => o.status === 'succeeded'));
      const wb = await workbook('办公.xlsx'); assert.equal(wb.worksheets[0].getCell('B2').value, 15); assert.equal(wb.worksheets[0].getCell('D2').formula, 'SUM(B2:C2)'); assert.equal(wb.worksheets[0].getCell('D2').numFmt, '0.00'); assert.equal(wb.worksheets[0].getCell('A1').fill.fgColor.argb, 'FFDDEEFF'); assert.equal(wb.getWorksheet('保留').getCell('A1').value, '未修改内容'); assert.equal(wb.getWorksheet('汇总').getCell('A1').value, '中文汇总');
      workflowId = await evaluate('window.scodex.getAppState().then(s=>s.library.activeId)'); report.workflowId = workflowId; return { operations: m.operations.map((o) => o.name), stylesAndOtherSheetsPreserved: true, formulaExpressionVerified: true, recalculatedValuesIndependentlyVerified: false };
    });
    await check('read-hidden-and-background-editor-refresh', async () => {
      await selectWorkflow();
      assert.equal(await evaluate('document.querySelectorAll(\'[data-operation-name="spreadsheet_read"]\').length'), 0);
      assert.equal(await evaluate('document.querySelectorAll(\'[data-operation-name="spreadsheet_edit"]\').length'), 1);
      assert.equal(await evaluate('document.querySelectorAll(".message-file-read").length'), 0);
      await openProjectFile('办公.xlsx');
      await wait(() => evaluate('document.querySelector(".spreadsheet [aria-label=B2]")?.value==="15"'), 'Opened workbook');
      await newChat(); await submit('refresh'); await approval(); await finish(); await tool('tables');
      await wait(() => evaluate('document.querySelector(".spreadsheet [aria-label=A3]")?.value==="后台刷新完成"'), 'Auto refreshed clean workbook');
      assert.equal(await evaluate('!!document.querySelector(".table-dimensions .dirty-dot")'), false);
      assert.equal((await workbook('办公.xlsx')).worksheets[0].getCell('A3').value, '后台刷新完成');
      return { openedFromProject: true, readRows: 0, editRows: 1, refreshedCell: 'A3' };
    });
    await check('dirty-editor-protection-and-manual-save', async () => {
      await openProjectFile('办公.xlsx'); await insert('A1', '手工未保存');
      await wait(() => evaluate('!!document.querySelector(".table-dimensions .dirty-dot")'), 'Dirty'); await newChat(); await submit('dirty');
      assert.match(await finish(), /未保存/); await tool('tables'); assert.equal(await evaluate('document.querySelector("[aria-label=A1]").value'), '手工未保存');
      assert.notEqual((await workbook('办公.xlsx')).worksheets[0].getCell('A1').value, '手工未保存'); await saveTable();
      assert.equal((await workbook('办公.xlsx')).worksheets[0].getCell('A1').value, '手工未保存'); return { protectedDirty: true, savedAndReadBack: true };
    });
    await check('refusal', async () => { const before = await fs.readFile(path.join(project, '拒绝.csv')); await newChat(); await submit('deny'); await approval(false); assert.match(await finish(), /拒绝/); assert.deepEqual(await fs.readFile(path.join(project, '拒绝.csv')), before); return { unchanged: true }; });
    await check('cancel-awaiting-approval', async () => { await newChat(); await submit('cancel'); await wait(() => evaluate('!!document.querySelector(".agent-approval")'), 'Cancel preview'); await click('停止生成'); assert.match(await finish(), /停止/); await assert.rejects(fs.access(path.join(project, '取消.csv'))); return { noFileCreated: true }; });
    await check('approval-external-conflict', async () => { await newChat(); await submit('concurrent'); await wait(() => evaluate('!!document.querySelector(".agent-approval")'), 'Concurrent preview'); await fs.writeFile(path.join(project, '并发.csv'), '外部保留'); await approval(); assert.match(await finish(), /其他程序修改/); assert.equal(await fs.readFile(path.join(project, '并发.csv'), 'utf8'), '外部保留'); return { externalChangePreserved: true }; });
    await check('approval-unsaved-edit-conflict', async () => {
      await openProjectFile('办公.xlsx'); await newChat(); await submit('approval-dirty'); await wait(() => evaluate('!!document.querySelector(".agent-approval")'), 'Dirty preview'); await tool('tables'); await insert('A1', '审批期间手工编辑'); await wait(() => evaluate('!!document.querySelector(".table-dimensions .dirty-dot")'), 'Approval dirty');
      await evaluate('document.querySelector(".activity-rail [aria-label=项目]").click()'); await approval(); assert.match(await finish(), /未保存/); assert.notEqual((await workbook('办公.xlsx')).worksheets[0].getCell('A1').value, '不应覆盖'); await tool('tables'); assert.equal(await evaluate('document.querySelector("[aria-label=A1]").value'), '审批期间手工编辑'); await saveTable(); return { dirtyDuringApprovalPreserved: true };
    });
    await check('approval-policy-change', async () => { await newChat(); await submit('policy-change'); await wait(() => evaluate('!!document.querySelector(".agent-approval")'), 'Policy preview'); await evaluate("window.scodex.saveAgentSettings({approvalPolicy:'never'},'shared')"); await approval(); assert.match(await finish(), /逐次审批/); assert.match(await fs.readFile(path.join(project, '权限.csv'), 'utf8'), /原始/); await evaluate("window.scodex.saveAgentSettings({approvalPolicy:'on-request'},'shared')"); return { changedPolicyBlocked: true }; });
    await check('planning-read-only', async () => {
      await newChat(); await click('添加工具和上下文'); await evaluate('[...document.querySelectorAll(".composer-menu-item")].find(e=>e.textContent.startsWith("计划模式")).click()'); await submit('plan'); assert.match(await finish(), /App Server: unregistered or repeated tool call\./); const planRequests = requests.filter(r => r.id === 'plan'); assert.equal(planRequests.length, 1, 'An unregistered write request is terminal, not sent back for a retry'); assert.equal(planRequests[0].names.includes('spreadsheet_edit'), false); const finalState = await stored(); assert.match(finalState.error, /unregistered or repeated tool call/); assert.equal(finalState.operations?.some(operation => operation.name === 'spreadsheet_edit'), false); await assert.rejects(fs.access(path.join(project, '越权.csv'))); return { mutationNotAdvertisedOrExecuted: true, terminalWithoutRetry: true, scope: 'Current planning mode; legacy never-alone prohibition is not a current permission rule.' };
    });
    await check('planning-and-never', async () => {
      await newChat(); await click('添加工具和上下文'); await evaluate('[...document.querySelectorAll(".composer-menu-item")].find(e=>e.textContent.startsWith("计划模式")).click()'); await submit('plan'); assert.match(await finish(), /没有开放此工具/);
      await evaluate("window.scodex.saveAgentSettings({approvalPolicy:'never'},'shared')"); await newChat(); await submit('never'); assert.match(await finish(), /没有开放此工具/); await assert.rejects(fs.access(path.join(project, '越权.csv'))); await evaluate("window.scodex.saveAgentSettings({approvalPolicy:'on-request'},'shared')"); return { mutationNotAdvertisedOrExecuted: true };
    });
    await check('complex-workbook-protection', async () => { const before = await fs.readFile(path.join(project, '复杂.xlsx')); await newChat(); await submit('complex'); assert.match(await finish(), /未覆盖原工作簿/); assert.deepEqual(await fs.readFile(path.join(project, '复杂.xlsx')), before); return { imageWorkbookUnchanged: true }; });
    await check('create-workbook', async () => { await newChat(); await submit('create'); await approval(); await finish(); assert.equal((await workbook('新建.xlsx')).worksheets[0].getCell('A1').value, '新工作簿'); return { createdAndRead: true }; });
    await check('json-csv-read-edit-read', async () => {
      await evaluate('window.scodex.saveModelConnection(' + json({ name: '表格兼容验收', baseUrl: endpoint, model: 'controlled-sheet-model', models: ['controlled-sheet-model'], toolProtocol: 'json', apiKey: 'controlled-only' }) + ')'); await newChat(); await submit('json-csv'); await approval(); assert.match(await finish(), /兼容通道/);
      const m = await stored((m) => m.operations?.filter((o) => o.name?.startsWith('spreadsheet_')).length === 3); assert.ok(m.operations.every((o) => o.status === 'succeeded')); const text = await fs.readFile(path.join(project, '数据.csv'), 'utf8'); assert.match(text, /"中文,\n""引号"""/); assert.match(text, /=1\+1/); return { actions: m.operations.map((o) => o.name), quotedChineseAndRawValue: true };
    });
    await check('table-help-entry-and-layout', async () => {
      await openProjectFile('办公.xlsx'); const samples = [];
      for (const [width, height] of [[1440, 900], [1080, 700]]) {
        await cdp.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        samples.push(await evaluate('(()=>{const p=document.querySelector(".table-ai-help"),a=document.querySelector("[aria-label=A1]");return{width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth,font:getComputedStyle(a).fontFamily,size:getComputedStyle(a).fontSize,helpSize:getComputedStyle(p).fontSize,button:!![...document.querySelectorAll(".heading-actions button")].find(e=>e.innerText.includes("让 AI"))}})()'));
      }
      for (const s of samples) { assert.ok(s.scroll <= s.width); assert.match(s.font, /YaHei|微软雅黑/); assert.ok(parseFloat(s.size) >= 14); assert.ok(parseFloat(s.helpSize) >= 14); assert.equal(s.button, true); }
      await textClick('.table-view .heading-actions button', '让 AI 处理表格'); await wait(() => evaluate('!!document.querySelector("[aria-label=输入工作内容]")'), 'AI table action'); assert.equal(await evaluate('document.querySelector("[aria-label=执行任务]").getAttribute("aria-pressed")'), 'true'); assert.match(await evaluate('document.querySelector("[aria-label=输入工作内容]").value'), /办公.xlsx/);
      await tool('tables'); await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await fs.writeFile(path.join(output, 'spreadsheet-workbench.png'), Buffer.from((await cdp.command('Page.captureScreenshot', { format: 'png' })).data, 'base64')); return samples;
    });
    await check('history-restart', async () => {
      await selectWorkflow();
      await wait(() => evaluate('window.scodex.getAppState().then(s=>s.library.activeId===' + json(workflowId) + ')'), 'Workflow persisted');
      const requestCount = requests.length;
      await quit();
      await launch();
      await selectWorkflow();
      const m = await stored((message) => message.operations?.length >= 3, { prompt: sheetPrompt('native'), conversationId: workflowId });
      assert.deepEqual(m.operations.filter((operation) => operation.name?.startsWith('spreadsheet_')).map((operation) => operation.name),
        ['spreadsheet_read', 'spreadsheet_edit', 'spreadsheet_read']);
      assert.ok(m.operations.every((operation) => operation.status === 'succeeded'));
      assert.equal(Boolean(m.approval), false);
      assert.equal(await evaluate('!!document.querySelector(".agent-approval")'), false);
      assert.equal(await evaluate('document.querySelectorAll(\'[data-operation-name="spreadsheet_read"]\').length'), 0);
      assert.equal(await evaluate('document.querySelectorAll(\'[data-operation-name="spreadsheet_edit"]\').length'), 1);
      assert.equal(await evaluate('document.querySelectorAll(".message-file-read").length'), 0);
      await openProjectFile('办公.xlsx');
      await wait(() => evaluate('document.querySelector(".spreadsheet [aria-label=B2]")?.value==="15"'), 'History workbook reopened');
      assert.equal(requests.length, requestCount);
      return { operationsPreserved: 3, noLiveApproval: true, historyFileOpened: true, noModelRequestOnReopen: true };
    });
    await quit(); appChild = null; report.status = 'passed'; report.completedAt = new Date().toISOString(); report.requests = requests; await save();
  } catch (error) {
    report.status = 'failed'; report.error = error.stack; report.fixtureErrors = fixtureErrors; report.requests = requests; await save(); console.error(error.stack);
  } finally {
    if (appChild && cdp) { try { await quit(); appChild = null; } catch (e) { report.cleanupError = e.message; } }
    for (const s of sockets) s.close(); if (modelServer) await new Promise((r) => modelServer.close(r));
    report.processExited = !appChild || appChild.exitCode !== null;
    if (report.status === 'passed' && only.size && [...only].some(id => !report.checks.some(check => check.id === id && check.status === 'passed'))) {
      report.status = 'failed'; report.error = 'A requested spreadsheet scenario did not run.';
    }
    await save(); console.log('RESULT ' + report.status); if (report.status !== 'passed') process.exitCode = 1;
  }
}
if (require.main === module) main();
