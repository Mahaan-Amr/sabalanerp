// Private primary administrator observation only. The caller authenticates the
// operator, live systemd owner and deployment lock around this read.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import * as host from './biometric-registry-host.mjs';
import * as primary from './biometric-primary-observation.mjs';
import {configurationState} from './biometric-registry-state.mjs';
import {verifyBiometricFleet,registrySource,registryTarget} from './biometric-registry-binding.mjs';
import {snapshot} from './biometric-registry-checkpoint.mjs';
import {verifyEnrollmentFleet} from './erp-enrollment-fleet.mjs';
import {generationOneBoundary,completedEnrollmentCheckpoint} from './erp-generation-one-boundary.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';

const repository='/opt/sabalanerp';
const reports=repository+'/reports/deploy';
const local='/var/lib/sabalanerp/biometric-checkpoints';
const coordination='/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const sha=data=>createHash('sha256').update(data).digest('hex');
const failure=()=>new Error('BIOMETRIC_ENROLLMENT_OBSERVATION_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }
function read(path,mode,maximum=65536) {
  check((fs.lstatSync(path).mode & 0o7777)===mode);
  return readPinnedContent(path,undefined,{maximum});
}

function journal(path) {
  const raw=read(path,0o600,16*1024**2);
  const text=raw.toString('utf8');
  check(raw.equals(Buffer.from(text)) && text.endsWith('\n'));
  let previous=null;
  const rows=text.slice(0,-1).split('\n').map((line,i)=>{
    const row=JSON.parse(line);
    const {hash,...body}=row;
    check(JSON.stringify(row)===line && row.sequence===i+1 && row.previousHash===previous &&
      hash===sha(JSON.stringify(body)));
    previous=hash;
    return row;
  });
  return {text,rows};
}

// Do not expose Docker environment, labels, diagnostics or full mount lists.
export function enrollmentReader(row) {
  const {Config:{Labels:labels},State:s}=row;
  const service=labels['com.docker.compose.service'];
  const worker=service==='backend';
  const mounts=row.Mounts.filter(m=>m.Destination===registryTarget);
  const [mount]=mounts;
  check(mounts.length===1 && mount.Source===registrySource && mount.Type==='bind' &&
    mount.RW===false && mount.Propagation==='rprivate' && s.Error==='' && s.Health.Status==='healthy' &&
    labels['com.docker.compose.oneoff']==='False' && labels['com.docker.compose.project']==='sabalanerp' &&
    (worker || /^backend-api-[a-f0-9]{48}$/.test(service)));
  return {container:row.Id,image:row.Image,service,buildId:worker?null:labels['io.sabalan.browser.build-id'],
    project:labels['com.docker.compose.project'],oneoff:false,role:worker?'standalone':'erp-api',
    source:mount.Source,target:mount.Destination,type:mount.Type,readOnly:!mount.RW,propagation:mount.Propagation,
    restartCount:row.RestartCount,state:{status:s.Status,running:s.Running,pid:s.Pid,health:s.Health.Status,
      paused:s.Paused,dead:s.Dead,restarting:s.Restarting,oomKilled:s.OOMKilled,exitCode:s.ExitCode,
      error:s.Error,startedAt:s.StartedAt}};
}

export function observedFleet(rows) {
  check(rows.length===2);
  return rows.map(row=>{
    host.verifyRunningBind(row);
    return enrollmentReader(row);
  });
}

function cut(input) {
  const {deploymentId,releaseId,targetCommit,sessionPath,maintenanceSha256,operationId,kind}=input;
  for (const dir of [reports,local,coordination,registrySource,repository+'/.deploy-state']) {
    const stat=fs.lstatSync(dir);
    check(stat.uid===0 && stat.isDirectory() && !(stat.mode&0o022) && fs.realpathSync(dir)===dir);
  }
  const session=JSON.parse(read(sessionPath,0o600,1024**2));
  check(session.deploymentId===deploymentId && session.releaseId===releaseId && session.targetCommit===targetCommit &&
    session.phase==='GATES_PASSED' && session.bootstrap===false && digest(session.leaseToken) &&
    session.previousApplicationTopology==='erp-only' && session.targetApplicationTopology==='erp-only' &&
    session.maintenanceImages.planSha256===maintenanceSha256 &&
    session.maintenanceImages.content.applicationCommit===targetCommit &&
    session.maintenanceImages.content.images.backend.image===session.controlImage &&
    same(session.maintenanceImages.content.target,{composeFile:'docker-compose.prod.yml',qaPlanSha256:null}));
  const advisory=JSON.parse(read(repository+'/.deploy-state/edge-advisory-'+deploymentId+'.json',0o400,4096));
  const marker=JSON.parse(read(coordination+'/deployment-maintenance.json',0o600,8192));
  const {text:deployment,rows}=journal(reports+'/active-deployment.jsonl');
  const {text:registry,rows:entries}=journal(reports+'/biometric-registry/biometric-registry.jsonl');
  const beat=rows.at(-1);
  check(same(rows[0].details.maintenanceImages,session.maintenanceImages) &&
    marker.deploymentId===deploymentId && marker.releaseId===releaseId &&
    rows.filter(row=>row.event==='maintenance-activated').length===1 &&
    !rows.some(row=>['maintenance-deactivation-requested','deployment-finished'].includes(row.event)) &&
    beat.event==='lease-heartbeat' && beat.phase===session.phase && Date.parse(beat.at)<=Date.now() &&
    entries.length===(kind==='carrier'?4:7) && entries[0].details.actor===session.owner);
  const state=configurationState(reports);
  const pointer=state.inspectGenerationOne();
  const current=state.current();
  const prefix=entries.slice(0,4);
  const {receipt,inventory}=generationOneBoundary({rows,registry:prefix,current});
  const preparation=JSON.parse(read(reports+'/biometric-registry.prepared.json',0o400,1024));
  check(pointer.pending===null && same(pointer.value,current) &&
    !fs.readdirSync(reports).some(name=>name.startsWith('biometric-registry.prepared.json.')) &&
    same(preparation,{generation:1,previous:null,operationId:receipt.details.operationId,
      reference:current.recoveryReference,journalAnchor:prefix[2].hash}));
  const rollbackReleaseSetSha256=sha(JSON.stringify(Object.keys(session.rollbackReleaseSet).sort()
    .map(key=>[key,session.rollbackReleaseSet[key]])));
  check(inventory.details.inventory.rollbackReleaseSetSha256===rollbackReleaseSetSha256 &&
    session.rollbackReleaseSet.backend===inventory.details.inventory.previousBackend);
  const writer=receipt.details.operationId;
  const names=[current.recoveryReference+'.sabrec',writer+'-installation.json',writer+'-initial.json',
    writer+'-evidence.json',operationId+'-carrier.json'];
  if (kind==='deployment') {
    const checkpointReference=entries[5].details.reference;
    completedEnrollmentCheckpoint({registry:entries,prefix,session,operation:operationId,beat,now:Date.now(),
      evidence:{...current,journalAnchor:entries[6].hash},
      binding:{deploymentId,releaseId,targetCommit,phase:session.phase,checkpointReference,...current}});
    names.push(checkpointReference+'.sabrec',operationId+'-deployment.json',operationId+'-evidence.json');
  }
  check(same(fs.readdirSync(local).sort(),names.sort()));
  const files=Object.fromEntries(names.map(name=>[name,sha(read(local+'/'+name,0o600,600000))]));
  check(names.filter(n=>n.endsWith('.sabrec')).every(n=>files[n]===n.slice(0,-7)));
  const carrier=JSON.parse(read(local+'/'+operationId+'-carrier.json',0o600));
  check(carrier.command===input.command && carrier.operationId===operationId && carrier.kind==='carrier' &&
    carrier.heartbeat===beat.hash && carrier.journalAnchor===prefix[3].hash);
  if (kind==='deployment') {
    const requested=JSON.parse(read(local+'/'+operationId+'-deployment.json',0o600));
    check(same(requested,{...carrier,kind,deployment:{deploymentId,releaseId,targetCommit,phase:session.phase,
      checkpointReference:entries[5].details.reference,...current}}));
  }
  return {session,marker,advisory,deployment,registry,beat,inventory,current,files,rollbackReleaseSetSha256,
    journalAnchor:prefix[3].hash,pointer:[pointer.dev,pointer.ino,pointer.ctime].map(String)};
}

async function sample(input,observed) {
  const {session,advisory,beat,inventory,current,journalAnchor,rollbackReleaseSetSha256}=observed;
  const {deploymentId,releaseId,targetCommit,phase}=session;
  const lease=await host.observeBiometricLease(session);
  const {databaseOid,systemIdentifier,holder:[pid,birth],expires}=lease;
  check(same(advisory.session,[pid,birth,'postgres',systemIdentifier]) &&
    expires===Date.parse(beat.details.leaseExpiresAt) && expires>Date.now()+30000);
  const readers=host.inventory();
  const script=fileURLToPath(new URL('../../backend/dist/services/biometricWorkstationRegistry.js',import.meta.url));
  readPinnedContent(script,undefined,{maximum:1024**2});
  const registry=createRequire(import.meta.url)(script);
  const base=registry.parseRegistryBase(readers.baseJson);
  check(same(registry.readRegistry(registrySource,base,true),{}) &&
    same(fs.readdirSync(registrySource),['workstations.json']));
  verifyBiometricFleet(registry,base,readers.expectedIds,readers.rows);
  verifyEnrollmentFleet({inventory,session,initial:readers});
  const fleet=observedFleet(readers.rows);
  const localFiles={...observed.files};
  if (input.kind==='deployment') {
    const suffix=JSON.parse(observed.registry.trimEnd().split('\n')[5]);
    const reference=suffix.details.reference;
    delete localFiles[input.operationId+'-deployment.json'];
    delete localFiles[input.operationId+'-evidence.json'];
    delete localFiles[reference+'.sabrec'];
  }
  const initial=snapshot(base,{});
  try {
    check(same(await host.observeBiometricLease(session),lease) && same(cut(input),observed));
    return {format:'sabalan-biometric-source-observation/v1',target:'production',operationId:input.operationId,
      maintenanceSha256:input.maintenanceSha256,rollbackReleaseSetSha256,initialMemberSha256:sha(initial),localFiles,
      cut:{deploymentId,releaseId,targetCommit,phase,databaseOid,systemIdentifier,leaseExpiresAt:expires},
      holder:'sabalan-lock-'+deploymentId,advisoryId:741936425,pid,birth,heartbeat:beat.hash,
      ...current,journalAnchor,fleet};
  } finally { initial.fill(0); }
}

export async function observeEnrollment(input) {
  try {
    check(process.platform==='linux' && process.geteuid()===0 && input.command==='verify-enrollment' &&
      ['carrier','deployment'].includes(input.kind) && input.sessionPath===reports+'/active-deployment-session.json' &&
      digest(input.operationId) && digest(input.maintenanceSha256) && /^[a-zA-Z0-9_-]{1,43}$/.test(input.releaseId) &&
      input.deploymentId==='deploy-'+input.releaseId && /^[a-f0-9]{40}$/.test(input.targetCommit));
    const observed=cut(input);
    primary.checkIngress();
    const source=await sample(input,observed);
    check(same(source,await sample(input,observed)));
    primary.checkIngress();
    const result={source,deployment:observed.deployment,registry:observed.registry};
    check(same(cut(input),observed) && !JSON.stringify(result).includes(observed.session.leaseToken));
    return result;
  } catch { throw failure(); }
}
