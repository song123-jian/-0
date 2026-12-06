import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');
const harness = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp-app-data-session-harness.cjs');

function runElectron(userData, port, phase) {
  return new Promise((resolve, reject) => {
    const child = spawn(electron, [harness, userData, String(port), phase], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', value => { stdout += value; });
    child.stderr.on('data', value => { stderr += value; });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve(stdout) : reject(new Error(`Electron ${phase} exited ${code}: ${stderr.slice(-3000)}`)));
  });
}

test('MCP app site data and cache are cleared in Electron and remain cleared after restart', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-mcp-app-data-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const userData = path.join(temporary, 'profile');
  await fs.mkdir(userData, { recursive: true });
  let assetRequests = 0;
  const server = http.createServer((request, response) => {
    if (request.url.startsWith('/asset.js')) {
      assetRequests += 1;
      response.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'public, max-age=3600' });
      response.end('window.fixtureAsset=' + assetRequests + ';');
      return;
    }
    if (request.url === '/worker.js') {
      response.writeHead(200, { 'content-type': 'application/javascript', 'service-worker-allowed': '/' });
      response.end('self.addEventListener("install",event=>event.waitUntil(caches.open("mcp-app-cache").then(c=>c.put("/worker-cache",new Response("cached")))));');
      return;
    }
    const seed = new URL(request.url, 'http://127.0.0.1').searchParams.get('phase') === 'seed';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(`<!doctype html><meta charset="utf-8"><script>
      window.fixtureReady=(async()=>{
        if(${seed}){
          localStorage.setItem('mcp-app-state','seeded');
          await new Promise((resolve,reject)=>{const r=indexedDB.open('mcp-app-db',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>{r.result.close();resolve()};r.onerror=()=>reject(r.error)});
          await caches.open('mcp-app-cache').then(c=>c.put('/cached',new Response('cached')));
          await navigator.serviceWorker.register('/worker.js');
        }
        const r=await fetch('/asset.js');await r.text();window.assetLoaded=true;
        if(${seed}) await navigator.serviceWorker.ready;
        return true;
      })();
    </script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  try {
    const first = await runElectron(userData, port, 'seed');
    assert.match(first, /"phase":"seed".*"verified":true/);
    assert.equal(assetRequests, 2, 'HTTP cache must be fetched again after clearing');
    const second = await runElectron(userData, port, 'verify');
    assert.match(second, /"phase":"verify".*"verified":true/);
    assert.equal(assetRequests, 3, 'cleared cache must remain empty after the application restarts');
  } finally {
    server.closeAllConnections();
  }
});
