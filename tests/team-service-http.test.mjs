import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';

const execute = promisify(execFile);
const repo = path.dirname(import.meta.dirname);
const serviceFiles = ['server.cjs', 'client.cjs', 'store.cjs', 'files.cjs'];

async function spreadsheet(file, value, write = true) {
  const workbook = new ExcelJS.Workbook();
  if (write) {
    const sheet = workbook.addWorksheet('经营盘点');
    sheet.addRow(['总计', value]);
    const generated = await workbook.xlsx.writeBuffer();
    await writeFile(file, generated, { flag: 'wx' });
    return generated;
  }
  await workbook.xlsx.readFile(file);
  assert.equal(workbook.getWorksheet('经营盘点').getCell('B1').value, value);
}

test('团队协作从实际 CLI 启动服务并验证 HTTP、成果与磁盘持久性', { timeout: 120000 }, async t => {
  const isolated = await realpath(await mkdtemp(path.join(os.tmpdir(), 'scodex-team-service-')));
  const appDir = path.join(isolated, 'workbench');
  const serviceDir = path.join(appDir, 'team-service');
  await mkdir(serviceDir, { recursive: true });
  await Promise.all(serviceFiles.map(file => copyFile(path.join(repo, 'team-service', file), path.join(serviceDir, file))));
  const serverFile = path.join(serviceDir, 'server.cjs');
  const clientFile = path.join(serviceDir, 'client.cjs');
  const data = path.join(isolated, 'data');
  await mkdir(data);
  assert.equal(path.relative(data, await realpath(data)), '');
  const profile = `team-collaboration-test-${randomUUID()}`;
  const directory = path.join(data, profile);
  assert.equal(path.dirname(directory), data);
  await mkdir(directory);
  const dbPath = path.join(directory, 'team.sqlite');
  const original = path.join(directory, '经营盘点-初稿.xlsx');
  const revision = path.join(directory, '经营盘点-修订.xlsx');
  const downloaded = path.join(directory, '经营盘点-下载.xlsx');
  const refused = path.join(directory, '不应写入.xlsx');
  const env = { ...process.env, SCODEX_TEAM_PROFILE: profile, SCODEX_TEAM_TOKEN: '' };
  let running;
  let address;
  const call = (script, args, extraEnv = {}) => execute(process.execPath, [script, ...args], {
    cwd: repo, env: { ...env, ...extraEnv }, windowsHide: true, timeout: 35000,
  });

  async function stop() {
    if (!running) return;
    const { child, ended } = running;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await ended;
    running = undefined;
  }

  t.after(async () => {
    await stop();
    assert.equal(path.relative(directory, await realpath(directory)), '');
    for (const file of [original, revision, downloaded, refused, dbPath, dbPath + '-wal', dbPath + '-shm', dbPath + '-journal']) {
      try { await unlink(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await rmdir(directory);
    await rmdir(data);
    for (const file of serviceFiles) await unlink(path.join(serviceDir, file));
    await rmdir(serviceDir);
    await rmdir(appDir);
    await rmdir(isolated);
  });

  async function start() {
    const child = spawn(process.execPath, [serverFile, 'serve', '0'], { env, cwd: repo, windowsHide: true });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-1500); });
    const ended = once(child, 'close');
    running = { child, ended };
    const lines = createInterface({ input: child.stdout });
    try {
      const line = await Promise.race([
        once(lines, 'line', { signal: AbortSignal.timeout(10000) }).then(([line]) => line),
        ended.then(([code]) => { throw Error(`团队服务在就绪前退出 (${code})\n${stderr}`); }),
      ]);
      address = JSON.parse(line);
      assert.equal(address.version, '0.1.0');
      assert.equal(address.profile, profile);
      assert.equal(new URL(address.url).hostname, '127.0.0.1');
    } finally {
      lines.close();
    }
  }

  const issue = async name => {
    const token = (await call(serverFile, ['issue', name])).stdout.trim();
    assert.equal(/^[a-zA-Z0-9_-]{43}$/.test(token), true);
    return token;
  };
  const cli = async (token, ...args) => JSON.parse((await call(clientFile, args, {
    SCODEX_TEAM_TOKEN: token, SCODEX_TEAM_PORT: new URL(address.url).port,
  })).stdout);
  const request = (token, url, { method = 'GET', body } = {}) => fetch(address.url + url, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  async function expect(token, url, status, options) {
    const result = await request(token, url, options);
    assert.equal(result.status, status, `${options?.method ?? 'GET'} ${url}`);
    return status === 204 ? null : result.json();
  }

  await start();
  const lead = await issue('project-lead');
  const analyst = await issue('project-analyst');
  const outsider = await issue('other-user');
  assert.equal(new Set([lead, analyst, outsider]).size, 3);
  await expect(null, '/v1/me', 401);
  assert.equal((await cli(lead, 'me')).account, 'project-lead');
  assert.equal((await cli(analyst, 'me')).account, 'project-analyst');
  assert.equal((await cli(outsider, 'me')).account, 'other-user');
  t.diagnostic('身份：三个独立凭据分别识别，匿名会话拒绝。');

  const projectId = randomUUID();
  const outsideId = randomUUID();
  const taskId = randomUUID();
  const firstId = randomUUID();
  const secondId = randomUUID();
  const transferId = randomUUID();
  const project = `/v1/projects/${projectId}`;
  const task = `${project}/tasks/${taskId}`;
  const first = `${task}/artifacts/${firstId}`;
  const second = `${task}/artifacts/${secondId}`;
  const definition = { title: '经营盘点', instructions: '发回计算结果及工作簿。', assignee: 'project-analyst' };
  await expect(lead, project, 201, { method: 'PUT', body: { name: '运营验收' } });
  await expect(lead, project, 200, { method: 'PUT', body: { name: '运营验收' } });
  await expect(lead, project, 409, { method: 'PUT', body: { name: '重复编号' } });
  assert.equal((await cli(outsider, 'create-project', outsideId, '其他项目')).id, outsideId);
  await expect(analyst, project, 404);
  await expect(lead, task, 400, { method: 'PUT', body: definition });
  await cli(lead, 'add-member', projectId, 'project-analyst');
  assert.equal((await cli(analyst, 'project', projectId)).role, 'member');
  assert.deepEqual((await cli(lead, 'project', projectId)).members, ['project-analyst']);
  const created = await cli(lead, 'create-task', projectId, taskId, definition.assignee, definition.title, definition.instructions);
  assert.deepEqual([created.title, created.status, created.assignee, created.version], ['经营盘点', 'open', 'project-analyst', 1]);
  await expect(lead, task, 200, { method: 'PUT', body: definition });
  await expect(analyst, task, 403, { method: 'PUT', body: definition });
  await expect(analyst, `${project}/members/other-user`, 403, { method: 'PUT' });
  await expect(outsider, task, 404);
  await expect(lead, `/v1/projects/${outsideId}`, 404);
  assert.deepEqual((await cli(outsider, 'projects')).items.map(item => item.id), [outsideId]);
  assert.deepEqual((await cli(analyst, 'tasks', projectId, 'open')).items.map(item => item.id), [taskId]);
  assert.deepEqual((await cli(analyst, 'tasks', projectId, 'approved')).items, []);
  t.diagnostic('项目：授权后才可查看和按状态筛选，成员不能增员或建任务，另一项目互斥。');

  const initialBytes = await spreadsheet(original, 18);
  const revisedBytes = await spreadsheet(revision, 25);
  await expect(lead, first, 403, { method: 'PUT', body: { version: 1, name: '报告.xlsx', contentBase64: 'eA==' } });
  await expect(analyst, first, 400, { method: 'PUT', body: { version: 1, name: '报告.xlsx', contentBase64: '' } });
  assert.equal((await cli(analyst, 'task', projectId, taskId)).version, 1);
  const submitted = await cli(analyst, 'submit', projectId, taskId, '1', firstId, original);
  assert.deepEqual([submitted.task.status, submitted.task.version, submitted.artifact.id, submitted.artifact.submittedBy],
    ['submitted', 2, firstId, 'project-analyst']);
  assert.equal(submitted.artifact.sha256, createHash('sha256').update(initialBytes).digest('hex'));
  const replay = await cli(analyst, 'submit', projectId, taskId, '1', firstId, original);
  assert.deepEqual(replay, submitted);
  await expect(analyst, first, 409, { method: 'PUT', body: { version: 1, name: '经营盘点-初稿.xlsx', contentBase64: 'eA==' } });
  assert.equal((await cli(analyst, 'task', projectId, taskId)).history.length, 2);
  await expect(outsider, first, 404);
  await expect(analyst, task, 403, { method: 'PATCH', body: { action: 'approve', version: 2 } });
  t.diagnostic('提交：XLSX 字节和 SHA-256 一致，同 ID 重试无新记录，产物归属到指派成员。');

  const returned = await cli(lead, 'review', projectId, taskId, '2', 'return', '请补齐库存总数。');
  assert.deepEqual([returned.status, returned.version], ['open', 3]);
  assert.equal((await cli(analyst, 'task', projectId, taskId)).history[0].note, '请补齐库存总数。');
  await expect(analyst, second, 409, { method: 'PUT', body: { version: 1, name: '报告.xlsx', contentBase64: 'eA==' } });
  const revised = await cli(analyst, 'submit', projectId, taskId, '3', secondId, revision);
  assert.deepEqual([revised.task.status, revised.task.version, revised.artifact.id], ['submitted', 4, secondId]);
  const approvals = await Promise.all([request(lead, task, { method: 'PATCH', body: { action: 'approve', version: 4 } }),
    request(lead, task, { method: 'PATCH', body: { action: 'approve', version: 4 } })]);
  assert.deepEqual(approvals.map(result => result.status).sort(), [200, 409]);
  await Promise.all(approvals.map(result => result.text()));
  const state = await cli(lead, 'task', projectId, taskId);
  assert.deepEqual([state.status, state.version], ['approved', 5]);
  assert.deepEqual(state.history.map(entry => [entry.version, entry.action, entry.actor, entry.artifactId]), [
    [5, 'approved', 'project-lead', secondId], [4, 'submitted', 'project-analyst', secondId],
    [3, 'returned', 'project-lead', firstId], [2, 'submitted', 'project-analyst', firstId], [1, 'created', 'project-lead', null],
  ]);
  assert.deepEqual((await cli(lead, 'task', projectId, taskId, '3')).history.map(entry => entry.version), [2, 1]);
  const saved = await cli(lead, 'download', projectId, taskId, secondId, downloaded);
  assert.equal(saved.path, downloaded);
  assert.equal(saved.sha256, createHash('sha256').update(revisedBytes).digest('hex'));
  assert.deepEqual(await readFile(downloaded), Buffer.from(revisedBytes));
  await spreadsheet(downloaded, 25, false);
  await assert.rejects(cli(lead, 'download', projectId, taskId, firstId, downloaded), /目标文件已存在/);
  assert.deepEqual(await readFile(downloaded), Buffer.from(revisedBytes));
  t.diagnostic('审批与下载：两版保留，两项并发审批恰有一项提交，下载的 XLSX 回读值为 25，旧文件未被覆盖。');

  await cli(lead, 'create-task', projectId, transferId, 'project-analyst', '待移交任务');
  await cli(lead, 'remove-member', projectId, 'project-analyst');
  assert.equal((await cli(analyst, 'me')).account, 'project-analyst');
  assert.deepEqual((await cli(analyst, 'projects')).items, []);
  await expect(analyst, task, 404);
  await assert.rejects(cli(analyst, 'download', projectId, taskId, secondId, refused), /HTTP 404/);
  assert.equal((await readdir(directory)).some(name => name === path.basename(refused) || name.endsWith('.part')), false);
  await expect(analyst, second, 404, { method: 'PUT', body: { version: 3, name: '报告.xlsx', contentBase64: 'eA==' } });
  await expect(lead, `${project}/tasks/${transferId}`, 400, { method: 'PATCH', body: { action: 'reassign', version: 1, assignee: 'other-user' } });
  await cli(lead, 'add-member', projectId, 'other-user');
  const transferred = await cli(lead, 'reassign', projectId, transferId, '1', 'other-user');
  assert.deepEqual([transferred.assignee, transferred.status, transferred.version], ['other-user', 'open', 2]);
  const continued = await cli(outsider, 'submit', projectId, transferId, '2', randomUUID(), original);
  assert.deepEqual([continued.task.status, continued.task.version, continued.artifact.submittedBy], ['submitted', 3, 'other-user']);
  await cli(lead, 'remove-member', projectId, 'other-user');
  await call(serverFile, ['revoke', 'other-user']);
  await expect(outsider, '/v1/me', 401);
  t.diagnostic('撤权与续接：原凭据失去任务读写和下载权限，新加入的指派成员可接续提交，账号凭据撤销独立生效。');

  await stop();
  await start();
  assert.deepEqual(await cli(lead, 'task', projectId, taskId), state);
  assert.deepEqual((await cli(lead, 'task', projectId, transferId)).history.map(entry => [entry.action, entry.actor]),
    [['submitted', 'other-user'], ['reassigned', 'project-lead'], ['created', 'project-lead']]);
  await expect(analyst, first, 404);
  await expect(outsider, '/v1/me', 401);
  const prior = await request(lead, first);
  assert.equal(prior.status, 200);
  assert.deepEqual(Buffer.from(await prior.arrayBuffer()), Buffer.from(initialBytes));
  const replacement = await issue('other-user');
  await expect(outsider, '/v1/me', 401);
  assert.deepEqual((await cli(replacement, 'projects')).items.map(item => item.id), [outsideId]);
  await stop();
  const disk = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(disk.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(disk.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(disk.prepare('SELECT count(*) AS n FROM artifacts').get().n, 3);
    const hashes = disk.prepare('SELECT account, token_hash FROM accounts ORDER BY account').all();
    for (const [name, token] of [['other-user', replacement], ['project-analyst', analyst], ['project-lead', lead]]) {
      assert.equal(hashes.find(identity => identity.account === name)?.token_hash === createHash('sha256').update(token).digest('hex'), true);
    }
  } finally {
    disk.close();
  }
  t.diagnostic('重启：任务历史、两版成果和撤权持续生效，隔离数据库完整性和外键通过，只持久化凭据摘要。');
});
