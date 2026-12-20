import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {verifyErpBootstrapAuthority} from './erp-edge-native-qualification.mjs';
import {assertErpEdgeRecoveryHandoff,assertProtectedLock,publishProtectedErpRouting} from './erp-protected-routing-owner.mjs';
import {archiveDetachedErpEpoch} from './erp-edge-epochs.mjs';
import {protectedQaSelectorEnvironment,verifyProtectedErpTarget} from './protected-erp-target.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const operationsRoot = path.resolve(here,'../..');
const privateIp = /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)(?:\d{1,3}\.)?\d{1,3}\.\d{1,3}$/;

function save(file, content) {
  const expected = Buffer.from(content);
  try {
    const fd = fs.openSync(file,'wx',0o400);
    try {fs.writeFileSync(fd,expected);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  } catch(error) {
    if (error.code !== 'EEXIST') throw error;
  }
  assert.ok(readPinnedContent(file,undefined,{privatePlan:true,maximum:1024 ** 2}).equals(expected),'ERP_EDGE_STORED_CONFIGURATION_CHANGED');
  const directory = fs.openSync(path.dirname(file),'r');
  try {fs.fsyncSync(directory);} finally {fs.closeSync(directory);}
}

function privateDirectory(directory) {
  try {fs.mkdirSync(directory,{mode:0o700});} catch(error) {if (error.code !== 'EEXIST') throw error;}
  const stat = fs.lstatSync(directory);
  assert.ok(stat.isDirectory() && stat.uid === 0 && (stat.mode & 0o777) === 0o700 && fs.realpathSync(directory) === directory,
    'ERP_EDGE_PROTECTED_STATE_REQUIRED');
}

function nativeImage(container) {
  assert.match(container,/^[a-f0-9]{64}$/);
  const inspect = execFileSync('docker',['--host','unix:///var/run/docker.sock','inspect',container],
    {encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});
  return JSON.parse(inspect)[0];
}

function rewriteIngress(template,hostIngress) {
  let upstreams = 0;
  const bytes = template.replace(/proxy_pass\s+http:\/\/(?:frontend:3000\/?|backend:5000(?:\/[^;]*)?);/g,() => {
    upstreams++;
    return 'proxy_pass http://erp-routing-ingress:3199;';
  }).replaceAll('proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;', 'proxy_set_header X-Forwarded-For $remote_addr;')
    .replace('proxy_set_header Upgrade $http_upgrade;',[
      'proxy_set_header Host $host;',
      '    proxy_set_header X-Real-IP $remote_addr;',
      '    proxy_set_header X-Forwarded-For $remote_addr;',
      '    proxy_set_header X-Forwarded-Proto $scheme;',
      '    proxy_set_header Upgrade $http_upgrade;',
    ].join('\n'));
  assert.equal(upstreams,7,'ERP_EDGE_ERP_ONLY_INGRESS_TEMPLATE_CHANGED');
  assert.ok(bytes.includes('location = /api/crm/follow-ups/attachments/stage') && bytes.includes('client_max_body_size 51m;')
    && bytes.includes('return 410') && bytes.includes('include /etc/nginx/maintenance-check.conf;'),'ERP_EDGE_PROTECTED_INGRESS_TEMPLATE_REQUIRED');
  if (!hostIngress) return bytes;
  // The host proxy already owns TCP. Apply the private listeners once, after
  // rewriting the upstreams and restoring location-level WebSocket headers.
  const rendered = bytes.replaceAll('listen 80;', 'listen 127.0.0.1:80;')
    .replaceAll('listen 443 ssl;', 'listen unix:/run/sabalan-ingress/upstream.sock ssl;\n  set_real_ip_from unix:;\n  real_ip_header X-Real-IP;');
  assert.equal(createHash('sha256').update(rendered).digest('hex'),
    'ae1b27174a252ddf61472bb96154807db67035bfdd42c873e7765bb2df0d580a', 'ERP_EDGE_PRIVATE_INGRESS_CHANGED');
  return rendered;
}

async function main() {
  const [mode,repository,envFile,qualificationFile,qualificationSha,backendId,frontendId,deploymentId] = process.argv.slice(2);
  assert.ok(['verify','prepare','publish'].includes(mode) && process.argv.length === (mode === 'publish' ? 10 : 9) && process.platform === 'linux' && process.getuid() === 0);
  assertProtectedLock(repository);
  const enrollment = assertErpEdgeRecoveryHandoff(repository,mode,qualificationSha);
  const environment = readPinnedContent(envFile,undefined,{maximum:1024 ** 2}).toString();
  const value = key => {
    const entries = [...environment.matchAll(new RegExp('^'+key+'=([a-zA-Z0-9._/-]+)\\r?$','gm'))];
    assert.equal(entries.length,1,'ERP_EDGE_CANONICAL_ENV_REQUIRED');
    return entries[0][1];
  };
  const decision = verifyErpBootstrapAuthority({file:qualificationFile,sha256:qualificationSha,repository,envFile});
  if (mode === 'verify') {
    verifyProtectedErpTarget(repository,envFile,protectedQaSelectorEnvironment(process.env));
    const sessionFile = path.resolve(repository,value('DEPLOYMENT_REPORT_DIR_HOST'),'active-deployment-session.json');
    await archiveDetachedErpEpoch(repository,sessionFile,{envFile});
    if (enrollment) process.stdout.write(enrollment);
    return;
  }
  const domain = value('DOMAIN');
  const [backend,blue] = [nativeImage(backendId),nativeImage(frontendId)];
  assert.ok(backend.State.Health?.Status === 'healthy' && blue.State.Health?.Status === 'healthy');
  assert.equal(backend.Config.Labels['com.docker.compose.project'],'sabalanerp');
  assert.equal(backend.Config.Labels['com.docker.compose.service'],'backend');
  assert.equal(blue.Config.Labels['com.docker.compose.project'],'sabalanerp');
  assert.equal(blue.Config.Labels['com.docker.compose.service'],'frontend');
  assert.equal(backend.Image,decision.backendImage,'ERP_EDGE_QUALIFIED_BACKEND_CHANGED');
  assert.equal(blue.Image,decision.blueImage,'ERP_EDGE_QUALIFIED_FRONTEND_CHANGED');
  assert.equal(blue.Config.Labels['io.sabalan.performance.source-commit'],decision.servingCommit);
  assert.equal(backend.Config.Labels['io.sabalan.performance.source-commit'],decision.servingCommit);
  const root = path.join(repository,'.deploy-state/erp-blue-green');
  if (mode === 'publish') {
    assert.match(deploymentId,/^deploy-[A-Za-z0-9_-]{1,160}$/);
    const publication = await publishProtectedErpRouting({repository,envFile,operation:'bootstrap',qualificationFile,qualificationSha256:qualificationSha});
    save(path.join(root,'adoption-candidate-'+deploymentId+'.json'),JSON.stringify({format:'sabalan-erp-edge-adoption/v1',qualificationSha,
      publicationSha256:publication.publicationSha256,
      commit:decision.servingCommit,edgeImage:decision.edgeImage,blueImage:blue.Image,backendImage:backend.Image,ingressSubnet:decision.ingressSubnet}));
    return;
  }
  assert.match(decision.edgeAddress,privateIp);
  assert.match(decision.nginxAddress,privateIp);
  assert.match(decision.ingressSubnet,/^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)(?:\d{1,3}\.)?\d{1,3}\.\d{1,3}\/\d{1,2}$/);
  assert.notEqual(decision.edgeAddress,decision.nginxAddress);
  for (const directory of [root,path.join(root,'configuration'),path.join(root,'publications'),path.join(root,'journals'),
    ...['ui','api','socket'].map(kind => path.join(root,'journals',kind))]) privateDirectory(directory);
  const lock = path.join(root,'publication.lock');
  fs.closeSync(fs.openSync(lock,fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,0o600));
  const selectedTemplate = path.join(repository,'deploy/nginx/conf.d/erp-only.conf.template');
  const qualifiedTemplate = path.join(operationsRoot,'deploy/nginx/conf.d/erp-only.conf.template');
  assert.ok(fs.readFileSync(selectedTemplate).equals(fs.readFileSync(qualifiedTemplate)),'ERP_EDGE_PROTECTED_OPERATION_SOURCE_CHANGED');
  const hostIngress = Boolean(fs.lstatSync('/etc/sabalan-postgres/pin.json',{throwIfNoEntry:false}));
  if (hostIngress) {
    assert.equal(repository,'/opt/sabalanerp');
    assert.equal(envFile,repository+'/deploy/.env.prod');
    assert.equal(domain,'sabalanerp.com');
    assert.equal(value('INQUIRY_DOMAIN'),'inquiry.sabalanerp.com');
    assert.ok(fs.lstatSync('/run/sabalan-ingress/upstream.sock').isSocket());
  }
  save(path.join(root,'configuration','erp-edge.conf.template'),rewriteIngress(fs.readFileSync(qualifiedTemplate,'utf8'),hostIngress));
  save(path.join(root,'configuration','ingress.json'),JSON.stringify({domain,ingressAddress:decision.nginxAddress,listenAddress:decision.edgeAddress}));
  const exports = {DEPLOYMENT_ERP_EDGE_IMAGE:decision.edgeImage,DEPLOYMENT_ERP_EDGE_ADDRESS:decision.edgeAddress,
    DEPLOYMENT_ERP_EDGE_NGINX_ADDRESS:decision.nginxAddress,DEPLOYMENT_ERP_EDGE_SUBNET:decision.ingressSubnet,
    DEPLOYMENT_ERP_EDGE_SCRIPTS_DIR:here,DEPLOYMENT_ERP_EDGE_STATE_DIR:root};
  for (const [key,val] of Object.entries(exports)) {
    assert.match(val,/^[A-Za-z0-9._:/-]+$/);
    console.log("export " + key + "='" + val + "'");
  }
}

main().catch(error => {console.error(error.message.split('\n')[0]);process.exitCode = 1;});
