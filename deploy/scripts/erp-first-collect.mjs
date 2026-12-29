// Operator-side collection. Only the private journal writes, under /run, with no readers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {manifestFrom,verifyArchiveBytes,sha} from './qualified-erp-artifacts.mjs';
import {erpApiSlot} from './browser-release-routing.mjs';
import {erpFrontendSlotId} from './erp-frontend-slots.mjs';
import {armed,privateHistory} from './erp-first-pair.mjs';
import {verifyPrivateRun} from './erp-first-evidence.mjs';
import {confinedJournal} from './erp-first-isolation.mjs';
import frontend from './erp-frontend-observation.cjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const options={cwd:here,encoding:'utf8',stdio:'pipe',timeout:240000,maxBuffer:2**22};
async function unpack(python,dir,pin,commit,service,confined) {
  const manifest=manifestFrom(fs.readFileSync(path.join(dir,'release.json')),pin);
  assert.equal(manifest.commit,commit);
  assert.equal(manifest.tree,execFileSync('git',['--no-replace-objects','rev-parse',commit+'^{tree}'],options).trim());
  for(const name of ['frontend','backend'])
    await verifyArchiveBytes(path.join(dir,name+'.tar'),manifest.images[name].archiveGraph);
  const graph=manifest.images.frontend.archiveGraph;
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'erp-first-output-'));
  try {
    execFileSync(python,['-IB',path.join(here,'erp_first_archive.py'),path.join(dir,'frontend.tar'),temp],
      {...options,input:JSON.stringify({graph,commit,source:manifest.sourceHash,browser:manifest.browserId})});
    const row=await frontend.readErpFrontendOutput(temp);
    assert.equal(row.id,manifest.browserId);
    assert.equal(row.narrowManifestSha256,manifest.images.frontend.browser.manifestSha256);
    assert.ok(row.assets.length);
    const slotId=service?erpFrontendSlotId(service,row.id):'frontend_blue';
    const build={id:row.id,application:'erp',image:graph.index,slotId,assets:row.assets,
      manifestSha256:row.manifestSha256,actionIds:[]};
    const image=manifest.images.backend.archiveGraph.index;
    const modules=confined?JSON.parse(execFileSync(python,['-IB',path.join(here,'erp_first_modules.py'),
      path.join(dir,'backend.tar')],{...options,input:JSON.stringify({graph:manifest.images.backend.archiveGraph,
      commit,source:manifest.sourceHash})})):undefined;
    return {build,modules,sourceHash:manifest.sourceHash,
      summary:{id:row.id,assets:row.assets.length,sha256:row.manifestSha256},
      binding:{image,slotId:service?erpApiSlot(row.id):'backend_single',manifestSha256:sha(image+':'+commit)}};
  } finally { fs.rmSync(temp,{recursive:true}); }
}

// Review compiled archives without attributing a synthetic record to a live user.
async function reviewArchives() {
  const [dir,python,arm,worker,holds,basePin,pin]=process.argv.slice(3);
  assert.equal(process.argv.length,10);
  assert.ok(path.isAbsolute(dir)&&path.isAbsolute(python));
  for (const id of [arm,worker,holds,basePin,pin]) assert.match(id,/^[a-f0-9]{64}$/);
  const review=()=>JSON.parse(execFileSync(process.execPath,['erp-runtime-source-review.mjs',arm,worker,holds],options));
  const source=review();
  assert.equal(source.productionAdmission,false);
  assert.equal(source.liveApiPair,false);
  assert.equal(source.serving,source.base);
  const blue=await unpack(python,path.join(dir,'images'),basePin,source.base,null,true);
  const green=await unpack(python,path.join(dir,'green-images'),pin,source.green,'frontend-green',true);
  const live=armed(source.base,arm);
  assert.equal(live.fleet.backend.image,blue.binding.image);
  assert.equal(live.fleet.frontend.image,blue.build.image);
  assert.notEqual(blue.build.id,green.build.id);
  const pair={blue:blue.build,green:green.build,binding:blue.binding,candidate:green.binding};
  const journal=privateHistory(pair,source.base);
  assert.ok(journal.pairedApi&&journal.staleReturnRejected);
  assert.deepEqual(journal.defaultBuilds,[blue.build.id,green.build.id,blue.build.id]);
  const isolated=confinedJournal(pair,blue.modules,green.modules,source.base);
  assert.deepEqual(armed(source.base,arm),live);
  assert.deepEqual(review(),source);
  return {format:'sabalan-archive-review-only/v1',productionAdmission:false,liveApiPair:false,
    liveWrite:false,realDelivery:false,publicSwitch:false,source,basePin,pin,journal,isolated};
}

async function collect() {
  const confined=process.argv[2]==='--confined';
  const [dir,python,...pins]=process.argv.slice(confined?3:2);
  assert.ok(path.isAbsolute(dir)&&path.isAbsolute(python)&&pins.length===9);
  for(const pin of pins) assert.match(pin,/^[a-f0-9]{64}$/);
  const [arm,worker,holds,basePin,pin,nonce,logHash,tools,launch]=pins;
  const source=JSON.parse(execFileSync(process.execPath,['erp-runtime-source-review.mjs',arm,worker,holds],options));
  assert.equal(source.productionAdmission,false);
  assert.equal(source.onlineDdl,false);
  assert.equal(source.serving,source.base);
  const blue=await unpack(python,path.join(dir,'images'),basePin,source.base,null,confined);
  const green=await unpack(python,path.join(dir,'green-images'),pin,source.green,'frontend-green',confined);
  const live=armed(source.base,arm);
  assert.equal(live.fleet.backend.image,blue.binding.image);
  assert.equal(live.fleet.frontend.image,blue.build.image);
  assert.match(green.build.id,/^erp_[a-f0-9]{32}$/);
  const rows=JSON.parse(execFileSync('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
    '-o','ConnectTimeout=15','sabalan-prod','/usr/bin/python3 -IB - '+nonce+' '+logHash+' '+green.build.id+' '+tools+' '+launch],
    {...options,input:fs.readFileSync(path.join(here,'erp_first_receipts.py'))}));
  const observation=verifyPrivateRun(rows,{worker,nonce,pin,old:blue.summary,fresh:green.summary,
    green:source.green,sourceHash:green.sourceHash,frontend:green.build.image,backend:green.binding.image,
    blue:['backend','frontend','nginx'].map(k=>[live.fleet[k].container,live.fleet[k].image])});
  const pair={blue:blue.build,green:green.build,binding:blue.binding,
    candidate:green.binding};
  const journal=privateHistory(pair,source.base);
  const isolated=confined?confinedJournal(pair,blue.modules,green.modules,source.base):undefined;
  assert.ok(journal.pairedApi&&journal.staleReturnRejected);
  assert.deepEqual(armed(source.base,arm),live);
  return {format:'sabalan-erp-private-first-collection/v1',productionAdmission:false,onlineDdl:false,
    source,basePin,pin,nonce,logHash,tools,launch,observation,journal,isolated,
    missing:['bootstrap-and-promotion-authority','independent-checkpoint-for-transition',
      'real-edge-tls-and-lost-ack','committed-write-and-file-readback','single-provider-receipt',
      'authenticated-socket-recovery','live-return-and-rearm']};
}
try {console.log(JSON.stringify(process.argv[2]==='--archives-only'?await reviewArchives():await collect()));}
catch(error) {
  const frame=error.stack?.match(/erp-first-(?:collect|pair|evidence)\.mjs:\d+:\d+/);
  console.error('ERP_FIRST_COLLECTION_INCONCLUSIVE',frame?.[0]??'input');
  process.exitCode=1;
}
