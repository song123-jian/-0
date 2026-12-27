import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseSkillManifest, parseSkillMetadata, readSkillManifest, copySkillPackage, replaceSkillPackage, quarantineSkillPackage, listPackageFiles,
  MAX_PACKAGE_FILES, MAX_RESOURCE_BYTES, MAX_PACKAGE_DEPTH } from '../electron/skill-package.cjs';

const manifest = '---\nname: sample-skill\ndescription: |\n  Full trigger description\n  with a second line.\n---\nPRIVATE BODY\n';
const metadata = 'interface:\n  display_name: 中文技能\n  short_description: 简短说明\n  icon_small: ./assets/small.svg\n  icon_large: ./assets/large.png\n  brand_color: "#123456"\n  default_prompt: "Use $sample-skill to review files."\npolicy:\n  allow_implicit_invocation: false\n  products: [codex]\ndependencies:\n  tools:\n    - type: mcp\n      value: sample-server\n      command: never-run\n      transport: streamable_http\n      url: https://example.invalid/mcp\n';
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-skill-package-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source');
  await fs.mkdir(path.join(source, 'agents'), { recursive: true });
  await fs.writeFile(path.join(source, 'SKILL.md'), manifest);
  return { base, source, file: path.join(source, 'SKILL.md') };
}

