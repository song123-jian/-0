const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { CRITERIA } = require('../electron/model-review.cjs');

const [, , exeArg, outputArg, scope = 'candidate'] = process.argv;
assert.ok(exeArg && outputArg && ['candidate', 'multi', 'roles', 'formal', 'rollback'].includes(scope));
const executable = path.resolve(exeArg);
const version = scope === 'rollback' ? '1.3.82' : require('../package.json').version;
const json = JSON.stringify;
const writeJson = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const modeIds = MODEL_MODES.map(m => m.id);
const keyFor = Object.fromEntries(modeIds.map(id => [id, randomUUID()]));
const scores = Object.fromEntries(Object.keys(CRITERIA).map(key => [key, 10]));
const requests = [], checks = [], fixtureErrors = [];
const directFile = 'route-direct.js', multiFile = 'route-multiple.js', judgedFile = 'route-judged.js', mismatchFile = 'route-mismatch.js';
const content = 'export const ok = 1;\n';
const fragmentId = 'multi-fragment';
const activeExpr = `window.scodex.getModelConnection().then(c=>${json(modeIds.map(id => modeField(id, 'routeEnabled')))}.map(f=>c[f]))`;
const selector = id => `[aria-label="启动${MODEL_MODES.find(m=>m.id===id).label}路由"]`;
let app, socket, page, server, fixture, profile, home, workspace, endpoint;

