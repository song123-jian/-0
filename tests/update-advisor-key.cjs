// Authorized update through the actual app API. Plaintext exists only in stdin/memory.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const { connect } = require('./agent-workflow-ui.cjs');
const port = Number(process.argv[2]), output = path.resolve(process.argv[3]);
async function main() {
  let key = ''; for await (const part of process.stdin) key += part.toString('utf8'); key = key.trim();
  if (!key || key.includes('\n')) throw Error('Invalid input credential');
  const target = (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:'));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  try {
    const page = connect(socket), state = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,userDataPath:s.userDataPath}))');
    assert.equal(state.version, '1.3.70'); assert.equal(path.resolve(state.userDataPath), path.resolve(process.env.APPDATA, 'scodex-workbench'));
    const file = path.join(state.userDataPath, 'model-connection.json'), bytes = await fs.readFile(file), before = JSON.parse(bytes);
    const history = await fs.readFile(path.join(state.userDataPath, 'conversations.json'));
    assert.ok((await fs.readFile(file)).equals(bytes), 'Configuration changed concurrently');
    await page.evaluate('window.scodex.saveModelConnection(' + JSON.stringify({ ...before.config, advisorApiKey: key }) + ').then(()=>true)'); key = '';
    const after = JSON.parse(await fs.readFile(file));
    assert.deepEqual(after.config, before.config); assert.equal(after.encryptedKey, before.encryptedKey); assert.equal(after.encryptedSubagentKey, before.encryptedSubagentKey);
    assert.ok(after.encryptedAdvisorKey); assert.notEqual(after.encryptedAdvisorKey, before.encryptedAdvisorKey);
    assert.ok((await fs.readFile(path.join(state.userDataPath, 'conversations.json'))).equals(history));
    const report = { status: 'passed', version: state.version, model: after.config.advisorModel, suppliedCredentialSavedEncrypted: true, mainAndSecondKeysUnchanged: true, publicConfigurationUnchanged: true, conversationFileUnchanged: true };
    await fs.writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
    await page.evaluate('window.scodex.quitApp()');
  } finally { socket.close(); }
}
main().catch(error => { console.error(String(error.message).replace(/sk-[A-Za-z0-9_-]+/g, '[REDACTED]')); process.exitCode = 1; });
