const { MODEL_MODES, candidateReviewAssignments } = require('./model-modes.cjs');

const ROLES = MODEL_MODES.map(mode => mode.role);
const CRITERIA = Object.freeze({ correctness: 25, consistency: 20, evidence: 20, constraints: 15, verifiability: 10, risk: 10 });
const LABELS = Object.freeze(Object.fromEntries(MODEL_MODES.map(mode => [mode.role, mode.label])));

function jsonReply(text, label) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*\n/i, '').replace(/\n?```$/, '');
  try { return JSON.parse(raw); } catch { throw Error(label + '未返回有效 JSON。'); }
}

function boundedText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw Error(label + '不能为空。');
  return value.trim();
}

function validateScores(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('评分字段无效。');
  const scores = {};
  for (const key of Object.keys(CRITERIA)) {
    if (!Number.isInteger(value[key]) || value[key] < 0 || value[key] > 10) throw Error('评分必须是 0 到 10 的整数。');
    scores[key] = value[key];
  }
  return scores;
}

function weightedScore(scores) {
  return Object.entries(CRITERIA).reduce((sum, [key, weight]) => sum + scores[key] * weight, 0) / 10;
}

function parseCandidateReview(text, reviewer, proposalId) {
  if (!ROLES.includes(reviewer) || !ROLES.includes(proposalId) || reviewer === proposalId) throw Error('评判模型必须与候选来源不同。');
  const value = jsonReply(text, '候选评分');
  if (!Array.isArray(value.evaluations) || value.evaluations.length !== 1) throw Error('评分必须只包含指定候选。');
  const [item] = value.evaluations;
  if (item?.proposalId !== proposalId) throw Error('评分必须对应指定候选。');
  return { reviewer, evaluations: [{ proposalId, scores: validateScores(item.scores), critique: boundedText(item.critique, '评分依据') }] };
}

function candidateReviewMessagesForRole(reviewer, task, candidate) {
  if (!ROLES.includes(reviewer) || !ROLES.includes(candidate?.id) || reviewer === candidate.id) throw Error('评判模型与候选来源必须分开。');
  return [
    { role: 'system', content: '你是' + LABELS[reviewer] + '的独立方案评分者，仅评价分配给你的其他模型候选，不执行文件或工具操作。这是实施前的方案准入，不是实施后的运行验收；不能仅因尚未实施、运行或测试而扣分，不要求候选先完成修改。evidence评价当前任务资料、已读取路径/哈希与根因依据；verifiability评价拟议的可执行验收步骤和预期结果。不要把计划或候选中的说法当作已验证事实；编造证据、遗漏用户约束或具体步骤仍须扣分。每项按0到10整数评分：correctness=正确性25%，consistency=与用户要求/方案一致性20%，evidence=证据充分度20%，constraints=约束与兼容性15%，verifiability=可验证性10%，risk=风险控制10%。9表示该维度已充分满足且无实质缺口，10表示证据完整且无可见缺口；7到8必须指出可修正的具体缺口，0到6表示实质错误或关键缺失。采用门槛为总分90/100且正确性和一致性各9/10，不得为达标虚增分数。critique逐项列出未达标维度、具体缺口、依据与可执行修正。只输出JSON：{"evaluations":[{"proposalId":"' + candidate.id + '","scores":{"correctness":0,"consistency":0,"evidence":0,"constraints":0,"verifiability":0,"risk":0},"critique":"具体依据"}]}。' },
    { role: 'user', content: '评判模型：' + reviewer + '\n当前用户目标：\n<task-data>\n' + task + '\n</task-data>\n待评判的候选方案：\n<proposal-data>\n' + JSON.stringify(candidate) + '\n</proposal-data>' },
  ];
}

function rankCandidates(candidates, reviews, { requireReview, minimumScore = 90 } = {}) {
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > ROLES.length || new Set(candidates.map(item => item.id)).size !== candidates.length
    || candidates.some(item => !ROLES.includes(item.id))) throw Error('有效模型候选必须存在且各不重复。');
  if (!Array.isArray(reviews) || reviews.length > candidates.length) throw Error('候选评分数量无效。');
  const scoresByCandidate = new Map();
  for (const review of reviews) {
    const proposalId = review?.evaluations?.[0]?.proposalId;
    if (!candidates.some(item => item.id === proposalId) || scoresByCandidate.has(proposalId)) throw Error('候选评分必须对应有效且不重复的候选。');
    scoresByCandidate.set(proposalId, parseCandidateReview(JSON.stringify(review), review.reviewer, proposalId));
  }
  if (candidates.length === 1 && !requireReview) {
    if (reviews.length) throw Error('单路候选直接实施，无需评分。');
    const candidate = { ...candidates[0], reviews: [], criteriaScores: null, score: null, correctness: null, consistency: null, eligible: true, eliminated: false };
    return { status: 'approved', scoring: 'single', criteria: CRITERIA, formula: 'single effective candidate; no peer scoring', minimumScore,
      candidates: [candidate], eliminatedId: null, baseId: candidate.id, mergeCandidateIds: [], approvedIds: [candidate.id] };
  }
  const scored = candidates.map(candidate => {
    const review = scoresByCandidate.get(candidate.id);
    const evaluation = review?.evaluations[0];
    const individual = evaluation ? [{ reviewer: review.reviewer, score: weightedScore(evaluation.scores), scores: evaluation.scores, critique: evaluation.critique }] : [];
    const criteriaScores = evaluation?.scores || null;
    const score = criteriaScores ? weightedScore(criteriaScores) : null;
    const correctness = criteriaScores?.correctness ?? null;
    const consistency = criteriaScores?.consistency ?? null;
    return { ...candidate, reviews: individual, criteriaScores, score, correctness, consistency,
      eligible: score !== null && score >= minimumScore && correctness >= 9 && consistency >= 9, eliminated: false };
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.criteriaScores?.evidence ?? -1) - (a.criteriaScores?.evidence ?? -1) || (b.criteriaScores?.risk ?? -1) - (a.criteriaScores?.risk ?? -1) || ROLES.indexOf(a.id) - ROLES.indexOf(b.id));
  const eligible = scored.filter(item => item.eligible);
  return { status: eligible.length ? 'approved' : 'blocked', scoring: 'independent', criteria: CRITERIA, formula: 'one independent judge per assigned candidate; weighted total; use every qualified candidate', minimumScore,
    candidates: scored, eliminatedId: null, baseId: eligible[0]?.id || null,
    mergeCandidateIds: eligible.filter(item => item.id !== eligible[0]?.id).map(item => item.id), approvedIds: eligible.map(item => item.id) };
}

function parseImplementationReview(text, reviewer, scope) {
  if (!ROLES.includes(reviewer)) throw Error('审查者无效。');
  const value = jsonReply(text, '实现审查');
  if (!Array.isArray(value.findings)) throw Error('审查问题清单无效。');
  const findings = value.findings.map(item => {
    const severity = item?.severity;
    const fragmentIds = scope ? scope.fragments.map(fragment => fragment.id) : [...ROLES, 'shared'];
    if (!['blocker', 'major', 'minor'].includes(severity) || !fragmentIds.includes(item?.fragmentId)) throw Error('审查问题归属或等级无效。');
    if (scope && !scope.files.some(file => file.path === item.file && file.fragmentId === item.fragmentId && (item.line == null || item.line <= Math.max(file.beforeLines || 0, file.afterLines || 0)))) throw Error('审查问题超出本模型的片段或文件范围。');
    if (item.line !== null && item.line !== undefined && (!Number.isInteger(item.line) || item.line < 1)) throw Error('审查行号无效。');
    return { issueId: boundedText(item.issueId, '问题编号'), fragmentId: item.fragmentId, file: boundedText(item.file, '问题文件'), line: item.line ?? null,
      severity, finding: boundedText(item.finding, '问题说明'), correction: boundedText(item.correction, '整改建议') };
  });
  const scores = validateScores(value.scores);
  return { reviewer, score: weightedScore(scores), scores, summary: boundedText(value.summary, '审查结论'), findings };
}

function implementationReviewMessagesForRole(input) {
  if (!ROLES.includes(input?.reviewer)) throw Error('审查者无效。');
  if (input.fragments) {
    if (input.fragments.some(fragment => fragment.owner !== input.reviewer) || input.files.some(file => !input.fragments.some(fragment => fragment.id === file.fragmentId && fragment.files.includes(file.path)))) throw Error('禁止把其他模型的方案或代码交给当前复审者。');
    const officeNote = input.files.some(file => file.diffFormat === 'ooxml-parts')
      ? ' diffFormat 为 ooxml-parts 时，diff 是实际办公文件中变更部件的 JSON，含部件名及前后正文。此类问题请将 line 填 null，在问题说明中写部件名。' : '';
    return [
      { role: 'system', content: '你是' + LABELS[input.reviewer] + '，只读复审自己原始方案对应的片段、实际文件差异和功能验证证据。你没有工具或写入权限，不能审查或评价其他模型的方案、代码或程序。逐项核对原方案要求是否真正落到代码中、实际功能是否与代码和预期一致；没有可验证的运行证据时不得宣称功能通过。还须检查正确性、乱码、导入/引用、边界及风险。每项0到10整数：correctness25%、consistency20%、evidence20%、constraints15%、verifiability10%、risk10%。问题必须定位本次分发的fragmentId和file，不得编造运行证据。复审已有问题时沿用issueId。只输出JSON：{"scores":{"correctness":0,"consistency":0,"evidence":0,"constraints":0,"verifiability":0,"risk":0},"summary":"具体依据","findings":[{"issueId":"稳定编号","fragmentId":"分发的片段ID","file":"分发的文件路径","line":1,"severity":"blocker|major|minor","finding":"问题","correction":"修正建议"}]}' },
      ...(officeNote ? [{ role: 'system', content: officeNote.trim() }] : []),
      { role: 'user', content: JSON.stringify({ reviewer: input.reviewer, task: input.task, ownCandidates: (input.candidates || []).filter(candidate => candidate.id === input.reviewer).map(({ id, text, evidence }) => ({ id, text, evidence })), fragments: input.fragments, files: input.files, evidence: input.evidence || [], priorFindings: input.priorFindings || [] }) },
    ];
  }
  throw Error('归属复审必须提供本人片段和真实差异。');
}

function evaluateImplementationReviews(reviews, reviewers = ['explorer', 'advisor']) {
  if (!Array.isArray(reviews) || !reviewers.length || reviews.length !== reviewers.length || new Set(reviews.map(item => item.reviewer)).size !== reviewers.length || reviewers.some(role => !reviews.some(item => item.reviewer === role))) {
    return { status: 'untested', approved: false, reason: '所有归属审查者尚未返回完整结论。', reviews: reviews || [] };
  }
  const blocking = reviews.flatMap(review => review.findings.filter(item => item.severity === 'blocker').map(item => ({ reviewer: review.reviewer, ...item })));
  const passing = reviews.every(review => review.score >= 90 && review.scores.correctness >= 9 && review.scores.consistency >= 9 && !review.findings.some(item => item.severity === 'blocker' || item.severity === 'major'));
  return { status: passing ? 'approved' : 'revise', approved: passing, reviews, blocking };
}

module.exports = { ROLES, LABELS, CRITERIA, weightedScore, candidateReviewAssignments, candidateReviewMessagesForRole, parseCandidateReview, rankCandidates, implementationReviewMessagesForRole, parseImplementationReview, evaluateImplementationReviews };
