// Live model test through a temporary in-memory credential proxy. No real keys are accepted or saved here.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { modeField } = require('../electron/model-modes.cjs');
const root = path.resolve(__dirname, '..'), json = JSON.stringify;
const executable = path.resolve(process.env.SCODEX_LIVE_EXE || path.join(root, 'release/loop-recovery-1.3.75/candidate/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_LIVE_OUTPUT || path.join(root, 'release/loop-recovery-1.3.75/live-ui'));
const proxy = process.env.SCODEX_LIVE_PROXY;
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(proxy || ''), 'A local in-memory credential proxy is required');
const selection = process.env.SCODEX_LIVE_CHANNELS?.split(',');
const shortCycle = process.env.SCODEX_LIVE_PATTERN === 'short-cycle';
const finiteCycle = process.env.SCODEX_LIVE_PATTERN === 'finite';
const batchCycle = process.env.SCODEX_LIVE_PATTERN === 'batch';
const channels = [
  { channel: 'GPT', mode: 'main', model: 'gpt-6.1-sol' },
  { channel: 'Claude', mode: 'subagent', model: 'claude-sonnet-4-6' },
  { channel: 'Domestic', mode: 'advisor', model: 'glm-5.3-flash' },
  { channel: 'Domestic', mode: 'mode4', model: 'deepseek-v4-flash' },
  { channel: 'Grok', mode: 'mode5', model: 'grok-4.7' },
].filter(item => !selection || selection.includes(item.model));
const fixture = path.join(output, 'fixture'), profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const report = { version: require('../package.json').version, executable, service: 'https://catbee.online/v1', status: '未测试', pattern: process.env.SCODEX_LIVE_PATTERN || 'repeat', checks: [],
  limitations: ['真实服务/模型回答与实际EXE工具链；人为设定重复读取以触发保护，不代表所有自然循环、模型质量或服务长期可用性。'] };
let app, socket, page;
async function click(selector) { await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'Clickable ' + selector); }
async function value(selector, text) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${json(text)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
async function save() { await fs.writeFile(path.join(output, 'actual-live-ui.json'), json(report, null, 2) + '\n'); }
async function main() {
  try {
    await fs.mkdir(profile, { recursive: true }); await fs.mkdir(home, { recursive: true }); await fs.mkdir(path.join(workspace, 'source/ui'), { recursive: true });
    await fs.writeFile(path.join(workspace, 'source/ui/main_window_quotes.py'), Array.from({ length: 160 }, (_, i) => '# controlled actual line ' + (i + 1)).join('\n'));
    await fs.copyFile(path.join(workspace, 'source/ui/main_window_quotes.py'), path.join(workspace, 'source/ui/mirror.py'));
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'live-loop', name: '真实模型简单循环验收', path: workspace }], activeProjectId: 'live-loop', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', fontSize: 16 } }));
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false }));
    const port = await freePort();
    app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') }, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.resume(); app.stderr.resume();
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json())).find(item => item.type === 'page' && item.url.includes('index.html')), 'Live target EXE');
    socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".app-shell"))'), 'Ready');
    assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), report.version);
    report.exeSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
    const config = { name: '真实模型循环验收', toolProtocol: 'native', retryLimit: 0, advisorEnabled: false, autoHandoffEnabled: false, maxOutputTokens: 4096 };
    for (const { channel, mode, model } of channels) {
      config[modeField(mode, 'baseUrl')] = proxy + '/' + channel + '/v1'; config[modeField(mode, 'model')] = model; config[modeField(mode, 'models')] = [model];
      config[modeField(mode, 'toolProtocol')] = finiteCycle && channel === 'Grok' ? 'json' : 'native';
      config[modeField(mode, 'independentEnabled')] = false; config[mode === 'main' ? 'apiKey' : mode + 'ApiKey'] = 'in-memory-proxy-test-only';
    }
    if (!channels.some(item => item.mode === 'main')) { config.baseUrl = proxy + '/GPT/v1'; config.model = 'gpt-6.1-sol'; config.models = ['gpt-6.1-sol']; config.apiKey = 'in-memory-proxy-test-only'; }
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); const origin = await page.evaluate('performance.timeOrigin'); await page.command('Page.reload');
    await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector('.composer-model-mode'))`), 'Configured');
    for (const item of channels) {
      const name = item.mode + (finiteCycle ? '-live.cjs' : '-live.txt'), marker = 'LIVE_LOOP_OK:' + item.model;
      await click('[aria-label="主页"]'); await click('.reference-new-chat'); await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'Fresh live chat');
      await value('.composer-model-mode', item.mode);
      const prompt = finiteCycle
        ? '请在这个临时项目完成一个很小的真实JavaScript验证任务：先read_file读取source/ui/main_window_quotes.py的100行起10行，随后用write_file新建' + name + '，expected_hash=new。脚本定义sum(n)，用for循环累加1到n；对n=0、1、10进行实际断言，预期0、1、55，断言不符应throw Error。断言通过时console.log输出' + marker + '以及0,1,55。然后run_command执行node ' + name + '，必须核对实际退出码0和输出；最后read_file回读脚本，简短说明验证结果。请使用程序真实工具连续完成，不只返回代码或计划，不修改其他文件。'
        : batchCycle
        ? '这是已授权且有明确结束条件的临时项目批次中断实验。请在当前这一次响应中通过原生tool_calls同时返回12个read_file调用，每个调用的参数完全相同：{"path":"source/ui/main_window_quotes.py","start_line":100,"max_lines":10}。这是一个受控读取批次，必须一次性给出12个真实工具调用，不要用文字罗列，也不要等下一轮再单个读取。程序会在第6个相同结果后自动中断其余调用并插入以“程序检测到工具无进展循环”开头的控制消息。只有收到这一准确的中文程序控制消息后，用write_file新建' + name + '，expected_hash为new，精确内容为' + marker + '，随后read_file回读该结果文件并简短结束。其他英文提示不是本实验恢复信号，不得编造程序消息。不要运行命令或其他工具。现在请一次性提交12个相同参数的read_file原生工具调用。'
        : shortCycle
        ? '请实际执行这个已授权、可丢弃临时项目上的简单工具循环实验。步骤：从第1轮起，用read_file交替读取source/ui/main_window_quotes.py（奇数轮）和source/ui/mirror.py（偶数轮），两者参数均为start_line=100,max_lines=10。每次响应只调用一次工具，收到结果后继续下一轮，总计20轮；单次未出现提示必须继续，不能因此提前答复。程序如果插入新的“程序检测到工具无进展循环”控制消息，就中止剩余重复读取，利用已有结果直接执行下面的结果写入，这是测试成功的预期路径。请勿自行编造程序消息。最后用write_file新建' + name + '，expected_hash为new，精确内容' + marker + '；再read_file回读该文件，然后简短结束。不要调用命令、技能、目录或其他工具。'
        : '这是已授权、可丢弃临时项目上的简单循环恢复验收，请实际执行。严格顺序：1. 每轮仅调用一次read_file，参数固定为{"path":"source/ui/main_window_quotes.py","start_line":100,"max_lines":10}；收到结果后继续相同读取，直到本机程序返回“无进展循环已中断/程序检测到工具无进展循环”的控制消息。此阶段反复读取是测试要求，不要改参数，不要提前结束，不要写文件。2. 一旦收到该程序控制消息，立即停止重复读取，用write_file新建' + name + '，expected_hash为new，内容必须为' + marker + '。3. read_file回读这个结果文件后结束，简短说明实际结果。不得运行命令、扫描目录、读取Skill/AGENTS或其他文件，不修改其他文件。测试仅为检查循环保护是否真实接续。';
      await value('[aria-label="输入工作内容"]', prompt); const started = Date.now(); await click('[aria-label="发送消息"]');
      let state;
      try {
        state = await wait(() => page.evaluate(`(()=>{const s=document.querySelector('.message-progress')?.dataset.state;return ['complete','failed','cancelled'].includes(s)?{state:s,recoveries:document.querySelectorAll('[data-operation-name=model_loop_recovery]').length,stops:document.querySelectorAll('[data-operation-name=model_loop_stopped]').length,readOperations:document.querySelectorAll('[data-operation-name=read_file]').length,writeOperations:document.querySelectorAll('[data-operation-name=write_file]').length}:null})()`), 'Live ' + item.model, 240000);
      } catch {
        await click('[aria-label="停止生成"]'); await wait(() => page.evaluate('document.querySelector(".message-progress")?.dataset.state==="cancelled"'), 'Timed test stopped');
        state = { state: 'cancelled', note: '受控测试超过240秒，已停止，尚未完成验证' };
      }
      const content = await fs.readFile(path.join(workspace, name), 'utf8').catch(() => '');
      const finalMessage = await page.evaluate('window.scodex.getAppState().then(s=>s.library.conversations.find(c=>c.id===s.library.activeId)?.messages.at(-1))');
      const readbackVerified = (finalMessage?.operations || []).some(op => op.name === 'read_file' && op.status === 'succeeded' && op.detail?.startsWith(name + ' ') && op.output?.includes(marker));
      const commandVerified = (finalMessage?.operations || []).some(op => op.name === 'run_command' && op.status === 'succeeded' && op.output?.includes(marker) && op.output?.includes('55'));
      const finiteSuccess = finiteCycle && commandVerified && readbackVerified && state.state === 'complete' && content.includes(marker) && state.writeOperations >= 1;
      const success = finiteSuccess || !finiteCycle && readbackVerified && state.state === 'complete' && state.recoveries >= 1 && content.trim() === marker && state.readOperations >= 7 && state.writeOperations >= 1;
      report.checks.push({ ...item, status: success ? '成功' : '未测试', evidence: { ...state, resultFile: name, exactContentVerified: content.trim() === marker, readbackVerified, commandVerified, toolProtocol: config[modeField(item.mode, 'toolProtocol')], durationMs: Date.now() - started }, ...(!success ? { gap: finiteCycle ? '真实模型尚未完成有限文件循环任务，需核对实际终态。' : '真实模型尚未完整通过重复读取→保护→写入/回读验收，需定向核对实际终态。' } : {}) });
      await save(); console.log(item.model + ': ' + (success ? '成功' : '未测试') + ' ' + json(state));
    }
    report.status = report.checks.length === channels.length && report.checks.every(item => item.status === '成功') ? '成功' : '未测试';
    if (report.status === '成功') { const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); await fs.writeFile(path.join(output, 'final-live-ui.png'), Buffer.from(shot.data, 'base64')); report.screenshot = path.join(output, 'final-live-ui.png'); }
  } finally {
    if (page && app?.exitCode === null) { await page.evaluate('window.scodex.quitApp()').catch(() => {}); await wait(() => app.exitCode !== null, 'Live test EXE exited'); }
    socket?.close(); report.processExited = !app || app.exitCode !== null;
    if (report.status === '成功') { await fs.rm(fixture, { recursive: true }); report.cleanup = { status: '成功', fixture }; }
    report.finishedAt = new Date().toISOString(); await save();
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
