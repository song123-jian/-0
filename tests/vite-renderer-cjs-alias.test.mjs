import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile, resolveConfig } from 'vite';

const configFile = fileURLToPath(new URL('../vite.config.js', import.meta.url));
const projectRoot = path.dirname(configFile);

test('Vite dev resolves the task-file summary CommonJS renderer import', async () => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, configFile);
  assert.ok(loaded, 'Vite config should load');
  const config = await resolveConfig(loaded.config, 'serve', 'development');
  const importSpecifier = '../../electron/task-file-summary.cjs';
  const sourceAlias = config.resolve.alias.find(({ find }) => find instanceof RegExp && find.test(importSpecifier));

  assert.ok(sourceAlias, 'renderer CommonJS import should have a development alias');
  assert.equal(sourceAlias.replacement, '@scodex/task-file-summary');
  const moduleAlias = config.resolve.alias.find(({ find }) => find === '@scodex/task-file-summary');
  assert.equal(moduleAlias?.replacement, path.join(projectRoot, 'electron', 'task-file-summary.cjs'));
  assert.ok(config.optimizeDeps.include.includes('@scodex/task-file-summary'));
});