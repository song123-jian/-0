import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createBrowserActivity } = require('../electron/browser-activity.cjs');

test('browser visits and completed download records survive restart and can be managed independently', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-browser-activity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const activity = createBrowserActivity(root);
  await activity.visit('https://example.com/page', 'Example page');
  await activity.downloaded({ filename: 'report.pdf', filePath: path.join(root, 'report.pdf'), url: 'https://example.com/files/report.pdf?token=private', bytes: 42 });

  const reopened = createBrowserActivity(root);
  const visits = await reopened.history();
  const downloads = await reopened.downloads();
  assert.equal(visits.length, 1);
  assert.equal(visits[0].url, 'https://example.com/page');
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].source, 'https://example.com');
  assert.equal(downloads[0].bytes, 42);
  assert.doesNotMatch(JSON.stringify(downloads), /token=private/);

  await reopened.remove('visits', visits[0].id);
  assert.equal((await reopened.history()).length, 0);
  assert.equal((await reopened.downloads()).length, 1);
  await reopened.clear('downloads');
  assert.equal((await createBrowserActivity(root).downloads()).length, 0);
});

test('invalid browser activity data is preserved rather than overwritten', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-browser-activity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'browser-activity.json');
  const original = '{"version":1,"visits":{},"downloads":[]}';
  await fs.writeFile(file, original);
  const activity = createBrowserActivity(root);
  await assert.rejects(activity.visit('https://example.com', 'Example'), /格式无效/);
  assert.equal(await fs.readFile(file, 'utf8'), original);
});
