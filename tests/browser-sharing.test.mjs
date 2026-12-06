import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createBrowserTools } = require('../electron/browser-tools.cjs');
const { normalizePreferences } = require('../electron/preferences.cjs');

const stamp = { id: 'tab1', generation: 1, url: 'https://example.com/' };
const browser = {
  describe: () => ({ stamp }), verify: () => true,
  history: async () => [{ title: 'Example', url: 'https://example.com/private', visitedAt: '2026-11-17', secret: 'never-return' }],
  capture: async () => ({ size: { width: 10, height: 10 }, original: { width: 10, height: 10 }, image: { name: 'webpage.jpg', dataUrl: 'data:image/jpeg;base64,AA==' } }),
};
const options = { browser, owner: 'project-chat', enabled: () => true, policy: () => 'never', fullAccess: () => true,
  urlAllowed: () => true, approve: async () => {} };

test('history and screenshot sharing default to asking and honor a later block', async () => {
  const preferences = normalizePreferences();
  assert.equal(preferences.browserHistoryAccess, 'ask');
  assert.equal(preferences.browserScreenshotAccess, 'ask');
  let history = 'ask', screenshots = 'ask', calls = [];
  const tools = createBrowserTools({ ...options, historyAccess: () => history, screenshotAccess: () => screenshots,
    confirmShare: async kind => { calls.push(kind); } });
  const result = await tools.execute('browser_history', {});
  assert.deepEqual(result.visits, [{ title: 'Example', url: 'https://example.com/private', visitedAt: '2026-11-17' }]);
  await tools.execute('browser_screenshot', { tab_id: 'tab1' });
  assert.deepEqual(calls, ['history', 'screenshot']);
  history = 'block'; screenshots = 'block';
  await assert.rejects(tools.execute('browser_history', {}), /偏好/);
  await assert.rejects(tools.execute('browser_screenshot', { tab_id: 'tab1' }), /偏好/);
  const blocked = createBrowserTools({ ...options, historyAccess: () => 'block', screenshotAccess: () => 'block' });
  assert.equal(blocked.definitions.some(item => ['browser_history', 'browser_screenshot'].includes(item.function.name)), false);
});

test('refusing history sharing prevents reading stored visits', async () => {
  let reads = 0;
  const tools = createBrowserTools({ ...options, browser: { ...browser, history: async () => { reads++; return []; } },
    confirmShare: async () => { throw new Error('用户未允许共享浏览内容。'); } });
  await assert.rejects(tools.execute('browser_history', {}), /未允许/);
  assert.equal(reads, 0);
});
