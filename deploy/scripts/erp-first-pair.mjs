// Pre-admission for the first UI-only pair. No production publication writer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {manifestFrom,verifyArchiveBytes,sha} from './qualified-erp-artifacts.mjs';
import {inspectBlueGreenCandidate} from './erp-blue-green-candidate.mjs';
import {inspectSchemaCompatibility} from './erp-schema-compatibility.mjs';
import {erpFrontendSlotId} from './erp-frontend-slots.mjs';
import {BROWSER_SUPPORT_MS,ERP_ROUTING_FORMAT,compileBrowserRoutingRegistry,
  browserRoutingIdentity,selectBrowserRelease} from './browser-release-routing.mjs';
import {compileApiRoutingRegistry,selectApiRelease} from './api-release-routing.mjs';
import frontend from './erp-frontend-observation.cjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here,'../..');
const run = (program,args,input) => execFileSync(program,args,{
  cwd:root,encoding:'utf8',timeout:180000,maxBuffer:16*1024**2,stdio:'pipe',input,
});
const ssh = (command,input) => run('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
  '-o','ConnectTimeout=15','sabalan-prod',command],input);

export function armed(expected,arm) {
  const output = ssh('/usr/bin/python3 -IB /etc/sabalan-runtime/same-release-host.py check');
  assert.ok(output.startsWith('ARMED '+arm+' '));
  const pin = JSON.parse(output.slice(('ARMED '+arm+' ').length));
  assert.deepEqual(Object.keys(pin.fleet).sort(),['backend','frontend','nginx']);
  assert.ok(pin.release.native && !pin.release.erpEdge && !pin.release.privateGreen);
  assert.equal(pin.release.commit,expected);
  assert.match(pin.fleet.frontend.container,/^[0-9a-f]{64}$/);
  return pin;
}

// Run the same catalog reader the protected controller uses. The installed
// PostgreSQL observer and the lock helper must match the reviewed local bytes.
export function catalog(live,candidate) {
  const script=name=>fs.readFileSync(path.join(here,name));
  const observer=sha(script('native_postgres.py'));
  const helper=sha(script('native_host_packages.py'));
  assert.equal(live.release.host['native_postgres.py'],observer);
  assert.match(candidate,/^[a-f0-9]{40}$/);
  const dependency='/var/lib/sabalan-blue-green/operator-'+candidate+'/deploy/scripts';
  const prefix="import sys\nsys.path.append('"+dependency+"')\n";
  const command="set -eu; cd /etc/sabalan-runtime; exec 9</opt/sabalanerp/.deploy-state/deployment.lock; "+
    "flock -xn 9; printf '%s\\n' '"+observer+"  native_postgres.py' '"+helper+"  "+dependency+
    "/native_host_packages.py' | sha256sum --check --status; exec /usr/bin/python3 -IB - check-serving-catalog";
  const row=JSON.parse(ssh(command,prefix+script('erp_native_checkpoint.py').toString()));
  assert.equal(row.productionAdmission,false);
  assert.equal(row.oid,live.release.oid);
  assert.equal(row.system,live.release.system);
  assert.match(row.ledger,/^[a-f0-9]{64}$/);
  return row.ledger;
}

function matrix(blue,green,binding) {
  const now=Date.now();
  const snapshots=[];
  for (const [i,current] of [blue,green,blue].entries()) {
    const builds=(i ? [blue,green] : [blue]).map(build=>({...build,
      retiredAt:build===current ? null : new Date(now+i).toISOString(),
      supportUntil:build===current ? null : new Date(now+i+BROWSER_SUPPORT_MS+60000).toISOString()}));
    const input={format:ERP_ROUTING_FORMAT,generation:i+1,current:{erp:current.id},legacy:{erp:blue.id},
      builds,apiBindings:builds.map(b=>({...binding,buildId:b.id,browserManifestSha256:b.manifestSha256}))};
    const ui=compileBrowserRoutingRegistry(input);
    const identity=browserRoutingIdentity(input);
    const api=compileApiRoutingRegistry(input,{format:'sabalan-api-routing/v1',generation:i+1,
      browserRegistryIdentity:identity,bindings:input.apiBindings});
    const select=extra=>selectBrowserRelease(ui,{application:'erp',...extra},now+i);
    assert.equal(select({}).buildId,current.id);
    assert.equal(select({isRsc:true}).buildId,blue.id);
    assert.equal(selectApiRelease(api,null,now+i).buildId,blue.id);
    for (const b of builds) {
      assert.equal(select({deploymentId:b.id}).image,b.image);
      for (const asset of b.assets) {
        assert.equal(select({assetDeploymentId:b.id,assetPath:asset.path}).slotId,b.slotId);
      }
      const target=selectApiRelease(api,b.id,now+i);
      assert.equal(target.image,binding.image);
      assert.equal(target.slotId,'backend_single');
      assert.equal(target.requiresDraftHandoff,false);
      assert.equal(target.browserManifestSha256,b.manifestSha256);
    }
    if (i) assert.throws(()=>select({deploymentId:blue.id,assetDeploymentId:green.id}),/BROWSER_IDENTITY_CONFLICT/);
    snapshots.push({current:current.id,identity});
  }
  return snapshots;
}

