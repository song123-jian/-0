// Verify a managed Windows installation through its installed executable without a profile override.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const [executableArg, snapshotArg, outputArg] = process.argv.slice(2);
if (!executableArg || !snapshotArg || !outputArg) {
  throw Error('Usage: node tests/managed-storage-ui.cjs <installed-exe> <legacy-snapshot> <new-report.json>');
}
const executable = path.resolve(executableArg);
const managed = path.join(path.dirname(path.dirname(executable)), 'data');
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const SHA = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function verify() {
  const { userDataDir } = await readJson(path.join(managed, 'scodex-local-profile.json'));
  const expectedProfile = await fs.realpath(userDataDir);
  const oldLibrary = await readJson(path.join(path.resolve(snapshotArg), 'conversations.json'));
  const expectedChats = oldLibrary.conversations.map(chat => [chat.id, chat.messages.length]).sort();
  const properties = await readJson(path.join(expectedProfile, 'settings.json'));
  const expectedVersion = require('../package.json').version;
  const source = 'Scodex controlled storage verification.';
  const checks = [];

  for (let run = 1; run <= 2; run++) {
    const port = await freePort();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^SCODEX_|^CODEX_HOME$/i.test(key)));
    const child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port, '--disable-gpu'],
      { cwd: path.dirname(executable), env, windowsHide: true, stdio: 'ignore' });
    let socket, page;
    try {
      const target = await wait(async () => {
        if (child.exitCode !== null) throw Error('Installed Scodex exited before opening the workbench.');
        return (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
          .find(entry => entry.type === 'page' && entry.url.startsWith('file:'));
      }, 'Installed workbench page', 30_000);
      socket = new WebSocket(target.webSocketDebuggerUrl);
      await once(socket, 'open');
      page = connect(socket);
      await wait(() => page.evaluate('!!document.querySelector("[aria-label=输入工作内容]")'), 'Workbench mounted');
      const state = await page.evaluate(`window.scodex.getAppState().then(state => ({
        version: state.version, profile: state.userDataPath, temp: state.runtimeTempPath,
        conversations: state.conversationDirectory, workspace: state.workspaceRoot,
        historyReady: !state.historyError, localModelAvailable: state.localModelAvailable,
        chats: state.library.conversations.map(chat => [chat.id, chat.messages.length]).sort()
      }))`);
      assert.equal(state.version, expectedVersion);
      assert.equal(await fs.realpath(state.profile), expectedProfile);
      assert.equal(await fs.realpath(state.conversations), expectedProfile);
      assert.equal(await fs.realpath(state.temp), path.join(expectedProfile, 'runtime-temp'));
      assert.equal(await fs.realpath(state.workspace), await fs.realpath(properties.workspaceRoot));
      assert.equal(state.historyReady, true);
      assert.equal(state.localModelAvailable, true);
      assert.equal(SHA(state.chats), SHA(expectedChats), 'Conversation IDs and message counts must match the snapshot.');
      assert.equal((await fs.stat(path.join(expectedProfile, 'downloads'))).isDirectory(), true);
      let checkedExport = false;
      if (run === 1) {
        const exported = await page.evaluate(`window.scodex.exportConversation(${JSON.stringify({
          title: 'scodex-managed-storage-test', text: source, format: 'txt'
        })})`);
        const targetPath = await fs.realpath(exported.path);
        assert.equal(path.dirname(targetPath), path.join(expectedProfile, 'exports'));
        assert.equal(await fs.readFile(targetPath, 'utf8'), source);
        await fs.unlink(targetPath);
        checkedExport = true;
      }
      checks.push({ run, version: state.version, profile: state.profile, temp: state.temp, workspace: state.workspace,
        restoredChats: state.chats.length, localModelAvailable: state.localModelAvailable, checkedExport });
    } finally {
      if (page && child.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
      await wait(() => child.exitCode !== null, 'Installed process exited normally', 25_000);
      socket?.close();
    }
    assert.equal(child.exitCode, 0);
  }
  const report = { executable, checks };
  await fs.writeFile(path.resolve(outputArg), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report));
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
