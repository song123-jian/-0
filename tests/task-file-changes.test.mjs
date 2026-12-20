import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createTaskFileChanges, difference } = require('../electron/task-file-changes.cjs');
const { withFileCommit } = require('../electron/file-commit.cjs');
const encryption = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: buffer => buffer.toString() };
async function fixture(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-file-changes-')); t.after(() => fs.rm(root, { recursive: true, force: true })); const workspace = path.join(root, 'workspace'); await fs.mkdir(workspace); const directory = path.join(root, 'records'); return { root, workspace, directory, service: createTaskFileChanges(directory, { encryption }) }; }

test('command evidence includes only files changed by that command', async t => {
  const { workspace, service } = await fixture(t);
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  const calls = [];
  const options = { onTrackedChanges: paths => calls.push(paths) };
  await tracker.command(() => fs.writeFile(path.join(workspace, 'first.txt'), 'one'), options);
  await tracker.command(async () => {}, options);
  await tracker.command(() => fs.writeFile(path.join(workspace, 'second.txt'), 'two'), options);
  assert.deepEqual(calls, [['first.txt'], [], ['second.txt']]);
  await tracker.finish();
});

test('command write time survives finish, persisted reload and resume', async t => {
  const { workspace, directory, service } = await fixture(t);
  const id = crypto.randomUUID(), target = path.join(workspace, '中文记录.txt');
  const tracker = service.begin(id, workspace, 'chat');
  const startedAt = Date.now();
  await tracker.command(() => fs.writeFile(target, '已保存的中文\n'));
  const finished = await tracker.finish();
  const timestamp = finished.files[0].lastWriteAt;
  assert.ok(Number.isFinite(timestamp) && timestamp >= startedAt && timestamp <= Date.now());
  const stored = JSON.parse(await fs.readFile(path.join(directory, id + '.bin'), 'utf8'));
  assert.equal(stored.files[0].lastWriteAt, timestamp);
  assert.equal((await service.details(id, 'chat', { summaryOnly: true })).files[0].lastWriteAt, timestamp);
  const resumed = await service.resume(id, workspace, 'chat');
  assert.equal((await resumed.finish()).files[0].lastWriteAt, timestamp);
  assert.equal(await fs.readFile(target, 'utf8'), '已保存的中文\n');
});

test('command capture is not exhausted by 16 MiB of unchanged workspace files and reuses safe baselines', async t => {
  const { workspace, service, directory } = await fixture(t);
  for (let i = 0; i < 36; i++) await fs.writeFile(path.join(workspace, String(i).padStart(2, '0') + '.txt'), Buffer.alloc(512 * 1024, 97));
  const target = path.join(workspace, 'z.txt'); await fs.writeFile(target, 'original\n');
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.command(() => fs.writeFile(target, 'changed\n'));
  await tracker.command(() => fs.writeFile(target, 'final\n'));
  const result = await tracker.finish(); assert.equal(result.warning, '');
  assert.equal(result.files.length, 1); assert.equal(result.files[0].path, 'z.txt');
  assert.ok(result.coverage.reusedFiles >= 70); assert.ok(result.coverage.readBytes < 20 * 1024 * 1024);
  await service.undo(result.id, { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit });
  assert.equal(await fs.readFile(target, 'utf8'), 'original\n');
  assert.ok(!(await fs.readdir(directory)).some(name => name.startsWith('scan-')));
});

test('limited command inventory reports incomplete coverage and never invents an addition baseline', async t => {
  const { workspace, directory } = await fixture(t);
  const service = createTaskFileChanges(directory, { encryption, scanLimits: { maxEntries: 2 } });
  for (const name of ['a', 'b', 'z']) await fs.writeFile(path.join(workspace, name), 'user content\n');
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.command(async () => { await fs.unlink(path.join(workspace, 'a')); await fs.writeFile(path.join(workspace, 'z'), 'changed\n'); });
  const result = await tracker.finish(); assert.match(result.warning, /不完整/);
  assert.equal(result.coverage.complete, false); assert.equal(result.coverage.reasons.entries > 0, true);
  assert.ok(!result.files.some(file => file.path === 'z' && file.kind === 'added'));
  await assert.rejects(() => service.undo(result.id, { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit }), /不完整/);
});

test('a registered new file has a baseline even at the command inventory limit', async t => {
  const { workspace, directory } = await fixture(t);
  const service = createTaskFileChanges(directory, { encryption, scanLimits: { maxEntries: 2 } });
  await fs.writeFile(path.join(workspace, 'a.txt'), 'existing');
  await fs.writeFile(path.join(workspace, 'b.txt'), 'existing');
  await fs.writeFile(path.join(workspace, 'c.txt'), 'existing');
  const relative = 'nested/new.txt', target = path.join(workspace, relative);
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.command(async () => {
    await fs.mkdir(path.dirname(target));
    await fs.writeFile(target, 'registered change\n');
  }, { reviewPaths: [relative] });
  const result = await tracker.finish();
  assert.equal(result.coverage.complete, false);
  assert.deepEqual(result.files.map(file => [file.path, file.kind]), [[relative, 'added']]);
  const review = await service.resumeReview(result.id, 'chat', workspace);
  const snapshot = await review.snapshot({ complete: true, files: [] });
  assert.equal(snapshot.reviewComplete, true);
  assert.match(snapshot.files[0].diff, /\+registered change/);
  await assert.rejects(service.undo(result.id, { conversationId: 'chat' }), /不完整/);
});

test('a registered file with a noncanonical parent provides no review baseline', async t => {
  const { workspace, service } = await fixture(t);
  const canonical = path.join(workspace, 'canonical');
  await fs.mkdir(canonical);
  const linked = path.join(workspace, 'alias');
  await fs.symlink(canonical, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await fs.writeFile(path.join(canonical, 'oversized.txt'), Buffer.alloc(2 * 1024 * 1024 + 1));
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.command(() => {}, { reviewPaths: ['alias/oversized.txt', 'alias/nested/new.txt'] });
  const result = await tracker.finish();
  assert.ok(result, 'The unverifiable registered paths must be reported');
  assert.deepEqual(result.files, []);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.coverage.reasons.unreadable, 2);
});

test('review reopens legacy coverage warnings and validates the current file hash', async t => {
  const { workspace, directory, service } = await fixture(t);
  const target = path.join(workspace, 'review.txt'), id = crypto.randomUUID();
  await fs.writeFile(target, 'confirmed');
  await fs.mkdir(directory);
  const warning = '命令文件记录不完整；仅展示已确认的修改，整批撤销已停用。';
  const file = path.join(directory, id + '.bin');
  await fs.writeFile(file, JSON.stringify({
    id, workspaceRoot: workspace, conversationId: 'chat', warning, coverage: { complete: false, reasons: { large: 39, entries: 1 } },
    files: [{ target, relative: 'review.txt', before: Buffer.from('original').toString('base64'), after: Buffer.from('confirmed').toString('base64') }],
  }));
  const tracker = await service.resume(id, workspace, 'chat');
  const snapshot = await tracker.snapshot();
  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.reviewComplete, true);
  assert.match(snapshot.files[0].diff, /\+confirmed/);
  await tracker.finish();
  await fs.writeFile(target, 'user edit');
  await assert.rejects(service.resume(id, workspace, 'chat'), /停止后发生变化/);
});

