import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const review = require('../electron/model-review.cjs');
const candidates = ['main', 'explorer', 'advisor'].map(id => ({ id, text: id + ' proposal' }));
const scores = value => Object.fromEntries(Object.keys(review.CRITERIA).map(key => [key, value]));
function candidateReview(proposalId, rating) {
  const reviewer = proposalId === 'main' ? 'explorer' : 'main';
  return review.parseCandidateReview(JSON.stringify({ evaluations: [{ proposalId,
    scores: typeof rating === 'number' ? scores(rating) : rating, critique: reviewer + ' evidence' }] }), reviewer, proposalId);
}

test('candidate ranking maps ratings to the proposal and keeps every qualified plan', () => {
  const ranked = review.rankCandidates(candidates, [
    candidateReview('main', 8),
    candidateReview('explorer', 9),
    candidateReview('advisor', 10),
  ]);
  assert.equal(ranked.status, 'approved');
  assert.equal(ranked.candidates.find(item => item.id === 'main').score, 80);
  assert.equal(ranked.candidates.find(item => item.id === 'explorer').score, 90);
  assert.equal(ranked.candidates.find(item => item.id === 'advisor').score, 100);
  assert.equal(ranked.eliminatedId, null);
  assert.equal(ranked.scoring, 'independent');
  assert.equal(ranked.baseId, 'advisor');
  assert.deepEqual(ranked.mergeCandidateIds, ['explorer']);
  assert.deepEqual(ranked.approvedIds, ['advisor', 'explorer']);
});

test('review accepts only the assigned proposal and rejects self scoring', () => {
  const input = { evaluations: [{ proposalId: 'main', scores: scores(10), critique: 'evidence' }] };
  assert.throws(() => review.parseCandidateReview(JSON.stringify(input), 'main', 'main'), /不同/);
  assert.throws(() => review.parseCandidateReview(JSON.stringify(input), 'explorer', 'advisor'), /对应指定候选/);
  assert.throws(() => review.parseCandidateReview(JSON.stringify({ evaluations: [input.evaluations[0], input.evaluations[0]] }), 'explorer', 'main'), /只包含/);
  const partial = review.rankCandidates(candidates, [candidateReview('main', 10), candidateReview('advisor', 10)]);
  assert.deepEqual(partial.approvedIds, ['main', 'advisor']);
  assert.equal(partial.candidates.find(item => item.id === 'explorer').eligible, false);
  assert.equal(partial.candidates.find(item => item.id === 'explorer').score, null);
  const weakConsistency = { ...scores(10), consistency: 8 };
  const result = review.rankCandidates(candidates, [
    candidateReview('main', weakConsistency),
    candidateReview('explorer', 10),
    candidateReview('advisor', 10),
  ]);
  assert.equal(result.candidates.find(item => item.id === 'main').criteriaScores.consistency, 8);
  assert.equal(result.candidates.find(item => item.id === 'main').eligible, false);
  assert.throws(() => review.parseCandidateReview(JSON.stringify({ evaluations: [
    { proposalId: 'main', scores: { ...scores(10), risk: 11 }, critique: 'bad' },
  ] }), 'explorer', 'main'), /0 到 10/);
  const messages = review.candidateReviewMessagesForRole('explorer', '目标', candidates[0]);
  assert.match(messages[1].content, /main proposal/);
  assert.doesNotMatch(messages[1].content, /explorer proposal/);
});

test('implementation review requires both named reviewers, high scores and no blocker', () => {
  const ready = role => review.parseImplementationReview(JSON.stringify({ scores: scores(10), summary: '差异与方案一致', findings: [] }), role);
  assert.equal(review.evaluateImplementationReviews([ready('explorer')]).status, 'untested');
  assert.equal(review.evaluateImplementationReviews([ready('explorer'), ready('advisor')]).status, 'approved');
  const low = review.parseImplementationReview(JSON.stringify({ scores: { ...scores(10), correctness: 8 }, summary: '发现错误', findings: [] }), 'explorer');
  assert.equal(review.evaluateImplementationReviews([low, ready('advisor')]).status, 'revise');
  const blocker = review.parseImplementationReview(JSON.stringify({ scores: scores(10), summary: '存在阻断', findings: [{ issueId: 'syntax', fragmentId: 'main', file: 'electron/main.cjs', line: 3, severity: 'blocker', finding: '引用错误', correction: '补齐引用' }] }), 'explorer');
  assert.equal(review.evaluateImplementationReviews([blocker, ready('advisor')]).status, 'revise');
});

test('sub-threshold weighted scores never round up into admission', () => {
  const below = { correctness: 9, consistency: 9, evidence: 8, constraints: 10, verifiability: 9, risk: 9 };
  assert.equal(review.weightedScore(below), 89.5);
  const ranked = review.rankCandidates(candidates, candidates.map(candidate => candidateReview(candidate.id, below)));
  assert.equal(ranked.status, 'blocked');
  const missing = review.rankCandidates(candidates, []);
  assert.equal(missing.status, 'blocked');
  assert.deepEqual(missing.approvedIds, []);
  assert.ok(missing.candidates.every(candidate => candidate.score === null));
});

test('a six-route ranking never transfers a score to a different candidate', () => {
  const items = review.ROLES.map(id => ({ id, text: id + ' plan' }));
  const assigned = review.candidateReviewAssignments(items);
  assert.ok(assigned.every(item => item.proposalId !== item.reviewer));
  const evaluations = assigned.map(({ proposalId, reviewer }) => review.parseCandidateReview(JSON.stringify({ evaluations: [{ proposalId, scores: scores(proposalId === 'mode6' ? 8 : proposalId === 'mode4' ? 10 : 9), critique: '具体步骤和证据' }] }), reviewer, proposalId));
  const ranked = review.rankCandidates(items, evaluations);
  assert.equal(ranked.eliminatedId, null);
  assert.equal(ranked.candidates.find(item => item.id === 'mode6').eligible, false);
  assert.equal(ranked.candidates.find(item => item.id === 'mode4').score, 100);
  assert.equal(ranked.candidates.find(item => item.id === 'mode5').score, 90);
});

test('one candidate proceeds without invented scores', () => {
  const ranked = review.rankCandidates([candidates[0]], []);
  assert.equal(ranked.scoring, 'single');
  assert.equal(ranked.candidates[0].score, null);
  assert.deepEqual(ranked.approvedIds, ['main']);
  const assigned = review.rankCandidates([candidates[0]], [], { requireReview: true });
  assert.equal(assigned.status, 'blocked');
  assert.equal(assigned.candidates[0].score, null);
  assert.deepEqual(review.candidateReviewAssignments([candidates[0]], ['main']), [{ proposalId: 'main', reviewer: null }]);
});
