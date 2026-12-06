// Compare the workbench with the installed Codex core on their existing HTTPS routes.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const toml = require('@iarna/toml');
const { wait } = require('./agent-workflow-ui.cjs');

const [scodex, codex, version, connectionFile, promptFile, output] = process.argv.slice(2);
assert.ok([scodex, codex, connectionFile, promptFile, output].every(file => file && path.isAbsolute(file)) && version,
  'Pass absolute SCODEX_EXE CODEX_CLI VERSION SCODEX_CONNECTION_FILE PROMPT_FILE NEW_OUTPUT_DIRECTORY');
const digest = value => createHash('sha256').update(value).digest('hex');
const safeDetail = value => String(value || '')
  .replace(/sk-[a-zA-Z0-9_-]{8,}|bearer\s+[a-zA-Z0-9._-]+/gi, '[redacted]')
  .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted URL]').slice(0, 500);

function exited(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
}

async function main() {
  const prompt = await fs.readFile(promptFile, 'utf8');
  assert.ok(prompt && prompt === prompt.trim() && !/[\r\n]/.test(prompt), 'Use a nonempty single-line UTF-8 prompt');
  const { config: saved } = JSON.parse(await fs.readFile(connectionFile, 'utf8'));
  assert.ok(saved.model && saved.reasoningEffort);
  const defaults = toml.parse(await fs.readFile(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8'));
  const endpoint = new URL(defaults.openai_base_url || 'https://api.openai.com/v1');
  const localProxy = endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  assert.ok(endpoint.protocol === 'https:' || localProxy, 'Use configured HTTPS or a configured loopback relay');
  assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
  assert.ok(!defaults.model_provider || defaults.model_provider === 'openai', 'This runner uses the configured OpenAI Responses route');

  await fs.mkdir(output);
  const codexWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-codex-parity-'));
  const startFile = path.join(output, 'start.txt');
  const scodexOutput = path.join(output, 'scodex');
  const report = { model: saved.model, reasoningEffort: saved.reasoningEffort, promptSha256: digest(prompt), promptLength: prompt.length,
    sameEndpointOrigin: endpoint.origin === new URL(saved.baseUrl).origin,
    scodexProtocol: saved.apiProtocol, codexProtocol: 'responses', codexEndpointFingerprint: digest(endpoint.origin), codexLoopbackRelay: localProxy,
    codexCli: execFileSync(codex, ['--version'], { encoding: 'utf8', windowsHide: true }).trim(), codexWorkspace,
    fullSystemPromptComparison: 'unavailable' };
  let scodexChild;
  try {
    scodexChild = spawn(process.execPath, [path.join(__dirname, 'chat-output-live-ui.cjs'), scodex, scodexOutput, version, connectionFile], {
      windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, SCODEX_CHAT_OUTPUT_PROMPT_FILE: promptFile, SCODEX_LIVE_CAPTURE_COPY: '1', SCODEX_CHAT_OUTPUT_START_FILE: startFile },
    });
    const scodexExit = exited(scodexChild);
    await wait(async () => {
      if (scodexChild.exitCode !== null) throw Error('Scodex exited before ready');
      return fs.access(path.join(scodexOutput, 'ready.txt')).then(() => true, () => false);
    }, 'Scodex ready to submit', 45000);
    const codexChild = spawn(codex, ['exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
      '--sandbox', 'read-only', '--disable', 'shell_tool', '--cd', codexWorkspace, '--model', saved.model,
      '-c', 'model_reasoning_effort=' + JSON.stringify(saved.reasoningEffort), '-c', 'web_search="disabled"',
      '-c', 'openai_base_url=' + JSON.stringify(endpoint.href), '-'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env }, timeout: 165000,
    });
    const codexExit = exited(codexChild);
    codexChild.stdin.on('error', () => {});
    codexChild.stderr.resume();
    let answer = '';
    const observed = { inputHandedToCliAt: new Date().toISOString(), tools: [], errors: [] };
    report.codex = observed;
    readline.createInterface({ input: codexChild.stdout }).on('line', line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'turn.started') observed.turnStartedAt ??= new Date().toISOString();
      if (event.type === 'turn.completed' || event.type === 'turn.failed') {
        observed.terminal = event.type;
        observed.finishedAt = new Date().toISOString();
        observed.usage = event.usage;
      }
      if (event.type === 'error' || event.error?.message) observed.errors.push(safeDetail(event.message || event.error?.message));
      if (event.type !== 'item.completed') return;
      if (event.item?.type === 'agent_message') answer = event.item.text;
      else if (event.item?.type && event.item.type !== 'reasoning') observed.tools.push(event.item.type);
    });
    codexChild.stdin.end(prompt, 'utf8');
    await fs.writeFile(startFile, 'go\n', { flag: 'wx' });
    [report.codexExit, report.scodexExit] = await Promise.all([codexExit, scodexExit]);
    if (answer) {
      observed.replySha256 = digest(answer);
      observed.replyLength = answer.length;
      await fs.writeFile(path.join(output, 'codex-cli-reply.md'), answer, { flag: 'wx' });
    }
    const scodexReport = JSON.parse(await fs.readFile(path.join(scodexOutput, 'live-chat.json'), 'utf8'));
    report.scodexSubmittedAt = scodexReport.submittedAt;
    report.scodexSavedExactFixture = scodexReport.savedPrompt?.exactFixture;
    report.sameReply = Boolean(answer && observed.replySha256 === scodexReport.replySha256);
    report.launchDifferenceMs = Date.parse(report.scodexSubmittedAt) - Date.parse(observed.inputHandedToCliAt);
    report.status = report.codexExit.code === 0 && observed.terminal === 'turn.completed' && answer
      && !observed.tools.length && report.scodexExit.code === 0 && report.scodexSavedExactFixture ? 'observed' : 'incomplete';
  } catch (error) {
    report.status = 'incomplete';
    report.error = safeDetail(error.message);
    if (scodexChild?.exitCode === null) {
      await wait(() => scodexChild.exitCode !== null || scodexChild.signalCode !== null, 'Scodex isolated exit', 130000).catch(() => {});
    }
  } finally {
    await fs.writeFile(path.join(output, 'parallel.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ status: report.status, codex: report.codex?.terminal, scodex: report.scodexExit?.code,
      launchDifferenceMs: report.launchDifferenceMs, sameReply: report.sameReply, error: report.error }));
    if (report.status !== 'observed') process.exitCode = 1;
  }
}

main().catch(error => { console.error(safeDetail(error.message)); process.exitCode = 1; });
