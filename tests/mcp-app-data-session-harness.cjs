'use strict';

const assert = require('node:assert/strict');
const { app, BrowserWindow, session } = require('electron');
const { createMcpAppData } = require('../electron/mcp-app-data.cjs');

const [userData, rawPort, phase] = process.argv.slice(2);
app.setPath('userData', userData);

app.whenReady().then(async () => {
  const port = Number(rawPort);
  const url = `http://127.0.0.1:${port}/fixture?phase=${phase}`;
  const appData = createMcpAppData(session);
  const window = new BrowserWindow({ show: false, webPreferences: { session: appData.session } });
  await window.loadURL(url);
  await window.webContents.executeJavaScript('window.fixtureReady');

  if (phase === 'seed') {
    await appData.session.cookies.set({ url, name: 'mcp-app-cookie', value: 'seeded' });
    const before = await appData.session.cookies.get({ url });
    assert.equal(before.some(cookie => cookie.name === 'mcp-app-cookie'), true);
    await appData.clear();
    const afterClear = await window.webContents.executeJavaScript(`(async()=>({
      localStorage:localStorage.length,
      indexedDb:(await indexedDB.databases()).length,
      cacheStorage:(await caches.keys()).length,
      serviceWorkers:(await navigator.serviceWorker.getRegistrations()).length
    }))()`);
    assert.deepEqual(afterClear, { localStorage: 0, indexedDb: 0, cacheStorage: 0, serviceWorkers: 0 });
    assert.equal((await appData.session.cookies.get({ url })).some(cookie => cookie.name === 'mcp-app-cookie'), false);
    await window.loadURL(`http://127.0.0.1:${port}/fixture?phase=verify`);
    await window.webContents.executeJavaScript('window.fixtureReady');
    const refetched = await window.webContents.executeJavaScript('window.assetLoaded');
    assert.equal(refetched, true);
    await appData.clear();
  } else if (phase === 'verify') {
    const empty = await window.webContents.executeJavaScript(`(async()=>({
      localStorage:localStorage.length,
      indexedDb:(await indexedDB.databases()).length,
      cacheStorage:(await caches.keys()).length,
      serviceWorkers:(await navigator.serviceWorker.getRegistrations()).length,
      assetLoaded:window.assetLoaded
    }))()`);
    assert.deepEqual(empty, { localStorage: 0, indexedDb: 0, cacheStorage: 0, serviceWorkers: 0, assetLoaded: true });
    assert.equal((await appData.session.cookies.get({ url })).some(cookie => cookie.name === 'mcp-app-cookie'), false);
  } else {
    throw new Error('Unknown phase');
  }

  console.log(JSON.stringify({ phase, partition: 'persist:scodex-mcp-apps', verified: true }));
  window.destroy();
  app.quit();
}).catch(error => {
  console.error(error.stack || error);
  app.exit(1);
});
