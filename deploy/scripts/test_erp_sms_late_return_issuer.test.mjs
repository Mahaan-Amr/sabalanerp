const {checkStopSuccessor}=await import('./biometric-installation-issuer.mjs');
const {checkReturnPair}=await import('./biometric-registry-issuer-validation.mjs');
const {verifyInstallationRecoveryCensus}=await import('./erp-installation-recovery-census.mjs');
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const hash=s=>createHash('sha256').update(s).digest('hex');
test('independent observer requires the complete signed closed pair and unmodified enrollment',()=>{
  const image = 'sha256:'+hash('original'), controlImage = 'sha256:'+hash('candidate');
  const stagedFleetSha256 = hash('staged'), receiptHash = hash('receipt'), configHash = hash('config');
  const api = {service:'backend-api-'+'f'.repeat(48),container:hash('api'),image:'sha256:'+hash('apiImage')};
  const worker = {service:'backend',container:hash('enrolled'),image,state:{status:'created',pid:0}};
  const state=(i)=>({status:'exited',pid:0,running:false,paused:false,restarting:false,dead:false,
    oomKilled:false,exitCode:0,error:'',startedAt:'2026-01-02T10:00:0'+i+'.123Z',finishedAt:'2026-01-02T10:00:0'+(5-i)+'.456Z'});
  const replacement={...worker,image:controlImage,container:hash('replacement'),state:state(0)};
  const fleet=[replacement,{...api,state:state(1)}];
  const closedPair=fleet.map(({container,state},i)=>[container,state.startedAt,state.finishedAt,hash('prior'+i),hash('active'+i),hash('closed'+i)]);
  const request = {phase:'RELEASE_STARTED',deploymentId:'deploy-20261230T010200Z-abcdef1234567890-release',
    heartbeat:hash('heartbeat'),workerReference:hash('cipher'),inventorySha256:hash('inventory'),recoveryReference:hash('registry'),
    closedPairSha256:hash(JSON.stringify(closedPair))};
  const {deploymentId,heartbeat,inventorySha256,workerReference,recoveryReference} = request;
  const records = ['intent','removed','created'].map((step,i)=>({deploymentId,heartbeat,inventorySha256,workerReference,
    enrolledId:worker.container,stagedFleetSha256,enrolledCutSha256:hash(JSON.stringify([stagedFleetSha256,receiptHash,recoveryReference])),
    image:controlImage,configHash,step,id:i===2?replacement.container:worker.container}));
  const observed = {fleet,controlImage,workerChange:{configHash,records},closedPair};
  const initial = {containers:[worker.container,api.container].sort(),images:[worker.image,api.image].sort()};
  const validate = (source,r=request)=>checkReturnPair({source,r,original:[worker,api],initial,receiptHash,stagedFleetSha256});
  validate(observed);
  const gated=(source,binding,releaseBeat)=>checkReturnPair({source,
    r:{...binding,phase:'GATES_PASSED',heartbeat:hash('gates')},
    original:[worker,api],initial,receiptHash,stagedFleetSha256,releaseBeat});
  gated(observed,request,heartbeat);
  assert.throws(()=>gated(observed,request));
  assert.throws(()=>gated(observed,request,hash('gates')));
  assert.throws(()=>gated(observed,request,hash('unrelated')));
  const sequence=[];
  for(const step of ['api','worker']) {
    const cut=structuredClone(observed);
    delete cut.closedPair;
    const targetCommit='a'.repeat(40);
    for(const [i,item] of cut.fleet.entries()) {
      if(!i||step==='api')Object.assign(item.state,{pid:10+i,running:true,status:'running',finishedAt:'0001-01-01T00:00:00Z'});
      item.ports=item.state.running?{'5000/tcp':null}:{};
    }
    cut.stop={format:'sabalan-candidate-stop/v1',deploymentId,targetCommit,phase:'RELEASE_STARTED',step,
      readers:cut.fleet.map(({container,state:s},i)=>[container,s.startedAt,s.finishedAt,s.pid,hash('active'+i)]),
      browsers:[0,1].map(i=>[hash('browser'+i),state(i).startedAt,state(1).finishedAt,0])};
    const {closedPairSha256,...rest}=request;
    const signed=x=>({...rest,targetCommit,stopSha256:hash(JSON.stringify(x.stop))});
    validate(cut,signed(cut));
    const after=structuredClone(cut);
    after.stop.phase='GATES_PASSED';
    for(const [i,browser] of after.stop.browsers.entries()){
      browser[1]=state(1).startedAt;
      if(step==='api') browser[3]=30+i;
    }
    gated(after,signed(after),heartbeat);
    const wrong=structuredClone(after);
    wrong.stop.browsers[1][3]=step==='api'?0:31;
    assert.throws(()=>gated(wrong,signed(wrong),heartbeat));
    assert.throws(()=>gated(after,signed(cut),heartbeat));
    assert.throws(()=>gated(after,signed(after),hash('gates')));
    for(const alter of [x=>x.fleet[0].state.running=false,x=>x.fleet[0].ports={'5000/tcp':[{}]},
        x=>x.stop.readers.reverse(),x=>x.stop.browsers[0][0]=x.stop.readers[0][0],
        x=>x.stop.step=step==='api'?'worker':'api',x=>x.closedPair=closedPair]) {
      const changed=structuredClone(cut);
      alter(changed);
      assert.throws(()=>validate(changed,signed(changed)));
    }
    sequence.push(cut.stop);
  }
  checkStopSuccessor(sequence[0],sequence[1]);
  checkStopSuccessor(sequence[1],closedPair);
  for(const i of [0,1]) {
    const changed=structuredClone(sequence[1]);
    changed.readers[i][4]=hash('other');
    assert.throws(()=>checkStopSuccessor(sequence[0],changed));
    assert.throws(()=>checkStopSuccessor(changed,closedPair));
  }
  assert.throws(()=>validate(observed,{...request,closedPairSha256:hash('stale')}));
  assert.throws(()=>validate(observed,{...request,phase:'TRAFFIC_OPENED'}));
  for(const change of [x=>x.fleet[1].state.running=true,x=>x.fleet[0].state.exitCode=1,
    x=>x.fleet[0].container=api.container,x=>x.fleet[1].image=controlImage,x=>x.workerChange.records.pop(),
    x=>x.closedPair[1][5]=hash('substituted'),x=>delete x.closedPair]){
    const altered=structuredClone(observed); change(altered);
    assert.throws(()=>validate(altered));
  }
});
test('drained Engine census binds the exact lifetimes and ordered removals',()=>{
 const inventory={format:'sabalan-biometric-reader-inventory/v1',previousBackend:'sha256:'+hash('original'),
   candidateBackend:'sha256:'+hash('replacement'),priorWorker:hash('worker')};
 const carriers=inventory.carriers=['backend','backend-api-'+'f'.repeat(48)].map((service,i)=>({
   service,image:i?'sha256:'+hash('api'):inventory.previousBackend,activeClaimSha256:i?hash('api'):inventory.priorWorker,
   id:hash('before'+i),mountsSha256:hash('mounts'+i)}));
 const readers=carriers.map(({service,image,id,mountsSha256},i)=>Object.freeze({service,image,previousId:id,mountsSha256,
   observedId:hash('reader'+i),configHash:hash('config'+i),state:'drained'}));
 const plan=Object.freeze({inventorySha256:hash(JSON.stringify(inventory)),decision:hash('decision'),reference:hash('reference'),
   readers:Object.freeze(readers)});
 const target='/run/sabalan-biometric-registry';
 const first=readers.map(({service,observedId},i)=>{
   const Image=i?carriers[i].image:inventory.candidateBackend;
   return {Id:observedId,Image,RestartCount:0,Name:'/sabalanerp-'+service+'-1',
    State:{Status:'exited',Pid:0,ExitCode:0,Error:'',Running:false,Paused:false,Restarting:false,Dead:false,OOMKilled:false,
      StartedAt:'2026-01-02T10:00:0'+i+'.123Z',FinishedAt:'2026-01-02T10:00:0'+(5-i)+'.456Z'},
    Config:{Image,Env:['BIOMETRIC_WORKSTATION_REGISTRY_DIR='+target],Labels:{'com.docker.compose.service':service,
      'com.docker.compose.project':'sabalanerp','com.docker.compose.oneoff':'False'}},
    HostConfig:{Privileged:false,AutoRemove:false,PublishAllPorts:false,NetworkMode:'sabalanerp_app_network',
      RestartPolicy:{Name:'no',MaximumRetryCount:0},PortBindings:null},NetworkSettings:{Ports:{}},
    Mounts:[{Destination:target,Source:'/var/lib/sabalanerp/biometric-registry',Type:'bind',RW:false,Propagation:'rprivate'}]};
 });
 const closedPair=first.map(({Id,State},i)=>[Id,State.StartedAt,State.FinishedAt,hash('old'+i),hash('active'+i),hash('closed'+i)]);
 const base={inventory,plan,first,closedPair,current:first,removed:[],replacement:{id:first[0].Id,image:first[0].Image}};
 for(let i=0;i<=2;i++)verifyInstallationRecoveryCensus({...base,current:first.slice(i),removed:first.slice(0,i).map(r=>r.Id)});
 for(const change of [{closedPair:undefined},{closedPair:[...closedPair].reverse()},{current:[first[0]],removed:[first[1].Id]},
   {replacement:undefined},{closedPair:closedPair.map(([cid,,...rest])=>[cid,'invalid',...rest])}]){
   assert.throws(()=>verifyInstallationRecoveryCensus({...base,...change}));
 }
});
