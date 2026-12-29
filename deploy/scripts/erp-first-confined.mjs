// Each writer and readback runs in a fresh confined process.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {BrowserRoutingStore,BrowserRoutingPublicationLock} from './browser-routing-store.mjs';
import {compileBrowserRoutingRegistry,selectBrowserRelease} from './browser-release-routing.mjs';
import {compileApiRoutingRegistry,selectApiRelease} from './api-release-routing.mjs';

const root='/run/first';
assert.ok(process.getuid()>=61184 && process.getuid()<=65519);
assert.equal(process.cwd(),root+'/effects');
assert.ok(!process.env.DATABASE_URL && !fs.existsSync('/opt/sabalanerp'));
const input=JSON.parse(fs.readFileSync(0,'utf8'));
const phase=process.argv[2];

async function route() {
  const {blue,green,binding,candidate}=input;
  const file=root+'/private.lock',directory=root+'/history',descriptor=Number(process.argv[3]);
  const writer=()=>{
    const stat=fs.fstatSync(descriptor,{bigint:true});
    const identity={ownerUid:process.getuid(),device:String(stat.dev),inode:String(stat.ino)};
    const publicationLock=new BrowserRoutingPublicationLock({file,descriptor,identity});
    const assertReleaseOwnership=()=>{
      assert.equal(fs.realpathSync(directory),directory);
      assert.equal(fs.statSync(directory).uid,process.getuid());
      assert.equal(fs.lstatSync(file,{bigint:true}).ino,stat.ino);
      assert.equal(fs.existsSync('/opt/sabalanerp'),false);
    };
    return new BrowserRoutingStore({directory,publicationLock,assertReleaseOwnership});
  };
  const read=async(generation,current,options)=>{
    const row=await new BrowserRoutingStore({directory}).readPublication(options);
    assert.equal(row.generation,generation);
    const ui=compileBrowserRoutingRegistry(row.registry);
    const api=compileApiRoutingRegistry(row.registry,{format:'sabalan-api-routing/v1',generation,
      browserRegistryIdentity:row.registryIdentity,bindings:row.registry.apiBindings});
    assert.equal(selectBrowserRelease(ui,{application:'erp'}).buildId,current.id);
    assert.equal(selectApiRelease(api,null).image,binding.image);
    for(const [build,target] of [[blue,binding],...(generation>1?[[green,candidate]]:[])]) {
      assert.equal(selectBrowserRelease(ui,{application:'erp',deploymentId:build.id}).image,build.image);
      const selected=selectApiRelease(api,build.id);
      for(const field of ['slotId','image','manifestSha256']) assert.equal(selected[field],target[field]);
      assert.equal(selected.browserManifestSha256,build.manifestSha256);
    }
    return row;
  };
  if(phase==='bootstrap') {
    await writer().bootstrapErpFrontend({...blue,retiredAt:null,supportUntil:null},binding);
    return {initial:(await read(1,blue)).publicationSha256};
  }
  if(phase==='promote') {
    assert.equal((await read(1,blue)).publicationSha256,input.initial);
    await writer().promoteErpFrontend({...green,retiredAt:null,supportUntil:null},candidate,input.initial);
    process.kill(process.pid,'SIGKILL');
    assert.fail('writer survived');
  }
  if(phase==='recover-green'){
    assert.equal(process.argv.length,3);
    const promoted=await read(2,green);
    assert.equal(promoted.rollbackBuildId,blue.id);
    return {initial:input.initial,head:promoted.publicationSha256,bindings:promoted.registry.apiBindings};
  }
  if(phase==='return'){
    const promoted=await read(2,green);
    assert.equal(promoted.publicationSha256,input.head);
    assert.equal(promoted.rollbackBuildId,blue.id);
    assert.deepEqual(promoted.registry.apiBindings,input.bindings);
    await writer().rollbackErpFrontend(input.head);
    process.kill(process.pid,'SIGKILL');
    assert.fail('writer survived');
  }
  assert.equal(phase,'recover-blue');
  assert.equal(process.argv.length,3);
  const back=await read(3,blue,{expectedRollbackFrom:input.head});
  assert.deepEqual(back.registry.apiBindings,input.bindings);
  return {returned:back.publicationSha256};
}

async function run() {
  if(phase==='record'||phase==='read') {
    assert.equal(process.argv.length,3);
    const {recordGreen,readBlue}=await import('./erp-first-effects.mjs');
    if(phase==='read') return readBlue(input.modules,input.head);
    await recordGreen(input.modules,input.head);
    return {recorded:true};
  }
  return route();
}

console.log(JSON.stringify(await run()));