test('an actual oversized change remains unavailable for ownership review after restart', async t => {
  const { workspace, service } = await fixture(t);
  const relative = 'large.txt', target = path.join(workspace, relative);
  const large = Buffer.alloc(2 * 1024 * 1024 + 1);
  await fs.writeFile(target, large);
  const id = crypto.randomUUID(), tracker = service.begin(id, workspace, 'chat');
  await tracker.command(() => fs.appendFile(target, ' changed'), { reviewPaths: [relative] });
  const result = await tracker.finish();
  assert.equal(result.coverage.complete, false);
  const resumed = await service.resume(id, workspace, 'chat');
  const snapshot = await resumed.snapshot();
  assert.equal(snapshot.reviewComplete, false);
  assert.match(snapshot.reviewWarning, /大文件发生变化/);
  await resumed.finish();
});

test('aborting before capture prevents the command from running', async t => {
  const { workspace, service } = await fixture(t), controller = new AbortController(); controller.abort();
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat'); let ran = false;
  await assert.rejects(() => tracker.command(async () => { ran = true; }, { signal: controller.signal }), /停止/);
  assert.equal(ran, false); await tracker.finish();
});
test('line diff counts actual disjoint edits and empty/new/binary files', () => {
  const before = Buffer.from('one\ntwo\nthree\nfour\n'), after = Buffer.from('ONE\ntwo\nthree\nFOUR\n'); const diff = difference(before, after); assert.equal(diff.added, 2); assert.equal(diff.removed, 2); assert.match(diff.diff, / two/);
  assert.equal(difference(null, Buffer.from('a\nb\n')).added, 2); assert.equal(difference(Buffer.from('a\n'), null).removed, 1); assert.equal(difference(null, Buffer.alloc(0)).added, 0); assert.equal(difference(Buffer.from([0]), Buffer.from([1])).added, null);
});

