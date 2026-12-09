import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { openTeamStore } = require('../team-service/store.cjs');
const repo = path.dirname(import.meta.dirname);

test('团队任务执行授权绑定成员、状态与任务版本', async t => {
  const tempRoot = path.join(repo, 'tmp');
  await mkdir(tempRoot, { recursive: true });
  const profile = path.join(tempRoot, `team-execution-${randomUUID()}`);
  await mkdir(profile);
  const store = openTeamStore(undefined, { rootDirectory: profile });

  t.after(async () => {
    store.close();
    await rm(profile, { recursive: true, force: true });
  });

  const lead = 'execution-lead';
  const assigned = 'execution-member';
  const replacement = 'execution-next';
  const outsider = 'execution-outsider';
  const leadToken = store.issue(lead);
  const assignedToken = store.issue(assigned);
  const replacementToken = store.issue(replacement);
  const outsiderToken = store.issue(outsider);
  const projectId = randomUUID();
  const taskId = randomUUID();

  store.createProject(leadToken, { projectId }, { name: '执行授权单测' });
  store.addMember(leadToken, { projectId, member: assigned });
  store.addMember(leadToken, { projectId, member: replacement });
  store.createTask(leadToken, { projectId, taskId }, {
    title: '版本绑定任务', instructions: '验证执行授权边界。', assignee: assigned,
  });

  const link = { projectId, taskId, account: assigned };
  assert.equal(store.authorizeExecution(assignedToken, link, 1), 1);
  assert.throws(() => store.authorizeExecution(leadToken, link, 1), { status: 403 });
  assert.throws(() => store.authorizeExecution(outsiderToken, { ...link, account: outsider }, 1), { status: 404 });
  assert.throws(() => store.authorizeExecution(assignedToken, { ...link, account: replacement }, 1), { status: 403 });
  assert.throws(() => store.authorizeExecution(assignedToken, link, 2), { status: 409 });

  const reassigned = store.updateTask(leadToken, { projectId, taskId }, {
    action: 'reassign', version: 1, assignee: replacement,
  });
  assert.deepEqual([reassigned.assignee, reassigned.status, reassigned.version], [replacement, 'open', 2]);
  assert.throws(() => store.authorizeExecution(assignedToken, link, 1), { status: 403 });
  const replacementLink = { projectId, taskId, account: replacement };
  assert.throws(() => store.authorizeExecution(replacementToken, replacementLink, 1), { status: 409 });
  assert.equal(store.authorizeExecution(replacementToken, replacementLink, 2), 2);

  const artifact = store.submit(replacementToken, { projectId, taskId, version: 2, artifactId: randomUUID() }, {
    version: 2, name: '执行结果.txt', contentBase64: Buffer.from('已提交').toString('base64'),
  }).body;
  assert.deepEqual([artifact.task.status, artifact.task.version], ['submitted', 3]);
  assert.throws(() => store.authorizeExecution(replacementToken, replacementLink, 3), { status: 409 });

  store.removeMember(leadToken, { projectId, member: replacement });
  assert.throws(() => store.authorizeExecution(replacementToken, replacementLink, 3), { status: 404 });
  store.revoke(replacement);
  assert.throws(() => store.authorizeExecution(replacementToken, replacementLink, 3), { status: 401 });
});
