'use strict';

const config = require('./offline-builder.cjs');
const { version } = require('../package.json');
const { nsis, ...base } = config;

module.exports = {
  ...base,
  extraMetadata: { ...base.extraMetadata, scodexExternalMinGit: true },
  extraResources: base.extraResources.map(resource => resource.to === 'workspace-tools'
    ? { ...resource, filter: resource.filter.filter(file => file !== 'git.zip') }
    : resource),
  directories: { ...base.directories, output: 'release/public-portable-' + version },
  win: { ...base.win, target: [{ target: 'portable', arch: ['x64'] }] },
  portable: {
    ...base.portable,
    artifactName: 'Scodex-Workbench-' + version + '-x64.exe',
    unpackDirName: false,
    requestExecutionLevel: 'user',
  },
};
