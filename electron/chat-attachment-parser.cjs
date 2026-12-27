const path = require('node:path');
const { fork } = require('node:child_process');
const { normalizeAttachmentInputs, normalizeAttachmentRecords } = require('./chat-attachments.cjs');
const { recognizeMediaImages } = require('./local-media.cjs');

const PARSE_TIMEOUT_MS = 15000;
let parsing = false;

function readWithWorker(item, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve) => {
    const entry = path.join(__dirname, 'chat-attachment-worker.cjs');
    const env = { ...process.env }; delete env.NODE_OPTIONS;
    const options = { env, execArgv: ['--max-old-space-size=192'], stdio: 'pipe' };
    const electron = Boolean(process.versions.electron);
    const child = electron ? require('electron').utilityProcess.fork(entry, [], { ...options, serviceName: '附件正文解析' })
      : fork(entry, [], { ...options, serialization: 'advanced', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    child.stdout?.resume();
    let diagnostic = '', result;
    child.stderr?.on('data', (chunk) => { diagnostic = (diagnostic + chunk.toString()).slice(-2048); });
    const stop = (value) => {
      if (result) return;
      result = value;
      child.kill();
    };
    const timer = setTimeout(() => stop({ parsed: false, parseStatus: 'timeout' }), PARSE_TIMEOUT_MS);
    const cancel = () => stop({ parsed: false, parseStatus: 'cancelled' });
    signal?.addEventListener('abort', cancel, { once: true });
    child.once('message', stop);
    child.once('error', (_type, location, details) => stop({ parsed: false, parseStatus: /heap|memory/i.test(diagnostic + (location || '') + (details || '')) ? 'resource-limit' : 'failed' }));
    let completed = false;
    const complete = () => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve({ name: item.name, mimeType: item.mimeType, size: item.size, ...(result || { parsed: false, parseStatus: /heap|memory/i.test(diagnostic) ? 'resource-limit' : 'failed' }) });
    };
    child.once('exit', complete);
    if (!electron) child.once('close', complete);
    if (electron) child.postMessage(item);
    else child.send(item, (error) => { if (error) stop({ parsed: false, parseStatus: 'failed' }); });
  });
}

async function parseFile(item, signal) {
  const renderScans = process.platform === 'win32';
  const { scanPages = [], scannedPages = 0, ...result } = await readWithWorker({ ...item, renderScans }, signal);
  if (!scannedPages) return result;
  signal?.throwIfAborted();
  let recognized = [];
  if (scanPages.length) {
    try { recognized = await recognizeMediaImages(scanPages.map(page => page.image), signal); }
    catch { signal?.throwIfAborted(); }
  }
  const byPage = new Map(scanPages.map(({ page }, index) => [page, recognized[index]]).filter(([, text]) => text));
  if (!byPage.size) return { ...result, unreadablePages: scannedPages };
  let text = '';
  const sections = result.sections.map(section => {
    const ocrText = byPage.get(section.page);
    const start = text.length;
    text += ocrText ? ocrText + '\n' : result.text.slice(section.start, section.end);
    return { ...section, start, end: text.length, ...(ocrText && { ocr: true }) };
  });
  return { ...result, text, sections, parsed: true, parseStatus: 'parsed', ocrPages: byPage.size, unreadablePages: scannedPages - byPage.size };
}

async function prepareChatAttachments(value, existing = []) {
  const inputs = normalizeAttachmentInputs(value);
  const previous = normalizeAttachmentRecords(existing);
  normalizeAttachmentRecords([...previous, ...inputs]);
  if (!inputs.length) return [];
  if (parsing) throw new Error('正在解析其他附件，请稍候再添加。');
  parsing = true;
  try {
    const records = [];
    for (const item of inputs) records.push(await parseFile(item));
    return normalizeAttachmentRecords([...previous, ...records]).slice(previous.length);
  } finally { parsing = false; }
}

module.exports = { prepareChatAttachments, parseFile };