test('YAML manifest preserves multiline trigger descriptions without exposing the body', () => {
  const parsed = parseSkillManifest(manifest);
  assert.equal(parsed.name, 'sample-skill');
  assert.equal(parsed.description, 'Full trigger description with a second line.');
  assert.equal(parsed.issue, '');
  assert.ok(!JSON.stringify(parsed).includes('PRIVATE BODY'));
  assert.ok(parseSkillManifest('---\nname: [broken\n---\n').issue);
});
test('OpenAI metadata keeps interface, policy and dependencies separate', () => {
  const parsed = parseSkillMetadata(metadata);
  assert.equal(parsed.interface.displayName, '中文技能');
  assert.equal(parsed.interface.iconSmall, './assets/small.svg');
  assert.equal(parsed.interface.iconLarge, './assets/large.png');
  assert.equal(parsed.interface.defaultPrompt, 'Use $sample-skill to review files.');
  assert.equal(parsed.policy.allowImplicitInvocation, false);
  assert.equal(parsed.dependencies[0].command, 'never-run');
});
test('invalid optional metadata fails closed for implicit invocation', () => {
  for (const text of ['policy: [bad', 'policy:\n  allow_implicit_invocation: "false"', '[]', 'dependencies:\n  tools: bad']) {
    const parsed = parseSkillMetadata(text);
    assert.ok(parsed.issue, text);
    assert.equal(parsed.policy.allowImplicitInvocation, false);
  }
  assert.equal(parseSkillMetadata('').present, false);
});
test('skill event checks accept bounded declarations and reject paths or shell hooks outside their contract', () => {
  const schema = 'scodex:\n  checks:\n    before_tool:\n      - tools: [write_file, run_command]\n        require_files: [package.json]\n    verification:\n      command: node --test tests/run.test.cjs\n      cwd: app\n      min_assertions: 2\n';
  assert.deepEqual(parseSkillMetadata(schema).checks, {
    beforeTool: [{ tools: ['write_file', 'run_command'], requireFiles: ['package.json'] }],
    verification: { command: 'node --test tests/run.test.cjs', cwd: 'app', minAssertions: 2 },
  });
  for (const bad of [schema.replace('package.json', '../private.json'), schema.replace('write_file', 'mcp_custom'),
    schema.replace('package.json', '.env'), schema.replace('tests/run.test.cjs', 'tests/run.test.cjs | Out-Null'),
    schema.replace('min_assertions: 2', 'min_assertions: 0'), schema.replace('verification:', 'on_stop_shell:')]) {
    assert.match(parseSkillMetadata(bad).issue, /事件检查/);
  }
});
test('metadata read merges display fields while preserving full manifest purpose', async t => {
  const { source, file } = await fixture(t);
  await fs.writeFile(path.join(source, 'agents', 'openai.yaml'), metadata);
  const parsed = await readSkillManifest(file, { includeContent: false });
  assert.equal(parsed.description, 'Full trigger description with a second line.');
  assert.equal(parsed.shortDescription, '简短说明');
  assert.equal(parsed.requiredMcp, 'sample-server');
  assert.equal(parsed.allowImplicitInvocation, false);
  assert.match(parsed.metadataHash, /^[a-f0-9]{64}$/);
  assert.ok(!Object.hasOwn(parsed, 'content'));
  assert.ok(!JSON.stringify(parsed).includes('PRIVATE BODY'));
});
test('complete package import retains scripts, references and binary assets without running them', async t => {
  const { base, source, file } = await fixture(t);
  for (const directory of ['scripts', 'references', 'assets']) await fs.mkdir(path.join(source, directory));
  await fs.writeFile(path.join(source, 'agents', 'openai.yaml'), metadata);
  const marker = path.join(base, 'MUST-NOT-EXIST');
  await fs.writeFile(path.join(source, 'scripts', 'run.cjs'), 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ',"ran");');
  await fs.writeFile(path.join(source, 'references', '中文.md'), '中文参考资料');
  await fs.writeFile(path.join(source, 'assets', 'sample.bin'), Buffer.from([0, 255, 128, 7]));
  const target = path.join(base, 'installed');
  const copied = await copySkillPackage(file, target);
  assert.equal(copied.files.length, 5);
  assert.deepEqual((await listPackageFiles(target)).files.map(({ path, size, sha256 }) => ({ path, size, sha256 })), copied.files);
  assert.deepEqual(await fs.readFile(path.join(target, 'assets', 'sample.bin')), Buffer.from([0, 255, 128, 7]));
  await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
  await assert.rejects(copySkillPackage(file, target), /已存在/);
});
test('package import excludes repository and dependency caches and refuses secrets', async t => {
  const { base, source, file } = await fixture(t);
  await fs.mkdir(path.join(source, '.git'));
  await fs.writeFile(path.join(source, '.git', 'config'), 'repository-private');
  const result = await copySkillPackage(file, path.join(base, 'clean'));
  assert.deepEqual(result.excluded, ['.git']);
  await fs.writeFile(path.join(source, '.env'), 'SYNTHETIC_SECRET');
  await assert.rejects(copySkillPackage(file, path.join(base, 'secret-rejected')), /凭据/);
  await assert.rejects(fs.stat(path.join(base, 'secret-rejected')), { code: 'ENOENT' });
});
test('linked manifests, linked metadata and linked package resources are refused', async t => {
  const { base, source, file } = await fixture(t);
  const outside = path.join(base, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'openai.yaml'), metadata);
  await fs.rename(path.join(source, 'agents'), path.join(source, 'original-agents'));
  await fs.symlink(outside, path.join(source, 'agents'), 'junction');
  const parsed = await readSkillManifest(file, { includeContent: false });
  assert.ok(parsed.metadataIssue);
  assert.equal(parsed.allowImplicitInvocation, false);
  await assert.rejects(copySkillPackage(file, path.join(base, 'linked')), /安全读取/);
  await fs.link(file, path.join(base, 'hardlink.md'));
  await assert.rejects(readSkillManifest(file), /硬链接/);
});
test('file count, resource size and nesting limits are enforced', async t => {
  const { base, source } = await fixture(t);
  const many = path.join(base, 'many'); await fs.mkdir(many);
  await Promise.all(Array.from({ length: MAX_PACKAGE_FILES + 1 }, (_, i) => fs.writeFile(path.join(many, String(i)), 'x')));
  await assert.rejects(listPackageFiles(many), /数量/);
  await fs.writeFile(path.join(source, 'large.bin'), Buffer.alloc(MAX_RESOURCE_BYTES + 1));
  await assert.rejects(listPackageFiles(source), /大小/);
  const deep = path.join(base, 'deep');
  await fs.mkdir(path.join(deep, ...Array(MAX_PACKAGE_DEPTH + 1).fill('d')), { recursive: true });
  await assert.rejects(listPackageFiles(deep), /层级/);
});
test('nested destinations and invalid metadata do not create partial packages', async t => {
  const { base, source, file } = await fixture(t);
  await assert.rejects(copySkillPackage(file, path.join(source, 'nested')), /目标/);
  await fs.writeFile(path.join(source, 'agents', 'openai.yaml'), 'policy: [bad');
  await assert.rejects(copySkillPackage(file, path.join(base, 'invalid')), /解析/);
  await assert.rejects(fs.stat(path.join(base, 'invalid')), { code: 'ENOENT' });
});


