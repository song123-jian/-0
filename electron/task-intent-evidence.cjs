'use strict';

const quotedText = /\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\r\n]*\x60|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|《[^》]*》|"[^"\r\n]*"|^[ \t]*>[^\r\n]*/gmu;
const constraintLabel = /^(?:硬(?:性)?要求|硬(?:性)?约束|约束|限制)\s*[:：]\s*/u;
const hardConstraint = /^(?:(?:数据|结果|交付结果)\s*)?(?:必须|务必|不得|保留|(?:只|仅)(?:统计|列|包含|纳入|分析|使用|保留|处理|汇总)|不(?:列|包含|披露|修改|统计|使用|发送|删除))\s*\S/u;
const conditional = /例如|示例|假如|如果|若要|可选|用于对照|分别/u;
const month = '(?:1[0-2]|0?[1-9]|十[一二]?|[一二三四五六七八九])\\s*月';
const operation = '(?:包含|纳入|统计|汇总|分析|使用|覆盖)';
const dataSuffix = '(?:份)?(?:的)?(?:数据|记录|订单)?[.]?$';
const onlyMonth = new RegExp('^(?:数据\\s*)?(?:必须\\s*)?(?:只|仅)(?:能|可)?\\s*' + operation + '\\s*(' + month + ')' + dataSuffix, 'u');
const alsoMonth = new RegExp('^(?:同时|并且|还|也)?\\s*(?:必须|务必)\\s*' + operation + '\\s*(' + month + ')' + dataSuffix, 'u');
const monthPair = new RegExp('(' + month + ')\\s*(?:和|与|及|、)\\s*(' + month + ')', 'u');
const recentSingle = /最近(?:收到的|交来的|拿到的)?(?:那|这)(?:一)?(?:期|份|版)/u;
const equalReceipt = /(?:同时|同(?:一)?天)(?:刚)?\s*(?:收到|交来|交付|送到|送达|发来|拿到)|(?:都是|均是|均为)刚\s*(?:交给|收到|送到|发来|拿到)/u;
const automaticChoice = /(?:按|依据|以)(?:盘点|统计|报告)?(?:月份|期次|截止日|统计时间|数据日期)|(?:期次|月份)(?:在后|较晚)|(?:选用|只用|仅用|指定)\s*(?:\d|[一二三四五六七八九十])/u;

const singlePeriodTask = new RegExp('^(?:请\\s*)?(?:把|将|整理|汇总|统计|分析|制作)\\s*' + recentSingle.source, 'u');
const selectPeriod = new RegExp('^(?:请\\s*)?(?:(?:按|依据)\\s*(?:期次|月份)\\s*)?(?:选用|选择|选取|只用|仅用|选)\\s*((?:(?:日期|期次)\\s*(?:靠后|较晚)\\s*的\\s*)?)(' + month +
  ')(?=\\s*(?:份)?\\s*(?:的)?\\s*(?:(?:库存)?盘点\\s*)?(?:材料|资料|数据|记录)?\\s*$)', 'u');
const receiptPair = new RegExp('^(?:手头有\\s*)?(' + month + ')\\s*(?:与|和|及|、)\\s*(' + month +
  ')\\s*(?:的)?\\s*(?:两期|两份)?\\s*(?:材料|资料|库存盘点材料|盘点材料|数据)?\\s*(?:均为|都是)?\\s*(?:同一天|同日|同时)\\s*(?:收到|送到|交来|发来|交付)$', 'u');
const monthReference = new RegExp('(?<![0-9一二三四五六七八九十])' + month, 'gu');
const periodQuestion = new RegExp('^(?:需求预检 · 待补充\\s+\\*\\*请补充\\*\\*\\s*)?' +
  '(?:两期材料的收件时间不足以决定要用哪期。)?请确认\\s*(?:需要|要)?\\s*(?:整理|使用|采用)\\s*(' +
  month + ')\\s*(?:还是|或)\\s*(' + month + ')\\s*(?:的)?(?:盘点)?(?:材料|资料)?[？?]\\s*$', 'u');
