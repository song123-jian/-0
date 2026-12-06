import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { safeHistory } = require('../electron/chat-policy.cjs');
const { normalizeLibrary } = require('../electron/conversations.cjs');
const { createImageTools } = require('../electron/image-tools.cjs');
const { png } = require('./image-fixtures.cjs');
const image = { name: 'evidence.png', dataUrl: 'data:image/png;base64,' + png(320, 240).toString('base64') };
const parts = (messages) => messages.flatMap((m) => Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url') : []);

test('follow-up history retains successful operation images as evidence after the assistant result', () => {
  const messages = safeHistory([
    { role: 'assistant', content: '已读取项目图片。', operations: [
      { name: 'image_read', status: 'succeeded', path: 'E:/project/evidence.png', screenshot: image },
      { name: 'image_read', status: 'failed', screenshot: image },
      { name: 'image_read', status: 'succeeded', screenshot: { dataUrl: 'file:///secret' } },
    ] },
    { role: 'user', content: '继续查看刚才这张图。' },
  ]);
  assert.equal(parts(messages).length, 1);
  assert.equal(parts(messages)[0].image_url.url, image.dataUrl);
  assert.equal(messages[0].role, 'assistant');
  assert.match(messages[0].content, /E:\/project\/evidence.png/);
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content[0].text, /历史证据.*不是新的用户请求/);
  assert.equal(messages.at(-1).content, '继续查看刚才这张图。');
});

test('operation images survive save and reopen without count or thumbnail-character truncation', () => {
  const large = { name: 'large.png', dataUrl: 'data:image/png;base64,' + Buffer.alloc(110000, 7).toString('base64') };
  const operations = Array.from({ length: 7 }, (_, i) => ({ id: 'image-' + i, name: 'image_read', status: 'succeeded', screenshot: i === 0 ? large : image }));
  const library = normalizeLibrary({ conversations: [{ messages: [{ role: 'assistant', content: '图片证据', operations }] }] });
  const restored = normalizeLibrary(JSON.parse(JSON.stringify(library)));
  const saved = restored.conversations[0].messages[0];
  assert.equal(saved.operations.filter((o) => o.screenshot).length, 7);
  assert.equal(saved.operations[0].screenshot.dataUrl, large.dataUrl);
  assert.equal(parts(safeHistory([saved])).length, 7);
});

test('operation image receipts stay within a bounded per-message budget and keep newest evidence', () => {
  const large = { name: 'large.png', dataUrl: 'data:image/png;base64,' + Buffer.alloc(1_600_000, 7).toString('base64') };
  const operations = Array.from({ length: 5 }, (_, i) => ({ id: 'bounded-' + i, name: 'image_read', status: 'succeeded', screenshot: large }));
  const saved = normalizeLibrary({ conversations: [{ messages: [{ role: 'assistant', content: '图片证据', operations }] }] })
    .conversations[0].messages[0].operations;
  assert.ok(saved.slice(0, 2).every((item) => !item.screenshot));
  assert.ok(saved.slice(2).every((item) => item.screenshot));
  assert.ok(saved.reduce((total, item) => total + Buffer.byteLength(item.screenshot?.dataUrl || ''), 0) <= 8 * 1024 * 1024);
});

test('image tools persist the same clear evidence they send to the model', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createAgentTools } = require('../electron/agent-tools.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-image-receipt-'));
  try {
    await fs.writeFile(path.join(root, 'evidence.png'), png(320, 240));
    const tools = createImageTools({ projectFiles: createAgentTools({ workspaceRoot: root }).projectFiles,
      policy: () => 'never', fullAccess: () => true, approve: async () => {},
      processor: async () => ({ width: 320, height: 240, preview: image.dataUrl, thumbnail: 'data:image/png;base64,' + png(1, 1).toString('base64') }) });
    const result = await tools.execute('image_read', { path: 'evidence.png' });
    assert.equal(result.activity.screenshot.dataUrl, result.modelImages[0].dataUrl);
    assert.equal(result.activity.screenshot.dataUrl, image.dataUrl);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
