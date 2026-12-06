'use strict';
// One-shot, no-network repair of catalog/probe-proven public bindings and one encrypted same-endpoint credential association.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { normalizeConnection } = require('../electron/model-connection.cjs');
const evidence = path.resolve(__dirname, '../../tests/regression/app-server-formal-migration/evidence');
const file = 'C:/Users/Administrator/AppData/Roaming/scodex-workbench/model-connection.json';
const expected = 'c772aa5e090809ef4ecfbd6497247071818096bbe6700d8ef9959ddb71436099';
const hash = value => createHash('sha256').update(value).digest('hex');
async function main() {
  if (process.argv[2] !== '--apply-proven-bindings') throw Error('Explicit mode required');
  const original = await fs.readFile(file);
  if (hash(original) !== expected) throw Error('Configuration baseline changed');
  const saved = JSON.parse(original);
  const read = async name => JSON.parse(await fs.readFile(path.join(evidence, name), 'utf8'));
  const catalog = await read('bound-mismatched-catalog-119.json');
  const national = await read('bound-national-catalog-119.json');
  const probes = await read('bound-correct-models-119.json');
  const kimi = await read('bound-kimi-correct-key-119.json');
  const audit = await read('authorized-binding-audit-119-r7.json');
  const formalHash = hash(await fs.readFile('E:/GDP/Scodex/App/resources/app.asar'));
  for (const report of [catalog, national, probes, kimi]) if (!report.sameBuild || !report.configUnchanged || report.asarSha256 !== formalHash) throw Error('Probe/build evidence not confirmed');
  if (audit.status !== '成功' || !audit.configUnchanged || audit.formalAsarSha256 !== formalHash) throw Error('Binding audit not confirmed');
  const verify = (report, role, model) => report.checks.some(row => row.role === role && row.model === model && row.greeting?.passed && row.toolProbe?.passed && row.toolProbe.verifiedProtocol === 'native');
  if (!verify(probes, 'advisor', 'gemini-3-flash') || !verify(probes, 'mode6', 'grok-4.6') || !verify(kimi, 'mode4', 'kimi-k3.1-pro')) throw Error('Required native probe not passed');
  const labels = Object.fromEntries(audit.routes.map(row => [row.route, row.matchedUserLabels.join(',')]));
  if (labels.advisor !== 'Gemini' || labels.mode4 !== 'Grok' || labels.mode5 !== '聚合国模' || labels.mode6 !== 'Grok') throw Error('Credential association evidence changed');
  const base = 'https://catbee.online/v1';
  if (['advisorBaseUrl','mode4BaseUrl','mode5BaseUrl','mode6BaseUrl'].some(field => saved.config[field] !== base) || saved.channelCredentials.mode5.baseUrl !== base) throw Error('Endpoint association changed');
  const models = (report, role) => report.checks.find(row => row.role === role).catalogModels;
  const patch = { advisorModel:'gemini-3-flash', advisorModels:models(catalog,'advisor'), advisorReasoningEffort:'', advisorToolProtocol:'native', advisorRouteEnabled:true,
    mode4Models:models(national,'mode5'), mode4ToolProtocol:'native', mode4RouteEnabled:true,
    mode6Model:'grok-4.6', mode6Models:models(catalog,'mode4'), mode6ToolProtocol:'native', mode6RouteEnabled:true };
  const next = { ...saved, config: { ...saved.config, ...patch }, channelCredentials: { ...saved.channelCredentials, mode4: { ...saved.channelCredentials.mode4, encryptedKey:saved.channelCredentials.mode5.encryptedKey, keyOrigin:saved.channelCredentials.mode5.keyOrigin, baseUrl:base } } };
  const normalized = normalizeConnection(next.config);
  for (const [key,value] of Object.entries(patch)) if (JSON.stringify(normalized[key]) !== JSON.stringify(value)) throw Error('Product normalization rejected a repaired field');
  if (next.config.subagentRouteEnabled !== false || next.config.model !== saved.config.model || next.config.mode5Model !== saved.config.mode5Model || next.config.implementationMode !== saved.config.implementationMode) throw Error('Unrelated route selection changed');
  const backup = path.join(path.dirname(file), 'model-connection.before-binding-repair-119.json');
  await fs.writeFile(backup, original, {flag:'wx'});
  if (hash(await fs.readFile(backup)) !== expected || hash(await fs.readFile(file)) !== expected) throw Error('Backup or baseline changed');
  const candidate = file + '.' + randomUUID() + '.tmp';
  const bytes = Buffer.from(JSON.stringify(next,null,2)+'\n');
  await fs.writeFile(candidate, bytes, {flag:'wx'});
  if (hash(await fs.readFile(file)) !== expected) throw Error('Concurrent configuration edit; candidate retained');
  await fs.rename(candidate,file);
  const actual = await fs.readFile(file);
  if (!actual.equals(bytes)) throw Error('Configuration read-back differs');
  const report = { status:'成功', scope:'Saved proven desktop model bindings only; no network requests, no plaintext credentials', formalAsarSha256:formalHash, configPath:file, rollbackPath:backup,
    beforeSha256:expected, afterSha256:hash(actual), changedPublicFields:Object.keys(patch), encryptedCredentialAssociation:'mode4 now reuses the existing same-endpoint mode5 encrypted aggregate credential; all other ciphertext credentials retained byte-for-byte',
    routes:[{route:'main',model:next.config.model,enabled:next.config.routeEnabled},{route:'subagent',model:next.config.subagentModel,enabled:next.config.subagentRouteEnabled},...['advisor','mode4','mode5','mode6'].map(route=>({route,model:next.config[route+'Model'],enabled:next.config[route+'RouteEnabled']}))], recordedAt:new Date().toISOString() };
  await fs.writeFile(path.join(evidence,'binding-repair-deployment-119.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({status:report.status,routes:report.routes,afterSha256:report.afterSha256}));
}
main().catch(()=>{ console.error('Scoped binding repair did not complete; inspect actual config and protected rollback before retrying.'); process.exitCode=1; });
