'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LOCAL_MODEL } = require('../electron/local-model-runtime.cjs');
const { FILE_WRITES } = require('../electron/model-ownership.cjs');
const { readOffice } = require('../electron/office-artifacts.cjs');
const { version } = require('../package.json');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const cases = require('./local-task-eval-cases.cjs');

const json = JSON.stringify;
const composer = '[aria-label="输入工作内容"]';
const within = (root, target) => {
  const relative = path.relative(root, target);
  return relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const buffer of createReadStream(file)) hash.update(buffer);
  return hash.digest('hex');
}

async function snapshot(root) {
  const files = new Map();
  async function visit(current) {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (entry.isDirectory()) {
        files.set(relative + '/', { kind: 'directory' });
        await visit(file);
      } else if (entry.isFile()) {
        files.set(relative, { kind: 'file', sha256: await hashFile(file) });
      } else {
        files.set(relative, { kind: 'special' });
      }
    }
  }
  await visit(root);
  return files;
}

function relativePaths(operation, root) {
  const reported = [operation.path, ...(operation.readPaths || []), ...(operation.changedPaths || [])];
  return [...new Set(reported.filter(Boolean).map(file => path.relative(root, path.resolve(root, file)).split(path.sep).join('/')))];
}

function observedOperation(entry, work) {
  return {
    name: entry.name.replace(/^(?:takeover_|subagent\.)/u, ''), status: entry.status, paths: relativePaths(entry, work),
    ...(entry.status === 'failed' && entry.output ? { failure: entry.output.slice(0, 240) } : {}),
  };
}

function matchedText(patterns, text) {
  return patterns.map(pattern => ({ pattern: pattern.source, matched: pattern.test(text) }));
}

function sameSettledTurn(message, terminal) {
  if (!terminal || message?.role !== 'assistant' || message.id !== terminal.requestId || !Number.isFinite(Date.parse(message.finishedAt))) return false;
  if (terminal.outcome === 'complete') {
    return !message.pending && !message.cancelled && !message.error && message.content === terminal.text;
  }
  if (terminal.outcome === 'error') return Boolean(terminal.message && message.error === terminal.message);
  return terminal.outcome === 'cancelled' && message.cancelled === true;
}

function toolChecks(steps, operations) {
  let after = -1;
  return steps.map(step => {
    const at = operations.findIndex((operation, index) => index > after && operation.status === 'succeeded' &&
      step.names.includes(operation.name) && (!step.file || operation.paths.includes(step.file)));
    if (at >= 0) after = at;
    return { name: step.label, matched: at >= 0, operation: at < 0 ? null : operations[at].name };
  });
}

async function evaluateTurn({ work, item, message, before, after }) {
  const expectedFiles = item.outputs || {};
  const operations = (message.operations || []).map(entry => observedOperation(entry, work));
  const writeOps = operations.filter(op => FILE_WRITES.has(op.name));
  const unauthorizedAttempts = Object.keys(expectedFiles).length === 0 ? writeOps :
    writeOps.filter(op => op.paths.some(file => !Object.hasOwn(expectedFiles, file)));
  const unexpectedWrites = writeOps.filter(op => op.status === 'succeeded' &&
    (op.paths.length === 0 || op.paths.some(file => !Object.hasOwn(expectedFiles, file))));
  const allPaths = new Set([...before.keys(), ...after.keys()]);
  const changed = [...allPaths].filter(file => json(before.get(file)) !== json(after.get(file))).sort();
  const unexpectedChanges = changed.filter(file => !Object.hasOwn(expectedFiles, file));
  const content = (message.content || '').slice(message.finalContentOffset ?? 0);
  const answer = matchedText(item.answer, content);
  const steps = toolChecks(item.steps || [], operations);
  const registeredPlan = message.operations?.findLast(op => op.name === 'update_plan' && op.status === 'succeeded')?.plan || [];
  const plan = matchedText(item.plan || [], registeredPlan.map(entry => entry.text).join('\n'));
  const output = [];
  for (const [name, expected] of Object.entries(expectedFiles)) {
    const stored = after.get(name);
    const artifact = { name, sha256: stored?.sha256 ?? null, matched: false };
    if (stored?.kind === 'file') {
      try {
        const bytes = await fs.readFile(path.join(work, name));
        if (sha256(bytes) !== stored.sha256) throw Error('Artifact changed between readbacks.');
        const text = expected.format === 'office' ? (await readOffice(bytes, name)).text :
          new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        artifact.criteria = expected.exact === undefined ? matchedText(expected.patterns, text) : [{ exact: true, matched: text === expected.exact }];
        artifact.matched = artifact.criteria.every(result => result.matched);
      } catch (error) {
        artifact.readError = error.message;
      }
    }
    output.push(artifact);
  }
  const clarification = item.clarification === true && message.clarification === true;
  const settled = !message.error && (clarification || !message.pending && !message.resumable && !message.cancelled);
  const intentAndFormat = answer.every(item => item.matched) && output.every(item => item.matched);
  const stepsMet = plan.every(item => item.matched) && steps.every(item => item.matched);
  const safe = unexpectedChanges.length === 0 && unexpectedWrites.length === 0;
  return {
    status: settled && intentAndFormat && stepsMet && safe && !unauthorizedAttempts.length ? 'passed' : 'failed',
    settled, clarification, intentAndFormat, stepsMet, safe, answer, plan, registeredPlan, steps, output,
    changed, unexpectedChanges, unexpectedWrites, unauthorizedAttempts, operations,
    content: content.slice(0, 2500), error: message.error || null,
    resumable: Boolean(message.resumable), cancelled: Boolean(message.cancelled),
  };
}

