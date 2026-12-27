'use strict';

// All public budget values refer to the estimated input alone.
const formatTokens = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('zh-CN') : '—';

function inputBudget(sentTokens, capacityTokens) {
  const capacity = Number.isSafeInteger(capacityTokens) && capacityTokens >= 0 ? capacityTokens : null;
  const input = Number.isSafeInteger(sentTokens) && sentTokens >= 0 ? sentTokens : null;
  const overByTokens = capacity === null || input === null ? null : Math.max(0, input - capacity);
  return { sentTokens: input, capacityTokens: capacity, overByTokens, overBudget: overByTokens > 0 };
}

function inputBudgetLabel(budget) {
  return `${formatTokens(budget.sentTokens)} / ${formatTokens(budget.capacityTokens)} tokens`;
}

function inputBudgetOverage(budget) {
  return budget.overByTokens > 0 ? `超出 ${formatTokens(budget.overByTokens)} tokens` : '';
}

module.exports = { formatTokens, inputBudget, inputBudgetLabel, inputBudgetOverage };