test('summary requests avoid loading full diffs but preserve counts and conversation binding', async t => {
  const { workspace, service } = await fixture(t), tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.run(() => withFileCommit(path.join(workspace, 'new.txt'), () => fs.writeFile(path.join(workspace, 'new.txt'), 'new\n')));
  const record = await tracker.finish(), summary = await service.details(record.id, 'chat', { summaryOnly: true, expectedRoot: workspace });
  assert.equal(summary.files[0].added, 1); assert.equal(summary.files[0].diff, undefined);
  assert.match((await service.details(record.id, 'chat')).files[0].diff, /[+]new/);
  await assert.rejects(service.details(record.id, 'other', { summaryOnly: true }), /不属于/);
  await assert.rejects(service.details(record.id, 'chat', { summaryOnly: true, expectedRoot: path.join(workspace, 'other') }), /当前工作区/);
});

test('resumed Office review compares the real package parts to the original baseline', async t => {
  const { workspace, service } = await fixture(t);
  const { buildOffice } = require('../electron/office-artifacts.cjs');
  const target = path.join(workspace, 'resume.docx');
  const create = text => buildOffice({ title: 'Report', sections: [{ heading: 'Body', paragraphs: [text] }] }, 'docx');
  const write = (tracker, data) => tracker.run(() => withFileCommit(target, () => fs.writeFile(target, data)));
  const original = await create('原版本');
  await fs.writeFile(target, original);
  const stopped = service.begin(crypto.randomUUID(), workspace, 'chat');
  await write(stopped, await create('中途版本'));
  const record = await stopped.finish();
  const resume = await service.resumeReview(record.id, 'chat', workspace);
  const current = service.begin(crypto.randomUUID(), workspace, 'chat');
  const final = await create('最终版本');
  await write(current, final);
  const [review] = (await resume.snapshot(await current.snapshot())).files;
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  assert.equal(review.beforeHash, digest(original));
  assert.equal(review.afterHash, digest(final));
  assert.equal(review.reviewable, true);
  assert.equal(review.diffFormat, 'ooxml-parts');
  const parts = JSON.parse(review.diff);
  const body = parts.find(item => item.part === 'word/document.xml');
  assert.match(body.before, /原版本/);
  assert.match(body.after, /最终版本/);
  assert.doesNotMatch(review.diff, /中途版本/);
  assert.ok(!parts.some(item => item.part === 'word/styles.xml'));
  await current.finish();
});

