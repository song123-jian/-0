import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTaskResults, taskChangeIds } from '../src/lib/task-results.js';

const report = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';
const project = 'D:/Workspace/Office';
const operation = (name, path, status = 'succeeded') => ({ name, path, status });
const assistant = (operations = [], id) => ({ role: 'assistant', operations, ...(id && { fileChanges: { id } }) });
const file = (path, kind) => ({ path, kind });

test('a turn filter returns only current, declared artifacts, including no-op and revoked outcomes', () => {
  const earlier = { ...assistant([operation('write_file', 'old.md')]), id: 'old' };
  const current = { ...assistant([operation('write_file', 'report.md'), operation('write_file', 'temp.md')], report),
    id: 'current', delivery: { artifacts: [{ path: 'report.md', size: 5, mtimeMs: 1 }] } };
  const messages = [earlier, current];
  const options = { turnId: current.id };
  assert.deepEqual(collectTaskResults(messages, new Map(), project, options).map(item => item.name), ['report.md']);
  assert.deepEqual(collectTaskResults(messages, new Map([[report, { undone: true }]]), project, options), []);
  assert.deepEqual(collectTaskResults(messages, new Map(), project, { turnId: 'missing' }), []);
  assert.deepEqual(collectTaskResults(messages, new Map(), project).map(item => item.name), ['temp.md', 'report.md', 'old.md']);
});

test('only recorded writes become file results, without duplicate Windows paths', () => {
  const messages = [
    { role: 'user', operations: [operation('write_file', 'input.md')] },
    { ...assistant([operation('read_file', 'source.xlsx'), operation('artifact_write', 'brief.docx', 'failed')]), content: '引用不存在的文件 missing.pdf' },
    assistant([operation('write_file', 'drafts/总结.md'), operation('image_edit', 'picture.png', 'running')]),
    assistant([operation('artifact_patch', 'd:\\workspace\\Office\\Drafts\\总结.md'), operation('spreadsheet_edit', 'data.xlsx')]),
  ];
  assert.deepEqual(collectTaskResults(messages, new Map(), project).map(({ relative, kind }) => [relative, kind]), [
    ['data.xlsx', 'written'], ['Drafts/总结.md', 'written'],
  ]);
});

test('change records include command results, apply later deletions and respect undo', () => {
  const messages = [assistant([operation('write_file', 'summary.txt')], report), assistant([operation('artifact_write', 'temp.pptx')], second)];
  const summaries = new Map([[report, { files: [file('summary.txt', 'added'), file('from-command.csv', 'added')] }],
    [second, { files: [file('temp.pptx', 'added'), file('summary.txt', 'deleted'), file('from-command.csv', 'modified')] }]]);
  const listed = () => collectTaskResults(messages, summaries, project).map(({ name, kind }) => [name, kind]);
  assert.deepEqual(listed(), [['from-command.csv', 'modified'], ['temp.pptx', 'added']]);
  summaries.set(second, { ...summaries.get(second), undone: true });
  assert.deepEqual(listed(), [['from-command.csv', 'added'], ['summary.txt', 'added']]);
});

test('result paths cannot escape the task workspace or target Windows devices or streams', () => {
  const outside = ['D:/Workspace/Office-other/boundary.txt', 'C:/tmp/file.txt', '../secret.txt', 'a/../b.txt', 'D:relative.txt', '/tmp/file.txt',
    'result.xlsx:alternate', '//server/share/result.txt', 'bad\nfile.txt', 'aux.txt', 'folder./result.txt'];
  const messages = [assistant([...outside.map(path => operation('write_file', path)), operation('write_file', './nested/valid report.docx')], report)];
  const summaries = new Map([[report, { files: [file('../secret.txt', 'added')] }]]);
  assert.deepEqual(collectTaskResults(messages, summaries, project).map(({ relative }) => relative), ['nested/valid report.docx']);
});

test('only settled records are loaded and successful writes in a running reply can be viewed', () => {
  const messages = [assistant([], report), assistant([], report), assistant([], 'invalid'),
    { ...assistant([operation('write_file', 'ready.txt')], second), pending: true }];
  assert.deepEqual(taskChangeIds(messages), [report]);
  const stale = new Map([[second, { files: [file('not-ready.txt', 'added')] }]]);
  assert.deepEqual(collectTaskResults(messages, stale, '/office').map(({ path }) => path), ['/office/ready.txt']);
});
