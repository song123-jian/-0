import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const electronDirectory = path.dirname(require.resolve('electron/package.json'));
const executable = (await readFile(path.join(electronDirectory, 'path.txt'), 'utf8')).trim();
const runtime = process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(electronDirectory, 'dist');
const server = await createServer({
  server: { host: '127.0.0.1', port: 4178 },
  // Renderer aliases include local CommonJS files that can change without a lockfile update.
  optimizeDeps: { force: true },
});

try {
  await server.listen();
  await server.warmupRequest('/src/workbench.jsx');
  await server.waitForRequestsIdle();
  server.printUrls();
  const electron = spawn(path.join(runtime, executable), ['.', ...process.argv.slice(2)], { stdio: 'inherit' });
  const stop = signal => electron.kill(signal);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const [code] = await once(electron, 'exit');
    process.exitCode = code ?? 1;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
} finally {
  await server.close();
}