test('Office ownership evidence rejects corrupt packages and changed opaque parts', async t => {
  const { workspace, service } = await fixture(t);
  const { buildOffice } = require('../electron/office-artifacts.cjs');
  const zip = require('jszip');
  const valid = await buildOffice({ title: 'Report', sections: [{ heading: 'Body', paragraphs: ['Reviewable'] }] }, 'docx');
  const withMedia = await zip.loadAsync(valid);
  withMedia.file('word/media/image.bin', Buffer.from([0, 1, 2]));
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  for (const [file, value] of [['corrupt.docx', Buffer.from('Invalid ZIP')], ['opaque.docx', await withMedia.generateAsync({ type: 'nodebuffer' })]]) {
    const target = path.join(workspace, file);
    await tracker.run(() => withFileCommit(target, () => fs.writeFile(target, value)));
  }
  const snapshot = await tracker.snapshot();
  assert.deepEqual(snapshot.files.map(file => [file.path, file.reviewable]), [['corrupt.docx', false], ['opaque.docx', false]]);
  await tracker.finish();
});
test('stopped task review resumes prior writes without duplicating the undo record', async t => {
  const { workspace, service } = await fixture(t), target = path.join(workspace, 'resume.txt');
  await fs.writeFile(target, 'before\n');
  const stopped = service.begin(crypto.randomUUID(), workspace, 'chat');
  await stopped.run(() => withFileCommit(target, () => fs.writeFile(target, 'first\n')));
  const previous = await stopped.finish();
  const resumed = await service.resumeReview(previous.id, 'chat', workspace);
  const next = service.begin(crypto.randomUUID(), workspace, 'chat');
  let review = await resumed.snapshot(await next.snapshot());
  assert.equal(review.files.length, 1); assert.match(review.files[0].diff, /-before/);
  assert.match(review.files[0].diff, /\+first/);
  await next.run(() => withFileCommit(target, () => fs.writeFile(target, 'final\n')));
  review = await resumed.snapshot(await next.snapshot());
  assert.equal(review.files.length, 1); assert.match(review.files[0].diff, /-before/);
  assert.match(review.files[0].diff, /\+final/);
  assert.doesNotMatch(review.files[0].diff, /\+first/);
  const current = await next.finish(); assert.equal(current.files.length, 1);
  assert.match((await service.details(previous.id, 'chat')).files[0].diff, /\+first/);
  await assert.rejects(() => service.resumeReview(previous.id, 'other', workspace), /不属于/);
});
test('stopped task review refuses an externally changed file', async t => {
  const { workspace, service } = await fixture(t), target = path.join(workspace, 'resume.txt');
  await fs.writeFile(target, 'before\n');
  const stopped = service.begin(crypto.randomUUID(), workspace, 'chat');
  await stopped.run(() => withFileCommit(target, () => fs.writeFile(target, 'first\n')));
  const previous = await stopped.finish();
  await fs.writeFile(target, 'external\n');
  await assert.rejects(() => service.resumeReview(previous.id, 'chat', workspace), /停止后发生变化/);
});
test('review across two stops keeps the first baseline', async t => {
  const { workspace, service } = await fixture(t), target = path.join(workspace, 'resume.txt');
  await fs.writeFile(target, 'before\n');
  const first = service.begin(crypto.randomUUID(), workspace, 'chat');
  await first.run(() => withFileCommit(target, () => fs.writeFile(target, 'middle\n')));
  const firstRecord = await first.finish();
  const second = service.begin(crypto.randomUUID(), workspace, 'chat');
  await second.run(() => withFileCommit(target, () => fs.writeFile(target, 'after\n')));
  const secondRecord = await second.finish();
  const resumed = await service.resumeReview([firstRecord.id, secondRecord.id], 'chat', workspace);
  const review = await resumed.snapshot({ complete: true, warning: '', files: [] });
  assert.equal(review.files.length, 1);
  assert.match(review.files[0].diff, /-before/);
  assert.match(review.files[0].diff, /\+after/);
  assert.doesNotMatch(review.files[0].diff, /middle/);
});
test('repeated writes aggregate task baseline, preserve dirty prior content and persist undo', async t => {
  const { workspace, directory, service } = await fixture(t), file = path.join(workspace, 'dirty.txt'), created = path.join(workspace, 'new.txt'); await fs.writeFile(file, 'user unsaved-to-git\n');
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.run(async () => { await withFileCommit(file, () => fs.writeFile(file, 'intermediate\n')); await withFileCommit(file, () => fs.writeFile(file, 'final\n')); await withFileCommit(created, () => fs.writeFile(created, 'new\n')); });
  const summary = await tracker.finish(); assert.equal(summary.files.length, 2); assert.equal(summary.files[0].added, 1);
  const reopened = createTaskFileChanges(directory, { encryption }); const details = await reopened.details(summary.id, 'chat'); assert.match(details.files[0].diff, /-user unsaved-to-git/); assert.doesNotMatch(details.files[0].diff, /intermediate/);
  await assert.rejects(() => reopened.details(summary.id, 'wrong-chat'), /不属于/);
  const result = await reopened.undo(summary.id, { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit }); assert.equal(result.undone, true); assert.equal(await fs.readFile(file, 'utf8'), 'user unsaved-to-git\n'); await assert.rejects(() => fs.stat(created), { code: 'ENOENT' }); assert.equal((await reopened.details(summary.id, 'chat')).undone, true);
});
test('preflight rejects later changes before restoring any files', async t => {
  const { workspace, service } = await fixture(t), a = path.join(workspace, 'a'), b = path.join(workspace, 'b'); await fs.writeFile(a, 'old a'); await fs.writeFile(b, 'old b'); const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.run(async () => { await withFileCommit(a, () => fs.writeFile(a, 'task a')); await withFileCommit(b, () => fs.writeFile(b, 'task b')); }); const summary = await tracker.finish(); await fs.writeFile(b, 'later user edit');
  await assert.rejects(() => service.undo(summary.id, { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit }), /后续修改/); assert.equal(await fs.readFile(a, 'utf8'), 'task a'); assert.equal(await fs.readFile(b, 'utf8'), 'later user edit');
});
test('interrupted undo retries a saved replacement and deletion across a reverse chain', async t => {
  const { workspace, directory, service } = await fixture(t);
  const updated = path.join(workspace, 'existing.txt');
  const added = path.join(workspace, 'new.txt');
  const options = { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit };
  await fs.writeFile(updated, 'original');
  const original = service.begin(crypto.randomUUID(), workspace, 'chat');
  await original.run(() => withFileCommit(updated, () => fs.writeFile(updated, 'first task')));
  const first = await original.finish();
  const followup = service.begin(crypto.randomUUID(), workspace, 'chat');
  await followup.run(async () => {
    await withFileCommit(updated, () => fs.writeFile(updated, 'second task'));
    await withFileCommit(added, () => fs.writeFile(added, 'addition'));
  });
  const second = await followup.finish();
  const ids = [second.id, first.id];
  const interruptAfterSavingIntent = path => createTaskFileChanges(directory, { encryption: {
    ...encryption,
    encryptString(text) {
      const value = JSON.parse(text);
      if (value.id === second.id && value.files.some(item => item.target === path && item.restored)) {
        throw Error('interrupted before undo progress save');
      }
      return encryption.encryptString(text);
    },
  } });
  await assert.rejects(interruptAfterSavingIntent(updated).undoMany(ids, options), /interrupted/);
  assert.equal(await fs.readFile(updated, 'utf8'), 'first task');
  assert.equal(await fs.readFile(added, 'utf8'), 'addition');
  assert.equal((await service.details(second.id, 'chat')).undoPending, true);
  await assert.rejects(service.resumeReview(second.id, 'chat', workspace), /已执行撤销/);

  await assert.rejects(interruptAfterSavingIntent(added).undoMany(ids, options), /interrupted/);
  await assert.rejects(fs.lstat(added), { code: 'ENOENT' });
  await fs.writeFile(added, 'user created a new file');
  await assert.rejects(service.undoMany(ids, options), /后续修改/);
  assert.equal(await fs.readFile(updated, 'utf8'), 'first task');
  assert.equal(await fs.readFile(added, 'utf8'), 'user created a new file');
  await fs.unlink(added);
  const results = await service.undoMany(ids, options);
  assert(results.every(record => record.undone && !record.undoPending));
  assert.equal(await fs.readFile(updated, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(workspace), ['existing.txt']);
  assert((await service.undoMany(ids, options)).every(record => record.undone));
});

test('retry detects a different replacement file even when its bytes equal the undo baseline', async t => {
  const { workspace, directory, service } = await fixture(t);
  const file = path.join(workspace, 'existing.txt');
  const shadow = path.join(workspace, 'keep-restored.txt');
  await fs.writeFile(file, 'original');
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.run(() => withFileCommit(file, () => fs.writeFile(file, 'changed')));
  const record = await tracker.finish();
  const interrupted = createTaskFileChanges(directory, { encryption: {
    ...encryption,
    encryptString(text) {
      if (JSON.parse(text).files[0].restored) throw Error('interrupted');
      return encryption.encryptString(text);
    },
  } });
  const options = { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit };
  await assert.rejects(interrupted.undo(record.id, options), /interrupted/);
  await fs.rename(file, shadow);
  await fs.writeFile(file, 'original');
  await assert.rejects(service.undo(record.id, options), /后续修改/);
  assert.equal(await fs.readFile(file, 'utf8'), 'original');
  assert.equal(await fs.readFile(shadow, 'utf8'), 'original');
  assert.equal((await service.details(record.id, 'chat')).undoPending, true);
});

test('real command disk snapshots capture additions and deletions, exclude dependencies', async t => {
  const { workspace, service } = await fixture(t), old = path.join(workspace, 'old.txt'); await fs.writeFile(old, 'old\n'); await fs.mkdir(path.join(workspace, 'node_modules')); const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.run(() => tracker.command(async () => { await fs.unlink(old); await fs.writeFile(path.join(workspace, 'new.txt'), 'new\n'); await fs.writeFile(path.join(workspace, 'node_modules', 'ignored'), 'dependency'); })); const summary = await tracker.finish(); assert.equal(summary.files.length, 2); assert.deepEqual(summary.files.map(f => f.kind).sort(), ['added', 'deleted']);
  await service.undo(summary.id, { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit }); assert.equal(await fs.readFile(old, 'utf8'), 'old\n');
});
test('failed and no-op actions only report actual disk changes', async t => {
  const { workspace, service } = await fixture(t), file = path.join(workspace, 'a'); await fs.writeFile(file, 'same'); const tracker = service.begin(crypto.randomUUID(), workspace, 'chat'); await tracker.run(() => withFileCommit(file, () => fs.writeFile(file, 'same'))); assert.equal(await tracker.finish(), null);
  await assert.rejects(() => tracker.run(() => withFileCommit(file, async () => { await fs.writeFile(file, 'changed'); throw Error('failure'); })), /failure/); assert.equal((await tracker.finish()).files.length, 1);
});
test('command deletion restores the original file and its removed parent directories', async t => {
  const { workspace, service } = await fixture(t), folder = path.join(workspace, 'nested'), target = path.join(folder, 'old.txt');
  await fs.mkdir(folder); await fs.writeFile(target, 'existing user data\n');
  const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.command(() => fs.rm(folder, { recursive: true })); const summary = await tracker.finish();
  assert.equal(summary.files.length, 1); assert.equal(summary.files[0].removed, 1);
  await service.undo(summary.id, { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit });
  assert.equal(await fs.readFile(target, 'utf8'), 'existing user data\n');
});
test('undo exposes busy state and does not proceed while validation is pending', async t => {
  const { workspace, service } = await fixture(t), target = path.join(workspace, 'a'); const tracker = service.begin(crypto.randomUUID(), workspace, 'chat');
  await tracker.run(() => withFileCommit(target, () => fs.writeFile(target, 'new'))); const summary = await tracker.finish();
  let release, entered; const reached = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const undo = service.undo(summary.id, { conversationId: 'chat', withCommit: withFileCommit, validate: async () => { entered(); await gate; } });
  await reached; assert.equal(service.isBusy(), true); assert.equal(await fs.readFile(target, 'utf8'), 'new'); release(); await undo; assert.equal(service.isBusy(), false);
});
test('detached change actions bind to a visible record and strip injected paths', () => {
  const { validateWindowAction } = require('../electron/workspace-windows.cjs');
  const record = { kind: 'chat', snapshot: { available: true, chat: { messages: [{ fileChanges: { id: 'record' } }] } } };
  assert.deepEqual(validateWindowAction(record, { type: 'change-details', changeId: 'record', path: '../secret', conversationId: 'other' }), { type: 'change-details', changeId: 'record' });
  assert.throws(() => validateWindowAction(record, { type: 'change-undo', changeId: 'other' }), /不属于/);
});
