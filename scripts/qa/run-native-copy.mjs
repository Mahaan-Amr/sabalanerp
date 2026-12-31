import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {checkNativeInputs} from './native-copy-evidence.mjs';

const root='/srv/sabalanerp-qa',repo='/opt/sabalanerp',src=root+'/source-checkpoint';
const read=fs.readFileSync,sha=f=>createHash('sha256').update(read(f)).digest('hex');
const write=(p,data,mode=0o400)=>fs.writeFileSync(p,JSON.stringify(data)+'\n',{mode,flag:'wx'});
const run=(bin,args)=>execFileSync(bin,args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
function regular(p,mode=0o400){
  const s=fs.lstatSync(p);
  assert.ok(fs.realpathSync(p)===p && s.uid===0 && s.nlink===1 && (s.mode&511)===mode && s.isFile());
}
export function nativeCopy([action,targetHash,approved]){
  assert.ok(['restore','check','finalize'].includes(action) && process.cwd()===repo && process.getuid()===0);
  const target=root+'/target.json';
  assert.match(targetHash,/^[a-f0-9]{64}$/);
  assert.equal(sha(target),targetHash);
  process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256=targetHash;
  assert.equal(run('node',['deploy/scripts/qa-rehearsal-target.mjs',target,targetHash,repo,root+'/target.env']),'docker-compose.rehearsal.yml');
  const info=JSON.parse(read(target));
  assert.equal(info.applicationCommit,'98bb6b81524df5e8c6669f4b38100873f394fe51');
  assert.equal(info.applicationTree,'377b8536bfb77d108439d78a2b60c5b78b59598a');
  assert.equal(run('docker',['ps','-aq']),'');
  for(const direction of ['-i','-o'])run('iptables',['-C','DOCKER-USER',direction,'tap0','-j','DROP']);
  const db=JSON.parse(run('python3',['-IB','/etc/sabalan-postgres/native_postgres.py','wait-ready']));
  assert.equal(db.socketGid,988);
  assert.equal(db.operator,'sabalanerp');
  assert.equal(db.database,'sabalanerp');
  assert.equal(db.imageSha256,'98c40bbcb9cceb65ebd9f6cb00e117f05e4ada0858ba3e78a8e98fdccb25ba4d');
  const side=src+'/deploy-20261228T175252Z-f7d5949766506ebe-release.sabrec.json';
  const inputs=checkNativeInputs(read(side),read(src+'/inquiry-retirement/deploy-20261216T072957Z-831d96d66885f8e7-release.sqlite.encrypted.json'));
  for(const id of Object.values(inputs.images))assert.equal(run('docker',['image','inspect','--format','{{.Id}}',id]),id);
  const files=root+'/native/scripts/qa',evidence=root+'/evidence',cfg=root+'/config-'+action;
  const bind=(source,target)=>({type:'bind',source,target,read_only:true,bind:{create_host_path:false}});
  const mounts=[bind(src,'/qa-checkpoint'),{...bind(evidence,'/qa-evidence'),read_only:false},
    bind(cfg+'/plan.json','/qa-config/plan.json'),bind('/run/sabalan-postgres','/run/sabalan-postgres')];
  const pins={};
  for(const name of ['restore-native-copy.mjs','native-copy-evidence.mjs']){
    const p=files+'/'+name;
    regular(p);
    pins[name]=sha(p);
    mounts.push(bind(p,'/qa-code/'+name));
  }
  for(const name of ['marker','control',...(action!=='check'?['application.json','recovery.pem']:[])]){
    const p=['marker','control'].includes(name)?'/root/qa-owner/'+name:'/run/qa-copy-keys/'+name;
    regular(p,p.startsWith('/root/')?0o600:0o400);
    if(p.startsWith('/run/'))assert.equal(run('findmnt',['-no','FSTYPE','-T',p]),'tmpfs');
    mounts.push(bind(p,'/qa-private/'+name));
  }
  const volumes={backend_storage_contracts:'storage/contracts',backend_storage_hr_hiring:'storage/hr-hiring',
    backend_storage_accounting_contracts:'storage/accounting-contracts',backend_storage_dispatch_documents:'storage/dispatch-documents',
    backend_storage_support_tickets:'storage/support-tickets',backend_storage_performance_exports:'storage/performance-exports',
    backend_uploads:'uploads',backend_recovery:'storage/recovery',recovery_coordination:'recovery-coordination'};
  const seen=run('docker',['volume','ls','-q']);
  if(seen){
    assert.deepEqual(seen.split('\n').sort(),Object.keys(volumes).map(n=>'sabalanerp_'+n).sort());
    for(const v of JSON.parse(run('docker',['volume','inspect',...seen.split('\n')]))){
      assert.ok(v.Driver==='local' && !v.Options && v.Labels['com.docker.compose.project']==='sabalanerp');
    }
  }
  const runSide=evidence+'/run.json';
  const finalizing=action==='finalize';
  assert.ok(!fs.existsSync(evidence+'/verified.json') && fs.existsSync(evidence+'/bootstrap.started')===finalizing);
  if(finalizing){
    assert.equal(sha(root+'/config-restore/plan.json'),'422e97ac5e8c197b989f3d8306446e15ce5fea4dfc7d6acd57768df6331f52b0');
    assert.equal(db.databaseOid,'119501');
    mounts.push(bind(root+'/config-restore/plan.json','/qa-config/original.json'));
  }
  if(!approved){
    fs.mkdirSync(cfg,{mode:0o700});
    if(!fs.existsSync(runSide))write(runSide,{...JSON.parse(read(side)),remotePath:'/qa-checkpoint/'+inputs.checkpoint+'.sabrec'},0o600);
  }
  regular(runSide,0o600);
  const plan={format:'sabalan-qa-native-copy/v1',action,qaOnly:true,productionAdmission:false,qaTargetPlanSha256:targetHash,
    inputs,pins,runSha256:sha(runSide),target:{name:db.database,oid:db.databaseOid,systemIdentifier:db.systemIdentifier,markerSha256:sha('/root/qa-owner/marker')}};
  const planFile=cfg+'/plan.json';
  if(!approved)write(planFile,plan);
  regular(planFile);
  assert.deepEqual(JSON.parse(read(planFile)),plan);
  const planHash=sha(planFile);
  if(!approved){console.log(planHash);return;}
  assert.equal(approved,planHash);
  const graph={name:'sabalanerp',services:{deployment:{image:inputs.images.backend,pull_policy:'never',network_mode:'none',
    read_only:true,cap_drop:['ALL'],group_add:['988'],security_opt:['no-new-privileges:true'],user:'0:0',working_dir:'/app',
    tmpfs:['/tmp:rw,nosuid,nodev,size=256m,mode=1777'],logging:{driver:'none'},ulimits:{core:0},
    environment:{HOME:'/tmp',NODE_ENV:'test',BACKEND_RUNTIME_ROLE:'control',DEPLOYMENT_DRILL_ISOLATED:'true',
      SABALAN_DATABASE_TRANSPORT:'native-postgres-v1',DEPLOYMENT_REMOTE_MOUNT:'/qa-checkpoint',INQUIRY_RECOVERY_MODE:'erp-only',
      RECOVERY_STORAGE_DIR:'/app/storage/recovery',RECOVERY_COORDINATION_DIR:'/app/recovery-coordination',
      DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:targetHash,QA_COPY_SHA256:planHash},
    volumes:[...mounts,...Object.entries(volumes).map(([source,t])=>({type:'volume',source,target:'/app/'+t}))],
    entrypoint:['sh','scripts/with-backend-control-ownership.sh'],command:['node','/qa-code/restore-native-copy.mjs',action]}},
    volumes:Object.fromEntries(Object.keys(volumes).map(n=>[n,{}]))};
  const compose=['compose','--ansi','never','--progress','quiet','-p','sabalanerp','-f','-'];
  function invoke(args){
    return execFileSync('docker',[...compose,...args],{input:JSON.stringify(graph),cwd:repo,encoding:'utf8',stdio:['pipe','pipe','pipe']});
  }
  const rendered=JSON.parse(invoke(['config','--format','json']));
  assert.deepEqual(Object.keys(rendered.services),['deployment']);
  const owner=rendered.services.deployment;
  assert.equal(owner.network_mode,'none');
  assert.equal(owner.image,inputs.images.backend);
  assert.deepEqual(owner.volumes.map(v=>[v.source,v.target,!!v.read_only]),graph.services.deployment.volumes.map(v=>[v.source,v.target,!!v.read_only]));
  try{
    const output=invoke(['run','--rm','--no-deps','--pull','never','-T','deployment']);
    const success=JSON.parse(output.split('\n').find(l=>l.startsWith('QA_COPY_OK ')).slice(11));
    assert.equal(success.phase,action==='check'?'boundary-verified':'verified');
    console.log(JSON.stringify({phase:success.phase,ledger:success.ledger,oid:success.oid}));
  }catch(e){
    const line=String(e.stdout).split('\n').find(l=>/^QA_COPY_STOP [a-zA-Z0-9_:.,{}"\- ]{1,200}$/.test(l));
    if(line)console.error(line);
    throw e;
  }
}
