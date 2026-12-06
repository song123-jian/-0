const path = require('node:path');
const crypto = require('node:crypto');
const { createJsonStore } = require('./storage.cjs');

const LIMIT = 500;

function createBrowserActivity(root) {
  const store = createJsonStore(path.join(root, 'browser-activity.json'), { version: 1, visits: [], downloads: [] });
  const entries = (data, key) => {
    if (!Array.isArray(data[key])) throw new Error('浏览器记录格式无效，原文件已保留。');
    return data[key];
  };
  const list = async (key) => entries(await store.read(), key).map((item) => ({ ...item }));
  return {
    history: () => list('visits'),
    downloads: () => list('downloads'),
    visit(url, title) {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.href.length > 4096) return Promise.resolve();
      const entry = { id: crypto.randomUUID(), url: parsed.href, title: String(title || parsed.hostname).slice(0, 160), visitedAt: new Date().toISOString() };
      return store.update((data) => ({ ...data, visits: [entry, ...entries(data, 'visits')].slice(0, LIMIT) }));
    },
    downloaded({ filename, filePath, url, bytes }) {
      const entry = {
        id: crypto.randomUUID(), filename: String(filename).slice(0, 255), path: filePath,
        source: new URL(url).origin, bytes: Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null,
        downloadedAt: new Date().toISOString(),
      };
      return store.update((data) => ({ ...data, downloads: [entry, ...entries(data, 'downloads')].slice(0, LIMIT) }));
    },
    remove(key, id) {
      if (!['visits', 'downloads'].includes(key) || typeof id !== 'string') throw new Error('浏览器记录参数无效。');
      return store.update((data) => ({ ...data, [key]: entries(data, key).filter((item) => item.id !== id) }));
    },
    clear(key) {
      if (!['visits', 'downloads', 'all'].includes(key)) throw new Error('浏览器记录参数无效。');
      return store.update((data) => ({ ...data,
        ...(key !== 'downloads' ? { visits: [] } : {}),
        ...(key !== 'visits' ? { downloads: [] } : {}),
      }));
    },
  };
}

module.exports = { createBrowserActivity };
