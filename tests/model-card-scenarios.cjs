const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { wait } = require('./agent-workflow-ui.cjs');

// Read final renderer colours, including ancestor backgrounds and disabled opacity.
function contrastSamples(selectors) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const rgb = value => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v);
  };
  const blend = (a, b, opacity = 1) => a.slice(0, 3).map((v, i) => v * a[3] * opacity + b[i] * (1 - a[3] * opacity));
  const luminance = values => values.map(v => v / 255).reduce((total, v, i) => total
    + (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i], 0);
  return [...new Set(selectors.flatMap(selector => [...document.querySelectorAll(selector)]))]
    .filter(node => node.getClientRects().length).map(node => {
      const ancestors = [];
      for (let item = node; item; item = item.parentElement) ancestors.unshift(item);
      let background = [255, 255, 255];
      const layers = ancestors.map(item => {
        const style = getComputedStyle(item);
        const behind = background;
        background = blend(rgb(style.backgroundColor), background);
        return { behind, opacity: Number(style.opacity) };
      });
      const style = getComputedStyle(node);
      let foreground = blend(rgb(style.color), background);
      for (const { behind, opacity } of layers.reverse()) {
        foreground = blend([...foreground, 1], behind, opacity);
        background = blend([...background, 1], behind, opacity);
      }
      const a = luminance(foreground), b = luminance(background);
      const ratio = color => {
        const value = luminance(blend(rgb(color), background));
        return Number(((Math.max(value, b) + .05) / (Math.min(value, b) + .05)).toFixed(3));
      };
      return { tag: node.tagName, className: node.getAttribute('class'), label: node.getAttribute('aria-label')
        || node.textContent.trim().slice(0, 60), color: style.color, background: style.backgroundColor,
        opacity: style.opacity, contrast: Number(((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(3)),
        placeholderContrast: node.matches('input[placeholder],textarea[placeholder]') ? ratio(getComputedStyle(node, '::placeholder').color) : null,
        borderContrast: style.borderTopStyle !== 'none' ? ratio(style.borderTopColor) : null,
        focusContrast: style.outlineStyle !== 'none' ? ratio(style.outlineColor) : null };
    });
}

module.exports = async function testModelCards(harness) {
  const { render, report, check, baseline, page, openSettings } = harness;
  const samples = await render(contrastSamples, ['.mc-add', '.mc-add svg']);
  report.cardBaseline = samples;
  check('记录添加连接按钮的最终颜色与对比度', samples);
  if (baseline) {
    await render(() => window.scodex.savePreferences({ appearancePreset: 'scodex', accentColor: '#303436',
      appearancePresetColors: { accentColor: '#303436' } }));
    await page.command('Page.reload');
    await wait(() => render(() => Boolean(document.querySelector('.reference-new-chat:not(:disabled)'))), 'Custom accent loaded');
    await openSettings();
    report.darkAccentBaseline = await render(contrastSamples, ['.mc-add', '.mc-add svg']);
    report.colorRules = await render(() => {
      const node = document.querySelector('.mc-add');
      const rules = [];
      const visit = list => {
        for (const rule of list) {
          if (rule.selectorText && rule.style.color) {
            try { if (node.matches(rule.selectorText)) rules.push({ selector: rule.selectorText, color: rule.style.color,
              priority: rule.style.getPropertyPriority('color') }); } catch {}
          }
          if (rule.cssRules) visit(rule.cssRules);
        }
      };
      for (const sheet of document.styleSheets) { try { visit(sheet.cssRules); } catch {} }
      return rules;
    });
    return;
  }
  assert.ok(samples.every(item => item.contrast >= 4.5));
  const { state, button, pointer, setControl, feedback, useModelPage, requests, accounts, baseUrl,
    syntheticKeys, output, quit, start, profile, executableContext, catalogGate, backToChat } = harness;
  const row = id => '.mc-item[data-model="' + id + '"]';
  const editor = id => row(id) + ' .mc-editor';
  const fields = id => row(id) + ' .mc-connection-fields';
  const secret = id => fields(id) + ' .mc-key-field > input';
  const keyButton = (id, action) => fields(id) + ' [aria-label="' + action + ' API Key"]';
  const value = selector => render(selector => document.querySelector(selector)?.value, selector);
  const unchanged = async before => assert.deepEqual(await state(), before);
  const settled = async () => wait(() => render(() => !document.querySelector('.mc-spin')), 'Model operation settled');
  const localNotice = async (id, text) => wait(() => render((selector, text) =>
    [...document.querySelectorAll(selector + ' [role]')].some(node => node.textContent.includes(text)), fields(id), text), text);
  await useModelPage('main');
  const initial = await state();
  assert.equal(await value(secret('main')), '');
  assert.equal(await render(selector => document.querySelector(selector).type, secret('main')), 'password');
  assert.equal(await render(selector => document.querySelector(selector).placeholder, secret('main')), '已加密保存，留空继续使用');
  await pointer(keyButton('main', '显示'));
  await wait(async () => await value(secret('main')) === syntheticKeys.primary, 'Explicitly revealed account A');
  await pointer(keyButton('main', '隐藏'));
  assert.equal(await value(secret('main')), '');
  await pointer(keyButton('main', '复制'));
  await localNotice('main', '密钥已复制');
  if (harness.clipboardMode === 'fixture') {
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(output, 'clipboard-receipt.json'), 'utf8')), { fixtureMatched: true, copied: true });
  } else {
    const copiedKeyMatches = await render(async expected => (await navigator.clipboard.readText()) === expected, syntheticKeys.primary);
    assert.equal(copiedKeyMatches, true, 'Native clipboard contains the synthetic key copied by the packaged application');
  }
  await useModelPage('subagent');
  assert.equal(await value(secret('subagent')), '');
  await pointer(keyButton('subagent', '显示'));
  await wait(async () => await value(secret('subagent')) === syntheticKeys.secondary, 'Explicitly revealed account B');
  await useModelPage('main');
  assert.equal(await value(secret('main')), '');
  await unchanged(initial);
  check('卡片密钥默认隐藏、显式读取与复制、同地址账号切换隔离', { nativeClipboard: harness.clipboardMode, defaultHidden: true });

  const beforeCatalog = requests.length;
  await button('获取模型列表', fields('main'));
  await feedback('已获取 7 个模型');
  assert.equal(requests.length, beforeCatalog + 1);
  assert.equal(requests.at(-1).account, 'primary');
  assert.equal(requests.at(-1).method, 'GET');
  await unchanged(initial);
  await setControl(fields('main') + ' input[aria-label="搜索连接模型"]', null, 'catalog-primary');
  assert.equal(await render(selector => document.querySelectorAll(selector + ' [data-choice]').length, fields('main')), 1);
  await button('catalog-primary', fields('main'));
  await setControl(fields('main') + ' input[aria-label="搜索连接模型"]', null, '');
  await button('手动添加', fields('main'));
  await setControl(fields('main'), '手动模型 ID', 'bad model');
  await button('添加并选择', fields('main'));
  await localNotice('main', '不能包含空格');
  assert.equal(await render(selector => document.querySelector(selector + ' .mc-model-manual input').ariaInvalid, fields('main')), 'true');
  await setControl(fields('main'), '手动模型 ID', 'manual-card');
  await button('添加并选择', fields('main'));
  assert.equal(await value(editor('main') + ' input[list]'), 'manual-card');
  await wait(() => render(() => document.activeElement.textContent.trim() === '手动添加'), 'Adding a model restores focus');
  await button('手动添加', fields('main'));
  await setControl(fields('main'), '手动模型 ID', 'manual-card');
  await button('添加并选择', fields('main'));
  assert.equal(await render(selector => [...document.querySelectorAll(selector + ' [data-choice]')].filter(node => node.dataset.choice === 'manual-card').length, fields('main')), 1);
  await button('放弃修改');
  await feedback('已恢复到保存的配置');
  await unchanged(initial);
  check('获取目录、搜索、手动校验与去重均留在草稿，放弃后恢复', { discoveryRequests: 1, autosave: false });

  const beforeAddress = requests.length;
  await setControl(fields('main'), 'API 请求地址', baseUrl.replace('/v1', '/manual/v1'));
  assert.equal(await value(secret('main')), '');
  assert.equal(await render(selector => document.querySelector(selector + ' .mc-choices') === null, fields('main')), true);
  assert.equal(await render(selector => [...document.querySelectorAll(selector + ' button')].find(node => node.textContent.trim() === '获取模型列表').disabled, fields('main')), true);
  await button('试发并保存配置');
  await feedback('填写 API 密钥');
  assert.equal(requests.length, beforeAddress);
  await setControl(secret('main'), null, syntheticKeys.primary);
  await button('获取模型列表', fields('main'));
  await feedback('404');
  await button('手动添加', fields('main'));
  await setControl(fields('main'), '手动模型 ID', 'manual-without-catalog');
  await button('添加并选择', fields('main'));
  await button('试发并保存配置');
  await feedback('对话试发通过，已保存配置');
  const manualSaved = await state();
  assert.equal(manualSaved.model, 'manual-without-catalog');
  assert.equal(requests.at(-1).account, 'primary');
  assert.deepEqual(manualSaved.directory.services.find(s => s.id === accounts.secondary), initial.directory.services.find(s => s.id === accounts.secondary));
  check('换地址清空草稿密钥并阻止旧密钥外发，目录不可用仍可手动试发保存', { missingKeyRequests: 0, catalogStatus: 404 });

  await setControl(fields('main'), 'API 请求地址', baseUrl);
  await setControl(secret('main'), null, syntheticKeys.primary);
  await button('试发并保存配置');
  await feedback('对话试发通过，已保存配置');
  const stable = await state();
  await setControl(secret('main'), null, 'invalid-card-key');
  await button('试发并保存配置');
  await feedback('401');
  await unchanged(stable);
  assert.equal(await value(secret('main')), 'invalid-card-key');
  assert.equal(await render(selector => document.querySelector(selector).type, secret('main')), 'password');
  const errorSamples = await render(contrastSamples, ['.mc-feedback[role="alert"]']);
  assert.ok(errorSamples.every(item => item.contrast >= 4.5));
  await button('放弃修改');
  await feedback('已恢复到保存的配置');
  check('鉴权失败保留原配置与当前草稿，错误提示可读并可放弃恢复', { storedRevision: stable.revision, errorSamples });

  await useModelPage('subagent');
  await button('获取模型列表', fields('subagent'));
  await feedback('已获取 7 个模型');
  assert.equal(requests.at(-1).account, 'secondary');
  assert.equal(requests.at(-1).viaProxy, true);
  const noTrial = requests.length;
  await button('保存配置');
  await feedback('已保存配置');
  assert.equal(requests.length, noTrial);
  assert.ok((await state()).directory.services.find(s => s.id === accounts.secondary).models.includes('catalog-secondary'));
  check('同地址第二账号按独立代理获取目录，目录保存不额外试发', { account: 'secondary', viaProxy: true });

  await setControl(secret('subagent'), null, syntheticKeys.rotated);
  await useModelPage('main');
  await setControl(secret('main'), null, syntheticKeys.primary);
  const batchStart = requests.length;
  await button('试发并保存配置');
  await feedback('对话试发通过，已保存配置');
  const batch = requests.slice(batchStart);
  assert.equal(batch.length, 2);
  assert.deepEqual(batch.map(item => item.account), ['primary', 'rotated']);
  assert.equal(batch[1].viaProxy, true);
  check('两条共享连接修改全部试发后统一保存', { requests: batch.map(({ account, model, viaProxy }) => ({ account, model, viaProxy })) });

  const palettes = [
    { name: 'light', themeMode: 'light', appearancePreset: 'chatgpt', appearancePresetColors: null },
    { name: 'dark', themeMode: 'dark', appearancePreset: 'chatgpt', appearancePresetColors: null },
    { name: 'dark-accent', themeMode: 'light', appearancePreset: 'scodex', appearancePresetColors: { accentColor: '#303436', foregroundColor: '#1A1C1F', backgroundColor: '#FFFFFF', contrast: 0 } },
    { name: 'light-accent-dark-surface', themeMode: 'dark', appearancePreset: 'scodex', appearancePresetColors: { accentColor: '#FFFF00', foregroundColor: '#F5F5F5', backgroundColor: '#111111', contrast: 100 } },
    { name: 'low-contrast-custom', themeMode: 'dark', appearancePreset: 'scodex', appearancePresetColors: { accentColor: '#777777', foregroundColor: '#777777', backgroundColor: '#777777', contrast: 0 } },
  ];
  report.readability = [];
  for (const palette of palettes) {
    const { name, ...preferences } = palette;
    await render(preferences => window.scodex.savePreferences(preferences), preferences);
    await page.command('Page.reload');
    await wait(() => render(() => Boolean(document.querySelector('.reference-new-chat:not(:disabled)'))), 'Palette reloaded');
    await openSettings();
    await useModelPage('main');
    const selectors = ['.mc-add', '.mc-add svg', '.mc-editor label', '.mc-editor input', '.mc-editor select',
      '.mc-editor button', '.mc-editor small', '.mc-key-field button svg'];
    const ordinary = await render(contrastSamples, selectors);
    assert.ok(ordinary.every(item => item.contrast >= 4.5), name + ' text ' + JSON.stringify(ordinary.filter(item => item.contrast < 4.5)));
    assert.ok(ordinary.filter(item => item.placeholderContrast != null).every(item => item.placeholderContrast >= 4.5), name + ' placeholders');
    assert.ok(ordinary.filter(item => item.tag === 'INPUT').every(item => item.borderContrast >= 3), name + ' input boundaries');
    await button('手动添加', fields('main'));
    await setControl(fields('main'), '手动模型 ID', 'invalid model');
    await button('添加并选择', fields('main'));
    await localNotice('main', '不能包含空格');
    const inlineError = await render(contrastSamples, [fields('main') + ' [role="alert"]', fields('main') + ' [aria-invalid="true"]']);
    assert.ok(inlineError.length >= 2 && inlineError.every(item => item.contrast >= 4.5), name + ' inline errors ' + JSON.stringify(inlineError));
    assert.ok(inlineError.filter(item => item.tag === 'INPUT').every(item => item.borderContrast >= 3), name + ' invalid input boundaries');
    await button('取消添加', fields('main'));
    const point = await render(() => {
      const node = document.querySelector('.mc-add'); node.scrollIntoView({ block: 'center' });
      const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    const hover = await render(contrastSamples, ['.mc-add', '.mc-add svg']);
    assert.ok(hover.every(item => item.contrast >= 4.5), name + ' hover');
    await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    const pressed = await render(contrastSamples, ['.mc-add', '.mc-add svg']);
    assert.ok(pressed.every(item => item.contrast >= 4.5), name + ' pressed');
    await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    await button('取消', '.mc-setup');
    await useModelPage('main');
    await setControl(editor('main'), '模型别名', '清晰可读的中文模型名称'.repeat(6));
    const disabled = await render(contrastSamples, ['.mc-add', '.mc-add svg']);
    assert.ok(disabled.every(item => item.contrast >= 4.5), name + ' disabled');
    await button('放弃修改');
    await feedback('已恢复到保存的配置');
    let releaseCatalog;
    catalogGate.pending = new Promise(resolve => { releaseCatalog = resolve; });
    let loading;
    try {
      await button('获取模型列表', fields('main'));
      await wait(() => render(() => Boolean(document.querySelector('.mc-feedback .mc-spin'))), 'Loading state displayed');
      loading = await render(contrastSamples, ['.mc-feedback', '.mc-feedback svg', '.mc-add', '.mc-add svg']);
      assert.ok(loading.length >= 4 && loading.every(item => item.contrast >= 4.5), name + ' loading ' + JSON.stringify(loading));
    } finally { catalogGate.pending = null; releaseCatalog(); }
    await feedback('已获取 7 个模型');
    await button('放弃修改');
    await feedback('已恢复到保存的配置');
    await setControl(secret('main'), null, 'invalid-card-key');
    await button('试发并保存配置');
    await feedback('401');
    const error = await render(contrastSamples, ['.mc-feedback[role="alert"]']);
    assert.ok(error.length > 0 && error.every(item => item.contrast >= 4.5), name + ' error ' + JSON.stringify(error));
    await button('放弃修改');
    await feedback('已恢复到保存的配置');
    await backToChat();
    await wait(() => render(() => Boolean(document.querySelector('.send-button:disabled'))), 'Empty composer action disabled');
    const shared = await render(contrastSamples, ['.send-button:disabled', '.send-button:disabled svg', '.reference-new-chat']);
    assert.ok(shared.length >= 3 && shared.every(item => item.contrast >= 4.5), name + ' shared actions ' + JSON.stringify(shared));
    await openSettings();
    await useModelPage('main');
    report.readability.push({ palette: name, ordinary, hover, pressed, disabled, loading, error, inlineError, shared });
  }
  check('五种主题配色下文字、图标、输入边界、加载、错误及共享按钮可读', { palettes: report.readability.map(item => item.palette), textMinimum: 4.5, boundaryMinimum: 3 });

  await render(() => window.scodex.savePreferences({ themeMode: 'light', appearancePreset: 'chatgpt', appearancePresetColors: null, reduceMotion: 'on' }));
  await page.command('Page.reload');
  await wait(() => render(() => Boolean(document.querySelector('.reference-new-chat:not(:disabled)'))), 'Final layout loaded');
  await openSettings();
  await useModelPage('main');
  assert.equal(await render(() => getComputedStyle(document.querySelector('.app-shell')).getPropertyValue('--paper').trim()), '#FFFFFF');
  await setControl(editor('main'), '模型别名', '长中文模型名称'.repeat(12));
  report.layouts = [];
  for (const [width, height, scale] of [[1440, 1000, 1], [900, 800, 1.25], [600, 800, 1.5]]) {
    await page.command('Emulation.setDeviceMetricsOverride', { width: Math.round(width / scale), height: Math.round(height / scale), deviceScaleFactor: scale, mobile: false });
    await render(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await render(() => ({ width: innerWidth, height: innerHeight,
      overflow: document.documentElement.scrollWidth > innerWidth + 1 || document.querySelector('.settings-detail').scrollWidth > document.querySelector('.settings-detail').clientWidth + 1,
      controls: [...document.querySelectorAll('.mc-connection-fields input, .mc-connection-fields button')].filter(n => n.getClientRects().length).map(n => {
        const r = n.getBoundingClientRect(); return { width: r.width, left: r.left, right: r.right };
      }) }));
    assert.equal(layout.overflow, false, JSON.stringify(layout));
    assert.ok(layout.controls.every(r => r.width > 20 && r.left >= 0 && r.right <= layout.width + 1), JSON.stringify(layout));
    report.layouts.push({ requested: { width, height, scale }, ...layout });
  }
  await page.command('Emulation.clearDeviceMetricsOverride');
  await button('手动添加', fields('main'));
  assert.equal(await render(() => document.activeElement.matches('.mc-model-manual input')), true);
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait(() => render(() => document.activeElement.textContent.trim() === '手动添加'), 'Escape restores focus');
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  const focus = await render(contrastSamples, [':focus-visible']);
  assert.ok(focus.length > 0 && focus.every(item => item.focusContrast >= 3), JSON.stringify(focus));
  await button('放弃修改');
  await feedback('已恢复到保存的配置');
  await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }).then(({ data }) => fs.writeFile(path.join(output, 'model-card.png'), Buffer.from(data, 'base64')));
  check('长中文、窄窗、125% 与 150% 渲染布局及键盘关闭和焦点可用', { layouts: report.layouts.map(({ requested, width }) => ({ ...requested, cssWidth: width })), focus });

  const final = await state();
  await quit();
  await start(profile, executableContext);
  assert.deepEqual(await state(), final);
  await openSettings();
  await useModelPage('subagent');
  assert.equal(await value(secret('subagent')), '');
  await pointer(keyButton('subagent', '显示'));
  await wait(async () => await value(secret('subagent')) === syntheticKeys.rotated, 'Rotated key after restart');
  assert.doesNotMatch(await fs.readFile(path.join(profile, 'model-connection.json'), 'utf8'), /fixture-account|invalid-card-key/);
  await pointer(keyButton('subagent', '隐藏'));
  await settled();
  check('退出重开后目录和密钥版本持久化，配置文件无明文测试密钥', { restarted: true, plaintextKeyOnDisk: false });
};
