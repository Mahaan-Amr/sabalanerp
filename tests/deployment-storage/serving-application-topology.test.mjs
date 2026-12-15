import test from 'node:test';
import assert from 'node:assert/strict';
import {servingApplicationTopology} from '../../deploy/scripts/serving-application-topology.mjs';
import {deploymentCapacityRequirements} from '../../scripts/deployment-capacity.mjs';

test('capacity gets the source topology from the actual running ERP backend', () => {
  const id = 'a'.repeat(64);
  const backend = {Id:id,State:{Running:true},Config:{Env:[],Labels:{
    'com.docker.compose.project':'sabalanerp','com.docker.compose.service':'backend',
  }}};
  assert.equal(servingApplicationTopology([backend],id),'legacy-inquiry');
  backend.Config.Env.push('DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only');
  assert.throws(() => servingApplicationTopology([backend],id));
  backend.Config.Labels['io.sabalan.release.application-topology'] = 'erp-only';
  assert.equal(servingApplicationTopology([backend],id),'erp-only');
  assert.throws(() => servingApplicationTopology([backend],'b'.repeat(64)));
  backend.State.Running=false;
  assert.throws(() => servingApplicationTopology([backend],id));
});

test('first ERP-only update reserves the independent Inquiry object alongside its complete predecessor checkpoint', () => {
  const GiB = 1024**3;
  const inputs = {sourceBytes:4*GiB, postgresBytes:2*GiB, recoveryRoot:'/r',postgresRoot:'/p',dockerRoot:'/d',
    transfer:{directory:'/a',archiveBytes:100,installArchiveBytes:80,uncompressedBytes:200}};
  const steady = deploymentCapacityRequirements(inputs);
  const transition = deploymentCapacityRequirements({...inputs,retiringInquiryBytes:GiB});
  assert.ok(transition.remoteBytes >= steady.remoteBytes + GiB);
  const verification = transition.local.filter(part => part.phase === 'retire-inquiry-verify');
  assert.ok(verification.filter(part => part.root === '/r').reduce((n,v)=>n+v.bytes,0) >= 3*GiB);
  assert.ok(verification.some(part => part.root === '/a' && part.bytes===100));
  assert.ok(steady.local.every(part => !part.phase.startsWith('retire-inquiry')));
});

