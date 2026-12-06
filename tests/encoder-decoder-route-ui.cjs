// Exercise Scodex's automatic text route with an actual local Marian model.
'use strict';

const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const [applicationArg, modelRootArg, outputArg] = process.argv.slice(2);
if (!outputArg) throw Error('Usage: node tests/encoder-decoder-route-ui.cjs <Scodex.exe> <fixture-model-dir|--bundled> <new-report.json>');
const [application, output] = [applicationArg, outputArg].map(item => path.resolve(item));
const bundled = modelRootArg === '--bundled';
const modelRoot = bundled ? null : path.resolve(modelRootArg);
const model = 'opus-mt-en-zh';
const examples = [
  ['The order was cancelled because the item was out of stock.', [/订单/u, /取消/u, /库存不足|缺货|无货/u]],
  ['The system will not retry the request.', [/系统/u, /不会(?:再次)?(?:重试|尝试)|不再重试/u, /请求/u]],
  ['The meeting starts at 9 am on Monday.', [/会议/u, /星期一|周一/u, /上午\s*[9九]|早上\s*[9九]/u]],
];

async function translate(sentence) {
  const fixture = path.join(__dirname, 'marian-translation-fixture.py');
  const args = [fixture, path.join(modelRoot, 'weights'), path.join(modelRoot, 'marian-python')];
  return new Promise((resolve, reject) => {
    const process = execFile('python', args, { windowsHide: true, encoding: 'utf8', timeout: 25_000 },
      (error, stdout) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(stdout)); } catch (parseError) { reject(parseError); }
      });
    process.stdin.end(sentence, 'utf8');
  });
}

