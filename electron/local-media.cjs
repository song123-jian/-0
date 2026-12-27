'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MAX_CHAT_VIDEO_BYTES, MAX_CHAT_VIDEO_DURATION_MS, formatVideoTime, requestedVideoTimes } = require('./chat-video-format.cjs');

const exec = promisify(execFile);
const formats = { '.mp4': 'mov', '.m4a': 'mov', '.wav': 'wav', '.mp3': 'mp3', '.webm': 'matroska', '.flac': 'flac' };
const MAX_CLIP_MS = 120_000;
const VIDEO_INDEX_INTERVAL_MS = 300_000;
const IMAGE_OCR_TEXT_LIMIT = 1500;
const REQUESTED_FRAME_OCR_TEXT_LIMIT = 4500;

function mediaClip(value) {
  const startMs = value?.startMs ?? 0, lengthMs = value?.lengthMs ?? MAX_CLIP_MS;
  if (!Number.isSafeInteger(startMs) || startMs < 0 || startMs >= 7_200_000
    || !Number.isSafeInteger(lengthMs) || lengthMs < 1000 || lengthMs > MAX_CLIP_MS) {
    throw Error('请输入有效的媒体时间，单次最多转写 120 秒。');
  }
  return { startMs, lengthMs };
}

function subtitleTime(ms) {
  const formatted = formatVideoTime(ms);
  return formatted.length === 9 ? '00:' + formatted : formatted;
}

function videoIndexTimes(durationMs, requested = []) {
  if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > MAX_CHAT_VIDEO_DURATION_MS) {
    throw Error('项目视频时长必须在 1 毫秒至 2 小时之间。');
  }
  const times = new Set([0, Math.max(0, durationMs - 1000)]);
  for (let time = VIDEO_INDEX_INTERVAL_MS; time < durationMs; time += VIDEO_INDEX_INTERVAL_MS) times.add(time);
  for (const time of requested) if (Number.isSafeInteger(time) && time >= 0 && time < durationMs) times.add(time);
  return [...times].sort((a, b) => a - b);
}

async function indexLocalVideo({ file, question = '', mediaRoot, signal }) {
  const extension = path.extname(file).toLowerCase();
  const format = formats[extension];
  const info = await fs.stat(file);
  if (!['.mp4', '.webm'].includes(extension) || !format || !info.isFile() || !info.size || info.size > MAX_CHAT_VIDEO_BYTES) {
    throw Error('请选择不超过 512 MB 的 MP4 或 WebM 项目视频。');
  }
  const ffmpeg = path.join(mediaRoot, 'ffmpeg', 'ffmpeg.exe');
  const ffprobe = path.join(mediaRoot, 'ffmpeg', 'ffprobe.exe');
  const run = async (executable, args, timeout = 30_000) => {
    try {
      return await exec(executable, args, { windowsHide: true, signal, timeout, maxBuffer: 2 * 1024 * 1024 });
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === 'ENOENT') throw Error('本地视频索引组件未就绪。');
      throw Error(error.killed ? '本地视频索引超时。' : '本地视频索引失败，请检查文件格式。');
    }
  };
  const { stdout } = await run(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', format,
    '-select_streams', 'v:0', '-show_entries', 'stream=index:format=duration', '-of', 'json', file]);
  const metadata = JSON.parse(stdout);
  if (!metadata.streams?.length) throw Error('项目视频没有可读取的画面轨道。');
  const durationMs = Math.floor(Number(metadata.format?.duration) * 1000);
  const requestedTimes = new Set(requestedVideoTimes(question));
  const samples = videoIndexTimes(durationMs, [...requestedTimes]);
  const textParts = [], sections = [];
  let textLength = 0;
  for (let offset = 0; offset < samples.length; offset += 8) {
    signal?.throwIfAborted();
    const batch = samples.slice(offset, offset + 8);
    const images = [];
    for (const timeMs of batch) {
      const seek = (timeMs / 1000).toFixed(3);
      const result = await exec(ffmpeg, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', format,
        '-ss', seek, '-i', file, '-frames:v', '1', '-vf', 'scale=1600:900:force_original_aspect_ratio=decrease',
        '-q:v', '6', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'], {
        windowsHide: true, signal, timeout: 30_000, maxBuffer: 2 * 1024 * 1024, encoding: 'buffer',
      });
      signal?.throwIfAborted();
      if (!Buffer.isBuffer(result.stdout) || result.stdout.length < 4 || result.stdout.length > 2 * 1024 * 1024) {
        throw Error('本地视频画面编码超出可识别范围。');
      }
      images.push('data:image/jpeg;base64,' + result.stdout.toString('base64'));
    }
    const recognized = await recognizeMediaImages(images, signal, REQUESTED_FRAME_OCR_TEXT_LIMIT);
    for (let index = 0; index < batch.length; index++) {
      const startMs = batch[index], endMs = Math.min(durationMs, startMs + 1000);
      const text = requestedTimes.has(startMs) ? recognized[index] : recognized[index].slice(0, IMAGE_OCR_TEXT_LIMIT);
      const content = text.replace(/\s+/gu, ' ').trim();
      if (!content) continue;
      textParts.push(content + '\n');
      sections.push({ start: textLength, end: textLength + content.length, label: '画面 OCR ' + formatVideoTime(startMs),
        ocr: true, startMs, endMs: endMs > startMs ? endMs : durationMs });
      textLength += content.length + 1;
    }
  }
  const latest = await fs.stat(file);
  if (['dev', 'ino', 'size', 'mtimeMs'].some(key => latest[key] !== info[key])) throw Error('视频在索引期间已变化，请重新选择。');
  const text = textParts.join('');
  if (!sections.length || !text.trim()) throw Error('视频采样画面中未识别到可检索文字。');
  return { status: 'indexed', text, sections, durationMs, sampledFrames: samples.length, indexedFrames: sections.length };
}

