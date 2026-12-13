const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { appServer, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const expectedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const reportPath = path.join(release, 'plugin-cache-verification.json');
const stablePlugin = 'docs';
const changedPlugin = 'release-guide';
const pluginNames = [stablePlugin, changedPlugin];
const skillPath = path.join('skills', 'deploy', 'SKILL.md');
const manifestPath = path.join('.codex-plugin', 'plugin.json');
const firstMarker = 'Cached release\n';
const nextMarker = 'Published release\n';

async function writePlugin(directory, name, version, marker) {
  const manifest = path.join(directory, manifestPath);
  const skill = path.join(directory, skillPath);
  await Promise.all([fs.mkdir(path.dirname(manifest), { recursive: true }), fs.mkdir(path.dirname(skill), { recursive: true })]);
  await Promise.all([fs.writeFile(manifest, JSON.stringify({ name, version })), fs.writeFile(skill, marker)]);
}

async function main() {
  assert.equal(process.platform, 'win32');
  const gitExecutable = await fs.realpath(process.argv[2]);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path.join(release, binary))) hash.update(bytes);
  assert.equal(hash.digest('hex'), expectedHash);
  await assert.rejects(fs.access(reportPath), { code: 'ENOENT' });

  const workspace = await fs.realpath(path.resolve(__dirname, '../..'));
  const fixture = await fs.mkdtemp(path.join(workspace, 'cli-market-'));
  const configDir = path.join(fixture, 'config');
  const project = path.join(fixture, 'project');
  const catalog = path.join(fixture, 'catalog');
  const repo = path.join(fixture, 'source');
  const cache = path.join(configDir, 'plugins', 'cache', 'team');
  const gitConfig = path.join(fixture, 'gitconfig');
  const tempDir = path.join(fixture, 'temp');
  const systemRoot = process.env.SystemRoot;
  const env = {
    SystemRoot: systemRoot,
    Path: [path.dirname(gitExecutable), path.join(systemRoot, 'System32'), systemRoot].join(path.delimiter),
    CODEX_HOME: configDir,
    USERPROFILE: fixture,
    TEMP: tempDir,
    TMP: tempDir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (...args) => execFileSync(gitExecutable, args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, timeout: 8000 }).trim();
  let app;
  let report;
  try {
    const catalogDir = path.join(catalog, '.agents', 'plugins');
    await Promise.all([configDir, project, repo, catalogDir, tempDir].map(directory => fs.mkdir(directory, { recursive: true })));
    await fs.writeFile(gitConfig, '', { flag: 'wx' });
    const gitVersion = git('--version');
    git('init', '--quiet');
    git('config', 'user.name', 'Local plugin cache fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'core.autocrlf', 'false');
    const publish = () => {
      git('add', '--', stablePlugin, changedPlugin);
      git('commit', '--quiet', '-m', 'Publish local fixture');
      git('tag', '--force', '--annotate', 'stable', '-m', 'Local fixture release');
      return git('rev-parse', 'stable^{commit}');
    };
    for (const name of pluginNames) {
      await writePlugin(path.join(repo, name), name, '1.0.0', firstMarker);
      await writePlugin(path.join(cache, name, '1.0.0'), name, '1.0.0', firstMarker);
    }
    const priorCommit = publish();
    const sourceUrl = pathToFileURL(`${repo}${path.sep}`).href;
    const plugins = pluginNames.map(name => ({ name, source: { source: 'git-subdir', url: sourceUrl, path: name, ref: 'stable' } }));
    await fs.writeFile(path.join(catalogDir, 'marketplace.json'), JSON.stringify({ name: 'team', plugins }));
    await fs.writeFile(path.join(configDir, 'config.toml'), [
      'project_doc_max_bytes = 0', 'web_search = "disabled"', '[features]', 'plugins = true', '[marketplaces.team]',
      'source_type = "local"', `source = ${JSON.stringify(catalog)}`,
      ...pluginNames.flatMap(name => [`[plugins."${name}@team"]`, 'enabled = true']), '',
    ].join('\n'));

    app = appServer(project, env);
    const ready = await app.rpc('initialize', { clientInfo: { name: 'scodex-plugin-cache-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(ready.userAgent, /\b0\.170\.0\b/);
    assert.equal(path.resolve(ready.codexHome), configDir);
    app.send({ method: 'initialized' });

    const stableDir = path.join(cache, stablePlugin, '1.0.0');
    const nextDir = path.join(cache, changedPlugin, '1.1.0');
    const previousSkill = await fs.readFile(path.join(stableDir, skillPath));
    const previousManifest = await fs.readFile(path.join(stableDir, manifestPath));
    assert.equal(previousSkill.toString('utf8'), firstMarker);
    await writePlugin(path.join(repo, stablePlugin), stablePlugin, '1.0.0', nextMarker);
    await writePlugin(path.join(repo, changedPlugin), changedPlugin, '1.1.0', nextMarker);
    const nextCommit = publish();
    assert.notEqual(nextCommit, priorCommit);
    await assert.rejects(fs.access(nextDir), { code: 'ENOENT' });

    const list = await app.rpc('plugin/list', { marketplaceKinds: ['local'], forceRefetch: false });
    const team = list.marketplaces.find(marketplace => marketplace.name === 'team');
    assert.deepEqual(team?.plugins.map(plugin => plugin.id).sort(), pluginNames.map(name => `${name}@team`).sort());
    const nextSkillPath = path.join(nextDir, skillPath);
    await until('first full list installs the new version', async () => {
      try { await fs.access(nextSkillPath); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    }, 25_000);
    app.child.stdin.end();
    await waitFor('app server exits after stdin closes', () => app.child.exitCode !== null, 8000);
    assert.deepEqual(await app.closed, { code: 0, signal: null });

    const newSkill = await fs.readFile(nextSkillPath, 'utf8');
    const newManifest = JSON.parse(await fs.readFile(path.join(nextDir, manifestPath), 'utf8'));
    assert.equal(newSkill, nextMarker);
    assert.deepEqual(newManifest, { name: changedPlugin, version: '1.1.0' });
    assert.deepEqual(await fs.readFile(path.join(stableDir, skillPath)), previousSkill);
    assert.deepEqual(await fs.readFile(path.join(stableDir, manifestPath)), previousManifest);
    report = {
      status: '成功', upstreamPullRequest: 61129, version: 'codex-cli 0.170.0', executable: binary, sha256: expectedHash,
      environment: `Windows x64 actual stdio app-server, ${gitVersion}, isolated CODEX_HOME and local file marketplace`,
      request: { method: 'plugin/list', marketplaceKinds: ['local'], forceRefetch: false },
      source: { priorCommit, nextCommit },
      checks: [
        { status: '成功', plugin: `${changedPlugin}@team`, priorVersion: '1.0.0', installedVersion: '1.1.0', marker: newSkill.trim() },
        { status: '成功', plugin: `${stablePlugin}@team`, version: '1.0.0', expectedCachedMarker: firstMarker.trim(), manifestAndSkillUnchanged: true },
      ],
      notTested: ['Scodex desktop plugin center', 'Public and curated marketplaces', 'Formal CLI entry'],
    };
  } catch (error) {
    if (app?.stderr()) console.error(app.stderr());
    throw error;
  } finally {
    if (app) {
      if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill();
      await app.closed;
    }
    const resolvedFixture = await fs.realpath(fixture);
    assert.equal(resolvedFixture, fixture);
    assert.equal(path.dirname(resolvedFixture), workspace);
    assert.ok(path.basename(resolvedFixture).startsWith('cli-market-'));
    try {
      await fs.rm(resolvedFixture, { recursive: true });
      await assert.rejects(fs.access(resolvedFixture), { code: 'ENOENT' });
    } catch (error) {
      console.error(`Fixture cleanup required: ${resolvedFixture} (${error.code || error.message})`);
      if (report) report.cleanupPending = resolvedFixture;
    }
  }
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, passed: report.checks.length, reportPath, cleanupPending: report.cleanupPending }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