export function journalSources(source) {
  if(source!==undefined) assert.equal(source,'c7cc8358d2a742f1d1623508d14060eabdbc0585');
  // Ship just the routing modules over the authenticated SSH connection.
  // Never load operator code from an artifact or a caller-selected host path.
  const names=['erp-first-journal','browser-routing-store','browser-release-routing','api-release-routing',
    'erp-edge-retirement-channel','common-release-edge','browser-release-proxy','socket-release-proxy',
    'release-forwarding','release-endpoint-catalog'];
  const files=names.map(name=>[name+'.mjs',
    source && name!=='erp-first-journal'
      ? execFileSync('git',['--no-replace-objects','show',source+':deploy/scripts/'+name+'.mjs'],{cwd:root}).toString('base64')
      : fs.readFileSync(path.join(here,name+'.mjs'),'base64')]);
  return files;
}

export function privateHistory(input,source) {
  const files=journalSources(source);
  const launcher=`import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
process.umask(0o077);
const tmp=fs.mkdtempSync('/run/sabalan-first-source-');
try {
  for (const [file,data] of ${JSON.stringify(files)}) {
    fs.writeFileSync(tmp+'/'+file,Buffer.from(data,'base64'),{mode:0o400,flag:'wx'});
  }
  const {witnessFirstJournal}=await import(pathToFileURL(tmp+'/erp-first-journal.mjs'));
  const input=JSON.parse(Buffer.from('${Buffer.from(JSON.stringify(input)).toString('base64')}','base64'));
  console.log(JSON.stringify(await witnessFirstJournal(input)));
} finally {
  fs.rmSync(tmp,{recursive:true});
}`;
  const result=JSON.parse(ssh('set -eu; umask 077; exec 9</opt/sabalanerp/.deploy-state/deployment.lock; '+
    'flock -xn 9; exec /usr/bin/node --input-type=module -',launcher));
  assert.deepEqual(result.defaultBuilds,[input.blue.id,input.green.id,input.blue.id]);
  assert.equal(new Set(result.heads).size,3);
  assert.equal(result.productionAdmission,false);
  return result;
}

async function main() {
  const [directory,pin,expected,arm,python] = process.argv.slice(2);
  assert.equal(process.argv.length,7);
  assert.match(arm,/^[a-f0-9]{64}$/);
  assert.match(expected,/^[a-f0-9]{40}$/);
  assert.ok(path.isAbsolute(python));
  const base = fs.realpathSync(directory);
  const manifest=manifestFrom(fs.readFileSync(path.join(base,'release.json')),pin);
  assert.equal(run('git',['--no-replace-objects','rev-parse',manifest.commit+'^{tree}']).trim(),manifest.tree);
  assert.equal(inspectBlueGreenCandidate(root,expected,manifest.commit).route,'blue-green-qualification');
  assert.equal(inspectSchemaCompatibility(root,expected,manifest.commit).classification,'unchanged');
  const graph=manifest.images.frontend.archiveGraph;
  const archive=path.join(base,'frontend.tar');
  await verifyArchiveBytes(archive,graph);
  await verifyArchiveBytes(path.join(base,'backend.tar'),manifest.images.backend.archiveGraph);
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'erp-compiled-'));
  let candidate;
  try {
    run(python,['-IB',path.join(here,'erp_first_archive.py'),archive,scratch],JSON.stringify({
      graph,commit:manifest.commit,source:manifest.sourceHash,browser:manifest.browserId,
    }));
    candidate=await frontend.readErpFrontendOutput(scratch);
    assert.equal(candidate.id,manifest.browserId);
    assert.equal(candidate.narrowManifestSha256,manifest.images.frontend.browser.manifestSha256);
  } finally {
    fs.rmSync(scratch,{recursive:true});
  }
  const live=armed(expected,arm);
  const ledger=catalog(live,manifest.commit);
  const code=fs.readFileSync(path.join(here,'erp-frontend-observation.cjs'),'utf8')+
    '\nmodule.exports.observeErpFrontend().then(x=>console.log(JSON.stringify(x))).catch(()=>process.exit(1));';
  const serving=JSON.parse(ssh('/usr/bin/docker --host unix:///var/run/docker.sock exec -i '+
    live.fleet.frontend.container+' node -',code));
  assert.notEqual(serving.id,candidate.id);
  const build=(row,image,slotId)=>({application:'erp',id:row.id,image,slotId,
    assets:row.assets,manifestSha256:row.manifestSha256,actionIds:[]});
  const backend=live.fleet.backend.image;
  const blue=build(serving,live.fleet.frontend.image,'frontend_blue');
  const green=build(candidate,graph.index,erpFrontendSlotId('frontend-green',candidate.id));
  const binding={slotId:'backend_single',image:backend,manifestSha256:sha(backend+':'+expected)};
  const snapshots=matrix(blue,green,binding);
  const privateHistoryResult=privateHistory({blue,green,binding});
  assert.deepEqual(armed(expected,arm),live);
  console.log(JSON.stringify({format:'sabalan-first-pair-input/v1',productionAdmission:false,
    expected,arm,pin,ledger,privateRouting:'verified',candidate:manifest.commit,backend,blue:live.fleet.frontend.image,green:graph.index,
    assets:[serving.assets.length,candidate.assets.length],snapshots,privateHistoryResult,
    remaining:['private-runtime','checkpoint-and-independent-readback','controlled-return','separate-switch-admission']}));
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(error=>{
  const frame=error.stack?.split('\n').find(line=>line.includes('erp-first-pair.mjs:'));
  console.error('ERP_FIRST_PAIR_INCONCLUSIVE',frame?.match(/mjs:\d+:\d+/)?.[0] ?? 'input');
  process.exitCode=1;
});
