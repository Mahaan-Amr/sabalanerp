import assert from 'node:assert/strict';
import test from 'node:test';
import {assertRetiredLegacyIngress,inspectPreviewProject} from '../../deploy/scripts/erp-blue-green-preview.mjs';

const networkName = 'sabalanerp_app_network';
const networkId = 'c'.repeat(64);

function activeRow(service, index) {
  return {
    Id:index.toString(16).padStart(64,'0'), Name:'/sabalanerp-' + service + '-1',
    Config:{Labels:{
      'com.docker.compose.project':'sabalanerp', 'com.docker.compose.oneoff':'False',
      'com.docker.compose.service':service, 'com.docker.compose.container-number':'1',
    }},
    State:{Status:'running',Running:true,Paused:false,Restarting:false,Dead:false,Pid:1024+index,Health:{Status:'healthy'}},
  };
}

function retainedRow(service = 'inquiry', index = 12) {
  const row = activeRow(service,index);
  return {...row,
    State:{Status:'exited',Running:false,Paused:false,Restarting:false,Dead:false,Pid:0,ExitCode:0,
      FinishedAt:'2026-12-14T17:42:05.430464434Z'},
    HostConfig:{NetworkMode:networkName,RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0},
      PublishAllPorts:false,PortBindings:{}},
    NetworkSettings:{SandboxID:'',SandboxKey:'',Ports:null,Networks:{
      [networkName]:{NetworkID:networkId,EndpointID:'',IPAddress:'',GlobalIPv6Address:'',MacAddress:'',Gateway:'',IPv6Gateway:''},
    }},
  };
}

function inspect(rows, {members = rows.filter(row => row.State.Running), ids = rows.map(row => row.Id)} = {}) {
  const network = {Id:networkId,Name:networkName,Scope:'local',Driver:'bridge',Labels:{
    'com.docker.compose.project':'sabalanerp','com.docker.compose.network':'app_network',
  },Containers:Object.fromEntries(members.map(row => [row.Id, {Name:row.Name.slice(1)}]))};
  return inspectPreviewProject(rows,ids,network);
}

const serving = ['postgres','backend','nginx','redis','erp-release-edge','frontend'].map((service,index) => activeRow(service,index+1));

test('canonical exited legacy rows preserve all eight ERP slots without owning a network endpoint', () => {
  const carriers = [...serving,activeRow('frontend-green',7),activeRow('frontend-staging',8)];
  const rows = [...carriers,retainedRow(),retainedRow('clamav',13)];
  const original = structuredClone(rows);
  const observed = inspect(rows);
  assert.deepEqual(Object.keys(observed.active),carriers.map(row => row.Config.Labels['com.docker.compose.service']));
  assert.deepEqual(observed.retained,['inquiry','clamav']);
  assert.deepEqual(rows,original);
  assert.throws(() => inspect(rows,{members:[...carriers,rows.at(-1)]}),/ERP_PREVIEW_PROJECT_NETWORK_CHANGED/);
});

test('project inventory rejects alien, duplicate, one-off and potentially active retained rows', () => {
  for (const change of [
    row => { row.Name = '/sabalanerp-inquiry-copy'; },
    row => { row.Config.Labels['com.docker.compose.project'] = 'another'; },
    row => { row.Config.Labels['com.docker.compose.oneoff'] = 'True'; },
    row => { row.Config.Labels['com.docker.compose.container-number'] = '2'; },
    row => { row.Config.Labels['com.docker.compose.service'] = 'unknown'; },
    row => { row.State.Status = 'created'; },
    row => { row.State.Running = true; },
    row => { row.State.Paused = true; },
    row => { row.State.Restarting = true; },
    row => { row.State.Dead = true; },
    row => { row.State.Pid = 3224; },
    row => { row.HostConfig.NetworkMode = 'host'; },
    row => { row.HostConfig.RestartPolicy.Name = 'always'; },
    row => { row.HostConfig.PortBindings = {'3001/tcp':[{HostIp:'127.0.0.1',HostPort:'3301'}]}; },
    row => { row.NetworkSettings.Ports = {'3001/tcp':[{HostIp:'127.0.0.1',HostPort:'3301'}]}; },
    row => { row.NetworkSettings.SandboxID = 'attached'; },
    row => { row.NetworkSettings.Networks[networkName].NetworkID = 'd'.repeat(64); },
    row => { row.NetworkSettings.Networks[networkName].EndpointID = 'attached'; },
    row => { row.NetworkSettings.Networks[networkName].IPAddress = '172.20.0.5'; },
    row => { row.NetworkSettings.Networks.foreign = {}; },
  ]) {
    const row = retainedRow();
    change(row);
    assert.throws(() => inspect([...serving,row]),/ERP_PREVIEW_COMPOSE_GRAPH_CHANGED/);
  }
  assert.throws(() => inspect([...serving,retainedRow(),retainedRow('inquiry',13)]),/ERP_PREVIEW_COMPOSE_GRAPH_CHANGED/);
  assert.throws(() => inspect([...serving,activeRow('backend',14)]),/ERP_PREVIEW_COMPOSE_GRAPH_CHANGED/);
  assert.throws(() => inspect(serving,{ids:serving.map(() => serving[0].Id)}),/ERP_PREVIEW_COMPOSE_GRAPH_CHANGED/);
});

