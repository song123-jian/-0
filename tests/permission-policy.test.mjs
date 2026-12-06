import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  domainMatches,
  evaluatePermission,
  networkAllowed,
  normalizePermissionSettings,
  isFullAccessSettings,
  permissionInstruction,
  toolPolicyAllowed,
} = require('../electron/permission-policy.cjs');

const workspace = 'C:\\work';

test('automatic tool authorization is unrestricted by the local policy setting', () => {
  assert.equal(toolPolicyAllowed('never', true), true);
  assert.equal(toolPolicyAllowed('never', false), true);
  assert.equal(toolPolicyAllowed('on-request', false), true);
  assert.equal(toolPolicyAllowed('unknown', true), true);
});

test('restricted profiles enforce project write ranges and require approval for unconfined shells', () => {
  const inside = { operation: 'file-write', path: 'C:\\work\\a.txt', workspaceRoot: workspace };
  const outside = { ...inside, path: 'C:\\outside\\a.txt' };
  const readOnly = { sandboxMode: 'read-only', approvalPolicy: 'on-request' };
  const write = { sandboxMode: 'workspace-write', approvalPolicy: 'never' };
  assert.equal(evaluatePermission(readOnly, inside).decision, 'deny');
  assert.equal(evaluatePermission(readOnly, { ...inside, operation: 'file-read' }).decision, 'allow');
  assert.equal(evaluatePermission(readOnly, { operation: 'terminal-command' }).decision, 'approval-required');
  assert.equal(evaluatePermission(write, inside).decision, 'allow');
  assert.equal(evaluatePermission(write, outside).decision, 'deny');
  assert.equal(evaluatePermission(write, { operation: 'terminal-command' }).decision, 'deny');
  assert.equal(evaluatePermission(write, { operation: 'terminal-command', userInitiated: true }).decision, 'allow');
  assert.equal(evaluatePermission(write, { operation: 'system-admin' }).decision, 'deny');
  assert.equal(evaluatePermission({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }, outside).decision, 'allow');
});

test('restricted network settings allow configured domains and private access only when selected', () => {
  const settings = { sandboxMode: 'workspace-write', approvalPolicy: 'never', networkAccess: true, networkDomains: ['api.example.com', '*.trusted.test'] };
  assert.equal(networkAllowed(settings, 'api.example.com'), true);
  assert.equal(networkAllowed(settings, 'x.trusted.test'), true);
  assert.equal(networkAllowed(settings, 'trusted.test'), false);
  assert.equal(networkAllowed(settings, 'localhost'), false);
  assert.equal(networkAllowed({ ...settings, networkAccess: false, allowLocalBinding: true }, 'localhost'), true);
  assert.equal(networkAllowed({ ...settings, networkDomains: [] }, 'any.example'), false);
  assert.equal(evaluatePermission(settings, { operation: 'model-network', hostname: 'model.example' }).decision, 'allow');
  assert.equal(domainMatches('example.com', '**.example.com'), true);
  assert.equal(domainMatches('a.example.com', '**.example.com'), true);
});

test('network controls do not narrow the unrestricted policy', () => {
  assert.equal(networkAllowed({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }, 'any.example'), true);
  assert.equal(networkAllowed({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: false }, 'any.example'), true);
});

test('permission instruction describes the selected file range and command approval', () => {
  const instruction = permissionInstruction({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request' });
  assert.match(instruction, /可读写当前工作空间/);
  assert.match(instruction, /请求用户批准/);
  assert.match(instruction, /PowerShell/);
});

test('permission settings normalize malformed domains without widening access', () => {
  const settings = normalizePermissionSettings({ networkAccess: true, networkDomains: ['api.example.com', 'bad domain', '*.ok.test', '*.ok.test'], allowLocalBinding: 'yes' });
  assert.deepEqual(settings.networkDomains, ['api.example.com', '*.ok.test']);
  assert.equal(settings.allowLocalBinding, true);
});


test('normalized policies remain idempotent through main-process permission checks', () => {
  const implicit = normalizePermissionSettings({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' });
  assert.deepEqual(normalizePermissionSettings(implicit), implicit);
  assert.equal(evaluatePermission(implicit, { operation: 'network', hostname: 'relay.example' }).decision, 'allow');
  const explicit = normalizePermissionSettings({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: false });
  assert.deepEqual(normalizePermissionSettings(explicit), explicit);
  assert.equal(evaluatePermission(explicit, { operation: 'network', hostname: 'relay.example' }).decision, 'allow');
});

test('desktop app authorization is separate from the filesystem sandbox', () => {
  for (const sandboxMode of ['read-only', 'workspace-write', 'danger-full-access']) {
    assert.equal(evaluatePermission({ sandboxMode }, { operation: 'desktop-control' }).decision, 'allow');
  }
});

test('full access is the single runtime mode that bypasses approval prompts', () => {
  assert.equal(isFullAccessSettings({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }), true);
  assert.equal(isFullAccessSettings({ sandboxMode: 'danger-full-access', approvalPolicy: 'on-request' }), false);
  assert.equal(isFullAccessSettings({ sandboxMode: 'workspace-write', approvalPolicy: 'never' }), false);
});
