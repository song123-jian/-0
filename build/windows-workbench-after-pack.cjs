'use strict';
const path = require('node:path');
const { Arch } = require('electron-builder');
const { afterPack: verify } = require('./windows-package-integrity.cjs');
const { prepareBrowserHandoff } = require('./browser-handoff-assets.cjs');

async function afterPack(context) {
  await verify(context);
  if (context.electronPlatformName === 'win32' && context.arch === Arch.x64) {
    await prepareBrowserHandoff(path.join(context.appOutDir, 'resources', 'browser-handoff'), context.packager.projectDir);
  }
}
module.exports = { afterPack };
module.exports.default = afterPack;
