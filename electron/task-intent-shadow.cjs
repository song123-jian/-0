'use strict';

const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const files = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { atomicWrite } = require('./atomic-file.cjs');
const { readLaunchOptions } = require('./scheduled-background.cjs');
const { MAX_FILE_BYTES, decodeTaskIntentState } = require('./task-intent-state.cjs');

const applicationId = 0x53434f44; // SCOD
const schemaVersion = 1;
const recordName = /^[a-f0-9]{64}\.bin$/u;
const databaseName = 'execution.sqlite';
const hash = value => createHash('sha256').update(value).digest('hex');

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function directory(directoryPath) {
  if (!path.isAbsolute(directoryPath) || !fs.lstatSync(directoryPath).isDirectory()) {
    throw new Error('SQLite 影子迁移需要已存在的普通目录。');
  }
  const resolved = fs.realpathSync(directoryPath);
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/iu.test(resolved)) {
    throw new Error('SQLite 影子迁移需要本机资料卷。');
  }
  return resolved;
}

function resolveTaskIntentShadowPaths(source, output) {
  const sourceProfile = directory(source);
  const outputProfile = directory(output);
  if (contains(sourceProfile, outputProfile) || contains(outputProfile, sourceProfile)) {
    throw new Error('SQLite 影子迁移的来源和输出资料目录必须相互独立。');
  }
  return { sourceProfile, outputProfile };
}

async function legacyRecords(legacy) {
  const entry = await files.lstat(legacy).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!entry) return [];
  if (directory(legacy) !== legacy) throw new Error('旧版记录目录必须位于来源资料目录内。');
  const names = await files.readdir(legacy);
  const records = names.filter(name => name.toLowerCase().endsWith('.bin')).sort();
  if (records.some(name => !recordName.test(name))) throw new Error('旧版记录文件名无效。');
  return records;
}

async function readEncryptedRecord(file) {
  const before = await files.lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size === 0n || before.size > MAX_FILE_BYTES) {
    throw new Error('影子迁移遇到不支持的旧版记录文件。');
  }
  const data = await files.readFile(file);
  const after = await files.lstat(file, { bigint: true });
  if (before.ino !== after.ino || before.dev !== after.dev || before.size !== after.size
    || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || BigInt(data.length) !== before.size) {
    throw new Error('读取期间旧版记录发生变化，请关闭来源程序后重试。');
  }
  return data;
}