async function hash(file) {
  const sum = createHash('sha256');
  for await (const bytes of createReadStream(file)) sum.update(bytes);
  return sum.digest('hex');
}
const candidateText = (mode, file) => `${mode} 方案：在 ${file} 写入 ok=1 并核验。`;
function tool(name, args) {
  return { tool_calls: [{ id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: json(args) } }] };
}
async function model(req, res) {
  const mode = req.url.split('/')[1];
  assert.ok(modeIds.includes(mode));
  assert.ok(req.headers.authorization === 'Bearer ' + keyFor[mode], 'Wrong route credential');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  assert.equal(body.model, mode + '-fixture');
  const send = message => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ choices: [{ message: { role: 'assistant', ...message } }] })); };
  const system = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  const stage = system.includes('平等、独立处理同一任务') ? 'candidate' : system.includes('的独立方案评分者') ? 'scoring' : system.includes('复审自己原始方案') ? 'review' : 'implementation';
  const file = [mismatchFile, judgedFile, multiFile, directFile].find(name => body.messages.some(m => typeof m.content === 'string' && m.content.includes(name)));
  assert.ok(file, 'Expected a synthetic test file in the request');
  const multi = file !== directFile;
  const names = (body.tools || []).map(t => t.function.name);
  requests.push({ mode, stage });
  if (stage === 'candidate') {
    assert.ok(multi && ['subagent', 'mode4'].includes(mode));
    assert.ok(!names.includes('write_file'));
    return send({ content: candidateText(mode, file) });
  }
  if (stage === 'scoring') {
    assert.ok(multi);
    assert.deepEqual(names, []);
    const prompt = body.messages.at(-1).content;
    const proposal = JSON.parse(prompt.match(/<proposal-data>\n([\s\S]*)\n<\/proposal-data>/)[1]);
    const source = MODEL_MODES.find(m => m.role === proposal.id)?.id;
    assert.ok(['subagent', 'mode4'].includes(source));
    assert.equal(proposal.text, candidateText(source, file));
    const crossJudge = source === 'subagent' ? 'mode4' : 'subagent';
    assert.equal(mode, file === multiFile ? crossJudge : 'mode6');
    requests.at(-1).proposalId = proposal.id;
    const proposalId = file === mismatchFile && source === 'mode4' ? 'explorer' : proposal.id;
    const resultScores = source === 'mode4' ? { ...scores, evidence: 5 } : scores;
    return send({ content: json({ evaluations: [{ proposalId, scores: resultScores, critique: '已核对候选计划和测试依据。' }] }) });
  }
  if (stage === 'review') {
    assert.equal(mode, 'subagent');
    assert.deepEqual(names, []);
    const evidence = JSON.parse(body.messages.at(-1).content);
    assert.deepEqual(evidence.ownCandidates.map(c => c.id), ['explorer']);
    assert.deepEqual(evidence.fragments.map(f => f.owner), ['explorer']);
    assert.deepEqual(evidence.files.map(f => f.path), [file]);
    assert.equal(evidence.files[0].afterHash, await hash(path.join(workspace, file)));
    return send({ content: json({ scores, summary: '本人实现片段与文件验证一致。', findings: [] }) });
  }
  const steps = body.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  assert.ok(steps.every(step => step.ok), 'Fixture tool failed');
  assert.ok(names.includes('write_file') && !names.includes('task_send') && !names.includes('subagent_start'));
  if (multi) {
    assert.equal(mode, 'mode4');
    if (!steps.length) return send(tool('register_implementation_plan', { fragments: [{ id: fragmentId, owner: 'explorer', title: '按模型2方案写入', source: candidateText('subagent', file), files: [file] }] }));
    if (steps.length === 1) return send(tool('write_file', { path: file, expected_hash: 'new', content, plan_fragment: fragmentId }));
    if (steps.length === 2) return send(tool('run_command', { command: 'node --check ' + file, cwd: '.', timeout_ms: 15000, plan_fragment: fragmentId }));
  } else {
    assert.equal(mode, 'subagent');
    assert.ok(body.messages.some(m => typeof m.content === 'string' && m.content.includes(directFile)));
    assert.ok(!names.includes('register_implementation_plan'));
    if (!steps.length) { requests.at(-1).action = 'write'; return send(tool('write_file', { path: directFile, expected_hash: 'new', content })); }
    if (steps.length === 1) { requests.at(-1).action = 'verify'; return send(tool('run_command', { command: 'node --check ' + directFile, cwd: '.', timeout_ms: 15000 })); }
  }
  return send({ content: '本机路由验收：目标文件已写入。' });
}
async function click(css, text = '') {
  await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(css)})].find(e=>e.getBoundingClientRect().width&&(!${json(text)}||e.textContent.trim()===${json(text)}));if(!e||e.disabled)return false;e.click();return true})()`), text || css);
}
async function value(css, val) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(css)});const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${json(val)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
async function start() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.includes('index.html')), 'Actual EXE renderer');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await Promise.race([once(socket, 'open'), once(socket, 'error').then(() => { throw Error('CDP socket failed'); })]);
  page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector(".app-shell"))'), 'App ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), version);
}
async function close() {
  if (!app || app.exitCode !== null || app.signalCode !== null) return;
  try {
    if (!page) return;
    await page.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
    await wait(() => app.exitCode !== null || app.signalCode !== null, 'Scoped test app exit', 18000);
    assert.equal(app.exitCode, 0);
  } finally {
    if (app.exitCode === null && app.signalCode === null) { app.kill(); await once(app, 'exit'); }
    socket?.close(); page = null;
  }
}
async function check(name, fn) {
  checks.push({ name, status: '成功', evidence: await fn() }); console.log('PASS ' + name);
}
async function openSettings() {
  await click('[aria-label="设置"]'); await click('.settings-category', '模型与连接');
  await wait(() => page.evaluate('Boolean(document.querySelector(".model-config-tabs"))'), 'Model settings tabs');
  if (scope !== 'rollback') {
    await click('.model-config-tabs [role=tab]', '路由管控');
    assert.equal(await page.evaluate('document.querySelectorAll(".model-route-row").length'), 6);
  }
}
async function saveRoutes(ids, judges = []) {
  const active = modeIds.map(id => ids.includes(id));
  const activeJudges = modeIds.map(id => judges.includes(id));
  const judgeFields = modeIds.map(id => modeField(id, 'judgeEnabled'));
  await click('.model-form-footer .model-save-button');
  await wait(async () => json(await page.evaluate(activeExpr)) === json(active), 'Read persisted route configuration');
  await wait(async () => json(await page.evaluate(`window.scodex.getModelConnection().then(c=>${json(judgeFields)}.map(f=>c[f]===true))`)) === json(activeJudges), 'Read persisted judge configuration');
  const raw = await fs.readFile(path.join(profile, 'model-connection.json'), 'utf8'), { config } = JSON.parse(raw);
  assert.deepEqual(modeIds.map(id => config[modeField(id, 'routeEnabled')]), active);
  assert.deepEqual(judgeFields.map(field => config[field] === true), activeJudges);
  for (const id of modeIds) {
    assert.equal(config[modeField(id, 'model')], id + '-fixture');
    assert.equal(config[modeField(id, 'baseUrl')], endpoint + '/' + id + '/v1');
    assert.ok(!raw.includes(keyFor[id]), 'Plaintext credentials are never persisted');
  }
  return { routes: ids, judges, retainedProfiles: 6 };
}
async function execute(file, chosen, enabled = ['subagent', 'mode4']) {
  await click('[aria-label="主页"]'); await click('.reference-new-chat');
  await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'New chat');
  const dropdown = await page.evaluate(`(()=>{const e=document.querySelector('.composer-model-mode');return {selected:e.value,disabled:e.disabled,options:[...e.options].filter(o=>!o.disabled).map(o=>o.value),off:[...e.options].filter(o=>o.disabled&&o.textContent.includes('已关闭')).length}})()`);
  if (chosen === 'subagent') { assert.equal(dropdown.selected, chosen); assert.equal(dropdown.disabled, true); }
  else { assert.equal(dropdown.disabled, false); assert.deepEqual(dropdown.options, enabled); assert.equal(dropdown.off, 6 - enabled.length); await value('.composer-model-mode', chosen); }
  await value('[aria-label="输入工作内容"]', `请实施代码修改：新建 ${file} 并验证。`);
  await click('[aria-label="发送消息"]');
  const state = await wait(() => page.evaluate(`(()=>{const state=document.querySelector('.message-list .message-progress')?.dataset.state;return ['complete','failed','cancelled'].includes(state)?{state,error:document.querySelector('.message-error')?.innerText||''}:null})()`), file, 60000);
  assert.equal(state.state, 'complete', fixtureErrors[0] || state.error);
  assert.deepEqual(fixtureErrors, []);
  assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), content);
}
async function inspectScoring(file, judgeMode) {
  const scoresOp = '[data-operation-name="candidate_scores"]';
  await page.evaluate(`(() => {
    const chain = [];
    for (let parent = document.querySelector(${json(scoresOp)}).parentElement; parent; parent = parent.parentElement) {
      if (parent.matches('details:not([open])')) chain.unshift(parent);
    }
    for (const group of chain) group.querySelector(':scope > summary').click();
  })()`);
  assert.equal(await page.evaluate(`document.querySelector(${json(scoresOp)}).open`), false);
  await click(scoresOp + ' > summary');
  const cards = await wait(() => page.evaluate(`(() => {
    const entries = [...document.querySelectorAll('.candidate-scores > li')];
    if (!entries.length || entries.some(entry => !entry.checkVisibility({ contentVisibilityAuto: true }))) return null;
    return entries.map(entry => ({ title: entry.querySelector('strong').textContent, text: entry.innerText, criteria: entry.querySelectorAll('dt').length }));
  })()`), 'Expanded candidate score cards');
  const explorer = cards.find(card => card.title === '模型2候选');
  const mode4 = cards.find(card => card.title === '模型4候选');
  assert.equal(cards.length, 2);
  assert.match(explorer?.text || '', /100\/100 · 达标/);
  assert.match(explorer.text, /正确性 \(25%\)\s+10\/10/);
  assert.match(explorer.text, judgeMode === 'mode6' ? /评判模型 模型6/ : /评判模型 模型4/);
  assert.equal(explorer.criteria, 6);
  assert.match(mode4?.text || '', judgeMode === 'mode6' ? /评判模型 模型6/ : /评判模型 模型2/);
  if (file === mismatchFile) {
    assert.match(mode4.text, /未评分[\s\S]*评分必须对应指定候选/);
    assert.equal(mode4.criteria, 0);
  } else {
    assert.match(mode4.text, /90\/100 · 达标/);
    assert.match(mode4.text, /证据充分度 \(20%\)\s+5\/10/);
    assert.equal(mode4.criteria, 6);
  }
  for (const mode of ['subagent', 'mode4']) {
    const findCandidate = `[...document.querySelectorAll('[data-operation-name="independent_model"].succeeded')].find(item => item.querySelector('[aria-label="候选方案正文"]')?.textContent.trim() === ${json(candidateText(mode, file))})`;
    const initial = await page.evaluate(`(() => {
      const panel = ${findCandidate};
      if (!panel) return { found: false, labels: [...document.querySelectorAll('[data-operation-name="independent_model"] summary')].map(item => item.getAttribute('aria-label')) };
      const wasOpen = panel.open;
      const chain = [];
      for (let parent = panel.parentElement; parent; parent = parent.parentElement) {
        if (parent.matches('details:not([open])')) chain.unshift(parent);
      }
      for (const group of chain) group.querySelector(':scope > summary').click();
      if (!wasOpen) panel.querySelector(':scope > summary').click();
      panel.scrollIntoView({ block: 'center', behavior: 'instant' });
      return { found: true, wasOpen, open: panel.open };
    })()`);
    assert.deepEqual(initial, { found: true, wasOpen: false, open: true });
    const opened = await wait(() => page.evaluate(`(() => {
      const panel = ${findCandidate};
      const result = panel.querySelector('[aria-label="候选方案正文"]');
      return result.checkVisibility({ contentVisibilityAuto: true }) && result.getBoundingClientRect().height > 0 && result.innerText.trim();
    })()`), 'Visible candidate text for ' + mode);
    assert.equal(opened, candidateText(mode, file));
  }
  return { candidateCards: cards.length, judgeMode, rejectedWrongCandidate: file === mismatchFile };
}
async function main() {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-routing-ui-'));
  profile = path.join(fixture, 'profile'); home = path.join(fixture, 'home'); workspace = path.join(fixture, 'workspace');
  for (const dir of [profile, home, workspace, path.join(fixture, 'reference'), path.join(fixture, 'agents')]) await fs.mkdir(dir);
  try {
    await writeJson(path.join(workspace, 'package.json'), { type: 'module' });
    await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: 'routes', name: '路由验收', path: workspace }], activeProjectId: 'routes', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', fontSize: 16, notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false } });
    await writeJson(path.join(home, 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false });
    await start();
    if (scope === 'formal' || scope === 'rollback') {
      await check('从目标 EXE 打开模型设置', async () => { await openSettings(); return { version, executable }; });
    } else {
      server = http.createServer((req, res) => model(req, res).catch(error => { fixtureErrors.push(error.message); if (!res.headersSent) res.writeHead(500); res.end('{}'); }));
      server.listen(0, '127.0.0.1'); await once(server, 'listening'); endpoint = 'http://127.0.0.1:' + server.address().port;
      const config = { name: '路由本机验收', retryLimit: 0, multiModelEnabled: ['candidate', 'multi', 'roles'].includes(scope), autoHandoffEnabled: true, modelCapabilityLevels: { subagent: 1, mode4: 2, mode6: 3 } };
      for (const id of modeIds) {
        for (const [k, v] of Object.entries({ baseUrl: endpoint + '/' + id + '/v1', model: id + '-fixture', models: [id + '-fixture'], toolProtocol: 'native', independentEnabled: true, routeEnabled: scope === 'candidate' || id === 'subagent' })) config[modeField(id, k)] = v;
        config[id === 'main' ? 'apiKey' : id + 'ApiKey'] = keyFor[id];
      }
      await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ').then(()=>true)');
      const launched = await page.evaluate('performance.timeOrigin');
      await page.command('Page.reload');
      await wait(() => page.evaluate(`performance.timeOrigin!==${launched}&&Boolean(document.querySelector('[aria-label="设置"]'))`), 'Reload seeded profile');
      await openSettings();
      if (scope === 'candidate') {
      await check('六路开关、最后一路保护及配置落盘', async () => {
        for (const id of modeIds) if (id !== 'subagent') await click(selector(id));
        assert.match(await page.evaluate("document.querySelector('.model-routing-status').innerText"), /单模型直达\s*模型2/);
        assert.equal(await page.evaluate(`document.querySelector(${json(selector('subagent'))}).disabled`), true);
        assert.equal(await page.evaluate("[...document.querySelectorAll('.model-route-row label:last-child input')].every(e=>e.disabled&&!e.checked)"), true);
        return saveRoutes(['subagent']);
      });
      await close(); await start(); await openSettings();
      await check('重启、窄窗和键盘切换', async () => {
        assert.deepEqual(await page.evaluate(activeExpr), [false, true, false, false, false, false]);
        await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
        const layout = await page.evaluate(`(()=>{const rows=[...document.querySelectorAll('.model-route-row')];return {width:innerWidth,rows:rows.length,overflow:rows.some(row=>{const cells=[...row.children].map(e=>e.getBoundingClientRect());return row.scrollWidth>row.clientWidth+1||cells.some((c,i)=>i&&c.left<cells[i-1].right-1)}),save:Boolean(document.querySelector('.model-form-footer .model-save-button')?.getBoundingClientRect().height)}})()`);
        assert.deepEqual(layout, { width: 1064, rows: 6, overflow: false, save: true });
        await page.evaluate("document.querySelector('.model-config-tabs [aria-selected=true]').focus()");
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
        assert.equal(await page.evaluate("document.querySelector('.model-config-tabs [aria-selected=true]').textContent"), '通用设置');
        await page.command('Emulation.clearDeviceMetricsOverride');
        return { ...layout, keyboard: 'ArrowRight' };
      });
      await check('模型2真实直达并写入文件', async () => {
        await execute(directFile, 'subagent');
        assert.ok(requests.every(item => item.mode === 'subagent' && item.stage === 'implementation'));
        assert.deepEqual(requests.map(item => item.action || 'final'), ['write', 'verify', 'final']);
        return { requests: requests.slice(), written: directFile };
      });
      await openSettings();
      }
      await click(selector('mode4'));
      assert.match(await page.evaluate("document.querySelector('.model-routing-status').innerText"), /多模型\s*已启用 2 \/ 6/);
      await saveRoutes(['subagent', 'mode4']);
      await check('两路候选、评分、所选实施者和归属复审', async () => {
        const before = requests.length; await execute(multiFile, 'mode4');
        const routed = requests.slice(before);
        for (const stage of ['candidate', 'scoring']) assert.deepEqual(routed.filter(r => r.stage === stage).map(r => r.mode).sort(), ['mode4', 'subagent']);
        assert.ok(routed.some(r => r.stage === 'implementation') && routed.filter(r => r.stage === 'implementation').every(r => r.mode === 'mode4'));
        assert.deepEqual(routed.filter(r => r.stage === 'review').map(r => r.mode), ['subagent']);
        assert.deepEqual(routed.filter(r => r.stage === 'scoring').map(r => [r.mode, r.proposalId]).sort(), [['mode4', 'explorer'], ['subagent', 'mode4']]);
        return { requests: routed, written: multiFile, ...await inspectScoring(multiFile, 'cross') };
      });
      if (scope === 'roles') {
        await check('候选与评判独立设置并在重启后保留', async () => {
          await openSettings();
          const route = '[aria-label="启动模型6路由"]';
          const candidate = '[aria-label="模型6生成候选"]';
          const judge = '[aria-label="模型6独立评判"]';
          const settings = await page.evaluate(`(() => {
            const candidate = document.querySelector(${json(candidate)}).closest('section');
            const judge = document.querySelector(${json(judge)}).closest('section');
            return { distinct: candidate !== judge, headings: [candidate.querySelector('.model-route-heading').innerText, judge.querySelector('h2').innerText] };
          })()`);
          assert.ok(settings.distinct);
          assert.match(settings.headings[0], /候选/);
          assert.match(settings.headings[1], /评判/);
          await click(route);
          await click(candidate);
          await click(judge);
          const stored = await saveRoutes(['subagent', 'mode4', 'mode6'], ['mode6']);
          await close(); await start(); await openSettings();
          assert.deepEqual(await page.evaluate(`${json([candidate, judge])}.map(s => document.querySelector(s).checked)`), [false, true]);
          return { ...stored, headings: settings.headings };
        });
        for (const file of [judgedFile, mismatchFile]) {
          await check(file === judgedFile ? '专用评判模型给每个候选单独评分' : '错绑候选评分有独立失败说明和候选正文', async () => {
            const before = requests.length;
            await execute(file, 'mode4', ['subagent', 'mode4', 'mode6']);
            const routed = requests.slice(before);
            assert.deepEqual(routed.filter(r => r.stage === 'candidate').map(r => r.mode).sort(), ['mode4', 'subagent']);
            assert.deepEqual(routed.filter(r => r.stage === 'scoring').map(r => [r.mode, r.proposalId]).sort(), [['mode6', 'explorer'], ['mode6', 'mode4']]);
            assert.ok(routed.filter(r => r.mode === 'mode6').every(r => r.stage === 'scoring'));
            return { requests: routed, written: file, ...await inspectScoring(file, 'mode6') };
          });
        }
      }
    }
  } finally {
    try { await close(); } finally {
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      const actual = await fs.realpath(fixture), tmp = await fs.realpath(os.tmpdir());
      assert.equal(path.dirname(actual).toLowerCase(), tmp.toLowerCase());
      assert.ok(path.basename(actual).startsWith('scodex-routing-ui-'));
      await fs.rm(actual, { recursive: true });
      await assert.rejects(fs.access(actual), { code: 'ENOENT' });
    }
  }
  await writeJson(path.resolve(outputArg), { status: '成功', scope, version, environment: `${os.platform()} ${os.release()} ${os.arch()} / Node ${process.version}`, executable, exeSha256: await hash(executable), asarSha256: await hash(path.join(path.dirname(executable), 'resources/app.asar')), checks, fixtureRemoved: true, externalModel: ['candidate', 'multi', 'roles'].includes(scope) ? 'loopback fixture' : 'not called' });
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