async function run() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const report = { status: '未测试', model, application, entries: [],
    runtime: bundled ? 'Bundled Marian weights, embedded Python and CPU inference in the installed app'
      : 'Marian encoder and decoder ONNX graphs, CPU; localhost gateway; development-host Python runtime' };
  report.applicationSha256 = createHash('sha256').update(await fs.readFile(application)).digest('hex');
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-encoder-route-'));
  const profile = path.join(fixture, 'profile');
  let last, requestError;
  const server = bundled ? null : http.createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      assert.equal(body.model, model);
      assert.equal(body.tools?.length || 0, 0);
      const prompt = String(body.messages.findLast(item => item.role === 'user').content);
      const sentence = examples.find(([source]) => prompt.includes(source))?.[0];
      assert.ok(sentence, 'Unknown test input');
      const start = performance.now();
      const translated = await translate(sentence);
      last = { sentence, inputToolCount: body.tools?.length || 0, inferenceMs: Math.round(performance.now() - start), ...translated };
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ model, choices: [{ message: { role: 'assistant', content: translated.text }, finish_reason: 'stop' }] }));
    } catch (error) { requestError = error; res.writeHead(500); res.end(); }
  });
  let app, socket, page;
  try {
    if (server) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = await freePort();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/(?:^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)
      && (!bundled || key.toLowerCase() !== 'path')));
    if (bundled) env.Path = [path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';');
    app = spawn(application, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--disable-gpu'],
      { stdio: 'ignore', cwd: fixture, windowsHide: true, env });
    const renderer = await wait(async () => {
      const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
      return targets.find(target => target.type === 'page' && target.url.startsWith('file:'));
    }, 'Packaged Scodex renderer', 50_000);
    socket = new WebSocket(renderer.webSocketDebuggerUrl);
    await once(socket, 'open');
    page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Workbench ready');
    const state = await page.evaluate('window.scodex.getAppState()');
    report.version = state.version;
    if (bundled) {
      assert.equal(state.cloudConnection.hasCredential, false);
      assert.equal(state.localModelActive, true);
    } else {
      const base = 'http://127.0.0.1:' + server.address().port + '/v1';
      const current = await page.evaluate('window.scodex.getModelConnection()');
      const connection = { ...current, name: 'Marian integration fixture', baseUrl: base, model: 'primary-fixture',
        models: ['primary-fixture'], apiKey: 'synthetic-main', mainRouteEnabled: true, multiModelEnabled: true,
        mode4BaseUrl: base, mode4Model: model, mode4Models: [model], mode4ApiKey: 'synthetic-translator', mode4RouteEnabled: true,
        architectureRoutingEnabled: true, modelArchitectures: { mode4: { type: 'encoder-decoder', model, baseUrl: base } } };
      const saved = await page.evaluate('window.scodex.saveModelConnection(' + JSON.stringify(connection) + ')');
      assert.equal(saved.modelArchitectures.mode4.type, 'encoder-decoder');
    }

    await page.evaluate(`window.__routeEvents = [];
      window.scodex.onChatEvent(event => {
        window.__routeEvents.push(event);
        if (event.requestId === window.__stopAtFirstText && event.type === 'delta' && event.text?.trim()) {
          window.__stopAtFirstText = null;
          void window.scodex.cancelMessage(event.requestId);
        }
      }); true`);
    const send = async (prompt, { interrupt = false, timeout = 75_000 } = {}) => {
      const requestId = randomUUID();
      const payload = { requestId, prompt, executionEnabled: false, modelMode: 'main', mode: 'answer', messages: [] };
      await page.evaluate(`
        window.__stopAtFirstText = ${interrupt ? JSON.stringify(requestId) : 'null'};
        void window.scodex.sendMessage(${JSON.stringify(payload)}); true`);
      return wait(async () => {
        if (requestError) throw requestError;
        const items = await page.evaluate('window.__routeEvents.filter(event => event.requestId === ' + JSON.stringify(requestId) + ')');
        return items.some(event => ['complete', 'error', 'cancelled'].includes(event.type)) ? items : false;
      }, 'Selected route returned a terminal event', timeout);
    };
    for (const [sentence, criteria] of examples) {
      const events = await send('请翻译下面的文字：\n' + sentence);
      assert.equal(events.at(-1)?.type, 'complete', JSON.stringify(events.at(-1)));
      const text = events.at(-1).text || events.filter(event => event.type === 'delta').map(event => event.text).join('');
      for (const criterion of criteria) assert.match(text, criterion);
      const metrics = events.find(event => event.type === 'request-metrics' && event.status === 'succeeded');
      assert.equal(metrics?.route || metrics?.executionRoute, 'encoder-decoder');
      if (bundled) {
        assert.equal(metrics.model, model);
        assert.equal(metrics.delivery, 'buffered');
        assert.equal(events.at(-1).operations, 0);
      } else {
        assert.equal(last.sentence, sentence);
        assert.equal(last.modelType, 'marian');
        assert.deepEqual(last.providers, ['CPUExecutionProvider']);
      }
      report.entries.push({ task: sentence, text, route: 'encoder-decoder', delivery: metrics.delivery,
        tools: bundled ? events.at(-1).operations : last.inputToolCount,
        inferenceMs: bundled ? metrics.durationMs : last.inferenceMs });
    }
    if (bundled) {
      report.appServer = [];
      const cases = [
        { prompt: '请用三句完整的话描述春天、夏天和秋天的天气。', interrupt: false },
        { prompt: '请写一篇约八百字的短文，描述一座城市的四季变化。', interrupt: true },
      ];
      for (const { prompt, interrupt } of cases) {
        const events = await send(prompt, { interrupt, timeout: 150_000 });
        const terminal = events.at(-1);
        const metrics = events.find(event => event.type === 'request-metrics' && event.executionRoute === 'app-server');
        const deltaCount = events.filter(event => event.type === 'delta' && event.text?.trim()).length;
        report.appServer.push({ terminal: terminal.type, error: terminal.message,
          route: metrics?.executionRoute, delivery: metrics?.delivery, status: metrics?.status,
          firstTextMs: metrics?.firstVisibleTextMs, deltaCount });
        assert.equal(terminal.type, interrupt ? 'cancelled' : 'complete', terminal.message);
        assert.equal(metrics?.executionRoute, 'app-server');
        assert.equal(metrics.delivery, 'stream');
        assert.equal(metrics.status, interrupt ? 'cancelled' : 'succeeded');
        assert.ok(deltaCount >= (interrupt ? 1 : 2), 'Expected real text deltas');
      }
    }
    report.status = '成功';
  } catch (error) {
    report.status = '未测试（已执行，尚未通过验收）';
    report.error = error.message;
    throw error;
  } finally {
    if (page && app.exitCode === null) {
      await page.evaluate('window.scodex.quitApp()').catch(() => {});
      await wait(() => app.exitCode !== null, 'Owned test instance exited', 25_000).catch(() => {});
    }
    socket?.close();
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
}

run().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