function ensureDirectory(target) {
  try { fs.mkdirSync(target, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (directory(target) !== target) throw new Error('影子目录解析到指定输出目录之外。');
  return target;
}

function storeDirectory(outputProfile) {
  const target = ensureDirectory(path.join(outputProfile, 'task-intent-shadow'));
  for (const name of [databaseName, databaseName + '-journal', databaseName + '-wal', databaseName + '-shm', 'report.json']) {
    const file = fs.lstatSync(path.join(target, name), { bigint: true, throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1n)) throw new Error('影子目录中存在不支持的文件。');
  }
  return target;
}

function prepareSchema(db) {
  const { application_id: owner } = db.prepare('PRAGMA application_id').get();
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (owner === applicationId && version === schemaVersion) return;
  if (owner !== 0 || version !== 0 || db.prepare('SELECT name FROM sqlite_schema LIMIT 1').get()) {
    throw new Error('影子数据库与当前迁移格式不兼容。');
  }
  db.exec(`
    PRAGMA application_id = ${applicationId};
    PRAGMA user_version = ${schemaVersion};
    CREATE TABLE task_state (
      record_key TEXT PRIMARY KEY,
      ciphertext BLOB NOT NULL,
      digest TEXT NOT NULL,
      sequence INTEGER NOT NULL CHECK (sequence > 0),
      last_number INTEGER NOT NULL CHECK (last_number >= 0),
      draft_number INTEGER,
      confirmed_number INTEGER,
      office_status TEXT CHECK (office_status IN ('planned', 'prepared', 'committed')),
      has_receipt INTEGER NOT NULL CHECK (has_receipt IN (0, 1))
    ) STRICT;
    CREATE TABLE task_event (
      record_key TEXT NOT NULL REFERENCES task_state(record_key) ON DELETE CASCADE,
      sequence INTEGER NOT NULL CHECK (sequence > 0),
      phase TEXT NOT NULL,
      reason TEXT,
      PRIMARY KEY (record_key, sequence)
    ) STRICT;
  `);
}

async function rebuildTaskIntentShadow(paths, encryption) {
  const { sourceProfile, outputProfile } = resolveTaskIntentShadowPaths(paths.sourceProfile, paths.outputProfile);
  const legacy = path.join(sourceProfile, 'task-intents');
  const names = await legacyRecords(legacy);
  if (names.length && !await encryption.isAsyncEncryptionAvailable()) throw new Error('系统加密不可用，无法核对旧版记录。');
  const output = storeDirectory(outputProfile);
  const db = new DatabaseSync(path.join(output, databaseName));
  const manifest = [];
  const report = { schemaVersion, records: 0, confirmed: 0, drafts: 0, plans: 0, receipts: 0, events: 0 };
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; BEGIN IMMEDIATE');
    try {
      prepareSchema(db);
      db.exec('DELETE FROM task_state');
      const insertState = db.prepare('INSERT INTO task_state VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const insertEvent = db.prepare('INSERT INTO task_event VALUES (?, ?, ?, ?)');
      for (const name of names) {
        const data = await readEncryptedRecord(path.join(legacy, name));
        const state = await decodeTaskIntentState(encryption, data);
        const recordKey = name.slice(0, -4);
        if (typeof state.identity !== 'string' || hash(state.identity) !== recordKey) {
          throw new Error('旧版记录身份与来源文件名不一致。');
        }
        const digest = hash(data);
        const plan = state.officePlan;
        const hasReceipt = Number(['prepared', 'committed'].includes(plan?.status));
        insertState.run(recordKey, data, digest, state.sequence, state.lastNumber, state.draft?.number ?? null,
          state.confirmed?.number ?? null, plan?.status ?? null, hasReceipt);
        for (const event of plan?.execution?.events || []) {
          insertEvent.run(recordKey, event.sequence, event.phase, event.reason ?? null);
          report.events += 1;
        }
        report.records += 1;
        report.confirmed += Number(Boolean(state.confirmed));
        report.drafts += Number(Boolean(state.draft));
        report.plans += Number(Boolean(plan));
        report.receipts += hasReceipt;
        manifest.push([recordKey, digest]);
      }

      const currentNames = await legacyRecords(legacy);
      if (JSON.stringify(names) !== JSON.stringify(currentNames)) {
        throw new Error('影子迁移期间旧版记录清单发生变化，请关闭来源程序后重试。');
      }
      for (const [key, digest] of manifest) {
        if (hash(await readEncryptedRecord(path.join(legacy, key + '.bin'))) !== digest) {
          throw new Error('影子迁移期间旧版记录摘要发生变化，请关闭来源程序后重试。');
        }
      }

      report.snapshotSha256 = hash(JSON.stringify(manifest));
      const projected = [];
      for (const row of db.prepare('SELECT record_key, ciphertext, digest FROM task_state ORDER BY record_key').iterate()) {
        if (hash(row.ciphertext) !== row.digest) throw new Error('影子数据库密文摘要核对失败。');
        projected.push([row.record_key, row.digest]);
      }
      if (hash(JSON.stringify(projected)) !== report.snapshotSha256
        || db.prepare('SELECT count(*) AS n FROM task_event').get().n !== report.events
        || db.prepare('PRAGMA foreign_key_check').get()
        || db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') {
        throw new Error('SQLite 影子迁移核对失败。');
      }
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
    report.sqliteVersion = db.prepare('SELECT sqlite_version() AS version').get().version;
  } finally {
    db.close();
  }
  await atomicWrite(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

const workerSwitch = 'scodex-task-intent-shadow-worker';
const scratchPrefix = 'shadow-';
const localStateName = 'Local State';
const maxLocalStateBytes = 1024 * 1024;

async function readWindowsProfileKey(source) {
  const file = path.join(source, localStateName);
  const metadata = await files.lstat(file);
  if (!metadata.isFile() || metadata.size > maxLocalStateBytes) {
    throw new Error('来源资料的 Electron 加密配置无效。');
  }
  let key;
  try { key = JSON.parse(await files.readFile(file, 'utf8')).os_crypt?.encrypted_key; }
  catch (error) { throw new Error('无法读取来源资料的 Electron 加密配置。', { cause: error }); }
  if (typeof key !== 'string' || Buffer.from(key, 'base64').subarray(0, 5).toString('ascii') !== 'DPAPI') {
    throw new Error('缺少来源资料的 Windows 系统保护加密配置。');
  }
  return key;
}

function workerDirectory(runtime, target) {
  const resolved = directory(target);
  if (path.dirname(resolved) !== runtime || !path.basename(resolved).startsWith(scratchPrefix)) {
    throw new Error('迁移进程需要本次创建的临时资料目录。');
  }
  return resolved;
}

async function rebuildInWindowsProfile(app, paths, runtime) {
  const key = await readWindowsProfileKey(paths.sourceProfile);
  const profile = workerDirectory(runtime, await files.mkdtemp(path.join(runtime, scratchPrefix)));
  try {
    await files.writeFile(path.join(profile, localStateName), JSON.stringify({ os_crypt: { encrypted_key: key } }), {
      flag: 'wx', mode: 0o600,
    });
    const child = spawn(process.execPath, [
      ...(app.isPackaged ? [] : [app.getAppPath()]),
      '--user-data-dir=' + profile,
      '--scodex-task-intent-shadow=' + paths.sourceProfile,
      '--' + workerSwitch + '=' + paths.outputProfile,
      '--disable-background-networking', '--disable-gpu',
    ], { windowsHide: true, stdio: 'inherit' });
    const [code] = await once(child, 'close');
    if (code !== 0) throw new Error('旧版加密记录校验失败，请确认来源资料可以在本机旧版程序中读取。');
  } finally {
    await files.rm(workerDirectory(runtime, profile), { recursive: true, maxRetries: 3, retryDelay: 100 });
  }
}

async function launchTaskIntentShadow(app, encryption) {
  let paths, worker, runtime;
  try {
    const { profile, background } = readLaunchOptions(process.argv);
    if (!profile || background) throw new Error('SQLite 影子迁移需要明确指向独立输出资料目录。');
    worker = app.commandLine.hasSwitch(workerSwitch);
    paths = resolveTaskIntentShadowPaths(app.commandLine.getSwitchValue('scodex-task-intent-shadow'),
      worker ? app.commandLine.getSwitchValue(workerSwitch) : profile);
    runtime = ensureDirectory(path.join(storeDirectory(paths.outputProfile), 'runtime'));
    const appProfile = worker ? workerDirectory(runtime, profile) : runtime;
    app.setPath('userData', appProfile);
    app.setPath('sessionData', appProfile);
    if (!app.requestSingleInstanceLock()) throw new Error('相同输出目录的迁移正在运行。');
  } catch (error) {
    console.error(error.message);
    app.exit(2);
    return;
  }

  try {
    await app.whenReady();
    const names = await legacyRecords(path.join(paths.sourceProfile, 'task-intents'));
    if (process.platform === 'win32' && !worker && names.length) await rebuildInWindowsProfile(app, paths, runtime);
    else await rebuildTaskIntentShadow(paths, encryption);
    app.exit(0);
  } catch (error) {
    console.error('SQLite 影子迁移失败：' + error.message);
    app.exit(1);
  }
}

module.exports = { launchTaskIntentShadow, resolveTaskIntentShadowPaths, rebuildTaskIntentShadow };
