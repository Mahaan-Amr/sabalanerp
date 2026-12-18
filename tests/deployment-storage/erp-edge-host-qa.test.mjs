import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {verifyErpHostEdgeReadback} from '../../deploy/scripts/erp-edge-host-qa.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
function fixture() {
  const target = {platform:'linux', uid:0, dockerRoot:'/var/lib/docker', cleanCheckout:true,
    repositoryRoot:'/opt/sabalanerp', machineId:'qa-machine', hostname:'qa-host', engineId:'qa-engine',
    applicationCommit:'a'.repeat(40), applicationTree:'b'.repeat(40),
    composeSha256:sha('compose'), environmentSha256:sha('env')};
  const {platform,uid,dockerRoot,cleanCheckout,...identity} = target;
  const rawPlan = JSON.stringify({...identity, format:'sabalan-qa-rehearsal-target/v2',
    qaRoot:'/srv/sabalanerp-qa', domain:'erp.qa.test', inquiryDomain:'inquiry.qa.test',
    networkNamespace:'sabalanerp-qa', networkNamespaceIdentity:'net:[42]',
    backupHost:'backup.qa.test', productionBackupHost:'backup.example.com'});
  const namespace = {networkNamespaceIdentity:'net:[42]', namedNetworkNamespaceIdentity:'net:[42]',
    daemonNetworkNamespaceIdentity:'net:[42]', initialNetworkNamespaceIdentity:'net:[1]',
    daemonExecutable:'/usr/bin/dockerd', daemonArguments:['--host=unix:///run/docker.sock',
      '--data-root=/var/lib/docker','--pidfile=/run/docker.pid','--bridge=none','--iptables=true']};
  const fleet = {};
  for (const [index,service] of ['backend','frontend','nginx','erp-release-edge'].entries()) {
    fleet[service] = {service, project:'sabalanerp', id:sha(service), pid:100+index,
      image:'sha256:'+sha(service==='erp-release-edge'?'frontend':service),
      sourceCommit:service==='nginx'?null:target.applicationCommit,
      startedAt:'2026-12-01T10:00:00.123456789Z', healthy:true, publishedPorts:[]};
  }
  const postgres = {unit:'sabalan-postgres.service', pid:50, pinSha256:sha('pg'), auth:'scram',
    operator:'qa_operator', peerRole:'qa_operator', systemIdentifier:'104005', databaseOid:'16384',
    database:'sabalanerp_qa_road_legacy', socketDirectory:'/run/sabalan-postgres', socketGid:400,
    socketInode:'1337', syntheticActor:'erp_road_native_fixture_admin', syntheticCustomer:'erp_road_fixture_customer'};
  const client = {backendId:fleet.backend.id, transport:'native-postgres-v1', role:'sabalan_application_runtime',
    socketDirectory:postgres.socketDirectory, socketGid:400, socketInode:'1337', readOnlyBind:true,
    systemIdentifier:'104005', databaseOid:'16384', database:postgres.database};
  const ingress = {pid:51, nginxBinarySha256:sha('bin'), nginxUnitSha256:sha('unit'),
    nginxConfigSha256:sha('config'), policySha256:sha('policy'), listeners:['127.0.0.1:80','127.0.0.1:443'],
    upstream:'/run/sabalan-ingress/upstream.sock', upstreamInode:'1448', upstreamPid:fleet.nginx.pid,
    upstreamId:fleet.nginx.id, route:'edge', edgeId:fleet['erp-release-edge'].id, frontendId:fleet.frontend.id,
    backendId:fleet.backend.id, buildId:'erp_qa_baseline', publicationSha256:sha('head')};
  const before = {format:'sabalan-erp-host-edge-readback/v1', runId:'a4b95816-9a7a-48dd-a660-3a21a836e73d',
    qaPlanSha256:sha(rawPlan),target,namespace,fleet,postgres,client,ingress};
  const probe = {runtimeSha256:sha(JSON.stringify(before)),domain:'erp.qa.test', inquiryDomain:'inquiry.qa.test', tlsVerifyResult:0,
    ready:200, inquiry:410, buildId:ingress.buildId, publicationSha256:ingress.publicationSha256};
  const observations = {before,after:structuredClone(before),
    loopback:{...probe,via:'127.0.0.1'}, privateSocket:{...probe,via:ingress.upstream}};
  return {rawPlan,qaPlanSha256:sha(rawPlan),runtimeSha256:sha(JSON.stringify(before)),raw:JSON.stringify(observations)};
}

test('a pinned unchanged isolated host edge can confirm a readback only', () => {
  assert.deepEqual(verifyErpHostEdgeReadback(fixture()),
    {readback:'erp_qa_baseline', switchAllowed:false, fallback:'direct'});
});

function repin(edit) {
  const input = fixture();
  const evidence = JSON.parse(input.raw);
  edit(evidence.before);
  evidence.after = structuredClone(evidence.before);
  evidence.loopback.runtimeSha256 = evidence.privateSocket.runtimeSha256 = sha(JSON.stringify(evidence.before));
  return {...input,raw:JSON.stringify(evidence),runtimeSha256:sha(JSON.stringify(evidence.before))};
}

