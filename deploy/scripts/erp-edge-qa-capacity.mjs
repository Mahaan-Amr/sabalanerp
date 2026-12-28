/** The physical budgets are separate from Docker's reported virtual capacity. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {qaPrivateFile} from './erp-edge-qa-runtime.mjs';
import {manifestFrom} from './qualified-erp-artifacts.mjs';

const GiB = 1024**3;
const checked = bytes=>{
  assert.ok(Number.isSafeInteger(bytes) && bytes>=0);
  return bytes;
};
function available(file) {
  const stat = fs.statfsSync(file,{bigint:true});
  return checked(Number(stat.bavail*stat.bsize));
}

export function physicalObservation(input) {
  const {file,sha256} = input.physical;
  assert.match(sha256,/^[a-f0-9]{64}$/);
  const proof = JSON.parse(qaPrivateFile(file,sha256,65536));
  assert.equal(proof.format,'sabalan-qa-physical/v1');
  assert.equal(proof.witness,input.witness);
  assert.ok(['ui','api'].includes(proof.witness));
  assert.equal(proof.qaPlanSha256,input.qaPlanSha256);
  const age = Date.now()-checked(proof.observedAt);
  assert.ok(age>=0 && age<15*60*1000);
  assert.equal(proof.cReserve,4*GiB);
  assert.equal(proof.dReserve,3*GiB);
  assert.ok(proof.sufficient===true && checked(proof.cFree)>=proof.cReserve && checked(proof.dFree)>=proof.dReserve);
  const root = '/var/lib/docker';
  const mounts = fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\n')
    .map(line=>line.split(' ')).filter(fields=>fields[4]===root);
  assert.equal(mounts.length,1);
  const mount = mounts[0];
  assert.equal(mount[mount.indexOf('-')+1],'ext4');
  const onLoop = mount[2].startsWith('7:');
  assert.equal(onLoop,Boolean(proof.backing));
  if (onLoop) {
    const disk = proof.backing;
    assert.equal(disk.privateAcl,true);
    assert.match(disk.path,/^\/mnt\/c\/Users\/[a-zA-Z0-9._-]+\/sabalanerp-qa-[a-f0-9]{32}\/data\.ext4$/);
    const device = '/sys/dev/block/'+mount[2];
    const value = name=>fs.readFileSync(device+'/'+name,'utf8').trim();
    assert.equal(value('loop/backing_file'),disk.path);
    assert.equal(value('loop/offset'),'0');
    assert.equal(value('loop/sizelimit'),'0');
    assert.equal(checked(Number(value('size'))*512),checked(disk.bytes));
    assert.ok(available(root)<disk.bytes);
  } else {
    assert.equal(fs.statSync(root,{bigint:true}).dev,fs.statSync('/',{bigint:true}).dev);
  }
  return {proof,onLoop,root,device:mount[2]};
}

// This private operator is dedicated to the paper-receipt pair.
export function assertPaperArchive(manifest,pin) {
  assert.equal(pin,'3d133cc818d346ba28afe44d25f6810715f957cecc4313e4bf9409a7bd5d380e');
  assert.equal(manifest.commit,'0607764cfee13baed3ee7638acd966e5e711daaf');
  assert.equal(manifest.tree,'f1e8204c77a2ce6d9377c0fb844ecec4f464e6bb');
}

// Measure the transfer like qualified-erp-artifacts: archive, installed
// content, expanded layers, load workspace and the post-install preview reserve.
export function witnessForecast(input,local,{transferIncluded=false}={}) {
  const {proof,onLoop,root,device} = physicalObservation(input);
  const {file,sha256} = input.manifest;
  assert.match(sha256,/^[a-f0-9]{64}$/);
  // Both independentUiProof and the recorder require the same full manifest.
  const manifest = manifestFrom(qaPrivateFile(file,sha256,65536),sha256);
  assertPaperArchive(manifest,sha256);
  const estimate = false;
  const state = '/opt/sabalanerp/.deploy-state';
  const disk = location=>{
    assert.ok(path.isAbsolute(location) && path.normalize(location)===location);
    while (!fs.lstatSync(location,{throwIfNoEntry:false})) location=path.dirname(location);
    assert.equal(fs.realpathSync(location),location);
    return fs.statSync(location,{bigint:true}).dev;
  };
  const stateOnEngine = disk(state)===disk(root);
  if (!stateOnEngine) assert.equal(disk(state),disk('/'));
  const roles = input.witness==='ui'?['frontend']:['frontend','backend'];
  const archive = checked(roles.reduce((n,r)=>n+manifest.images[r].archiveGraph.archiveBytes,0));
  const expanded = checked(roles.reduce((n,r)=>n+manifest.images[r].uncompressedBytes,0));
  const metadata = 8*1024**2 + 65536;
  const staging = archive+metadata;
  const gate = location=>Math.max(GiB,...local.capacity.filter(row=>row.roots.some(dir=>disk(dir)===disk(location)))
    .map(row=>checked(row.requiredBytes)));
  // The freshly initialized data volume is smaller than the seeded cluster.
  // Round the measured 156,939,204-byte Blue estimate up for planning only.
  const checkpoint = Math.max(160*1024**2,checked(local.remoteRequiredBytes));
  // Four independent captures plus the separate synthetic Inquiry package.
  // Reserve room for earlier points even when retention could reclaim them.
  const history = 5*checkpoint;
  const install=archive+expanded+(stateOnEngine?staging:0);
  // Stage forecasts already include the Green transfer. Compare full peaks
  // instead of charging the same transfer against both sides of the sum.
  const enginePeak = checked(history+Math.max(install+Math.max(2*GiB,archive+GiB),
    (transferIncluded?0:install)+gate(root)));
  const dPeak = checked(onLoop?Math.max(gate('/')+(stateOnEngine||transferIncluded?0:staging),
    GiB+(stateOnEngine?0:staging)):enginePeak);
  const dUsable = checked(proof.dFree-proof.dReserve);
  const engineFree = available(root);
  const stateFree = available(state);
  return {format:'sabalan-qa-witness-forecast/v1',witness:proof.witness,estimate,releaseAdmission:false,
    qaPlanSha256:input.qaPlanSha256,manifestSha256:sha256,physicalSha256:input.physical.sha256,
    device,onLoop,stateOnEngine,archive,expanded,history,enginePeak,engineFree,dPeak,dUsable,stateFree,
    remoteRequiredBytes:history,
    sufficient:engineFree>=enginePeak && dUsable>=dPeak && stateFree>=(stateOnEngine?enginePeak:dPeak)};
}