test('skill package update atomically replaces the package and preserves the old package on validation failure', async t => {
  const { base, source, file } = await fixture(t);
  const target = path.join(base, 'installed');
  await copySkillPackage(file, target);
  await fs.writeFile(path.join(source, 'SKILL.md'), '---\nname: sample-skill\ndescription: updated\n---\nUPDATED BODY\n');
  const updated = await replaceSkillPackage(path.join(source, 'SKILL.md'), target, { expectedName: 'sample-skill' });
  assert.equal(updated.updated, true);
  assert.equal((await readSkillManifest(path.join(target, 'SKILL.md'))).description, 'updated');
  assert.match(await fs.readFile(path.join(target, 'SKILL.md'), 'utf8'), /UPDATED BODY/);
  await fs.writeFile(path.join(source, 'SKILL.md'), '---\nname: another-skill\ndescription: invalid replacement\n---\n');
  await assert.rejects(replaceSkillPackage(path.join(source, 'SKILL.md'), target, { expectedName: 'sample-skill' }), /必须与现有技能一致/);
  assert.match(await fs.readFile(path.join(target, 'SKILL.md'), 'utf8'), /UPDATED BODY/);
});

test('skill update keeps the original package if replacement and automatic restoration both fail', async t => {
  const { base, source, file } = await fixture(t);
  const target = path.join(base, 'installed');
  await copySkillPackage(file, target);
  await fs.writeFile(path.join(source, 'SKILL.md'), '---\nname: sample-skill\ndescription: updated\n---\nUPDATED BODY\n');
  const originalRename = fs.rename;
  let renames = 0;
  fs.rename = async (from, to) => {
    renames++;
    if (renames === 2 || renames === 3) throw Error('injected rename failure');
    return originalRename(from, to);
  };
  let recovery;
  try {
    await assert.rejects(replaceSkillPackage(path.join(source, 'SKILL.md'), target, { expectedName: 'sample-skill' }), error => {
      recovery = error;
      return error.code === 'SKILL_UPDATE_RECOVERY_REQUIRED' && typeof error.backup === 'string';
    });
  } finally { fs.rename = originalRename; }
  assert.equal(renames, 3);
  assert.match(path.basename(recovery.backup), /^\.scodex-backup-/u);
  assert.match(await fs.readFile(path.join(recovery.backup, 'SKILL.md'), 'utf8'), /sample-skill/);
  assert.match(await fs.readFile(path.join(recovery.backup, 'SKILL.md'), 'utf8'), /PRIVATE BODY/);
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
  await originalRename(recovery.backup, target);
  assert.match(await fs.readFile(path.join(target, 'SKILL.md'), 'utf8'), /PRIVATE BODY/);
});

test('skill package uninstall moves the package into a reversible quarantine directory', async t => {
  const { base, source, file } = await fixture(t);
  const target = path.join(base, 'installed');
  await copySkillPackage(file, target);
  const moved = await quarantineSkillPackage(target, path.join(base, '.scodex-removed'));
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
  assert.match(moved, /\.scodex-removed/);
  assert.match(await fs.readFile(path.join(moved, 'SKILL.md'), 'utf8'), /sample-skill/);
});
