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

function sampleVideoTimes(durationMs, maxFrames = MAX_CHAT_VIDEO_FRAMES) {
  const count = Math.min(maxFrames, MAX_CHAT_VIDEO_FRAMES, Math.ceil(durationMs / 1000));
  return Array.from({ length: count }, (_, index) => Math.floor(durationMs * (index + 0.5) / count));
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
  videoMimeType, hasVideoAttachments, countVideoFrames, sampleVideoTimes, formatVideoTime };
