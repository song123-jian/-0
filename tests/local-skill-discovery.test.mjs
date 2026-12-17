import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { discoverLocalCapabilities } = require('../electron/local-capabilities.cjs');

test('project .agents skills and personal .agents skills are discovered with separate identifiers', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-skill-roots-'));
  t.after(async () => { assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir())); await fs.rm(base, { recursive: true, force: true }); });
  const project = path.join(base, 'project');
  const other = path.join(base, 'personal-agents');
  const local = path.join(project, '.agents');
  for (const dir of [local, other]) await fs.mkdir(path.join(dir, 'skills', 'same'), { recursive: true });
  const inventory = await discoverLocalCapabilities({ workspaceRoot: project, scodexRoot: path.join(base, 'host'), nativeHome: path.join(base, 'reference'), agentsHome: other });
  const [workspace, personal] = [local, other].map(dir => inventory.skillRoots.find(root => root.path === path.join(dir, 'skills')));
  assert.equal(workspace?.scope, 'workspace');
  assert.equal(personal?.scope, 'personal');
  assert.notEqual(workspace.prefix, personal.prefix);
});
