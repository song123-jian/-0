import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createCapabilityGateway } = require('../electron/capability-gateway.cjs');

test('能力契约登记本机执行和桌面参考平台', () => {
  const gateway = createCapabilityGateway({ appVersion: '1.3.190' });
  const snapshot = gateway.snapshot();
  assert.equal(snapshot.contractVersion, 'scodex.platform-adapter.v1');
  assert.equal(snapshot.runContract.version, 'scodex.run.v1');
  assert.deepEqual(snapshot.platforms.map(item => item.id), ['scodex', 'openai-codex', 'claude-cowork', 'chatgpt-work', 'workbuddy']);
  assert.equal(snapshot.platforms.find(item => item.id === 'scodex').status, 'native');
  assert.equal(snapshot.platforms.find(item => item.id === 'claude-cowork').status, 'desktop-reference');
  assert.ok(snapshot.runContract.required.includes('idempotencyKey'));
});

test('本机运行契约在相同幂等键下稳定重放', () => {
  const gateway = createCapabilityGateway({ now: () => new Date('2026-12-12T12:00:00.000Z') });
  const input = {
    platform: 'scodex',
    capability: 'session',
    taskId: 'conversation-1',
    revision: 3,
    idempotencyKey: 'desktop:request-1',
    input: { prompt: '保留输入快照', password: 'must-not-become-a-snapshot-secret' },
    permissionSnapshot: { sandboxMode: 'workspace-write', approvalPolicy: 'on-request', workspaceRoot: 'E:\\workspace' },
  };
  const first = gateway.prepare(input);
  const replay = gateway.prepare(input);
  assert.equal(first.runId, replay.runId);
  assert.equal(first.inputSnapshot, replay.inputSnapshot);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(first.status, 'prepared');
  assert.equal(first.revision, 3);
});

test('桌面参考平台不允许伪造外部运行', () => {
  const gateway = createCapabilityGateway();
  assert.throws(() => gateway.prepare({ platform: 'chatgpt-work', capability: 'session', taskId: 'remote-1' }), error => error.code === 'unsupported');
});

test('来源变更规范化保留修订和幂等键', () => {
  const gateway = createCapabilityGateway({ now: () => new Date('2026-12-12T12:00:00.000Z') });
  const change = gateway.normalizeSourceChange({
    sourceId: 'scodex-local-workspace',
    objectId: 'src/main.cjs',
    operation: 'upsert',
    sourceRevision: 'rev-7',
    contentHash: 'A'.repeat(64),
  });
  assert.equal(change.contractVersion, 'scodex.source-change.v1');
  assert.equal(change.contentHash, 'a'.repeat(64));
  assert.equal(change.observedAt, '2026-12-12T12:00:00.000Z');
  assert.equal(change.idempotencyKey, 'scodex-local-workspace:src/main.cjs:rev-7');
});