const exclusiveRange = new RegExp('^(?:数据\\s*)?(?:必须\\s*)?(?:只|仅)\\s*' + operation +
  '\\s*(' + month + ')\\s*(?:至|到)\\s*(' + month + ')' + dataSuffix, 'u');
const inclusiveEnds = /^(?:起止|首尾)(?:两)?月份?(?:均|都)(?:要)?(?:计入|纳入|包含)$/u;
const independentPeriods = /比较|对比|合并|分开|各自/u;
const endPunctuation = /^[，,。！？!?；;]+/u;
const fixedPeriod = number => number + '月';

function directClauses(text) {
  // Mask quoted content at the same offsets so a verb inside a citation cannot become a requirement.
  const visible = text.replace(quotedText, value => '\ufffc'.repeat(value.length))
    .replace(/(?<=\d)[,，](?=\d)/gu, '\ufffc');
  return Array.from(visible.matchAll(/[^\r\n，,。！？!?；;]+/gu), match => ({
    visible: match[0].trim().normalize('NFKC'),
    text: text.slice(match.index, match.index + match[0].length).trim(),
    start: match.index, end: match.index + match[0].length,
  }));
}

function monthNumber(label) {
  const number = label.replace(/\s/gu, '').slice(0, -1);
  if (/^\d+$/u.test(number)) return Number(number);
  return ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'].indexOf(number) + 1;
}

function clarification(clauses) {
  const direct = clauses.map(clause => clause.visible);
  const fullText = direct.join('，');
  if (conditional.test(fullText)) return '';
  for (const [index, clause] of direct.entries()) {
    const only = clause.match(onlyMonth)?.[1];
    const included = direct[index + 1]?.match(alsoMonth)?.[1];
    if (only && included && monthNumber(only) !== monthNumber(included)) {
      return '同一范围要求只包含' + only + '，同时还要求纳入' + included + '。请确认应采用哪个月份，或是否需要同时纳入两个月。';
    }
  }
  if (!recentSingle.test(direct[0] || '') || !equalReceipt.test(fullText) || automaticChoice.test(fullText)
    || /比较|对比|合并|两期|两份/u.test(direct[0] || '') || direct.some(clause => onlyMonth.test(clause))) return '';
  const pair = fullText.match(monthPair);
  if (!pair || monthNumber(pair[1]) === monthNumber(pair[2])) return '';
  return '两期材料的收件时间不足以决定要用哪期。请确认要整理' + pair[1] + '还是' + pair[2] + '的材料？';
}

function withoutConstraintLabel(text) { return text.replace(constraintLabel, ''); }

function findIntentEvidence(context, keepPrevious) {
  const latest = directClauses(context.latest);
  const question = clarification(latest);
  if (question) return { question, constraints: [] };
  const referenced = context.history.find(item => item.repliedTo);
  const previous = keepPrevious && (referenced || context.history.findLast(item => item.role === 'user'));
  const earlier = previous?.role === 'user' && !previous.excerptOnly ? directClauses(previous.content) : [];
  const constraints = [latest, earlier].flatMap(clauses => clauses.some(clause => conditional.test(clause.visible))
    ? [] : clauses.filter(clause => hardConstraint.test(withoutConstraintLabel(clause.visible)))
      .map(clause => withoutConstraintLabel(clause.text)));
  return { question: '', constraints };
}

function mentionedMonths(text) {
  return Array.from(text.normalize('NFKC').matchAll(monthReference), match => monthNumber(match[0]));
}

function sameMonths(left, right) {
  return left.length === 2 && right.length === 2 && left[0] !== left[1] && left.every(value => right.includes(value));
}

