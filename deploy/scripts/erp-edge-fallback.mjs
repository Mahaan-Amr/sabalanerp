import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {BrowserOperationJournal} from './browser-operation-journal.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {erpFrontendService,erpFrontendServices} from './erp-frontend-slots.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function inspectProtectedErpFallback(repository) {
  assertProtectedLock(repository);
  const root = path.join(repository,'.deploy-state/erp-blue-green');
  const adoptionFile = path.join(root,'adopted.json');
  if (!fs.lstatSync(adoptionFile,{throwIfNoEntry:false})) return null;
  const adoption = JSON.parse(readPinnedContent(adoptionFile,undefined,{privatePlan:true,maximum:4096}));
  assert.equal(adoption.format,'sabalan-erp-edge-adoption/v1');
  const publication = await new BrowserRoutingStore({directory:path.join(root,'publications')}).readPublication();
  const detached = path.join(root,'protected-detach.json');
  if (fs.lstatSync(detached,{throwIfNoEntry:false})) {
    const recorded = JSON.parse(readPinnedContent(detached,undefined,{privatePlan:true,maximum:4096}));
    assert.equal(recorded.publicationSha256,publication.publicationSha256,'ERP_EDGE_DETACH_PUBLICATION_CHANGED');
    return null;
  }
  assert.ok(publication.registry.builds.every(build => build.retiredAt === null || Date.parse(build.supportUntil) <= Date.now()),
    'ERP_EDGE_PROTECTED_FALLBACK_HAS_SUPPORTED_BROWSERS');
  const entries = fs.readdirSync(path.join(root,'publications'));
  assert.ok(!entries.some(entry => entry.startsWith('.prepared-')),'ERP_EDGE_PREPARED_PUBLICATION_REQUIRES_INSPECTION');
  return {root,adoption,publication};
}