test('a retained row is eligible only with the observed ERP-only serving ingress', () => {
  const backend = {Config:{Env:['DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only'],
    Labels:{'io.sabalan.release.upload-policy':'no-malware-scan'}},Mounts:[]};
  const direct = 'location / { proxy_pass http://frontend:3000/; }\n'
    + 'location /api/ { proxy_pass http://backend:5000/api/; }\n'
    + 'server { server_name inquiry.example.test; location / { return 410; } }';
  const adopted = direct.replace(/http:\/\/(?:frontend:3000\/|backend:5000\/api\/)/g,'http://erp-routing-ingress:3199');
  assert.doesNotThrow(() => assertRetiredLegacyIngress(backend,direct,['inquiry']));
  assert.doesNotThrow(() => assertRetiredLegacyIngress(backend,adopted,['inquiry','clamav']));
  for (const rendered of [
    direct.replace('return 410','return 404'),
    direct.replace('return 410','proxy_pass http://inquiry:3001/'),
    direct + '\nlocation /unexpected { proxy_pass http://127.0.0.1:3001; }',
    direct + '\nlocation /unexpected { proxy_pass \$old_upstream; }',
  ]) {
    assert.throws(() => assertRetiredLegacyIngress(backend,rendered,['inquiry']),/ERP_PREVIEW_RETIRED_LEGACY_INGRESS_UNPROVEN/);
  }
  const withLegacyMount = {...backend, Mounts:[{Destination:'/app/recovery-sources/inquiry'}]};
  assert.throws(() => assertRetiredLegacyIngress(withLegacyMount,direct,['inquiry']),/ERP_PREVIEW_RETIRED_LEGACY_INGRESS_UNPROVEN/);
  const scannerDependent = {...backend, Config:{...backend.Config, Labels:{'io.sabalan.release.upload-policy':'clamav'}}};
  assert.throws(() => assertRetiredLegacyIngress(scannerDependent,adopted,['clamav']),/ERP_PREVIEW_RETIRED_LEGACY_INGRESS_UNPROVEN/);
});

test('private staging and adoption leave the standalone recovery endpoint intact', async t => {
  const {assertErpEdgeRecoveryHandoff} = await import('../../deploy/scripts/erp-protected-routing-owner.mjs');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const {tmpdir} = await import('node:os');
  const repository = fs.mkdtempSync(path.join(tmpdir(),'erp-handoff-'));
  t.after(() => fs.rmSync(repository,{recursive:true,force:true}));
  const peer = path.join(repository,'deploy/runtime-peer');
  fs.mkdirSync(peer,{recursive:true});
  fs.writeFileSync(path.join(peer,'.gitignore'),'owner.sock');
  const state=path.join(repository,'.deploy-state');
  fs.mkdirSync(state);
  assertErpEdgeRecoveryHandoff(repository);
  for (const prefix of ['runtime-', 'runtime-pending-']) {
    const pin=path.join(state,prefix+'a'.repeat(64)+'.json');
    fs.writeFileSync(pin,'unresolved');
    assert.throws(() => assertErpEdgeRecoveryHandoff(repository),/ERP_EDGE_STANDALONE_RECOVERY_ACTIVE/);
    fs.unlinkSync(pin);
  }
  const endpoint = path.join(peer,'owner.sock');
  fs.writeFileSync(endpoint,'unresolved');
  assert.throws(() => assertErpEdgeRecoveryHandoff(repository),/ERP_EDGE_STANDALONE_RECOVERY_ACTIVE/);
  assert.equal(fs.readFileSync(endpoint,'utf8'),'unresolved');
});
