import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import integrationConfig from '../electron/codex-integration-config.cjs';
import { applyReferenceIntegration } from '../electron/reference-application.mjs';

async function fixture(t) {
  const parent = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(parent, 'scodex-reference-application-'));
  t.after(async () => {
    assert.equal(path.dirname(await realpath(root)), parent);
    assert.ok(path.basename(root).startsWith('scodex-reference-application-'));
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test('browser reference verifies the runtime browser config then saves the feature switch', async () => {
  const expected = { approvalMode: 'ask', fullCdpAccessEnabled: true, downloadApprovalMode: 'never_ask' };
  const calls = [];
  const result = await applyReferenceIntegration('browser', {
    browserApprovalMode: 'always_ask', browserCdpEnabled: true, browserAskBeforeDownload: false, browserAiEnabled: true,
  }, {
    saveIntegration: async update => { calls.push(update); return { integrationConfig: update }; },
    savePreferences: async update => { calls.push(update); return update; },
  });
  assert.deepEqual(calls, [{ browser: expected }, { browserAiEnabled: true }]);
  assert.match(result, /已核对当前配置/);
});

test('configuration readback mismatch stops before changing the matching feature switch', async () => {
  let toggles = 0;
  await assert.rejects(applyReferenceIntegration('computer', { computerAccentColor: '#6a45b3', computerControlEnabled: true }, {
    saveIntegration: async () => ({ integrationConfig: { computer: { accentColor: '#445566' } } }),
    savePreferences: async () => toggles++,
  }), /回读不一致/);
  assert.equal(toggles, 0);
});

test('a committed integration config is reported separately from a failed feature switch', async () => {
  const result = await applyReferenceIntegration('computer', { computerAccentColor: '#6a45b3', computerControlEnabled: true }, {
    saveIntegration: async update => ({ integrationConfig: update, warning: '设置副本尚未同步' }),
    savePreferences: async () => { throw new Error('read only'); }, followsTheme: true,
  });
  assert.match(result, /功能开关未保存/);
  assert.match(result, /设置副本尚未同步/);
  assert.match(result, /关闭外观联动后生效/);
});

test('unreadable configuration does not block the other integration or overwrite the original data', async t => {
  const root = await fixture(t);
  const browser = path.join(root, 'browser', 'config.toml');
  const computer = path.join(root, 'computer-use', 'config.json');
  await Promise.all([browser, computer].map(file => mkdir(path.dirname(file))));
  await writeFile(browser, 'approval_mode = "invalid');
  await writeFile(computer, 'null');
  const result = await integrationConfig.readIntegrationConfig(root);
  assert.match(result.browser.issue, /有效 TOML/);
  assert.equal(result.browser.fullCdpAccessEnabled, false);
  assert.match(result.computer.issue, /有效 JSON 对象/);
  await assert.rejects(integrationConfig.writeIntegrationConfig(root, { browser: { approvalMode: 'ask' } }), /原文件已保留/);
  await assert.rejects(integrationConfig.writeIntegrationConfig(root, { computer: { locale: 'en-US' } }), /原文件已保留/);
  assert.equal(await readFile(browser, 'utf8'), 'approval_mode = "invalid');
  assert.equal(await readFile(computer, 'utf8'), 'null');
  const toml = '# retain\r\n[other]\r\napproval_mode = "other"\r\n';
  await writeFile(browser, toml);
  const saved = await integrationConfig.writeIntegrationConfig(root, { browser: { approvalMode: 'never_ask' } });
  assert.equal(saved.browser.approvalMode, 'never_ask');
  assert.ok((await readFile(browser, 'utf8')).endsWith('[other]\r\napproval_mode = "other"\r\n'));
  assert.equal(await readFile(computer, 'utf8'), 'null');
});
