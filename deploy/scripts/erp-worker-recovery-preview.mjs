// Private administrator observer only. Never include this module in the
// configuration host pack or send its inputs to the independent recipient.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual as same} from 'node:util';
import {assertLock} from './maintenance-image-selection.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {validatePreservationJournal} from './preserved-clamav.mjs';
import {erpWorkerSha256, blockedApiHealth, closedPredecessor} from './erp-api-carrier.mjs';
import {observeWorkerInputs, renderPreviousWorker} from './erp-worker-previous-release.mjs';
import {measureIndependentWorkerDefinition} from './erp-worker-independent-observation.mjs';
import {buildWorkerRecoveryDefinition, readPreviousWorkerIdentity} from './erp-worker-definition.mjs';

const root = '/opt/sabalanerp';
const sha = data => createHash('sha256').update(data).digest('hex');
const hash = data => sha(JSON.stringify(data));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_WORKER_PREVIEW_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function docker(...args) {
  const data = execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args],{
    cwd:root,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:['ignore','pipe','ignore'],
    timeout:5000,maxBuffer:16*1024**2});
  try { return args[0] === 'ps' ? data.toString().trim().split(/\s+/) : JSON.parse(data); }
  finally { data.fill(0); }
}

function inspect(inventory, settings) {
  const ids = docker('ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp').sort();
  check(ids.length && ids.every(digest) && new Set(ids).size === ids.length);
  const all = docker('inspect','--type=container',...ids);
  check(same(all.map(row=>row.Id).sort(),ids));
  const live = all.filter(row=>{
    const role = row.Config.Labels['com.docker.compose.service'];
    return role === 'backend' || role.startsWith('backend-api-') ||
      row.Config.Env.some(line=>line.startsWith('BIOMETRIC_WORKSTATION_REGISTRY_DIR=') ||
        line === 'BACKEND_RUNTIME_ROLE=erp-api');
  });
  const base = JSON.parse(settings.composeBase());
  check(live.length === 2);
  const [currentInspect,api] = inventory.carriers.map(carrier=>{
    const {id,image,service}=carrier;
    const row = live.find(item=>item.Id === id);
    const {State:s,Config:{Env,Labels}} = row;
    const entries = Env.filter(line=>line.startsWith('BIOMETRIC_WORKSTATIONS_JSON='));
    check(row.Image === image && row.Name === '/sabalanerp-'+service+'-1' &&
      Labels['com.docker.compose.project'] === 'sabalanerp' && Labels['com.docker.compose.oneoff'] === 'False' &&
      Labels['com.docker.compose.service'] === service && !row.HostConfig.Privileged &&
      s.Status === 'running' && s.Running && !s.Paused && !s.Restarting && !s.Dead && !s.OOMKilled &&
      s.Error === '' && (carrier.health === 'maintenance-closed'
        ? closedPredecessor(carrier) && blockedApiHealth(row,inventory.deploymentId) === carrier.health
        : s.Health.Status === 'healthy') && entries.length === 1 &&
      same(JSON.parse(entries[0].slice('BIOMETRIC_WORKSTATIONS_JSON='.length)),base));
    return row;
  });
  check(erpWorkerSha256(currentInspect) === inventory.priorWorker);
  const images = docker('image','inspect',currentInspect.Image);
  check(images.length === 1 && images[0].Id === currentInspect.Image);
  return {currentInspect,apiRows:[api],immutableImageInspect:images[0]};
}

