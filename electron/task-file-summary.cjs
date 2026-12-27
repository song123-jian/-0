'use strict';
const FILE_CATEGORIES = Object.freeze({ source: '源码', test: '测试', generated: '生成物', temporary: '临时项', documentation: '文档', other: '其他' });
function fileCategory(value) {
  const file = String(value || '').replaceAll('\\', '/').replace(/^\.\//u, '');
  if (/(?:^|\/)(?:\.build|\.tmp|tmp|temp|venv|\.venv|virtualenv|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.nox)(?:\/|$)/iu.test(file)) return 'temporary';
  if (/(?:^|\/)(?:dist|release|out|coverage|node_modules|tmp|temp|\.cache|__pycache__)(?:\/|$)|\.(?:map|exe|dll|asar|pyc|pdb)$/iu.test(file)) return 'generated';
  if (/(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/iu.test(file)) return 'test';
  if (/\.(?:md|mdx|rst|txt|pdf|docx)$/iu.test(file)) return 'documentation';
  if (/\.(?:[cm]?[jt]sx?|css|s[ac]ss|html|json|toml|ya?ml|py|rs|go|java|kt|c|cpp|h|cs|ps1|sh)$/iu.test(file)) return 'source';
  return 'other';
}
function summarizeTaskFiles(files = [], complete = true) {
  const unique = new Map();
  for (const file of files) if (typeof file?.path === 'string' && file.path) unique.set(file.path.replaceAll('\\', '/').replace(/^\.\//u, ''), file);
  const counts = { total: unique.size, source: 0, test: 0, generated: 0, temporary: 0, documentation: 0, other: 0, complete: complete === true };
  for (const [file] of unique) counts[fileCategory(file)]++;
  return counts;
}
module.exports = { FILE_CATEGORIES, fileCategory, summarizeTaskFiles };