test('even a matching pin cannot admit mixed QA targets or incomplete Docker incarnations', () => {
  for (const edit of [
    r=>r.target.engineId='foreign', r=>r.namespace.initialNetworkNamespaceIdentity='net:[42]',
    r=>r.format='sabalan-erp-native-rehearsal-evidence/v2', r=>delete r.runId,
    r=>r.fleet.postgres=r.fleet.backend, r=>delete r.fleet.nginx, r=>r.fleet.frontend.startedAt='today',
    r=>r.fleet.nginx.id=r.fleet.backend.id, r=>r.fleet.backend.pid=1, r=>r.fleet.backend.healthy=false,
    r=>r.fleet.nginx.publishedPorts.push(443), r=>r.fleet.frontend.sourceCommit='d'.repeat(40),
    r=>r.fleet['erp-release-edge'].image='latest', r=>r.fleet.backend.project='sabalanerp-local'
  ]) assert.throws(()=>verifyErpHostEdgeReadback(repin(edit)),String(edit));
});

test('native PostgreSQL and backend must see the same synthetic database and socket', () => {
  for (const edit of [
    r=>r.postgres.database='sabalanerp', r=>r.postgres.auth='peer', r=>delete r.postgres.pinSha256,
    r=>r.postgres.peerRole='other', r=>r.postgres.syntheticActor='other', r=>r.postgres.socketDirectory='/tmp',
    r=>r.client.socketGid++, r=>r.client.socketInode='123', r=>r.client.backendId=r.fleet.nginx.id,
    r=>r.client.databaseOid='234', r=>r.client.systemIdentifier='123', r=>r.client.readOnlyBind=false,
    r=>r.client.transport='tcp', r=>r.postgres.image='postgres:latest'
  ]) assert.throws(()=>verifyErpHostEdgeReadback(repin(edit)),String(edit));
});

test('native ingress must own the private upstream and identify the same serving edge', () => {
  for (const edit of [
    r=>r.ingress.route='direct', r=>r.ingress.listeners.push('0.0.0.0:80'), r=>delete r.ingress.policySha256,
    r=>r.ingress.upstreamPid++, r=>r.ingress.upstreamId=r.fleet.frontend.id, r=>r.ingress.pid=r.postgres.pid,
    r=>r.ingress.edgeId=r.fleet.nginx.id, r=>r.ingress.frontendId=r.fleet.backend.id,
    r=>r.ingress.upstreamInode=r.postgres.socketInode, r=>r.ingress.backendId=sha('foreign')
  ]) assert.throws(()=>verifyErpHostEdgeReadback(repin(edit)),String(edit));
});

test('probe substitution, changed pins and process replacement fail closed', () => {
  for (const edit of [
    e=>e.loopback.domain='other.qa.test', e=>e.privateSocket.inquiry=200, e=>e.loopback.tlsVerifyResult=1,
    e=>e.privateSocket.publicationSha256=sha('new'), e=>e.after.fleet.backend.pid++, e=>delete e.after,
    e=>e.after.postgres.socketInode='123', e=>e.after.ingress.pid++, e=>e.loopback.runtimeSha256=sha('other')
  ]) {
    const input = fixture();
    const evidence = JSON.parse(input.raw);
    edit(evidence);
    assert.throws(()=>verifyErpHostEdgeReadback({...input,raw:JSON.stringify(evidence)}),String(edit));
  }
  for (const key of ['qaPlanSha256','runtimeSha256']) {
    assert.throws(()=>verifyErpHostEdgeReadback({...fixture(),[key]:sha('other')}));
  }
});

test('staged Green requires its own pinned incarnation and cannot replace the serving Blue route', () => {
  const green = {service:'frontend-green', project:'sabalanerp', id:sha('green'), pid:105,
    image:'sha256:'+sha('green-image'), sourceCommit:'d'.repeat(40),
    startedAt:'2026-12-01T10:20:00Z', healthy:true, publishedPorts:[]};
  const input = repin(r=>r.fleet['frontend-green']=green);
  assert.deepEqual(verifyErpHostEdgeReadback({...input,green}),
    {readback:'erp_qa_baseline',stagedId:green.id,switchAllowed:false,fallback:'direct'});
  assert.throws(()=>verifyErpHostEdgeReadback(input));
  assert.throws(()=>verifyErpHostEdgeReadback({...fixture(),green}));
  assert.throws(()=>verifyErpHostEdgeReadback({...input,green:{...green,pid:106}}));
  const rerouted = repin(r=>{r.fleet['frontend-green']=green; r.ingress.frontendId=green.id;});
  assert.throws(()=>verifyErpHostEdgeReadback({...rerouted,green}));
});

test('duplicate JSON fields cannot hide a contradictory route from the runtime pin', () => {
  const input = fixture();
  const raw = input.raw.replace('"route":"edge"', '"route":"direct","route":"edge"');
  assert.throws(()=>verifyErpHostEdgeReadback({...input,raw}));
});
