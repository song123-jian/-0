import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { MCP_APPS_PARTITION, createMcpAppData } = require('../electron/mcp-app-data.cjs');

test('MCP app data uses its own persistent partition and clears site data before cache', async () => {
  const calls = [];
  const appSession = {
    clearStorageData: async () => { calls.push('storage'); },
    clearCache: async () => { calls.push('cache'); },
  };
  const manager = createMcpAppData({ fromPartition: (partition) => { calls.push(partition); return appSession; } });
  assert.equal(MCP_APPS_PARTITION, 'persist:scodex-mcp-apps');
  assert.equal(manager.session, appSession);
  assert.deepEqual(await manager.clear(), { cleared: true });
  assert.deepEqual(calls, [MCP_APPS_PARTITION, 'storage', 'cache']);
});

test('concurrent MCP app data clear requests share one completion', async () => {
  let release;
  let storageClears = 0;
  let cacheClears = 0;
  const manager = createMcpAppData({ fromPartition: () => ({
    clearStorageData: () => { storageClears += 1; return new Promise(resolve => { release = resolve; }); },
    clearCache: async () => { cacheClears += 1; },
  }) });
  const first = manager.clear();
  const second = manager.clear();
  assert.equal(storageClears, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), [{ cleared: true }, { cleared: true }]);
  assert.equal(cacheClears, 1);
});