function mediaSubtitles(rows, clip, name) {
  if (!Array.isArray(rows)) throw Error('本地语音转写返回了无效格式。');
  const cues = rows.slice(0, 300).flatMap(({ text, offsets } = {}) => {
    const from = offsets?.from, to = offsets?.to;
    const content = typeof text === 'string' && text.replace(/[\u0000-\u001f]+/gu, ' ').trim().slice(0, 2000);
    return content && Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to > from && from < clip.lengthMs ? [
      subtitleTime(clip.startMs + from) + ' --> ' + subtitleTime(clip.startMs + Math.min(to, clip.lengthMs)) + '\n' + content,
    ] : [];
  });
  return cues.length ? { status: 'transcribed', name: path.basename(name).slice(0, 160) + '.vtt',
    text: 'WEBVTT\n\nNOTE 本地自动转写，引用前请核对原音。\n\n' + cues.join('\n\n') + '\n', segments: cues.length } : { status: 'no-speech' };
}

async function recognizeMediaImages(images, signal, textLimit = IMAGE_OCR_TEXT_LIMIT) {
  if (process.platform !== 'win32') throw Error('当前系统没有随附的图片文字识别入口。');
  if (!Array.isArray(images) || images.length < 1 || images.length > 8) throw Error('一次可识别 1 至 8 张图片。');
  const encoded = images.map(image => {
    if (typeof image !== 'string' || image.length > 3_000_000
      || !/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+=*$/u.test(image)) throw Error('请选择有效的 PNG 或 JPEG 图片。');
    return image.slice(image.indexOf(',') + 1);
  });
  const script = await fs.readFile(path.join(__dirname, 'media-ocr.ps1'), 'utf8');
  const command = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  const processResult = exec(command, args, { windowsHide: true, signal, timeout: 25_000, maxBuffer: 512 * 1024 });
  processResult.child.stdin.on('error', () => {});
  processResult.child.stdin.end(JSON.stringify(encoded), 'utf8');
  try {
    const { stdout } = await processResult;
    const output = JSON.parse(stdout);
    if (!Array.isArray(output) || output.length !== images.length || output.some(item => typeof item !== 'string')) throw Error('Invalid OCR result');
    return output.map(item => item.trim().slice(0, textLimit));
  } catch {
    signal?.throwIfAborted();
    throw Error('本机图片识别失败，请检查 OCR 语言和图片格式。');
  }
}