function resolveReceipt(text, clauses, choice) {
  const opening = clauses[0];
  if (!singlePeriodTask.test(opening?.visible || '') || !singlePeriodTask.test(opening.text)
    || clauses.some(clause => conditional.test(clause.visible) || independentPeriods.test(clause.visible))) return null;
  const candidates = clauses.filter(clause => receiptPair.test(clause.visible));
  if (candidates.length !== 1) return null;
  const receipt = candidates[0];
  const pair = receipt.visible.match(receiptPair).slice(1).map(monthNumber);
  const selected = monthNumber(choice[2]);
  if (pair[0] === pair[1] || !pair.includes(selected) || choice[1] && selected < Math.max(...pair)) return null;
  const excluded = pair.find(number => number !== selected);
  if (clauses.some(clause => clause !== receipt && mentionedMonths(clause.visible).some(number => number !== selected))) return null;
  const fixedOpening = opening.text.replace(recentSingle, fixedPeriod(selected) + '的');
  const clean = text.slice(0, opening.start) + fixedOpening + text.slice(opening.end, receipt.start)
    + text.slice(receipt.end).replace(endPunctuation, '');
  return { clean: clean.trim(), pair, excluded, selected };
}

function preparePeriodEvidence(context) {
  const clauses = directClauses(context.latest);
  const choices = clauses.map(clause => clause.visible.match(selectPeriod)).filter(Boolean);
  const ambiguous = clauses.some(clause => conditional.test(clause.visible) || independentPeriods.test(clause.visible));
  if (choices.length === 1 && !ambiguous) {
    const sameTurn = resolveReceipt(context.latest, clauses, choices[0]);
    if (sameTurn) {
      const selection = directClauses(sameTurn.clean).find(clause => selectPeriod.test(clause.visible));
      if (!selection) return { context };
      const wording = selection.text.match(selectPeriod);
      if (!wording) return { context };
      const latest = sameTurn.clean.slice(0, selection.start) + '选定' + fixedPeriod(sameTurn.selected)
        + selection.text.slice(wording[0].length) + sameTurn.clean.slice(selection.end);
      return { context: { ...context, latest }, decision: sameTurn };
    }
    const [user, assistant] = context.history.slice(-2);
    const asked = assistant?.role === 'assistant' && !assistant.excerptOnly && !assistant.sourceIds?.length
      ? assistant.content.normalize('NFKC').match(periodQuestion) : null;
    const earlier = asked && user?.role === 'user' && !user.excerptOnly
      ? resolveReceipt(user.content, directClauses(user.content), choices[0]) : null;
    if (earlier && sameMonths(earlier.pair, asked.slice(1).map(monthNumber)) &&
      clauses.every(clause => mentionedMonths(clause.visible).every(number => number === earlier.selected))) {
      return { context: { ...context, history: [...context.history.slice(0, -2), { ...user, content: earlier.clean }] },
        decision: earlier, answered: true };
    }
  }
  const criterion = !ambiguous && clauses.find((clause, index) => {
    if (!inclusiveEnds.test(clause.visible)) return false;
    const range = clauses[index - 1]?.visible.match(exclusiveRange);
    return range && monthNumber(range[1]) < monthNumber(range[2]);
  });
  return { context, acceptance: criterion?.text || '' };
}

function applyPeriodEvidence(value, evidence) {
  if (value?.status !== 'ready') return value;
  const { decision, acceptance } = evidence;
  const criterion = acceptance || (decision && '所用材料属于已选定的' + fixedPeriod(decision.selected));
  if (criterion && Array.isArray(value.acceptanceCriteria) && value.acceptanceCriteria.length === 0) {
    value = { ...value, acceptanceCriteria: [criterion] };
  }
  if (!decision || !Array.isArray(value.scope) || !value.scope.every(item => typeof item === 'string')) return value;
  const scope = value.scope.filter(item => {
    const pair = item.normalize('NFKC').trim().replace(/[。.]+$/u, '').match(receiptPair)?.slice(1).map(monthNumber);
    return !pair || !sameMonths(pair, decision.pair);
  });
  const fields = [value.goal, value.constraints, value.acceptanceCriteria].flat();
  if (scope.some(item => mentionedMonths(item).some(number => number !== decision.selected))
    || fields.some(item => typeof item === 'string' && mentionedMonths(item).includes(decision.excluded))) {
    throw new Error('模型返回的范围或条件含有未选期次，请重新预检。');
  }
  if (!scope.some(item => mentionedMonths(item).includes(decision.selected))) scope.push(fixedPeriod(decision.selected));
  return { ...value, scope };
}

module.exports = { findIntentEvidence, withoutConstraintLabel, preparePeriodEvidence, applyPeriodEvidence };
