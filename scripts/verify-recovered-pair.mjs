// Independent read-only comparison for the d139480a incident. No bearer
// credentials, private claims, deployment commands or authority are returned.
import {createHash,createPublicKey,verify} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';

const operation='deploy-20261231T050600Z-d139480a77c299a1-release';
const actions=['intent','start-worker-once','bind-start-api-once','pair-observed'];
const terminal='e146595c1c5d73c4b8d89b6ed95d55d29bc2b7bf174e8605324ad8cfc1a1253e';
const sha=data=>createHash('sha256').update(data).digest('hex');
const wire=value=>Buffer.from(JSON.stringify(value)+'\n');
function check(ok) { if (!ok) throw new Error('RECOVERY_EVIDENCE_HOLD'); }

function read(file, privateReceipt=false) {
  check(fs.realpathSync(file)===file);
  const info=fs.lstatSync(file);
  check(info.uid===0 && info.isFile() && info.nlink===1 && info.size>0 && info.size<1048576 &&
    !(info.mode&0o022) && (!privateReceipt || (info.mode&0o777)===0o400));
  const raw=fs.readFileSync(file);
  const after=fs.lstatSync(file);
  check(raw.length===info.size && info.dev===after.dev && info.ino===after.ino && info.ctimeMs===after.ctimeMs);
  return raw;
}

function receipts(backup) {
  const base=backup?'/srv/sabalanerp-recovery':'/opt/sabalanerp/reports/deploy';
  const root=path.join(base,'incident-pair-'+operation);
  const drain='eaa9dfc8523039c943b1cbd8790d1fb2a1269d69cbab50511670f666354dfea1';
  if (!backup) check(sha(read(path.join(base,'biometric-reader-drain-'+operation+'.json')))===drain);
  let prior=drain, last, sample;
  for (const action of actions) {
    const raw=read(path.join(root,action+'.signed'),true);
    const ticket=JSON.parse(raw);
    const s=ticket.statement;
    check(raw.equals(wire(ticket)) && s.deploymentId===operation && s.action===action &&
      s.format==='sabalan-incident-pair-return/d139480a/v1' && s.prior===prior &&
      s.until===s.issued+180000 && (!last || last.issued<s.issued));
    const key=createPublicKey({key:Buffer.from(ticket.public,'base64'),type:'spki',format:'der'});
    check(key.asymmetricKeyType==='ed25519' && verify(null,wire(s),key,Buffer.from(ticket.signature,'base64')));
    if (backup) {
      const bytes=read(path.join(root,action+'.measurements'),true);
      check(sha(bytes)===s.evidence);
      const pair=JSON.parse(bytes);
      check(pair.length===2 && pair.every((row,i)=>row.index===i && row.stage===action &&
        row.nonce===s.nonce && row.time<=s.issued && s.issued-row.time<120000) &&
        pair[0].time<pair[1].time && isDeepStrictEqual(pair[0].sample,pair[1].sample));
      sample=pair[0].sample;
    }
    prior=sha(raw);
    last=s;
  }
  // Anchor all signatures to the previously witnessed terminal bytes.
  // Never use these expired, historical authorizations for a new operation.
  check(prior===terminal);
  return {last,sample};
}

export function independent() {
  const {last,sample}=receipts(true);
  check(sample.granted===true && sample.grant===last.grant && sample.journal===last.journal &&
    sample.oldSessions===0 && sample.workerSessions===true && sample.apiProbe==='closed');
  function binding(row,container,image,role,previous) {
    check(row.container===container && row.image===image && row.claim.role===role &&
      row.claim.phase==='ACTIVE' && row.claim.previousSha256===previous && sha(wire(row.claim))===row.pin);
    return {container,image,pin:row.pin};
  }
  const worker=binding(sample.liveWorker,last.workerContainer,last.workerImage,'standalone',last.workerTerminal);
  const api=binding(sample.liveApi,last.api,last.image,'erp-api',last.claim);
  check(sample.liveApi.claim.workerSha256===worker.pin);
  return {worker,api,grant:sample.grant,configured:last.worker};
}

export function serving() {
  const {last}=receipts(false);
  const docker=(...args)=>execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args],
    {encoding:'utf8',timeout:12000,stdio:['ignore','pipe','pipe']});
  const one=values=>{check(values.length===1);return values[0];};
  const ids=docker('ps','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp','-q').trim().split('\n');
  check(ids.every(id=>/^[0-9a-f]{64}$/.test(id)));
  const fleet=JSON.parse(docker('inspect','--type=container',...ids));
  const service=row=>row.Config.Labels['com.docker.compose.service'];
  const w=one(fleet.filter(row=>service(row)==='backend'));
  const a=one(fleet.filter(row=>service(row).startsWith('backend-api-')));
  const coordination='/app/recovery-coordination';
  const mount=(row,dest)=>one(row.Mounts.filter(m=>m.Destination===dest));
  const volume=mount(w,coordination);
  check(volume.Name==='sabalanerp_recovery_coordination' && volume.RW && !mount(a,coordination).RW &&
    mount(a,coordination).Source===volume.Source);
  const variable=name=>one(a.Config.Env.filter(e=>e.startsWith(name+'='))).slice(name.length+1);
  const slot='/erp-api/'+sha(variable('ERP_API_BUILD_ID'));
  check(mount(a,coordination+slot).Source===volume.Source+slot);
  const binding=(row,root,role)=>{
    const raw=read(root+'/deployment-runtime-native.json');
    const claim=JSON.parse(raw);
    check(row.State.Running && row.State.Health.Status==='healthy' && !row.State.Restarting &&
      !row.State.Paused && claim.role===role && claim.phase==='ACTIVE');
    return [{container:row.Id,image:row.Image,pin:sha(raw)},claim];
  };
  const [worker]=binding(w,volume.Source,'standalone');
  const [api,claim]=binding(a,volume.Source+slot,'erp-api');
  check(worker.container===last.workerContainer && api.container===last.api && claim.workerSha256===worker.pin);
  const raw=read('/var/lib/sabalan-blue-green/api-grants/'+sha(claim.buildId)+'/'+worker.pin+'.json');
  check(claim.buildId===variable('ERP_API_BUILD_ID') && isDeepStrictEqual(JSON.parse(raw),
    {format:'sabalan-api-rebind/v1',container:a.Id,image:a.Image,service:service(a),workerSha256:worker.pin}));
  return {worker,api,grant:sha(raw),configured:variable('ERP_API_WORKER_SHA256'),activeWorker:claim.workerSha256};
}

export function compareLivePair(expected,observed) {
  check(isDeepStrictEqual(observed,{...expected,activeWorker:expected.worker.pin}));
}

if (process.argv[1]==='-' && process.argv.length===3) {
  const role=process.argv[2];
  check(process.getuid()===0 && ['primary','independent'].includes(role));
  const inspect=role==='primary'?serving:independent;
  const result=inspect();
  check(isDeepStrictEqual(result,inspect()));
  process.stdout.write(wire(result));
}
