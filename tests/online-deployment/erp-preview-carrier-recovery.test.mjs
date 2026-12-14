import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {assertPrivatePreviewIngress,assertUnreferencedBuild,previewCarrierSpec,previewOwnerLabel,reconcilePreviewCarrierSlot} from '../../deploy/scripts/erp-preview-carriers.mjs';

const service = 'frontend-green';
const networkName = 'sabalanerp_app_network';
const networkId = 'c'.repeat(64);
const image = value => 'sha256:'+value.repeat(64);

function candidate(value) {
  const browserId = 'erp_'+value.repeat(32);
  const graph = identity => ({index:image(identity),platform:image('9'),config:image(identity === '8' ? '7' : '6'),
    rootfsDiffIds:[image('5')],archiveSha256:'4'.repeat(64),archiveBytes:2048});
  const manifest = {format:'sabalan-qualified-erp-artifacts/v1',commit:value.repeat(40),tree:'0'.repeat(40),
    sourceHash:value.repeat(64),operations:'1'.repeat(64),browserId,recoveryPostgres:image('2'),postgresRef:'postgres@'+image('2'),
    images:{backend:{archiveGraph:graph('8'),browser:null,uncompressedBytes:2048},
      frontend:{archiveGraph:graph(value),browser:{id:browserId,nativeBuildId:browserId,manifestSha256:'3'.repeat(64)},uncompressedBytes:2048}}};
  const artifact = Buffer.from(JSON.stringify(manifest));
  const pin = createHash('sha256').update(artifact).digest('hex');
  return {artifact,desired:previewCarrierSpec(manifest,pin,image(value),service,networkId,'d'.repeat(64))};
}

function harness() {
  let row, owner, raw, next = 1, failure, held;
  const births = new Map(), closed = [], actions = [];
  const custody = {
    readOwner:()=>owner,
    readArtifact:()=>raw,
    readBirth:nonce=>births.get(nonce),
    writeBirth:(nonce,birth)=>births.set(nonce,birth),
    writeOwner:(intent,artifact)=>{ owner=intent;raw=artifact; },
    closeOwner:nonce=>{ assert.equal(owner.nonce,nonce);closed.push(nonce);owner=undefined; },
  };
  const make = (spec,nonce) => {
    row = {Id:String(next++).padStart(64,'0'),Created:new Date().toISOString(),Image:spec.image,Name:'/sabalanerp-'+service+'-1',
      Config:{Labels:{'com.docker.compose.project':'sabalanerp','com.docker.compose.service':service,
        'com.docker.compose.container-number':'1','com.docker.compose.oneoff':'False',[previewOwnerLabel]:nonce,
        'io.sabalan.performance.source-commit':spec.commit,'io.sabalan.performance.source-hash':spec.sourceHash,
        'io.sabalan.browser.build-id':spec.buildId}},
      HostConfig:{ReadonlyRootfs:true,Privileged:false,PublishAllPorts:false,Memory:805306368,NetworkMode:networkName,
        CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0},
        Tmpfs:{'/tmp':'rw,noexec,nosuid,nodev,size=64m','/app/.next-build/cache':'rw,noexec,nosuid,nodev,size=64m'}},
      State:{Status:'running',Running:true,Paused:false,Restarting:false,Dead:false,Pid:1024,Health:{Status:'healthy'}},
      NetworkSettings:{Networks:{[networkName]:{NetworkID:networkId,EndpointID:'connected',IPAddress:'172.17.0.7',Aliases:[service,'sabalanerp-'+service+'-1']}}},
      Mounts:[]};
    return row;
  };
  const context = {
    repository:'/fixture',assertIdle:()=>{},readProcess:()=>row.Id,
    checkStorage:async()=>{if (held==='storage') throw new Error('test-hold');},
    checkHistory:async()=>{if (held==='history') throw new Error('test-hold');},
    checkMarker:()=>{if (held==='intent') throw new Error('test-hold');},
    docker(args) {
      switch (args[0]) {
        case 'ps': return row && (args[1]==='-aq'||row.State.Running) ? row.Id : '';
        case 'inspect': return JSON.stringify([row]);
        case 'network': return JSON.stringify([{Id:networkId,Name:networkName,Scope:'local',Driver:'bridge',
          Labels:{'com.docker.compose.project':'sabalanerp','com.docker.compose.network':'app_network'},
          Containers:row.State.Running ? {[row.Id]:{}} : {}}]);
        case 'stop':
          actions.push(args);
          assert.equal(args.at(-1),row.Id);
          row.State = {...row.State,Status:'exited',Running:false,Pid:0};
          row.NetworkSettings.Networks[networkName] = {NetworkID:networkId,EndpointID:'',IPAddress:''};
          if (failure==='after-stop') throw new Error(failure);
          return '';
        case 'rm':
          actions.push(args);
          assert.deepEqual(args,['rm',row.Id]);
          assert.equal(row.State.Running,false);
          row=undefined;
          if (failure==='after-rm') throw new Error(failure);
          return '';
        default: throw new Error('Unexpected Docker operation');
      }
    },
  };
  return {
    actions,closed,births,make,current:()=>row,
    failure:value=>{failure=value;},
    hold:value=>{held=value;},
    run:option=>reconcilePreviewCarrierSlot(context,service,custody,option),
    stage:release=>reconcilePreviewCarrierSlot(context,service,custody,{...release,create:nonce=>{
      assert.equal(owner.nonce,nonce,'durable ownership must precede creation');
      if (failure==='before-create') throw new Error(failure);
      actions.push(['create',nonce]);
      make(release.desired,nonce);
      if (failure==='after-create') throw new Error(failure);
    }}),
  };
}

