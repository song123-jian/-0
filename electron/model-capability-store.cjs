const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { capabilityKey, normalizeCapability, modelCapability } = require('./model-capabilities.cjs');
function createModelCapabilityStore(file, { onChanged = () => {} } = {}) {
  let records = {}, queue = Promise.resolve(), saveError;
  return {
    async load() {
      try {
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        records = Object.fromEntries(Object.entries(saved).flatMap(([key, value]) => {
          let identity; try { identity = JSON.parse(key); } catch { return []; }
          const clean = normalizeCapability(value);
          return Array.isArray(identity) && identity.length === 2 && identity.every(v => typeof v === 'string') && clean ? [[key, clean]] : [];
        }));
      } catch (error) { if (error.code !== 'ENOENT') throw new Error('模型能力记录无法读取，原文件已保留。'); }
    },
    get(endpoint, model) { return modelCapability(endpoint, model, records); },
    snapshot() { return structuredClone(records); },
    record(endpoint, model, capability) {
      const clean = normalizeCapability(capability); if (!clean) return;
      const key = capabilityKey(endpoint, model);
      if (JSON.stringify(records[key]) === JSON.stringify(clean)) return;
      records = { ...records, [key]: clean }; const snapshot = JSON.stringify(records, null, 2) + '\n';
      queue = queue.then(async () => {
        const temporary = file + '.' + crypto.randomUUID() + '.tmp';
        await fs.mkdir(path.dirname(file), { recursive: true });
        try { await fs.writeFile(temporary, snapshot, { flag: 'wx' }); await fs.rename(temporary, file); saveError = null; }
        finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
      }).catch(error => { saveError = error; });
      onChanged(this.snapshot());
    },
    async flush() { await queue; if (saveError) throw new Error('模型能力记录尚未保存，请检查本地文件权限。'); },
  };
}
module.exports = { createModelCapabilityStore };
