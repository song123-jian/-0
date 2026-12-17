import assert from 'node:assert/strict';
import test from 'node:test';
import research from '../electron/research-project.cjs';

const { normalizeResearchPlan, readPublicResearchPage, verifyResearchReport } = research;
const plan = { question: '查看资料', plan: '确认来源', localIds: [], urls: ['https://example.org/notes'] };

test('research only accepts the public HTTPS pages specified during plan review', async () => {
  assert.deepEqual(normalizeResearchPlan({ ...plan, urls: ['https://example.org/notes#first', ...plan.urls] }), plan);
  for (const url of ['http://example.org/', 'https://127.0.0.1/', 'https://[::1]/', 'https://hello:password@example.org/', 'https://example.org:8080/']) {
    assert.throws(() => normalizeResearchPlan({ ...plan, urls: [url] }), /HTTPS/);
  }
  let authorized = false;
  await assert.rejects(readPublicResearchPage('https://example.org/', {
    hosts: new Set(['different.example.org']),
    authorize: () => { authorized = true; },
    signal: new AbortController().signal,
  }), /未授权/);
  assert.equal(authorized, false);
});

test('research findings require exact quotes in actual readable sources', () => {
  const sources = [
    { id: 'S1', status: 'read', text: 'A valid source quotation.' },
    { id: 'S2', status: 'unavailable', text: 'A valid source quotation.' },
  ];
  const finding = { text: '已核对的说明', citations: [{ id: 'S1', quote: 'valid source quotation' }] };
  assert.deepEqual(verifyResearchReport(JSON.stringify({ findings: [finding] }), sources), [finding]);
  for (const citations of [[], [{ id: 'S2', quote: 'valid source quotation' }],
    [{ id: 'S1', quote: 'invented source' }], [{ id: 'S3', quote: 'valid source quotation' }]]) {
    assert.throws(() => verifyResearchReport(JSON.stringify({ findings: [{ ...finding, citations }] }), sources), /来源|引文/);
  }
});