test('interruption before Compose creation leaves no container and retry gets a new immutable owner', async () => {
  const flow = harness(), green = candidate('a');
  flow.failure('before-create');
  await assert.rejects(flow.stage(green),/before-create/);
  assert.deepEqual(flow.actions,[]);
  flow.failure(null);
  const row = await flow.stage(green);
  assert.equal(flow.actions[0][0],'create');
  assert.equal(flow.closed.length,1);
  assert.equal(flow.births.size,1);
  assert.equal((await flow.stage(green)).Id,row.Id);
  assert.equal(flow.actions.length,1);
});

test('failed staging recovers only the recorded private birth, across stopping and removing interruptions', async () => {
  const flow = harness(), green = candidate('a'), next = candidate('b');
  flow.failure('after-create');
  await assert.rejects(flow.stage(green),/after-create/);
  assert.equal(flow.births.size,0);
  flow.failure('after-stop');
  await assert.rejects(flow.stage(next),/after-stop/);
  assert.equal(flow.births.size,1);
  flow.failure('after-rm');
  await assert.rejects(flow.stage(next),/after-rm/);
  flow.failure(null);
  assert.equal((await flow.stage(next)).Image,next.desired.image);
  assert.deepEqual(flow.actions.map(([action])=>action),['create','stop','rm','create']);
  assert.equal(flow.closed.length,1);
  assert.equal(flow.births.size,2);
  assert.equal((await flow.stage(next)).Image,next.desired.image);
});

test('fallback normalization removes only owned and unheld carriers and is idempotent', async () => {
  const flow = harness(), green = candidate('a');
  await flow.stage(green);
  for (const reason of ['history','intent','storage']) {
    flow.hold(reason);
    await assert.rejects(flow.run({removeOnly:true}),/test-hold/);
    assert.deepEqual(flow.actions.map(([action])=>action),['create']);
  }
  flow.hold(null);
  await flow.run({removeOnly:true});
  await flow.run({removeOnly:true});
  assert.deepEqual(flow.actions.map(([action])=>action),['create','stop','rm']);
  assert.equal(flow.closed.length,1);
});

test('a same-name legacy carrier without ownership cannot be replaced or removed', async () => {
  const flow = harness(), green = candidate('a');
  flow.make(green.desired,undefined);
  await assert.rejects(flow.stage(green),/ERP_PREVIEW_CARRIER_NOT_OWNED/);
  await flow.run({removeOnly:true});
  assert.deepEqual(flow.actions,[]);
});

test('ownership refuses birth changes and any non-private carrier', async () => {
  for (const drift of [
    row=>{row.Id='b'.repeat(64);},row=>{row.HostConfig.PublishAllPorts=true;},
    row=>{row.HostConfig.Tmpfs['/tmp']='rw';},row=>{row.State.Paused=true;},
    row=>{row.NetworkSettings.Networks.foreign={};},row=>{row.Mounts=[{Type:'bind',Destination:'/tmp'}];},
  ]) {
    const flow = harness();
    await flow.stage(candidate('a'));
    drift(flow.current());
    await assert.rejects(flow.run({removeOnly:true}),/ERP_PREVIEW_CARRIER_(BIRTH_CHANGED|IDENTITY_UNPROVEN|NETWORK_UNPROVEN)/);
    assert.equal(flow.actions.length,1);
  }
});

test('current, previously promoted and retired build, slot, and immutable image references hold a carrier', () => {
  const {desired} = candidate('a');
  const unrelated = {id:'other',slotId:'unrelated',image:image('3')};
  const noHistory = {promotedFrontends:new Map(),retiredFrontends:new Map()};
  assert.doesNotThrow(()=>assertUnreferencedBuild(desired,[{builds:[unrelated],history:noHistory}]));
  for (const build of [{...unrelated,id:desired.buildId},{...unrelated,slotId:desired.slotId},
    {...unrelated,image:desired.imageAliases[1]}]) {
    assert.throws(()=>assertUnreferencedBuild(desired,[{builds:[build],history:noHistory}]),/ERP_PREVIEW_CARRIER_HELD/);
    for (const key of ['promotedFrontends','retiredFrontends']) {
      const history = {...noHistory,[key]:new Map([['historical',{build}]])};
      assert.throws(()=>assertUnreferencedBuild(desired,[{builds:[],history}]),/ERP_PREVIEW_CARRIER_HELD/);
    }
  }
});

test('cleanup refuses a native ingress configuration that could send public traffic to a preview', () => {
  const nginx = text => () => text;
  assert.doesNotThrow(()=>assertPrivatePreviewIngress(nginx('proxy_pass http://erp-routing-ingress:3199;'),'nginx','edge'));
  assert.doesNotThrow(()=>assertPrivatePreviewIngress(nginx('proxy_pass http://frontend:3000/;\nproxy_pass http://backend:5000/api/;'),'nginx','direct'));
  for (const target of ['http://frontend-green:3000/','http://172.17.0.7:3000/','\$target']) {
    assert.throws(()=>assertPrivatePreviewIngress(nginx('proxy_pass http://erp-routing-ingress:3199;\nproxy_pass '+target+';'),
      'nginx','edge'),/ERP_PREVIEW_CARRIER_PUBLIC_INGRESS_UNPROVEN/);
  }
});
