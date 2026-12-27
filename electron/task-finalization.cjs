'use strict';

const DELIVERY_KINDS = new Set(['implementation', 'artifact', 'plan']);

async function finalizeTaskDelivery({ terminal, kind, buildDelivery, saveContinuation, removeContinuation }) {
  if (terminal && DELIVERY_KINDS.has(kind)) {
    try { terminal.delivery = await buildDelivery(); }
    catch {
      terminal.delivery = { version: 1, kind, status: 'pending', artifacts: [],
        issues: ['交付证据尚未完整核对。'], checks: {} };
    }
  }
  const mustPreserve = terminal?.type !== 'complete' || terminal.goalStatus === 'blocked'
    || terminal.delivery && terminal.delivery.status !== 'ready';
  if (mustPreserve) await saveContinuation?.();
  else await removeContinuation?.();
  return terminal;
}

module.exports = { finalizeTaskDelivery };
