import test from 'node:test';
import assert from 'node:assert/strict';
import summary from '../electron/task-file-summary.cjs';
const { fileCategory, summarizeTaskFiles } = summary;
test('source, tests, generated output and unknown files use one exclusive classification', () => {
  for (const [file, category] of [['src/app.jsx','source'], ['tests/app.test.mjs','test'], ['src/app.test.ts','test'],
    ['release/verification/test.log','generated'], ['dist/assets/app.js','generated'], ['build/builder.cjs','source'],
    ['docs/说明.md','documentation'], ['unknown.bin','other']]) assert.equal(fileCategory(file), category);
  const files = ['src/app.jsx','tests/app.test.mjs','dist/app.js','docs/说明.md','unknown.bin','src/app.jsx'].map(path => ({path}));
  assert.deepEqual(summarizeTaskFiles(files, false), { total:5, source:1, test:1, generated:1, temporary:0, documentation:1, other:1, complete:false });
});
