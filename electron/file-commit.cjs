const path = require('node:path');
const { observeCommit } = require('./task-file-changes.cjs');
const committing = new Set();

// Hash validation and replacement form one commit across all model toolboxes.
// This covers Scodex model writes; it does not lock out external applications.
async function withFileCommits(targets, commit) {
  const keys = targets.map(target => {
    const absolute = path.resolve(target);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  });
  if (keys.some(key => committing.has(key))) throw new Error('另一个任务正在保存此文件，请重新读取后再修改。');
  keys.forEach(key => committing.add(key));
  try { return await commit(); }
  finally { keys.forEach(key => committing.delete(key)); }
}
async function withFileCommit(target, commit) {
  const absolute = path.resolve(target);
  return withFileCommits([absolute], () => observeCommit(absolute, commit));
}
module.exports = { withFileCommit, withFileCommits };
