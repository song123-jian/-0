const has = (values, key) => Object.hasOwn(values, key);

export async function applyReferenceIntegration(category, values, { saveIntegration, savePreferences, followsTheme }) {
  const browser = category === 'browser';
  if (!browser && category !== 'computer') throw new Error('不支持该类集成配置。');
  const integration = browser ? {
    ...(has(values, 'browserCdpEnabled') ? { fullCdpAccessEnabled: values.browserCdpEnabled } : {}),
    ...(has(values, 'browserApprovalMode') ? { approvalMode: values.browserApprovalMode === 'never_ask' ? 'never_ask' : 'ask' } : {}),
    ...(has(values, 'browserAskBeforeDownload') ? { downloadApprovalMode: values.browserAskBeforeDownload ? 'ask' : 'never_ask' } : {}),
  } : {
    ...(has(values, 'computerAccentColor') ? { accentColor: values.computerAccentColor.toUpperCase() } : {}),
    ...(has(values, 'computerLocale') ? { locale: values.computerLocale } : {}),
  };
  const preference = browser ? 'browserAiEnabled' : 'computerControlEnabled';
  const hasIntegration = Object.keys(integration).length > 0;
  if (!hasIntegration && !has(values, preference)) throw new Error('参考目录没有此项的兼容配置。');
  const messages = [];
  if (hasIntegration) {
    const saved = await saveIntegration({ [category]: integration });
    if (!saved?.integrationConfig?.[category] || Object.entries(integration).some(([key, value]) => saved.integrationConfig[category][key] !== value)) {
      throw new Error('集成配置回读不一致，未继续更改功能开关。请重新查看当前配置。');
    }
    if (saved.warning) messages.push(saved.warning);
    if (!browser && has(integration, 'accentColor') && followsTheme) messages.push('独立强调色已保存，关闭外观联动后生效。');
  }
  if (has(values, preference)) {
    let saved;
    try { saved = await savePreferences({ [preference]: values[preference] }); } catch {}
    if (saved?.[preference] !== values[preference]) {
      if (!hasIntegration) throw new Error('功能开关未保存。原目录保持只读。');
      return ['集成配置已确认，功能开关未保存。请在本页重试开关。', ...messages].join(' ');
    }
  }
  return ['已核对当前配置。原目录保持只读。', ...messages].join(' ');
}
