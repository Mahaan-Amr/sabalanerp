import {closedReleasePair} from './erp-enrolled-return.mjs';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const sha=v=>createHash('sha256').update(v).digest('hex');
const canonical=v=>JSON.stringify(v,(_,x)=>x && typeof x==='object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])) : x);
function setup() {
  const files=new Map(), terminals=[],carriers=[],rows=[];
  const buildId='erp_older',root='/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
  const controlImage='sha256:'+'0'.repeat(64);
  const inventory={carriers,readers:[{}, {buildId}],candidateBackend:controlImage,previousBackend:'sha256:'+'1'.repeat(64)};
  const input={inventory,terminals,rows,databaseOid:'12',systemIdentifier:'345',
    session:{bootstrap:false,controlImage,phase:'RELEASE_STARTED'},read:p=>files.get(p)};
  function close(a) {
    return {...a,phase:'QUIESCENT',activeClaimSha256:sha(canonical(a)+'\n'),nativeReaped:true,databaseQuiet:true,
      nativeStatus:0,stoppedBySignal:true};
  }
  function instance(i) {
    const instanceId=String(i).repeat(48);
    return {instanceId,namespace:'sabalan-rt-'+instanceId,guardian:{pid:1,bootId:'abc',pidNamespace:'pid:['+i+']'}};
  }
  let worker;
  for(let i=0;i<2;i++) {
    const service=i?'backend-api-'+sha(buildId).slice(0,48):'backend';
    const image=i?'sha256:'+'2'.repeat(64):inventory.previousBackend;
    const dir=i?root+'/erp-api/'+sha(buildId):root;
    const a={...instance(i+1),phase:'ACTIVE',format:'sabalan-runtime-native/v1',role:i?'erp-api':'standalone',
      clusterIdentifier:'345',initialDatabase:{name:'sabalanerp',oid:'12'},connection:{port:5432},commandSha256:'e'.repeat(64),
      ...(i?{buildId,workerSha256:inventory.priorWorker}:{})};
    const old=close(a);
    const prior=canonical(old);
    if(!i)inventory.priorWorker=old.activeClaimSha256;
    terminals.push(sha(prior));
    const previousSha256=sha(prior+'\n');
    files.set(dir+'/deployment-runtime-history/'+previousSha256+'.json',Buffer.from(prior+'\n'));
    const b=close({...a,...instance(i+3),previousSha256,...(i?{workerSha256:worker}:{})});
    if(!i)worker=b.activeClaimSha256;
    files.set(dir+'/deployment-runtime-native.json',Buffer.from(canonical(b)+'\n'));
    carriers.push({service,image,id:String(i+1).repeat(64),activeClaimSha256:old.activeClaimSha256});
    rows.push({Id:String(i+3).repeat(64),Image:i?image:controlImage,RestartCount:0,Config:{Labels:{'com.docker.compose.service':service}},
      State:{Status:'exited',Pid:0,ExitCode:0,Error:'',Running:false,Paused:false,Restarting:false,Dead:false,OOMKilled:false,
        StartedAt:'2026-01-02T10:00:0'+i+'.123Z',FinishedAt:'2026-01-02T10:00:0'+(5-i)+'.456Z'},
      HostConfig:{Privileged:false,AutoRemove:false,PublishAllPorts:false,NetworkMode:'sabalanerp_app_network',
        RestartPolicy:{Name:'no',MaximumRetryCount:0},PortBindings:null},NetworkSettings:{Ports:{}}});
  }
  return {input,files};
}
test('independent closure binds the archived terminal hash separately from the raw file digest',()=>{
  const {input}=setup();
  const proof=closedReleasePair(input);
  assert.deepEqual(proof.map(row=>row[3]),input.terminals);
  assert.deepEqual(proof.map(row=>row[0]),input.rows.map(r=>r.Id));
});
test('mixed, running, reused and unjournaled candidates fail closed',()=>{
  for(const change of [
    x=>x.rows[1].State.Status='created',x=>x.rows[0].State.Running=true,x=>x.rows[1].State.ExitCode=143,
    x=>x.rows[1].Id=x.inventory.carriers[0].id,x=>x.rows[1].Image=x.session.controlImage,
    x=>x.rows[1].State.FinishedAt='2026-01-02T10:00:09.000Z',x=>x.session.phase='TRAFFIC_OPENED',
    x=>x.inventory.priorWorker='f'.repeat(64),x=>x.terminals[1]='f'.repeat(64),x=>x.databaseOid='543',
    x=>x.rows[0].HostConfig.RestartPolicy.Name='always',x=>x.rows[1].RestartCount=1
  ]) {
    const {input}=setup(); change(input);
    assert.throws(()=>closedReleasePair(input));
  }
});
test('missing terminal archives and changed claim bytes fail closed',()=>{
  for(let i=0;i<4;i++){
    const {input,files}=setup();
    const key=[...files.keys()][i],original=files.get(key);
    files.set(key,Buffer.concat([original,Buffer.from(' ')]));
    assert.throws(()=>closedReleasePair(input));
    files.delete(key);
    assert.throws(()=>closedReleasePair(input));
  }
});

import {candidateStop} from './erp-enrolled-return.mjs';
function runningPair(step) {
  const {input,files}=setup();
  const image='sha256:'+sha('web');
  Object.assign(input.session,{deploymentId:'deployment',targetCommit:'1'.repeat(40),rollbackReleaseSet:{frontend:image}});
  const keys=[...files.keys()].filter(key=>key.endsWith('/deployment-runtime-native.json'));
  for(const [i,key] of keys.entries()) {
    if(i===1 && step==='worker') break;
    const claim=JSON.parse(files.get(key));
    for(const name of ['nativeReaped','databaseQuiet','nativeStatus','stoppedBySignal','activeClaimSha256']) delete claim[name];
    claim.phase='ACTIVE';
    files.set(key,Buffer.from(canonical(claim)+'\n'));
    Object.assign(input.rows[i].State,{Status:'running',Pid:13+i,Running:true,FinishedAt:'0001-01-01T00:00:00Z'});
    input.rows[i].NetworkSettings.Ports={'5000/tcp':null};
  }
  const browsers=['frontend','frontend-green'].map((name,i)=>({
    Id:sha(name),Image:image,Name:'/sabalanerp-'+name+'-1',RestartCount:0,
    Config:{Labels:{'com.docker.compose.service':name,'com.docker.compose.project':'sabalanerp','com.docker.compose.oneoff':'False'}},
    HostConfig:{RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0},AutoRemove:false,Privileged:false},
    State:{...input.rows[1].State,Pid:step==='api'?22+i:0}
  }));
  return {input,browsers};
}
test('stop observation binds the active claims, browser lifetimes and exact remaining reader',()=>{
  const prior=[];
  for(const step of ['api','worker']) {
    const {input,browsers}=runningPair(step);
    const actual=candidateStop(input,browsers);
    const gated={...input,session:{...input.session,phase:'GATES_PASSED'}};
    assert.deepEqual(candidateStop(gated,browsers),{...actual,phase:'GATES_PASSED'});
    const unrelated=structuredClone(browsers);
    unrelated[0].State.StartedAt=input.rows[0].State.StartedAt;
    assert.throws(()=>candidateStop(gated,unrelated));
    assert.throws(()=>candidateStop({...input,session:{...input.session,phase:'TRAFFIC_OPENED'}},browsers));
    assert.equal(actual.step,step);
    prior.push(actual.readers.map(r=>r[4]));
    assert.throws(()=>closedReleasePair(input));
    for(const change of [
      x=>x.input.rows[0].State.Pid=0,x=>x.input.rows[0].NetworkSettings.Ports={'5000/tcp':[{}]},
      x=>x.input.rows[1].State.ExitCode=1,x=>x.browsers.reverse(),x=>x.browsers[0].Id=x.input.rows[0].Id,
      x=>x.browsers[0].State.Running=!x.browsers[0].State.Running,x=>x.input.terminals.reverse()
    ]) {
      const x=runningPair(step);change(x);
      assert.throws(()=>candidateStop(x.input,x.browsers));
    }
  }
  assert.deepEqual(...prior);
});
