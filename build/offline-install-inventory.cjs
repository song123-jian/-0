'use strict';

const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = async function writeOfflineInventory({ appOutDir }) {
  const files = [];
  async function visit(directory) {
    const items = await fs.readdir(directory, { withFileTypes: true });
    for (const item of items.sort((left, right) => left.name.localeCompare(right.name))) {
      const fullPath = path.join(directory, item.name);
      if (item.isDirectory()) {
        await visit(fullPath);
      } else {
        if (!item.isFile()) throw new Error('Unexpected link or special file in the offline package: ' + fullPath);
        const name = path.relative(appOutDir, fullPath).split(path.sep).join('/');
        const signedAfterPack = /\.(?:exe|dll|node)$/i.test(name);
        const entry = { name, bytes: signedAfterPack ? null : (await fs.stat(fullPath)).size };
        if (name === 'resources/app.asar') {
          const hash = createHash('sha256');
          for await (const chunk of createReadStream(fullPath)) hash.update(chunk);
          entry.sha256 = hash.digest('hex');
        }
        files.push(entry);
      }
    }
  }
  await visit(appOutDir);
  await fs.writeFile(path.join(appOutDir, 'scodex-offline-files.json'), JSON.stringify(files) + '\n', { flag: 'wx' });
};
