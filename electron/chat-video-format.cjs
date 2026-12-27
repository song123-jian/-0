'use strict';

const MAX_CHAT_VIDEOS = 2;
const MAX_CHAT_VIDEO_BYTES = 512 * 1024 * 1024;
const MAX_CHAT_VIDEO_DURATION_MS = 2 * 60 * 60 * 1000;
const MAX_CHAT_VIDEO_FRAMES = 8;
const MAX_CHAT_VIDEO_FRAME_BYTES = 256 * 1024;
const VIDEO_FRAME_PREFIX = 'data:image/jpeg;base64,';
const LOCAL_VIDEO_UNSUPPORTED = '随附离线模型不支持视频画面，请手动选择支持图片输入的模型。';
const DEFAULT_VIDEO_PROMPT = '请按时间顺序概述视频采样画面。';

function videoMimeType(name) {
  const extension = /\.(mp4|webm)$/i.exec(name)?.[1];
  return extension ? 'video/' + extension.toLowerCase() : '';
}

function hasVideoAttachments(attachments) {
  return Array.isArray(attachments) && attachments.some(item => item?.kind === 'video');
}

function countVideoFrames(attachments) {
  return attachments.reduce((count, item) => count + (item.kind === 'video' ? item.frames.length : 0), 0);
}

function sampleVideoTimes(durationMs, maxFrames = MAX_CHAT_VIDEO_FRAMES, requested = [], scenes = []) {
  const count = Math.min(maxFrames, MAX_CHAT_VIDEO_FRAMES, Math.ceil(durationMs / 1000));
  if (!count) return [];
  const valid = time => Number.isSafeInteger(time) && time >= 0 && time < durationMs;
  const tail = Math.max(0, durationMs - Math.min(80, Math.max(1, Math.floor(durationMs / 4))));
  const exact = requested.filter(valid).map(time => Math.min(time, tail));
  if (count === 1) return [exact[0] ?? 0];
  const selected = new Set([0, tail, ...exact.slice(0, count - 2)]);
  const sceneBudget = Math.max(0, Math.min(3, Math.floor((count - selected.size) / 2)));
  let scenesAdded = 0;
  for (const time of scenes.filter(valid)) {
    if (scenesAdded >= sceneBudget) break;
    if ([...selected].some(chosen => Math.abs(time - chosen) < durationMs / (count * 4))) continue;
    selected.add(time);
    scenesAdded++;
  }
  while (selected.size < count) {
    const ordered = [...selected].sort((a, b) => a - b);
    const [first, last] = ordered.slice(1).reduce(([bestFrom, bestTo], to, index) =>
      to - ordered[index] > bestTo - bestFrom ? [ordered[index], to] : [bestFrom, bestTo], [0, 0]);
    if (last - first < 2) break;
    selected.add(Math.floor((first + last) / 2));
  }
  return [...selected].sort((a, b) => a - b);
}

function requestedVideoTimes(text) {
  const times = [];
  const candidates = String(text || '').matchAll(/(?<![\d:])(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)(?:[.,](\d{1,3}))?(?![\d:])/gu);
  for (const [, hours, minutes, seconds, fraction] of candidates) {
    if (hours && Number(minutes) >= 60) continue;
    const time = (Number(hours || 0) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
      + Number((fraction || '').padEnd(3, '0'));
    if (!times.includes(time)) times.push(time);
    if (times.length >= MAX_CHAT_VIDEO_FRAMES - 2) break;
  }
  return times;
}

function formatVideoTime(ms) {
  const pad = number => String(number).padStart(2, '0');
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  return (hours ? pad(hours) + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60)
    + '.' + String(ms % 1000).padStart(3, '0');
}

module.exports = { MAX_CHAT_VIDEOS, MAX_CHAT_VIDEO_BYTES, MAX_CHAT_VIDEO_DURATION_MS, MAX_CHAT_VIDEO_FRAMES,
  MAX_CHAT_VIDEO_FRAME_BYTES, VIDEO_FRAME_PREFIX, LOCAL_VIDEO_UNSUPPORTED, DEFAULT_VIDEO_PROMPT,
  videoMimeType, hasVideoAttachments, countVideoFrames, sampleVideoTimes, requestedVideoTimes, formatVideoTime };
