const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { atomicWrite } = require('./atomic-file.cjs');

function createProjectSources(file) {
  let queue = Promise.resolve();
  async function read() {
    try {
      const entries = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!Array.isArray(entries) || entries.some(item => !item || typeof item.projectId !== 'string'
        || !/^[a-f0-9-]{36}$/i.test(item.id) || typeof item.relative !== 'string' || !item.relative
        || !/^[a-f0-9]{64}$/i.test(item.hash) || !['file', 'result'].includes(item.kind) || typeof item.enabled !== 'boolean')) {
        throw Error('项目资料记录格式无效，原文件已保留。');
      }
      return entries;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  function mutate(projectId, guard, update) {
    const result = queue.then(async () => {
      const entries = await read();
      const scoped = entries.filter(item => item.projectId === projectId);
      const revised = update(scoped);
      await guard();
      await atomicWrite(file, JSON.stringify([...entries.filter(item => item.projectId !== projectId), ...revised], null, 2));
      return revised;
    });
    queue = result.catch(() => {});
    return result;
  }
  const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
  return {
    async list(projectId) {
      await queue;
      return (await read()).filter(item => item.projectId === projectId);
    },
    add(projectId, guard, { relative, hash, kind }) {
      return mutate(projectId, guard, entries => {
        const previous = entries.find(item => pathKey(item.relative) === pathKey(relative));
        if (!previous && entries.length >= 200) throw Error('当前项目已保存 200 份资料，请先移除不需要的资料。');
        const id = previous?.id || randomUUID();
        if (previous?.kind === 'result' && previous.hash === hash) kind = 'result';
        return [{ id, projectId, relative, hash, kind, enabled: true }, ...entries.filter(item => item !== previous)];
      });
    },
    update(projectId, guard, { id, enabled, remove }) {
      return mutate(projectId, guard, entries => {
        if (!entries.some(item => item.id === id)) throw Error('项目资料已移除或不属于当前项目。');
        if (remove === true) return entries.filter(item => item.id !== id);
        if (typeof enabled !== 'boolean') throw Error('项目资料状态无效。');
        return entries.map(item => item.id === id ? { ...item, enabled } : item);
      });
    },
  };
}

module.exports = { createProjectSources };
