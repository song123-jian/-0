const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { CATALOG, downloadVerified } = require('../electron/workspace-tools.cjs');

const project = path.resolve(__dirname, '..');
const destination = path.join(project, 'resources', 'workspace-tools-bundle');

async function digest(file) {
  return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

async function download(name, item) {
  const archive = path.join(destination, item.filename);
  try {
    if (await digest(archive) === item.sha256) {
      console.log(`${name} ${item.version}: verified existing archive`);
      return;
    }
    throw new Error(`${archive} already exists with an unexpected digest; inspect it before replacing it.`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  const temporary = `${archive}.download-${crypto.randomUUID()}`;
  try {
    const received = await downloadVerified(item, temporary);
    await fs.rename(temporary, archive);
    console.log(`${name} ${item.version}: ${received} bytes; SHA-256 verified`);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

async function main() {
  await fs.mkdir(destination, { recursive: true });
  for (const [name, item] of Object.entries(CATALOG)) await download(name, item);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
