'use strict';

const { build, version } = require('../package.json');
const { afterPack: verifySandboxPackage } = require('./windows-command-sandbox-assets.cjs');
const createOfflineInventory = require('./offline-install-inventory.cjs');

module.exports = {
  ...build,
  appId: 'online.catbee.scodex.workbench.offline',
  productName: 'Scodex',
  extraMetadata: { scodexOffline: true },
  extraResources: [...build.extraResources, { from: 'resources/bundled-skills', to: 'bundled-skills' }],
  directories: { ...build.directories, output: 'release/offline-installer-' + version },
  async afterPack(context) {
    await verifySandboxPackage(context);
    await createOfflineInventory(context);
  },
  win: { ...build.win, target: [{ target: 'nsis', arch: ['x64'] }] },
  nsis: {
    ...build.nsis,
    artifactName: 'Scodex-Setup-${version}-${arch}.exe',
    shortcutName: 'Scodex',
    installerLanguages: ['zh_CN'],
    include: 'build/offline-model.nsh',
    script: 'build/offline-installer.nsi',
  },
};