// The outer SSH observer owns the current SQL lease, journal and ingress
// checks. The borrowed FD9 must be the same original flock throughout.
export async function previewWorkerRecovery({session,reports,pin,settings,inventory,guard,rows}) {
  let environmentBytes, disposable, rebuilt;
  try {
    const {deploymentId,phase} = session;
    const first = validatePreservationJournal(rows);
    const entries = rows.filter(row=>row.event === 'biometric-reader-inventory');
    const beat = rows.at(-1);
    const inventorySha256 = hash(inventory);
    check(reports === root+'/reports/deploy' && settings.reports === reports &&
      pin.socketDirectory === '/run/sabalan-postgres' && Number.isSafeInteger(pin.socketGid) && pin.socketGid > 0 &&
      phase === 'TRAFFIC_BLOCKED' && session.bootstrap === false &&
      session.previousApplicationTopology === 'erp-only' && session.targetApplicationTopology === 'erp-only' &&
      first.event === 'deployment-prepared' && first.deploymentId === deploymentId &&
      same(first.details.maintenanceImages,session.maintenanceImages) &&
      entries.length === 1 && entries[0].phase === phase && entries[0].previousHash === inventory.heartbeat &&
      entries[0].details.inventorySha256 === inventorySha256 && same(entries[0].details.inventory,inventory) &&
      beat.event === 'lease-heartbeat' && beat.phase === phase &&
      rows.slice(entries[0].sequence).every(row=>row.phase === phase && row.event === 'lease-heartbeat') &&
      inventory.carriers.length === 2 && inventory.carriers[0].service === 'backend' &&
      /^backend-api-[a-f0-9]{48}$/.test(inventory.carriers[1].service));
    const owner = process.pid, original = hash([session,pin,rows,inventory]);
    async function verify() {
      assertLock(root);
      check(await guard() === true && owner === process.pid && hash([session,pin,rows,inventory]) === original &&
        Date.parse(beat.details.leaseExpiresAt) > Date.now()+30000);
      settings.assertRegistryDisabled();
      settings.check();
      assertLock(root);
    }
    await verify();
    const previous = inspect(inventory,settings);
    const {id,image} = inventory.carriers[0];
    const {inputs,recheck} = observeWorkerInputs({id,image,currentInspect:previous.currentInspect});
    const environmentBindSha256 = inputs.environmentBindProof.expectedSha256;
    const render = renderPreviousWorker({reports,releaseId:inputs.releaseId,sourceCommit:inputs.sourceCommit,
      backendImage:image,nginxImage:session.rollbackReleaseSet.nginx,socketGid:pin.socketGid,environmentBindSha256});
    check(render.configHash === inputs.expectedComposeLabels['com.docker.compose.config-hash']);
    recheck();
    await verify();
    environmentBytes = readPinnedContent(root+'/deploy/.env.prod',environmentBindSha256,{maximum:1024**2});
    disposable = Buffer.from(environmentBytes);
    const {workerDefinitionSha256} = measureIndependentWorkerDefinition(
      {...previous,inventory,environmentBytes:disposable},{...session,inventorySha256},inputs,render);
    check(digest(workerDefinitionSha256));
    await verify();
    recheck();
    // Independently rebuild from a second live census. The canonical builder
    // exercises both enrolled and legacy API renders entirely in memory.
    // No unsigned preview substitutes for the later encrypted member check.
    const fresh = inspect(inventory,settings);
    rebuilt = buildWorkerRecoveryDefinition({...fresh,inventory,environmentBytes,canonicalService:render.canonicalService},
      {...inputs,deploymentId,inventorySha256,originalOverrides:render.originalOverrides});
    check(workerDefinitionSha256 === rebuilt.definitionSha256 && sha(rebuilt.bytes) === workerDefinitionSha256);
    const prior = readPreviousWorkerIdentity(rebuilt.bytes,inventory,{inventorySha256,definitionSha256:workerDefinitionSha256});
    check(prior.containerId === id && prior.backendImage === image && prior.configHash === render.configHash &&
      prior.releaseId === inputs.releaseId && prior.sourceCommit === inputs.sourceCommit &&
      prior.environmentBindSha256 === environmentBindSha256);
    recheck();
    await verify();
    return Object.freeze({workerDefinitionSha256});
  } catch { throw failure(); }
  finally {
    disposable?.fill(0);
    environmentBytes?.fill(0);
    rebuilt?.bytes.fill(0);
  }
}
