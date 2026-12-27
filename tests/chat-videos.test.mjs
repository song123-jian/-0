import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { sampleVideoTimes, requestedVideoTimes, formatVideoTime, videoMimeType, MAX_CHAT_VIDEO_BYTES, MAX_CHAT_VIDEO_DURATION_MS,
  MAX_CHAT_VIDEO_FRAME_BYTES, DEFAULT_VIDEO_PROMPT } = require('../electron/chat-video-format.cjs');
const { normalizeAttachmentRecords, normalizeChatAttachments, chatAttachmentContext,
  modelMessageWithVideo, assertChatVideoImageLimit } = require('../electron/chat-attachments.cjs');
const { prepareChatAttachments } = require('../electron/chat-attachment-parser.cjs');
const { attachmentIntent } = require('../electron/chat-attachment-intent.cjs');
const { safeHistory, continuationSource } = require('../electron/chat-policy.cjs');
const { normalizeLibrary } = require('../electron/conversations.cjs');
const { createSteeringQueue } = require('../electron/steering-queue.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');
const { runControlledTask } = require('../electron/app-server-controls.cjs');

// A JPEG marker-only record tests transport validation; the Electron test decodes real frames.
const url = 'data:image/jpeg;base64,/9j/2Q==';
const frame = (timeMs, dataUrl = url) => ({ timeMs, dataUrl });
const video = {
  kind: 'video', name: 'C:\\fixture\\sample.MP4', size: 25 * 1024 * 1024, durationMs: 4000,
  frames: [frame(500), frame(2500)], path: 'C:\\fixture\\sample.MP4', data: 'no raw bytes', text: 'no injected text',
};
const images = count => Array.from({ length: count }, () => ({ dataUrl: url }));
const mapping = part => JSON.parse(part.text.slice(part.text.lastIndexOf('\n') + 1));

test('sampling retains endpoints and requested times within the shared image budget', () => {
  assert.deepEqual(sampleVideoTimes(1), [0]);
  assert.deepEqual(sampleVideoTimes(4000), [0, 980, 1960, 3920]);
  assert.deepEqual(sampleVideoTimes(4000, 2), [0, 3920]);
  const requested = requestedVideoTimes('看 01:07:15，然后回到 09:34.521 和 01:67:15。');
  assert.deepEqual(requested, [4035000, 574521]);
  const selected = sampleVideoTimes(4351992, 8, requested, [100000, 300000, 900000]);
  assert.equal(selected.at(-1), 4351912);
  assert.ok(requested.every(time => selected.includes(time)));
  assert.ok(selected.includes(300000));
  assert.equal(sampleVideoTimes(1000000).length, 8);
  assert.equal(formatVideoTime(3661234), '01:01:01.234');
  assert.equal(videoMimeType('mixed.WEBM'), 'video/webm');
  assert.equal(videoMimeType('video.mp4.exe'), '');
});

test('video limits are independent of document bytes and raw media is not retained', () => {
  const [record] = normalizeAttachmentRecords([video]);
  assert.deepEqual(record, { kind: 'video', name: 'sample.MP4', mimeType: 'video/mp4', size: video.size,
    durationMs: video.durationMs, frames: video.frames });
  assert.equal(chatAttachmentContext([record]), '');
  assert.deepEqual(normalizeAttachmentRecords([record]), [record]);
  assert.throws(() => normalizeAttachmentRecords([video, video, video]), /最多附加 2 段/);
  const oversized = 'data:image/jpeg;base64,' + Buffer.alloc(MAX_CHAT_VIDEO_FRAME_BYTES + 1).toString('base64');
  for (const overrides of [
    { size: MAX_CHAT_VIDEO_BYTES + 1 }, { durationMs: MAX_CHAT_VIDEO_DURATION_MS + 1 }, { durationMs: Infinity },
    { frames: [] }, { frames: [frame(4000)] }, { frames: [frame(900), frame(900)] },
    { frames: [frame(500, 'https://video.invalid/frame.jpg')] }, { frames: [frame(1, url + ' ')] },
    { frames: [frame(1, oversized)] }, { frames: Array.from({ length: 9 }, (_, index) => frame(index)) },
  ]) assert.throws(() => normalizeAttachmentRecords([{ ...video, ...overrides }]), /视频/);
  assert.doesNotThrow(() => assertChatVideoImageLimit(images(18), [record]));
  assert.throws(() => assertChatVideoImageLimit(images(19), [record]), /合计最多 20/);
  assert.doesNotThrow(() => assertChatVideoImageLimit(images(20), []));
});

