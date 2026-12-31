import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {checkNativeInputs} from './native-copy-evidence.mjs';
const root='/srv/sabalanerp-qa',repo='/opt/sabalanerp',e=root+'/evidence',files=root+'/native/scripts/qa';
const sha=data=>createHash('sha256').update(data).digest('hex');
function hash(path,mode=0o400){
  const s=fs.lstatSync(path);
  assert.ok(fs.realpathSync(path)===path && s.isFile() && s.nlink===1 && s.uid===0 && (s.mode&511)===mode);
  return sha(fs.readFileSync(path));
}
const run=(cmd,args,input)=>execFileSync(cmd,args,{input,encoding:'utf8',timeout:90000,stdio:['pipe','pipe','pipe']}).trim();
export function lease([action,approved]){
  assert.ok(['plan','prepare','apply'].includes(action) && process.cwd()===repo && process.getuid()===0);
  const lock=repo+'/.deploy-state/deployment.lock';
  assert.equal(fs.readlinkSync('/proc/self/fd/9'),lock);
  assert.equal(fs.fstatSync(9).ino,fs.lstatSync(lock).ino);
  assert.match(fs.readFileSync('/proc/self/fdinfo/9','utf8'),/lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE/);
  const target='3df976edacf0543ceb50ec7819d323c82b7f40b627b6934102451dad62ea972d';
  process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256=target;
  assert.equal(run('node',['deploy/scripts/qa-rehearsal-target.mjs',root+'/target.json',target,repo,root+'/target.env']),'docker-compose.rehearsal.yml');
  assert.equal(sha(fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()),'7a70108d417c2943c9b610ed4edfe7fc8113dcd3c4a0bfed5064f5d12438661f');
  for(const direction of ['-i','-o'])run('iptables',['-C','DOCKER-USER',direction,'tap0','-j','DROP']);
  const rows=run('docker',['ps','-aq','--no-trunc']);
  assert.match(rows,/^[0-9a-f]{64}$/);
  const [ng]=JSON.parse(run('docker',['inspect',rows]));
  assert.ok(ng.State.Running && ng.Config.Labels['com.docker.compose.project']==='sabalanerp' &&
    ng.Config.Labels['com.docker.compose.service']==='nginx' && ng.Image==='sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10');
  for(const port of ['80','443'])assert.deepEqual(ng.HostConfig.PortBindings[port+'/tcp'],[{HostIp:'127.0.0.1',HostPort:port}]);
  assert.ok(ng.Mounts.some(v=>v.Name==='sabalanerp_recovery_coordination' && !v.RW));
  const database=JSON.parse(run('python3',['-IB','/etc/sabalan-postgres/native_postgres.py','wait-ready']));
  assert.ok(database.socketGid===988 && database.systemIdentifier==='7725397776998772781' && database.databaseOid==='119501');
  const src=root+'/source-checkpoint/';
  const inputs=checkNativeInputs(fs.readFileSync(src+'deploy-20261228T175252Z-f7d5949766506ebe-release.sabrec.json'),
    fs.readFileSync(src+'inquiry-retirement/deploy-20261216T072957Z-831d96d66885f8e7-release.sqlite.encrypted.json'));
  assert.equal(run('sha256sum',[src+inputs.checkpoint+'.sabrec']).split(' ')[0],inputs.expectedSha256);
  const restore=root+'/config-finalize/plan.json',config=root+'/lease.json';
  const code=['native-copy-evidence.mjs','reconcile-native-copy.mjs'];
  const plan={qaOnly:true,productionAdmission:false,database,target,nginx:rows,marker:hash('/root/qa-owner/marker',0o600),
    boot:'45ded020859b08228db16b47bee1f1256c1cc2c79efd81837d053f5e7636e9dd',proof:hash(e+'/production-terminal-proof.json'),
    report:hash(e+'/verified.json',0o600),restore:hash(restore),pins:code.map(f=>hash(files+'/'+f))};
  assert.equal(plan.proof,'594b820ad4eaaf0e2fc42126dfa250fe8715372156c095594998904bf54e965e');
  assert.equal(plan.restore,'3c20d99fad580ccc081f4a01e90eb6582147b35d9245932c3abb28be7ea337c8');
  if(action==='plan')fs.writeFileSync(config,JSON.stringify(plan)+'\n',{mode:0o400,flag:'wx'});
  assert.deepEqual(JSON.parse(fs.readFileSync(config)),plan);
  if(action==='plan'){console.log(hash(config));return;}
  assert.equal(hash(config),approved);
  if(action==='apply')for(const domain of ['sabalan561.qa.test','retired561.qa.test']){
    assert.equal(run('curl',['--noproxy','*','--max-time','10','--cacert',root+'/qa-certs/live/sabalan561.qa.test/fullchain.pem',
      '--resolve',domain+':443:127.0.0.1','-sS','-o','/dev/null','-w','%{http_code}','https://'+domain+'/']),'503');
    console.log(domain,'503');
  }
  const bind=(source,target,read_only=true)=>({type:'bind',source,target,read_only,bind:{create_host_path:false}});
  const graph={name:'sabalanerp',services:{deployment:{
    image:inputs.images.backend,pull_policy:'never',network_mode:'none',read_only:true,user:'0:0',working_dir:'/app',cap_drop:['ALL'],
    security_opt:['no-new-privileges:true'],group_add:['988'],logging:{driver:'none'},ulimits:{core:0},
    tmpfs:['/tmp:rw,nosuid,nodev,size=32m,mode=1777'],
    environment:{HOME:'/tmp',NODE_ENV:'test',BACKEND_RUNTIME_ROLE:'control',DEPLOYMENT_DRILL_ISOLATED:'true',
      SABALAN_DATABASE_TRANSPORT:'native-postgres-v1',INQUIRY_RECOVERY_MODE:'erp-only',DEPLOYMENT_REPORT_DIR:'/qa-reports',
      RECOVERY_COORDINATION_DIR:'/app/recovery-coordination',RECOVERY_STORAGE_DIR:'/app/storage/recovery',
      DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:target,QA_RECONCILE_503_PROVEN:String(action==='apply')},
    volumes:[...code.map(f=>bind(files+'/'+f,'/qa-code/'+f)),bind(config,'/qa-config/lease.json'),bind(restore,'/qa-config/restore.json'),
      bind('/run/sabalan-postgres','/run/sabalan-postgres'),bind(e,'/qa-evidence',false),bind(root+'/reports','/qa-reports'),
      ...['marker','control'].map(f=>bind('/root/qa-owner/'+f,'/qa-private/'+f)),
      'recovery_coordination:/app/recovery-coordination','backend_recovery:/app/storage/recovery:ro'],
    entrypoint:['sh','scripts/with-backend-control-ownership.sh'],command:['node','/qa-code/reconcile-native-copy.mjs',action,approved]}},
    volumes:{recovery_coordination:{external:true,name:'sabalanerp_recovery_coordination'},backend_recovery:{external:true,name:'sabalanerp_backend_recovery'}}};
  try{
    const out=run('docker',['compose','--ansi','never','--progress','quiet','-p','sabalanerp','-f','-','run','--rm','--no-deps','--pull','never','-T','deployment'],JSON.stringify(graph));
    const success='QA_LEASE_'+action.toUpperCase();
    assert.ok(out.split('\n').includes(success));
    console.log(success);
  }catch(err){
    console.error(String(err.stdout).match(/QA_LEASE_REFUSED [a-zA-Z0-9.:_-]+/)?.[0]??'QA_CONTROL_REFUSED');
    throw err;
  }
}