/** Normalize only unpublished preview-owned carriers before protected fallback. */
async function prepareFallbackCarriers(repository,envFile,sessionFile) {
  assertProtectedLock(repository);
  const {assertPrivatePreviewIngress,inspectPreviewCarrier,reconcilePreviewCarrier} = await import('./erp-preview-carriers.mjs');
  const {nativeIngress} = await import('./erp-edge-transition.mjs');
  const {protectedQaSelectorEnvironment,verifyProtectedErpTarget} = await import('./protected-erp-target.mjs');
  verifyProtectedErpTarget(repository,envFile,protectedQaSelectorEnvironment(process.env));
  const state = await inspectProtectedErpFallback(repository);
  assert.ok(state,'ERP_PREVIEW_FALLBACK_REQUIRED');
  const docker = args => execFileSync('docker',['--host','unix:///var/run/docker.sock',...args],{
    encoding:'utf8',timeout:45000,stdio:['ignore','pipe','pipe'],
    env:{PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'},
  });
  const rawEnv = readPinnedContent(envFile,undefined,{maximum:1024**2}).toString();
  const reports = [...rawEnv.matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=([a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.ok(reports.length===1 && path.resolve(repository,reports[0][1],'active-deployment-session.json')===sessionFile,
    'ERP_PREVIEW_FALLBACK_SESSION_UNPROVEN');
  const nginx = nativeIngress();
  const assertIdle = () => {
    assertProtectedLock(repository);
    for (const file of [sessionFile,path.join(path.dirname(sessionFile),'active-deployment.jsonl'),
      path.join(state.root,'ingress-transition.json'),path.join(state.root,'protected-detach.json'),
      path.join(repository,'.deploy-state/system-recovery-backup-active.json')]) {
      assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined,'ERP_PREVIEW_FALLBACK_ACTIVE_OPERATION');
    }
    assert.ok(nginx.route === 'edge' && nginx.owner === null,'ERP_PREVIEW_FALLBACK_INGRESS_CHANGED');
    assert.deepEqual(nativeIngress(),nginx,'ERP_PREVIEW_FALLBACK_INGRESS_CHANGED');
    assertPrivatePreviewIngress(docker,nginx.id,'edge');
  };
  assertIdle();
  const history = await new BrowserRoutingStore({directory:path.join(state.root,'publications')}).readErpFrontendHistory();
  const attributed = [...state.publication.registry.builds,...Array.from(history.retiredFrontends.values(),entry=>entry.build)];
  const context = {repository,envFile,sessionFile,docker,assertIdle};
  for (const service of erpFrontendServices) {
    const row = inspectPreviewCarrier(docker,service);
    if (!row || attributed.some(build=>build.image === row.Image && erpFrontendService(build.slotId,build.id) === service
      && build.id === row.Config.Labels['io.sabalan.browser.build-id'])) continue;
    await reconcilePreviewCarrier(context,service,{removeOnly:true});
    assert.equal(inspectPreviewCarrier(docker,service),null,'ERP_PREVIEW_CARRIER_NOT_OWNED');
  }
}

async function main() {
  const [mode,repository,nginxId,sessionFile] = process.argv.slice(2);
  if (mode === 'prepare-carriers') return prepareFallbackCarriers(repository,nginxId,sessionFile);
  if (mode === 'frontend-image') {
    assertProtectedLock(repository);
    const root = path.join(repository,'.deploy-state/erp-blue-green');
    const adoption = JSON.parse(readPinnedContent(path.join(root,'adopted.json'),undefined,{privatePlan:true,maximum:4096}));
    assert.equal(adoption.format,'sabalan-erp-edge-adoption/v1');
    assert.equal(fs.lstatSync(path.join(root,'protected-detach.json'),{throwIfNoEntry:false}),undefined,'ERP_EDGE_ALREADY_DETACHED');
    const directory = path.join(root,'publications');
    assert.ok(!fs.readdirSync(directory).some(entry=>entry.startsWith('.prepared-')),'ERP_EDGE_PREPARED_PUBLICATION_REQUIRES_INSPECTION');
    const {registry} = await new BrowserRoutingStore({directory}).readPublication();
    const current = registry.builds.find(build=>build.id===registry.current.erp);
    // Keep an enrolled canonical slot available for protected rollback. When
    // native retirement has vacated it, the active routed producer supplies
    // the immutable frontend image for the canonical release plan.
    const build = registry.builds.find(item=>erpFrontendService(item.slotId,item.id)==='frontend') ?? current;
    const role = erpFrontendService(build.slotId,build.id);
    const docker = args => execFileSync('docker',['--host','unix:///var/run/docker.sock',...args],
      {encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});
    const id = docker(['ps','-q','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp',
      '--filter','label=com.docker.compose.service='+role]).trim();
    assert.match(id,/^[a-f0-9]{64}$/,'ERP_EDGE_FRONTEND_CARRIER_REQUIRED');
    const [carrier] = JSON.parse(docker(['inspect',id]));
    assert.equal(carrier.Image,build.image,'ERP_EDGE_FRONTEND_IMAGE_CHANGED');
    assert.equal(carrier.Config.Labels['io.sabalan.browser.build-id'],build.id,'ERP_EDGE_FRONTEND_BUILD_CHANGED');
    assert.ok(carrier.State.Running && fs.readFileSync(`/proc/${carrier.State.Pid}/cgroup`,'utf8').includes(id),'ERP_EDGE_FRONTEND_CARRIER_CHANGED');
    console.log(build.image);
    return;
  }
  const state = await inspectProtectedErpFallback(repository);
  if (!state) return;
  if (mode === 'environment') {
    const ingress = JSON.parse(readPinnedContent(path.join(state.root,'configuration','ingress.json'),undefined,{privatePlan:true,maximum:4096}));
    // On this sealed QA generation rollback must use the exact mounted
    // operator verified under FD9, including its original bind source.
    const scripts=process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256==='6b84119c30900a817962e76c2623b6f6ad2eb8fe483f1a201e60c27ee9fbebae'
      ? '/srv/sabalanerp-qa/continuation-558/operator-953538d4/deploy/scripts' : here;
    const variables = {ERP_EDGE_FALLBACK:'1',DEPLOYMENT_ERP_EDGE_IMAGE:state.adoption.edgeImage,
      DEPLOYMENT_ERP_EDGE_ADDRESS:ingress.listenAddress,DEPLOYMENT_ERP_EDGE_NGINX_ADDRESS:ingress.ingressAddress,
      DEPLOYMENT_ERP_EDGE_SUBNET:state.adoption.ingressSubnet,DEPLOYMENT_ERP_EDGE_STATE_DIR:state.root,DEPLOYMENT_ERP_EDGE_SCRIPTS_DIR:scripts};
    for (const [key,value] of Object.entries(variables)) {
      assert.match(value,/^[A-Za-z0-9._:/-]+$/);
      console.log("export "+key+"='"+value+"'");
    }
    return;
  }
  assert.ok(['drained','restore','verify-detach'].includes(mode));
  assert.match(nginxId,/^[a-f0-9]{64}$/);
  const docker = args => execFileSync('docker',['--host','unix:///var/run/docker.sock','exec',nginxId,...args],
    {encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});
  assert.ok(JSON.parse(docker(['cat','/app/recovery-coordination/deployment-maintenance.json'])).deploymentId,'ERP_EDGE_CANONICAL_MAINTENANCE_REQUIRED');
  const rendered = docker(['nginx','-T']);
  if (mode !== 'drained') {
    const edge = /proxy_pass\s+http:\/\/erp-routing-ingress:3199\/?;/;
    if (mode === 'restore') {
      assert.match(rendered,edge,'ERP_EDGE_RETAINED_INGRESS_REQUIRED');
      const {domain} = JSON.parse(readPinnedContent(path.join(state.root,'configuration','ingress.json'),undefined,{privatePlan:true,maximum:4096}));
      const buildId = state.publication.registry.current.erp;
      const probe = (resource, bound) => docker(['wget','-q','-O','-','--header','Host: '+domain,'--header','X-Forwarded-Proto: https',
        '--header','X-Forwarded-For: 127.0.0.1',...(bound ? ['--header','x-deployment-id: '+buildId] : []),
        'http://erp-routing-ingress:3199'+resource]);
      assert.ok(probe('/login',false).includes('dpl='+buildId),'ERP_EDGE_RETAINED_PUBLICATION_REQUIRED');
      assert.deepEqual(JSON.parse(probe('/api/ready',true)),{ready:true,runtimeRole:'standalone'},'ERP_EDGE_RETAINED_BACKEND_NOT_READY');
      return;
    }
    assert.doesNotMatch(rendered,edge,'ERP_EDGE_PROTECTED_DIRECT_INGRESS_REQUIRED');
    assert.match(rendered,/proxy_pass\s+http:\/\/frontend:3000\/?;/,'ERP_EDGE_PROTECTED_DIRECT_INGRESS_REQUIRED');
  }
  for (const kind of ['ui','api','socket']) {
    const journal = new BrowserOperationJournal({directory:path.join(state.root,'journals',kind),instanceId:'0'.repeat(64)});
    await journal.initialize();
    assert.equal((await journal.pending()).length,0,'ERP_EDGE_PROTECTED_FALLBACK_PENDING_WORK');
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().catch(error => {console.error(error.message.split('\n')[0]);process.exitCode = 1;});
}
