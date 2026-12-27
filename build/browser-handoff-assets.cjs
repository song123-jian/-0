'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const hostName = 'com.scodex.browser_handoff';
const extensionId = 'paanplaabmlfakhjniobjikgagapcfeh';

function buildDomModule(source) {
  const end = source.indexOf('function domScript(');
  if (end <= 0) throw Error('找不到已固定的网页操作实现。');
  return source.slice(0, end) + `
globalThis.__scodexHandoffDom = (operation, args, origin) => {
  const safe = value => { try { const u = new URL(value); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin + u.pathname : ''; } catch { return ''; } };
  try {
    if (location.origin !== origin || !['privacy','snapshot','inspect','click','fill','scroll'].includes(operation)) return { error: true };
    const output = browserDom(operation, { ...args, privateGuard: true });
    if (output.restricted) return { restricted: true };
    if (operation === 'inspect') return { name: output.name, fingerprint: output.fingerprint };
    if (output.url) output.url = safe(output.url);
    if (output.elements) output.elements = output.elements.map(el => el.href ? { ...el, href: safe(el.href) } : el);
    if (output.target?.href) output.target.href = safe(output.target.href);
    return output;
  } catch { return { error: true }; }
};
`;
}

async function prepareBrowserHandoff(output, root = path.resolve(__dirname, '..')) {
  if (process.platform !== 'win32') throw Error('浏览器接力本机桥接仅支持 Windows。');
  const extension = path.join(output, 'extension');
  await fs.mkdir(output, { recursive: true });
  await fs.cp(path.join(root, 'browser-extension'), extension, { recursive: true, force: false, errorOnExist: true });
  await fs.writeFile(path.join(extension, 'browser-runtime.js'), buildDomModule(await fs.readFile(path.join(root, 'electron/browser-dom.cjs'), 'utf8')), { flag: 'wx' });
  const compiler = path.join(process.env.SystemRoot || 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const host = path.join(output, 'scodex-browser-handoff.exe');
  await run(compiler, ['/nologo', '/target:exe', '/optimize+', '/reference:System.Web.Extensions.dll', '/out:' + host,
    path.join(root, 'build/browser-handoff-host.cs')], { windowsHide: true, timeout: 20000 });
  await fs.copyFile(path.join(root, 'build/browser-handoff-register.ps1'), path.join(output, 'register.ps1'));
  return { host, extension, extensionId, hostName };
}

module.exports = { prepareBrowserHandoff, buildDomModule, extensionId, hostName };
if (require.main === module) {
  if (!process.argv[2]) throw Error('请指定一个新的浏览器接力输出目录。');
  prepareBrowserHandoff(path.resolve(process.argv[2])).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message); process.exitCode = 1;
  });
}
