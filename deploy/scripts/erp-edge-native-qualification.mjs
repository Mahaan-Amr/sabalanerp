import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {erpFrontendService} from './erp-frontend-slots.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here,'../..');
const digest = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const image = /^sha256:[a-f0-9]{64}$/;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeTests = [
  'persistent multi-release switching and proxy restart retain every old browser build for its full retirement window',
  'lost publication ownership leaves a prepared intent; current traffic survives and a replacement cannot erase or reuse it',
  'ERP-only cutover publishes the qualified UI and rollback selects its immediate predecessor',
];
const witnessTests = [
  'private edge routes both UI slots through one write owner before and after durable rollback',
  'PostgreSQL retains the green contract and one SMS attempt across a durable rollback',
];
const rotationWitness = 'three physical slots rotate repeatedly after native expiry while preserving rollback and legacy attribution';

function assertPassed(raw, names) {
  const tap = raw.toString();
  assert.match(tap,/^# fail 0\r?$/m,'ERP_EDGE_TEST_FAILURE');
  assert.match(tap,/^# skipped 0\r?$/m,'ERP_EDGE_TEST_SKIP');
  for (const name of names) {
    assert.ok(tap.split(/\r?\n/).some(line => /^ok [0-9]+ - /.test(line) && line.replace(/^ok [0-9]+ - /,'') === name),
      'ERP_EDGE_NATIVE_TEST_UNPROVEN');
  }
}

/** Use the protected artifact handoff's root-owned files and exact SHA pin.
 * Require observed test outputs and immutable runtime identities in addition to
 * the plan. The publisher independently repeats production-host observations. */
export function verifyErpNativeQualification({file,sha256,repository,operation}) {
  const raw = readPinnedContent(file,sha256,{privatePlan:true,maximum:64 * 1024});
  const decision = JSON.parse(raw);
  assert.equal(decision.format,'sabalan-erp-native-edge-qualification/v1');
  assert.equal(decision.operation,operation);
  assert.equal(decision.repository,repository);
  assert.match(decision.servingCommit,commit);
  assert.match(decision.candidateCommit,commit);
  for (const field of ['backendImage','blueImage','greenImage','edgeImage']) assert.match(decision[field],image);
  for (const field of ['nativeHostEvidenceSha256','currentDataRollbackEvidenceSha256','interruptedPublicationEvidenceSha256']) assert.match(decision[field],digest);
  const readEvidence = (name,pin) => readPinnedContent(file+'.'+name,pin,{privatePlan:true,maximum:512 * 1024});
  const preview = JSON.parse(readEvidence('preview',decision.nativeHostEvidenceSha256));
  assert.equal(preview.format,'sabalan-erp-private-preview-observation/v1');
  assert.equal(preview.servingCommit,decision.servingCommit);
  assert.equal(preview.candidateCommit,decision.candidateCommit);
  assert.equal(preview.slot.image,decision.greenImage);
  assert.equal(preview.baseline.frontend.image,decision.blueImage);
  assert.equal(preview.baseline.backend.image,decision.backendImage);
  assert.equal(preview.manifestSha256,decision.artifactManifestSha256);
  const slotId = decision.slotId ?? 'frontend_green';
  const slotService = erpFrontendService(slotId,preview.slot.buildId);
  assert.equal(preview.slot.slotId ?? 'frontend_green',slotId,'ERP_EDGE_QUALIFIED_SLOT_CHANGED');
  assert.equal(preview.slot.service,slotService,'ERP_EDGE_QUALIFIED_SLOT_CHANGED');
  const backendCommit = decision.backendCommit ?? decision.servingCommit;
  assert.match(backendCommit,commit);
  assert.equal(preview.backendCommit ?? preview.servingCommit,backendCommit,'ERP_EDGE_QUALIFIED_BACKEND_SOURCE_CHANGED');
  assert.equal(preview.edgeImage ?? preview.baseline.frontend.image,decision.edgeImage,'ERP_EDGE_QUALIFIED_EDGE_CHANGED');
  if (operation==='bootstrap') assert.ok(!preview.publicationSha256 && decision.servingCommit===backendCommit,'ERP_EDGE_BOOTSTRAP_BASELINE_CHANGED');
  assertPassed(readEvidence('durability.tap',decision.interruptedPublicationEvidenceSha256),nativeTests);
  assertPassed(readEvidence('witness.tap',decision.currentDataRollbackEvidenceSha256),
    preview.publicationSha256 ? [...witnessTests,rotationWitness] : witnessTests);
  return {...decision,slotId,slotService,backendCommit};
}

function persist(file,bytes) {
  const fd = fs.openSync(file,'wx',0o400);
  try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  const dir = fs.openSync(path.dirname(file),'r');
  try {fs.fsyncSync(dir);} finally {fs.closeSync(dir);}
}

function qualify(args) {
  const [rehearsal,envFile,artifactFile,artifactPin,target,output,witness,witnessPin,edgeAddress,nginxAddress,ingressSubnet] = args;
  assert.ok(args.length === 11 && process.platform === 'linux' && process.getuid() === 0,'ERP_EDGE_NATIVE_QUALIFICATION_HOST_REQUIRED');
  assert.equal(fs.realpathSync(rehearsal),rehearsal);
  assert.ok(path.isAbsolute(target) && path.isAbsolute(output),'ERP_EDGE_ABSOLUTE_PATHS_REQUIRED');
  const invoke = (program,args) => execFileSync(program,args,{cwd:rehearsal,encoding:'buffer',timeout:240000,maxBuffer:16 * 1024 ** 2,
    stdio:['ignore','pipe','pipe']});
  const docker = args => invoke('docker',['--host','unix:///var/run/docker.sock',...args]);
  const nginxId = docker(['ps','-q','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp',
    '--filter','label=com.docker.compose.service=nginx']).toString().trim();
  assert.match(nginxId,digest);
  const [nginx] = JSON.parse(docker(['inspect',nginxId]));
  const bindings = Object.values(nginx.HostConfig.PortBindings ?? {}).flat();
  assert.ok(bindings.length && bindings.every(binding => ['127.0.0.1','::1'].includes(binding.HostIp)),
    'ERP_EDGE_QUALIFICATION_REQUIRES_LOOPBACK_REHEARSAL');
  const witnessBytes = readPinnedContent(witness,witnessPin,{privatePlan:true,maximum:512 * 1024});
  assertPassed(witnessBytes,witnessTests);
  const previewRaw = invoke(process.execPath,[path.join(here,'erp-blue-green-preview.mjs'),'observe',rehearsal,envFile,artifactFile,artifactPin]);
  const preview = JSON.parse(previewRaw);
  const durability = invoke(process.execPath,['--test',path.join(root,'tests/online-deployment/browser-routing-store.test.mjs')]);
  assertPassed(durability,nativeTests);
  const decision = {format:'sabalan-erp-native-edge-qualification/v1',repository:target,servingCommit:preview.servingCommit,
    candidateCommit:preview.candidateCommit,backendImage:preview.baseline.backend.image,blueImage:preview.baseline.frontend.image,
    greenImage:preview.slot.image,edgeImage:preview.edgeImage,artifactManifestSha256:artifactPin,
    backendCommit:preview.backendCommit,slotId:preview.slot.slotId,
    edgeAddress,nginxAddress,ingressSubnet,nativeHostEvidenceSha256:sha(previewRaw),currentDataRollbackEvidenceSha256:sha(witnessBytes),
    interruptedPublicationEvidenceSha256:sha(durability)};
  fs.mkdirSync(output,{mode:0o700});
  for (const operation of preview.publicationSha256 ? ['promote'] : ['bootstrap','promote']) {
    const file = path.join(output,operation === 'bootstrap' ? 'bootstrap.json' : decision.candidateCommit+'.json');
    const bytes = Buffer.from(JSON.stringify({...decision,operation})+'\n');
    persist(file+'.preview',previewRaw);
    persist(file+'.witness.tap',witnessBytes);
    persist(file+'.durability.tap',durability);
    persist(file,bytes);
    persist(file+'.sha256',sha(bytes)+'\n');
    verifyErpNativeQualification({file,sha256:sha(bytes),repository:target,operation});
    console.log(JSON.stringify({operation,file,sha256:sha(bytes)}));
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv[2],'record');
    qualify(process.argv.slice(3));
  } catch(error) {
    console.error(error.message.split('\n')[0]);
    process.exitCode = 1;
  }
}
