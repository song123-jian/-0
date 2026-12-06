const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const repository = 'song123-jian/-0';
const releasesUrl = 'https://github.com/' + repository + '/releases';
const issuesUrl = 'https://github.com/' + repository + '/issues';
const traceDuration = 60_000;
const traceName = /^scodex-\d{4}-[\dTZ-]+-[a-f\d-]{36}\.pftrace$/i;

function versionParts(value) {
  if (typeof value !== 'string') return null;
  return /^v?(\d{1,8})\.(\d{1,8})\.(\d{1,8})$/.exec(value)?.slice(1).map(Number) || null;
}

async function checkWorkbenchUpdate(currentVersion, request) {
  const current = versionParts(currentVersion);
  if (!current) throw Error('无法识别工作台版本。');
  const response = await request('https://api.github.com/repos/' + repository + '/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Scodex-Workbench' },
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Error('无法查询发布记录（HTTP ' + response.status + '）。');
  const release = await response.json();
  const published = versionParts(release.tag_name);
  if (!published || release.draft !== false || release.prerelease !== false) throw Error('发布记录缺少有效的正式版本。');
  const difference = published.map((part, index) => part - current[index]).find(value => value !== 0) || 0;
  return { currentVersion, publishedVersion: published.join('.'), status: difference > 0 ? 'available' : difference < 0 ? 'ahead' : 'current' };
}

function createWorkbenchHelp({ app, net, shell, contentTracing }) {
  let update, start, stop, timer, traceStartedAt = null, traceError = '';
  const traceDirectory = () => path.join(app.getPath('userData'), 'performance-traces');
  const traceActive = () => Boolean(start || stop || traceStartedAt);

  async function getTrace() {
    const startedAt = traceStartedAt;
    const entries = await fs.readdir(traceDirectory(), { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const latest = entries.filter(entry => entry.isFile() && traceName.test(entry.name)).map(entry => entry.name).sort().at(-1) || '';
    return { recording: Boolean(startedAt), latest, error: traceError };
  }

  async function startTrace() {
    if (traceActive()) throw Error('工作台已有性能跟踪在运行。');
    traceError = '';
    start = (async () => {
      await fs.mkdir(traceDirectory(), { recursive: true });
      await contentTracing.startRecording({
        recording_mode: 'record-continuously', trace_buffer_size_in_kb: 8192, enable_argument_filter: true,
        included_categories: ['toplevel', 'benchmark', 'renderer.scheduler'],
      });
      traceStartedAt = Date.now();
      timer = setTimeout(() => { void stopTrace().catch(() => {}); }, traceDuration);
      timer.unref();
    })();
    try { await start; } finally { start = null; }
    return getTrace();
  }

  async function stopTrace() {
    if (start) await start;
    if (!stop && traceStartedAt) {
      clearTimeout(timer);
      const timestamp = new Date(traceStartedAt).toISOString().replace(/[.:]/g, '-');
      const filename = 'scodex-' + timestamp + '-' + randomUUID() + '.pftrace';
      const destination = path.join(traceDirectory(), filename);
      const temporary = destination + '.partial';
      stop = (async () => {
        const saved = await contentTracing.stopRecording(temporary);
        if (path.resolve(saved) !== temporary) throw Error('性能跟踪没有写入预定位置。');
        const stats = await fs.stat(temporary);
        if (!stats.isFile() || !stats.size) throw Error('性能跟踪文件为空。');
        await fs.rename(temporary, destination);
      })().catch(async error => {
        await fs.rm(temporary, { force: true }).catch(() => {});
        traceError = '未能保存性能跟踪文件。';
        throw error;
      }).finally(() => { stop = null; traceStartedAt = null; });
    }
    if (stop) await stop;
    return getTrace();
  }

  return {
    checkUpdate() {
      update ||= checkWorkbenchUpdate(app.getVersion(), (url, options) => net.fetch(url, options)).finally(() => { update = null; });
      return update;
    },
    openLink(link) {
      if (link === 'issues') return shell.openExternal(issuesUrl);
      if (link === 'releases') return shell.openExternal(releasesUrl);
      throw Error('未知的帮助链接。');
    },
    getTrace, startTrace, stopTrace, traceActive,
    async openTraces() {
      const error = await shell.openPath(traceDirectory());
      if (error) throw Error('无法打开性能跟踪文件夹。');
    },
  };
}

module.exports = { createWorkbenchHelp };
