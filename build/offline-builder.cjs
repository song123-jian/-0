'use strict';

const { build, version } = require('../package.json');

module.exports = {
  ...build,
  appId: 'online.catbee.scodex.workbench.offline',
  productName: 'Scodex',
  extraMetadata: { scodexOffline: true },
  extraResources: [...build.extraResources, { from: 'resources/bundled-skills', to: 'bundled-skills' }],
  directories: { ...build.directories, output: 'release/offline-installer-' + version },
  afterPack: require('./offline-install-inventory.cjs'),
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
