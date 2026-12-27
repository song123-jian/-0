import videoFormat from '../../electron/chat-video-format.cjs';

const { MAX_CHAT_VIDEO_BYTES, MAX_CHAT_VIDEO_DURATION_MS, MAX_CHAT_VIDEO_FRAME_BYTES, MAX_CHAT_VIDEO_FRAMES, VIDEO_FRAME_PREFIX,
  sampleVideoTimes, videoMimeType } = videoFormat;

export function isVideoFile(file) {
  return Boolean(videoMimeType(file.name)) || file.type.startsWith('video/');
}

function waitForMedia(video, event, signal, start) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const finish = error => {
      video.removeEventListener(event, ready);
      video.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve();
    };
    const ready = () => finish();
    const failed = () => finish(new Error('无法解码视频，请确认文件未损坏且使用受支持的编码。'));
    const aborted = () => finish(signal.reason);
    video.addEventListener(event, ready);
    video.addEventListener('error', failed);
    signal.addEventListener('abort', aborted);
    try { start?.(); } catch (error) { finish(error); }
  });
}

function frameDataUrl(canvas) {
  for (const quality of [0.78, 0.6]) {
    const url = canvas.toDataURL('image/jpeg', quality);
    if (!url.startsWith(VIDEO_FRAME_PREFIX)) break;
    const bytes = (url.length - VIDEO_FRAME_PREFIX.length) * 0.75 - (url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0);
    if (bytes <= MAX_CHAT_VIDEO_FRAME_BYTES) return url;
  }
  throw new Error('无法压缩视频采样帧，请降低视频分辨率后重试。');
}

async function seekFrame(video, milliseconds, signal) {
  const seconds = milliseconds / 1000;
  if (video.currentTime !== seconds) {
    await waitForMedia(video, 'seeked', signal, () => { video.currentTime = seconds; });
  } else if (video.readyState < video.HAVE_CURRENT_DATA) {
    await waitForMedia(video, 'loadeddata', signal);
  }
  if (video.readyState < video.HAVE_CURRENT_DATA) throw new Error('无法读取视频采样位置的画面。');
}

async function detectSceneTimes(video, durationMs, capacity, signal) {
  if (capacity < 5 || durationMs < 10_000) return [];
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 16;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [];
  const changes = [], probes = capacity * 2;
  let previous;
  for (let index = 0; index < probes; index++) {
    signal.throwIfAborted();
    const time = Math.floor((durationMs - 80) * index / (probes - 1));
    await seekFrame(video, time, signal);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    if (previous) {
      let difference = 0;
      for (let byte = 0; byte < data.length; byte += 4) {
        difference += Math.max(Math.abs(data[byte] - previous[byte]), Math.abs(data[byte + 1] - previous[byte + 1]),
          Math.abs(data[byte + 2] - previous[byte + 2]));
      }
      difference /= canvas.width * canvas.height * 255;
      if (difference >= 0.08) changes.push({ time, difference });
    }
    previous = data;
  }
  return changes.sort((a, b) => b.difference - a.difference).map(change => change.time);
}

export async function prepareChatVideo(file, { signal: cancellation, maxFrames = MAX_CHAT_VIDEO_FRAMES, requestedTimes } = {}) {
  const mimeType = videoMimeType(file.name);
  if (!mimeType) throw new Error('视频仅支持 MP4 或 WebM。');
  if (!file.size || file.size > MAX_CHAT_VIDEO_BYTES) throw new Error('视频为空或超过 512 MB。');
  const timeout = AbortSignal.timeout(45_000);
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
  signal.throwIfAborted();
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  const source = URL.createObjectURL(file);
  try {
    await waitForMedia(video, 'loadedmetadata', signal, () => { video.src = source; });
    const durationMs = Math.floor(video.duration * 1000);
    if (!Number.isFinite(durationMs) || durationMs < 1) throw new Error('无法读取视频时长，请重新导出本地视频。');
    if (durationMs > MAX_CHAT_VIDEO_DURATION_MS) throw new Error('单段视频不能超过两小时，请先裁剪。');
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height || width * height > 35_000_000) throw new Error('没有可读的视频画面，或画面分辨率过高。');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1024 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法准备视频采样帧。');
    const frames = [];
    const scenes = await detectSceneTimes(video, durationMs, maxFrames, signal);
    for (const timeMs of sampleVideoTimes(durationMs, maxFrames, requestedTimes, scenes)) {
      signal.throwIfAborted();
      await seekFrame(video, timeMs, signal);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({ timeMs, dataUrl: frameDataUrl(canvas) });
    }
    return { kind: 'video', name: file.name, mimeType, size: file.size, durationMs, frames };
  } catch (error) {
    if (timeout.aborted && !cancellation?.aborted) throw new Error('视频抽帧超时，请裁剪或重新导出视频后重试。');
    throw error;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(source);
  }
}