async function transcribeLocalMedia({ file, mediaRoot, tempRoot, capture, signal }) {
  const clip = mediaClip(capture);
  const format = formats[path.extname(file).toLowerCase()];
  const info = await fs.stat(file);
  if (!format || !info.isFile() || !info.size || info.size > MAX_CHAT_VIDEO_BYTES) throw Error('请选择不超过 512 MB 的受支持本机媒体文件。');
  const ffmpeg = name => path.join(mediaRoot, 'ffmpeg', name + '.exe');
  const whisper = name => path.join(mediaRoot, 'whisper', name + '.exe');
  const asr = path.join(mediaRoot, 'ggml-base-q5_1.bin');
  const vad = path.join(mediaRoot, 'ggml-silero-v6.2.0.bin');
  const options = { windowsHide: true, signal, timeout: 60_000, maxBuffer: 512 * 1024 };
  const run = async (executable, args, extra = {}) => {
    try { return await exec(executable, args, { ...options, ...extra }); }
    catch (error) {
      signal?.throwIfAborted();
      if (error.code === 'ENOENT') throw Error('本地媒体组件未就绪。');
      throw Error(error.killed ? '本地媒体处理超时。' : '本地媒体处理失败，请检查文件格式。');
    }
  };
  const source = ['-protocol_whitelist', 'file,pipe', '-f', format];
  const { stdout } = await run(ffmpeg('ffprobe'), ['-v', 'error', ...source, '-select_streams', 'a:0',
    '-show_entries', 'stream=index:format=duration', '-of', 'json', file]);
  const metadata = JSON.parse(stdout);
  if (!metadata.streams?.length) return { status: 'no-track' };
  const durationMs = Math.floor(Number(metadata.format?.duration) * 1000);
  if (Number.isFinite(durationMs) && clip.startMs >= durationMs) throw Error('起始时间超出媒体时长。');

  const directory = await fs.mkdtemp(path.join(tempRoot, 'scodex-speech-'));
  try {
    const elapsed = (clip.startMs / 1000).toFixed(3), seconds = (clip.lengthMs / 1000).toFixed(3);
    await run(ffmpeg('ffmpeg'), ['-nostdin', '-v', 'error', '-n', ...source, '-ss', elapsed, '-i', file, '-t', seconds,
      '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', 'clip.wav'], { cwd: directory });
    const speech = await run(whisper('whisper-vad-speech-segments'), ['-np', '-vm', vad, '-f', 'clip.wav'], { cwd: directory });
    const segments = /Detected (\d+) speech segments/u.exec(speech.stdout + speech.stderr);
    if (!segments) throw Error('无法核对本地语音检测结果。');
    if (Number(segments[1]) === 0) return { status: 'no-speech' };
    await run(whisper('whisper-cli'), ['-np', '-ng', '-t', '6', '-l', 'auto', '-m', asr, '-f', 'clip.wav',
      '--vad', '-vm', vad, '-oj', '-of', 'speech'], { cwd: directory, timeout: 160_000 });
    const parsed = JSON.parse(await fs.readFile(path.join(directory, 'speech.json'), 'utf8'));
    const latest = await fs.stat(file);
    if (latest.mtimeMs !== info.mtimeMs || latest.size !== info.size || latest.ino !== info.ino) throw Error('媒体文件已变化，请重新选择。');
    return mediaSubtitles(parsed.transcription, clip, file);
  } finally {
    await Promise.allSettled(['clip.wav', 'speech.json'].map(name => fs.unlink(path.join(directory, name))));
    await fs.rmdir(directory).catch(() => {});
  }
}

module.exports = { mediaClip, transcribeLocalMedia, recognizeMediaImages, indexLocalVideo, videoIndexTimes };
