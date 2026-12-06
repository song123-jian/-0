import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createDesktopTools } = require('../electron/desktop-tools.cjs');
const fixturePath = 'C:\\Program Files\\Fixture\\fixture.exe';
const windowInfo = { handle: 123, process_id: 456, name: 'Fixture' };

function fixtureTools({ native, executable = fixturePath, ...options } = {}) {
  return createDesktopTools({ enabled: () => true, authorizedExecutablePaths: async () => [executable], ...options,
    native: async (input, signal) => {
      if (input.action === 'resolve') return { window: { ...windowInfo, executable } };
      return native?.(input, signal);
    },
  });
}

test('desktop tools enforce enablement, planning and cancellation before native work', async () => {
  let calls = 0;
  const disabled = createDesktopTools({ native: async () => { calls++; } });
  await assert.rejects(disabled.execute('desktop_screenshot', {}), /启用/);
  const plan = fixtureTools({ readOnly: true, native: async () => { calls++; } });
  assert.deepEqual(plan.definitions.map(t => t.function.name), ['desktop_list_windows', 'desktop_inspect', 'desktop_screenshot']);
  await assert.rejects(plan.execute('desktop_activate', { window_handle: 123 }), /只读/);
  await assert.rejects(plan.execute('desktop_type', { text: '不得写入' }), /只读/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(plan.execute('desktop_screenshot', {}, { signal: controller.signal }), /停止/);
  assert.equal(calls, 0);
});

test('cancellation while desktop protection starts prevents native and queued actions', async () => {
  const controller = new AbortController(); let beginCount = 0, nativeCount = 0, unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const tools = fixtureTools({
    begin: async () => { beginCount++; await gate; }, native: async () => { nativeCount++; } });
  const first = tools.execute('desktop_screenshot', {}, { signal: controller.signal });
  const second = tools.execute('desktop_screenshot', {}, { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(beginCount, 1); controller.abort(); unblock();
  await assert.rejects(first, /停止/); await assert.rejects(second, /停止/);
  assert.equal(nativeCount, 0); assert.equal(beginCount, 1);
});

test('desktop actions require a current snapshot, map virtual coordinates and return fresh images', async () => {
  const calls = [];
  const native = async input => { calls.push(input); return { desktop: { x: -1920, y: 0, width: 3840, height: 1080 }, window: { handle: 123, process_id: 456, name: 'Fixture' }, image: { width: 1600, height: 450, dataUrl: 'data:image/jpeg;base64,/9j/2Q==' } }; };
  const tools = fixtureTools({ native });
  await assert.rejects(tools.execute('desktop_click', { x: 1, y: 1, screenshot_id: 'old' }), /截图/);
  const shot = await tools.execute('desktop_screenshot', {});
  assert.equal(shot.screenshot.window.handle, 123);
  const click = await tools.execute('desktop_click', { x: 800, y: 225, screenshot_id: shot.screenshot_id });
  assert.equal(calls.at(-1).x, 0); assert.equal(calls.at(-1).y, 540);
  assert.equal(calls.at(-1).expected.handle, 123);
  assert.equal(click.modelImages.length, 1); assert.notEqual(click.screenshot_id, shot.screenshot_id);
  await assert.rejects(tools.execute('desktop_type', { screenshot_id: shot.screenshot_id, text: 'stale' }), /截图/);
  await assert.rejects(tools.execute('desktop_click', { screenshot_id: click.screenshot_id, x: 1600, y: 0 }), /坐标/);
  await assert.rejects(tools.execute('desktop_key', { screenshot_id: click.screenshot_id, key: 'ENTER;evil' }), /按键/);
  const typed = await tools.execute('desktop_type', { screenshot_id: click.screenshot_id, text: '中文🙂' });
  assert.equal(calls.at(-1).text, '中文🙂');
  const other = fixtureTools({ native });
  const otherShot = await other.execute('desktop_screenshot', {});
  const dragged = await other.execute('desktop_drag', { screenshot_id: otherShot.screenshot_id, x: 100, y: 100, to_x: 200, to_y: 200 });
  assert.equal(calls.at(-1).action, 'drag'); assert.equal(calls.at(-1).to_x, -1440); assert.equal(calls.at(-1).to_y, 480);
  await assert.rejects(other.execute('desktop_drag', { screenshot_id: dragged.screenshot_id, x: 0, y: 0, to_x: 1600, to_y: 0 }), /终点/);
  await other.execute('desktop_key', { screenshot_id: dragged.screenshot_id, key: 'CTRL+A' });
  await assert.rejects(tools.execute('desktop_key', { screenshot_id: typed.screenshot_id, key: 'ENTER' }), /截图/);
});

test('an action opening a window in the approved application returns a new target identity', async () => {
  let currentHandle = 123;
  const calls = [];
  const native = async input => {
    calls.push(input);
    if (input.action === 'key') currentHandle = 789;
    return { desktop: { x: 0, y: 0, width: 400, height: 300 }, window: { handle: currentHandle, process_id: 456, name: 'Fixture' }, image: { width: 400, height: 300, dataUrl: 'data:image/jpeg;base64,/9j/2Q==' } };
  };
  const tools = fixtureTools({ native });
  const first = await tools.execute('desktop_screenshot', {});
  const second = await tools.execute('desktop_key', { screenshot_id: first.screenshot_id, key: 'ENTER' });
  assert.equal(calls.at(-1).expected.handle, 123);
  assert.equal(second.screenshot.window.handle, 789);
  await assert.rejects(tools.execute('desktop_click', { screenshot_id: first.screenshot_id, x: 10, y: 10 }), /截图/);
  await tools.execute('desktop_click', { screenshot_id: second.screenshot_id, x: 10, y: 10 });
  assert.equal(calls.at(-1).expected.handle, 789);
});

test('app-scoped control blocks global shortcuts before native input and preserves the current screenshot', async () => {
  const calls = [];
  const native = async input => {
    calls.push(input);
    return { desktop: { x: 0, y: 0, width: 400, height: 300 }, window: { handle: 123, process_id: 456, name: 'Fixture' }, image: { width: 400, height: 300, dataUrl: 'data:image/jpeg;base64,/9j/2Q==' } };
  };
  const restricted = fixtureTools({ allowAnyApplication: () => true, native });
  const shot = await restricted.execute('desktop_screenshot', {});
  const blocked = ['WIN+R', 'WIN+TAB', 'ALT+TAB', 'ALT+ESC', 'CTRL+ESC', 'CTRL+ALT+DELETE', 'CTRL+SHIFT+ESC'];
  for (const key of blocked) {
    await assert.rejects(restricted.execute('desktop_key', { screenshot_id: shot.screenshot_id, key }), /系统级/);
  }
  assert.equal(calls.length, 1, '受限全局快捷键不得调用 native 或消费截图');
  const allowed = await restricted.execute('desktop_key', { screenshot_id: shot.screenshot_id, key: 'CTRL+A' });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.at(-1).keys, ['CTRL', 'A']);
  assert.notEqual(allowed.screenshot_id, shot.screenshot_id);
});

test('computer control attaches only the selected executable and fails closed without a grant', async () => {
  const allowedPath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const calls = [];
  const native = async input => {
    calls.push(input);
    if (input.action === 'inspect') return { window: { handle: 123, process_id: 456, name: 'Fixture' }, windows: [], elements: [] };
    return { desktop: { x: 0, y: 0, width: 400, height: 300 }, window: { handle: 123, process_id: 456, name: 'Fixture' }, image: { width: 400, height: 300, dataUrl: 'data:image/jpeg;base64,/9j/2Q==' } };
  };
  const restricted = fixtureTools({ executable: allowedPath, native });
  await restricted.execute('desktop_inspect', { process_id: 456 });
  const shot = await restricted.execute('desktop_screenshot', {});
  assert.equal(shot.screenshot.window.handle, 123);
  assert.equal(calls.every(input => input.allow_any_application === false), true);
  assert.deepEqual(calls.map(input => input.authorized_executable_paths), [[allowedPath], [allowedPath]]);

  let deniedNativeCalls = 0;
  const denied = fixtureTools({ authorizedExecutablePaths: async () => [], native: async () => { deniedNativeCalls++; } });
  await assert.rejects(denied.execute('desktop_screenshot', {}), /未获授权/);
  assert.equal(deniedNativeCalls, 0);
});

test('discovery redacts unapproved titles and task grants are scoped to the current task', async () => {
  let approvals = 0;
  const native = async (input) => {
    if (input.action === 'list') return { windows: [{ ...windowInfo, executable: fixturePath }] };
    assert.deepEqual(input.authorized_executable_paths, [fixturePath]);
    return { window: windowInfo, elements: [] };
  };
  const options = { native, authorizedExecutablePaths: async () => [], allowAnyApplication: () => true,
    approveApplication: async ({ executable }) => { assert.equal(executable, fixturePath); approvals++; } };
  const first = fixtureTools(options);
  const before = await first.execute('desktop_list_windows');
  assert.deepEqual(before.windows, [{ handle: 123, process_id: 456, app: 'fixture.exe', authorized: false }]);
  await first.execute('desktop_inspect', { window_handle: 123 });
  await first.execute('desktop_inspect', { window_handle: 123 });
  assert.equal((await first.execute('desktop_list_windows')).windows[0].name, 'Fixture');
  assert.equal(approvals, 1);
  await fixtureTools(options).execute('desktop_inspect', { window_handle: 123 });
  assert.equal(approvals, 2);
});