test('mixed video, images and subtitles survive persistence with an exact part mapping', async () => {
  const subtitles = [
    { name: '中文.srt', mimeType: '', data: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\n独立字幕') },
    { name: 'track.vtt', mimeType: 'text/vtt', data: Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\nSecond subtitle.') },
  ];
  assert.ok(normalizeChatAttachments(subtitles).every(item => item.parsed));
  const [record] = normalizeAttachmentRecords([video]);
  const parsed = await prepareChatAttachments(subtitles, [record]);
  assert.deepEqual(parsed.map(item => item.text), subtitles.map(item => item.data.toString('utf8')));
  const saved = normalizeLibrary([{ role: 'user', content: 'Summarize', images: images(1), attachments: [video, ...parsed] }]);
  const [message] = normalizeLibrary(JSON.parse(JSON.stringify(saved))).conversations[0].messages;
  assert.deepEqual(message.attachments, [record, ...parsed]);
  const [{ content }] = safeHistory([message]);
  assert.deepEqual(content.map(item => item.type), ['text', 'image_url', 'image_url', 'image_url']);
  assert.match(content[0].text, /独立字幕/);
  assert.match(content[0].text, /不含原视频、音轨/);
  assert.doesNotMatch(content[0].text, /fixture\\\\|no raw bytes|base64/);
  assert.deepEqual(mapping(content[0]), [
    { attachment: 1, kind: 'image', name: 'image.jpg', image: 1 },
    { attachment: 2, kind: 'video', name: 'sample.MP4', duration: '00:04.000',
      frames: [{ image: 2, time: '00:00.500' }, { image: 3, time: '00:02.500' }] },
    ...parsed.map((item, index) => ({ attachment: index + 3, kind: 'file', name: item.name, document: index + 1 })),
  ]);
  assert.equal(modelMessageWithVideo('untouched', [], []), 'untouched');
  assert.equal(attachmentIntent({ attachments: [record] }), '');
  assert.equal(attachmentIntent({ attachments: [record], prompt: '以这个为准' }), 'reference');
  const interrupted = { id: 'a', role: 'assistant', cancelled: true };
  assert.equal(continuationSource('', [{ ...message, content: '' }, interrupted], 'a').task, DEFAULT_VIDEO_PROMPT);
});

test('saved mixed-media attachments retain video-first numbering after reload', () => {
  const saved = normalizeLibrary([{ role: 'user', content: 'Compare the three attachments',
    images: [{ dataUrl: url, name: 'second.png' }, { dataUrl: url, name: 'third.png' }],
    attachments: [video], attachmentOrder: ['file:0', 'image:0', 'image:1'] }]);
  const [message] = normalizeLibrary(JSON.parse(JSON.stringify(saved))).conversations[0].messages;
  const [{ content }] = safeHistory([message]);
  assert.deepEqual(mapping(content[0]).map(({ attachment, name, image, frames }) =>
    [attachment, name, frames ? frames.map(frame => frame.image) : image]),
    [[1, 'sample.MP4', [1, 2]], [2, 'second.png', 3], [3, 'third.png', 4]]);
});

test('steering rejects out-of-budget frames and actually delivers valid video parts to the model', async () => {
  const queue = createSteeringQueue();
  assert.throws(() => queue.enqueue({ id: 'too-many', images: images(20), attachments: [video] }), /合计最多 20/);
  queue.enqueue({ id: 'video', attachments: [video] });
  const received = [];
  const result = await runModelTask({
    connection: { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'fixture' },
    messages: [{ role: 'user', content: 'Summarize this turn.' }],
    takeSteering: () => queue.drain(),
    fetchImpl: async (_url, init) => {
      received.push(JSON.parse(init.body));
      return new Response('data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  assert.equal(result.text, 'done');
  assert.equal(received.length, 1);
  const { content } = received[0].messages.findLast(item => item.role === 'user');
  assert.equal(mapping(content[0])[0].name, 'sample.MP4');
  assert.deepEqual(content.slice(1).map(item => item.image_url.url), [url, url]);
});

test('App Server control validates and forwards video steering before issuing its receipt', async () => {
  const queue = createSteeringQueue(), events = [], received = [];
  queue.enqueue({ id: 'video-update', text: 'Use the sampled video.', attachments: [video] });
  const result = await runControlledTask(async ({ messages, control }) => {
    received.push(messages);
    control.bind({
      view: () => ({ checkpoint: messages, text: '' }),
      validate: proposed => {
        const content = proposed.at(-1).content;
        assert.deepEqual(content.map(item => item.type), ['text', 'image_url', 'image_url']);
        assert.equal(mapping(content[0])[0].name, 'sample.MP4');
      },
      skipPending: async () => {},
    });
    control.capture({ checkpoint: messages, rounds: 0, operations: 0, text: '', checkpointTextOffset: 0 });
    await control.poll('boundary', false);
    control.accepted();
    return { text: 'done', operations: 0, rounds: 1 };
  }, {
    messages: [{ role: 'user', content: 'Initial task.' }],
    takeSteering: () => queue.drain(),
    emit: event => events.push(event),
  });
  assert.equal(result.text, 'done');
  assert.equal(received.length, 2);
  assert.deepEqual(received[1].at(-1).content.slice(1).map(item => item.image_url.url), [url, url]);
  assert.deepEqual(events, [{ type: 'steering-accepted', steeringId: 'video-update' }]);
});
