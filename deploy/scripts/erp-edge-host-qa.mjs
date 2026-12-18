import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {validateQaTargetIdentity,validateQaNetworkNamespace} from './qa-rehearsal-target.mjs';
import {erpQaDatabase,erpQaActor,erpQaCustomer} from './erp-edge-qa-runtime.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

const exact = (row,fields) => assert.deepEqual(Object.keys(row).sort(),fields.split(' ').sort());
const digest = /^[a-f0-9]{64}$/;
const pid = value => assert.ok(Number.isSafeInteger(value) && value>1);

function checkFleet(plan,runtime,green) {
  exact(runtime,'format runId qaPlanSha256 target namespace fleet postgres client ingress');
  assert.equal(runtime.format,'sabalan-erp-host-edge-readback/v1');
  assert.match(runtime.runId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  exact(runtime.target,'platform uid dockerRoot cleanCheckout repositoryRoot machineId hostname engineId applicationCommit applicationTree composeSha256 environmentSha256');
  exact(runtime.namespace,'networkNamespaceIdentity namedNetworkNamespaceIdentity daemonNetworkNamespaceIdentity initialNetworkNamespaceIdentity daemonExecutable daemonArguments');
  assert.match(runtime.namespace.initialNetworkNamespaceIdentity,/^net:\[[1-9][0-9]*\]$/);
  assert.ok(Array.isArray(runtime.namespace.daemonArguments));
  validateQaTargetIdentity(plan,runtime.target);
  validateQaNetworkNamespace(plan,runtime.namespace);
  const {fleet} = runtime;
  const required = 'backend frontend nginx erp-release-edge';
  exact(fleet,green===undefined ? required : required+' frontend-green');
  if (green!==undefined) {
    assert.deepEqual(fleet['frontend-green'],green);
    assert.match(green.sourceCommit,/^[a-f0-9]{40}$/);
    assert.notEqual(green.sourceCommit,plan.applicationCommit);
    assert.notEqual(green.image,fleet.frontend.image);
  }
  for (const [service,row] of Object.entries(fleet)) {
    exact(row,'service project id pid image sourceCommit startedAt healthy publishedPorts');
    assert.equal(row.service,service);
    assert.equal(row.project,'sabalanerp');
    assert.match(row.id,digest);
    assert.match(row.image,/^sha256:[a-f0-9]{64}$/);
    pid(row.pid);
    assert.match(row.startedAt,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/);
    assert.ok(Date.parse(row.startedAt)>0);
    assert.equal(row.healthy,true);
    assert.deepEqual(row.publishedPorts,[]);
    if (service!=='frontend-green') assert.equal(row.sourceCommit,service==='nginx'?null:plan.applicationCommit);
  }
  assert.equal(fleet['erp-release-edge'].image,fleet.frontend.image);
  assert.equal(new Set(Object.values(fleet).map(row=>row.id)).size,Object.keys(fleet).length);
}

function checkPostgres({postgres,client,fleet}) {
  exact(postgres,'unit pid pinSha256 auth operator peerRole systemIdentifier databaseOid database socketDirectory socketGid socketInode syntheticActor syntheticCustomer');
  assert.equal(postgres.unit,'sabalan-postgres.service');
  pid(postgres.pid);
  assert.match(postgres.pinSha256,digest);
  assert.equal(postgres.auth,'scram');
  assert.match(postgres.operator,/^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/);
  assert.equal(postgres.peerRole,postgres.operator);
  assert.notEqual(postgres.operator,'sabalan_application_runtime');
  assert.equal(postgres.syntheticActor,erpQaActor);
  assert.equal(postgres.syntheticCustomer,erpQaCustomer);
  assert.equal(postgres.database,erpQaDatabase);
  assert.equal(postgres.socketDirectory,'/run/sabalan-postgres');
  assert.ok(Number.isSafeInteger(postgres.socketGid) && postgres.socketGid>0);
  const {systemIdentifier,databaseOid,database,socketDirectory,socketGid,socketInode} = postgres;
  assert.match(systemIdentifier,/^[1-9][0-9]{0,19}$/);
  assert.match(databaseOid,/^[1-9][0-9]{0,9}$/);
  assert.match(socketInode,/^[1-9][0-9]*$/);
  assert.deepEqual(client,{backendId:fleet.backend.id,transport:'native-postgres-v1',role:'sabalan_application_runtime',
    socketDirectory,socketGid,socketInode,readOnlyBind:true,systemIdentifier,databaseOid,database});
}

function checkIngress({ingress,fleet,postgres}) {
  exact(ingress,'pid nginxBinarySha256 nginxUnitSha256 nginxConfigSha256 policySha256 listeners upstream upstreamInode upstreamPid upstreamId route edgeId frontendId backendId buildId publicationSha256');
  pid(ingress.pid);
  const processes = [ingress,postgres,...Object.values(fleet)];
  assert.equal(new Set(processes.map(row=>row.pid)).size,processes.length);
  for (const key of ['nginxBinarySha256','nginxUnitSha256','nginxConfigSha256','policySha256','publicationSha256']) {
    assert.match(ingress[key],digest);
  }
  assert.deepEqual(ingress.listeners,['127.0.0.1:80','127.0.0.1:443']);
  assert.equal(ingress.upstream,'/run/sabalan-ingress/upstream.sock');
  assert.match(ingress.upstreamInode,/^[1-9][0-9]*$/);
  assert.notEqual(ingress.upstreamInode,postgres.socketInode);
  assert.equal(ingress.upstreamPid,fleet.nginx.pid);
  assert.equal(ingress.upstreamId,fleet.nginx.id);
  assert.equal(ingress.route,'edge');
  assert.equal(ingress.edgeId,fleet['erp-release-edge'].id);
  assert.equal(ingress.frontendId,fleet.frontend.id);
  assert.equal(ingress.backendId,fleet.backend.id);
  assert.match(ingress.buildId,/^erp_[a-z0-9_-]{8,90}$/);
}

// Offline only. Neither this result nor these pins confer routing authority.
export function verifyErpHostEdgeReadback({rawPlan,qaPlanSha256,runtimeSha256,raw,green}) {
  assert.equal(sha(rawPlan),qaPlanSha256);
  const plan = JSON.parse(rawPlan);
  assert.ok(typeof raw==='string' && raw.length<=65536);
  const evidence = JSON.parse(raw);
  assert.ok(JSON.stringify(evidence)===raw,'ERP_HOST_EDGE_COMPACT_JSON_REQUIRED');
  const {before,after} = evidence;
  assert.equal(sha(JSON.stringify(before)),runtimeSha256);
  assert.equal(before.qaPlanSha256,qaPlanSha256);
  assert.deepEqual(after,before);
  checkFleet(plan,before,green);
  checkPostgres(before);
  checkIngress(before);
  const {buildId,publicationSha256,upstream} = before.ingress;
  const probe = {runtimeSha256,domain:plan.domain,inquiryDomain:plan.inquiryDomain,tlsVerifyResult:0,
    ready:200,inquiry:410,buildId,publicationSha256};
  assert.deepEqual(evidence,{before,after,loopback:{...probe,via:'127.0.0.1'},privateSocket:{...probe,via:upstream}});
  return {readback:buildId,...(green ? {stagedId:green.id} : {}),switchAllowed:false,fallback:'direct'};
}
