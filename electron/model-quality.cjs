const crypto = require('node:crypto');

function createModelQualityMonitor({ emit = () => {}, model = () => '', redact = value => value } = {}) {
  const notified = new Set();
  return (code, detail, label = model()) => {
    const key = label + ':' + code;
    if (notified.has(key)) return;
    notified.add(key);
    const now = new Date().toISOString();
    emit({ type: 'operation', operation: { id: crypto.randomUUID(), name: 'model_quality_warning',
      title: '模型质量提醒', status: 'succeeded', startedAt: now, endedAt: now,
      detail: redact((label ? label + '：' : '') + detail).slice(0, 1200) + ' 当前任务继续，未自动切换模型。' } });
  };
}

module.exports = { createModelQualityMonitor };