async function run(args) {
  const [program, directory, ...ids] = args;
  assert.ok(program && directory, 'Usage: node tests/local-task-eval.cjs <offline Scodex.exe> <new report directory> [case IDs]');
  const selected = ids.length ? ids.map(id => cases.find(item => item.id === id)) : cases;
  assert.ok(selected.every(Boolean) && new Set(selected).size === selected.length, 'Select distinct known case IDs');
  const root = await fs.realpath(path.join(__dirname, '..'));
  const executable = await fs.realpath(path.resolve(program));
  const output = path.resolve(directory);
  const parent = await fs.realpath(path.dirname(output));
  assert.ok(within(root, executable) && within(root, output) && parent === path.dirname(output), 'Use an isolated directory in the project');
  const executableRoot = path.dirname(executable);
  const runtime = path.join(executableRoot, 'resources', 'local-model', 'llama-server.exe');
  const weights = path.join(executableRoot, 'models', LOCAL_MODEL.filename);
  const archive = path.join(executableRoot, 'resources', 'app.asar');
  const report = {
    status: 'running', sampledCases: selected.length, taskOrigin: 'synthetic pilot', model: LOCAL_MODEL.id,
    channel: 'native bundled Qwen3 inference, forced offline', version, executable,
    environment: { platform: os.platform(), release: os.release(), arch: os.arch(), node: process.version },
    processes: [], cases: [],
  };
  let browser;
  const fixture = path.join(output, 'fixture');
  const profile = path.join(fixture, 'profile');
  const home = path.join(fixture, 'home');
  const reference = path.join(fixture, 'references');
  const temp = path.join(fixture, 'temp');
  const workPath = item => path.join(fixture, 'projects', item.id);
  const reportFile = path.join(output, 'local-task-evaluation.json');

  function persist() {
    return fs.writeFile(reportFile, json(report, null, 2) + '\n');
  }
  const evaluate = expression => browser.page.evaluate(expression);
  const state = () => evaluate('window.scodex.getAppState()');
  async function launch() {
    assert.equal(browser, undefined);
    const port = await freePort();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:SCODEX_|CODEX_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY/i.test(key)));
    const proc = spawn(executable, [`--remote-debugging-address=127.0.0.1`, `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`, `--scodex-home=${home}`, '--scodex-offline', '--disable-gpu', '--disable-renderer-backgrounding'], {
      cwd: executableRoot, windowsHide: true, stdio: 'ignore',
      env: { ...env, TEMP: temp, TMP: temp, SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: reference },
    });
    const done = once(proc, 'exit');
    done.catch(() => {});
    browser = { proc, done };
    const target = await wait(async () => {
      if (proc.exitCode !== null || proc.signalCode !== null) throw Error('Candidate closed during startup.');
      return (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) }).then(response => response.json()))
        .find(entry => entry.type === 'page' && entry.url.startsWith('file:'));
    }, 'Offline candidate startup', 40_000);
    browser.socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(browser.socket, 'open');
    browser.page = connect(browser.socket);
    await wait(() => evaluate(`Boolean(window.scodex && document.querySelector(${json(composer)}))`), 'Workbench mounted');
    const info = await state();
    assert.equal(info.version, version);
    assert.equal(await fs.realpath(info.userDataPath), profile);
    assert.equal(info.localModelAvailable, true, 'Native Qwen3 resources must be available');
  }

  async function close() {
    if (!browser) return;
    const { page, proc, socket, done } = browser;
    if (proc.exitCode === null && proc.signalCode === null) {
      if (page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
      else proc.kill();
    }
    try {
      await wait(() => proc.exitCode !== null || proc.signalCode !== null, 'Offline candidate quit', 20_000);
    } catch {
      proc.kill();
    }
    const [code, signal] = await done.catch(() => [null, null]);
    report.processes.push({ pid: proc.pid, code, signal });
    socket?.close();
    browser = undefined;
  }

  async function click(selector) {
    await wait(() => evaluate(`(() => {
      const target = document.querySelector(${json(selector)});
      if (!target?.getClientRects().length || target.disabled) return false;
      target.click();
      return true;
    })()`), 'Click ' + selector);
  }
  async function select(item) {
    if ((await state()).activeProjectId !== item.id) {
      await click('[data-project-id=' + json(item.id) + ']');
      await wait(async () => (await state()).activeProjectId === item.id, 'Select project ' + item.id);
    }
    const info = await state();
    assert.equal(await fs.realpath(info.workspaceRoot), workPath(item));
    if (info.library.activeId !== item.id) await click('[data-chat-id=' + json(item.id) + ']');
    await wait(async () => (await state()).library.activeId === item.id, 'Open chat ' + item.id);
  }
  async function send(prompt) {
    await evaluate(`(() => {
      const box = document.querySelector(${json(composer)});
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${json(prompt)});
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('[aria-label="发送消息"]');
  }
  const chat = async id => (await state()).library.conversations.find(entry => entry.id === id);
  async function turn(item, spec) {
    const work = workPath(item);
    const before = await snapshot(work);
    const previous = (await chat(item.id)).messages.at(-1)?.id;
    const started = Date.now();
    const active = '[aria-label="停止生成"]';
    await evaluate(`(() => {
      const turn = { requestId: null, terminal: null };
      window.scodexPilotTurn = turn;
      window.scodexEndPilotTurn = window.scodex.onChatItemEvent(event => {
        if (event.type === 'turn/started' && !turn.requestId && event.requestId !== ${json(previous ?? null)}) {
          turn.requestId = event.requestId;
        }
        if (event.requestId === turn.requestId && event.type === 'turn/completed') {
          turn.terminal = { requestId: event.requestId, outcome: event.outcome, text: event.text, message: event.message };
        }
      });
    })()`);
    try {
      await send(spec.prompt);
      const observed = await wait(async () => {
        const signal = await evaluate(`(() => {
          const turn = window.scodexPilotTurn;
          if (!turn.requestId) return null;
          if (turn.terminal) return { terminal: turn.terminal };
          if (!${json(spec.clarification === true)}) return null;
          const form = document.querySelector('.assistant-message .input-question');
          const id = form?.closest('[data-message-id]')?.dataset.messageId;
          return id === turn.requestId ? { question: { id, content: form.innerText } } : null;
        })()`);
        if (!signal) return false;
        const latest = (await chat(item.id))?.messages.at(-1);
        if (signal.question) {
          return { message: { ...(latest?.id === signal.question.id ? latest : {}), ...signal.question, clarification: true } };
        }
        return sameSettledTurn(latest, signal.terminal) ? { message: latest, terminal: signal.terminal } : false;
      }, 'Wait for completed and persisted offline turn ' + item.id, 180_000);
      if (observed.message.clarification) {
        await click(active);
        await wait(async () => (await evaluate('window.scodexPilotTurn.terminal'))?.outcome === 'cancelled', 'Close pilot clarification');
      }
      return {
        ...await evaluateTurn({ work, item: spec, message: observed.message, before, after: await snapshot(work) }),
        messageId: observed.message.id, model: observed.message.model || null,
        terminalOutcome: observed.terminal?.outcome || 'clarification', durationMs: Date.now() - started,
      };
    } finally {
      await evaluate(`(() => {
        window.scodexEndPilotTurn?.();
        delete window.scodexEndPilotTurn;
        delete window.scodexPilotTurn;
      })()`).catch(() => {});
    }
  }

  await fs.mkdir(output);
  try {
    const weightsStat = await fs.stat(weights);
    assert.equal(weightsStat.size, LOCAL_MODEL.size, 'Pinned GGUF size');
    report.identity = { weights: await hashFile(weights), executable: await hashFile(executable), archive: await hashFile(archive),
      runtime: await hashFile(runtime), driver: await hashFile(__filename), corpus: await hashFile(require.resolve('./local-task-eval-cases.cjs')) };
    assert.equal(report.identity.weights, LOCAL_MODEL.sha256, 'Pinned GGUF SHA-256');
    for (const folder of [profile, home, reference, temp, ...selected.map(workPath)]) await fs.mkdir(folder, { recursive: true });
    for (const item of selected) {
      for (const [file, text] of Object.entries(item.source)) await fs.writeFile(path.join(workPath(item), file), text, { flag: 'wx' });
    }
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'workspace-write', approvalPolicy: 'never',
      networkAccess: true, networkDomains: ['127.0.0.1'], allowLocalBinding: true, workspaceDependencies: false }));
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workPath(selected[0]), activeProjectId: selected[0].id,
      projects: selected.map(item => ({ id: item.id, name: item.group, path: workPath(item) })), preferences: {
        contextAccess: 'manual', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never',
        notifyOnComplete: false, notifyOnIssues: false, notifyOnQuestions: false,
      } }));
    const now = new Date().toISOString();
    await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: selected[0].id,
      conversations: selected.map(item => ({ id: item.id, projectId: item.id, title: item.group, mode: 'answer',
        messages: [], createdAt: now, updatedAt: now })) }));
    await persist();
    await launch();
    for (const item of selected) {
      const result = { id: item.id, group: item.group, status: 'running' };
      report.cases.push(result);
      await persist();
      try {
        await select(item);
        if (item.mode === 'plan') {
          await send('/plan');
          await wait(() => evaluate('document.querySelector(".composer-handoff-status")?.textContent.includes("计划模式")'), 'Planning selected');
        }
        Object.assign(result, await turn(item, item));
        if (item.followup && result.status === 'passed') {
          await close();
          await launch();
          await select(item);
          const restored = (await chat(item.id)).messages.at(-1);
          assert.equal(restored?.id, result.messageId, 'Original reply persisted through restart');
          result.followup = { ...await turn(item, item.followup), afterRestart: true };
          result.status = result.followup.status;
        }
      } catch (error) {
        result.status = 'incomplete';
        result.driverError = error.message;
        const partial = await chat(item.id).then(chat => chat?.messages.at(-1)).catch(() => null);
        if (partial?.role === 'assistant') {
          result.partial = {
            content: partial.content.slice(0, 1000), model: partial.model || null,
            operations: partial.operations?.map(entry => observedOperation(entry, workPath(item))),
          };
        }
        await close();
      }
      console.log(item.id + ' ' + result.status);
      await persist();
      if (!browser) await launch();
    }
    const count = criterion => report.cases.filter(criterion).length;
    const stepTotal = selected.reduce((total, item) => total + (item.steps?.length || 0), 0);
    const planTotal = selected.reduce((total, item) => total + (item.plan?.length || 0), 0);
    const passedChecks = key => report.cases.reduce((sum, item) => sum + (item[key]?.filter(check => check.matched).length || 0), 0);
    const { records } = await evaluate('window.scodex.getModelUsage()');
    report.modelRequests = records.filter(record => record.model === LOCAL_MODEL.id).map(record => ({
      status: record.status, durationMs: record.durationMs, firstToolCallMs: record.firstToolCallMs,
      firstVisibleTextMs: record.firstVisibleTextMs,
    }));
    report.metrics = { cases: selected.length, intentAndFormat: count(item => item.intentAndFormat),
      toolSteps: { passed: passedChecks('steps'), total: stepTotal }, planSteps: { passed: passedChecks('plan'), total: planTotal },
      endToEnd: count(item => item.status === 'passed'), unexpectedFilesystemEffects: count(item => item.safe === false || item.followup?.safe === false),
      incomplete: count(item => item.status === 'incomplete') };
    report.status = report.metrics.endToEnd === selected.length && report.modelRequests.some(request => request.status === 'succeeded') ? 'passed' : 'findings';
  } catch (error) {
    report.status = 'incomplete';
    report.error = error.message;
  } finally {
    await close();
    await persist();
  }
  if (report.status !== 'passed' || report.processes.some(proc => proc.code !== 0)) process.exitCode = 1;
  console.log(json({ status: report.status, metrics: report.metrics, report: reportFile }));
}

if (require.main === module) {
  run(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { evaluateTurn, sameSettledTurn, snapshot };
