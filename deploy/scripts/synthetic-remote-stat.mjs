/** Stat-only QA mount inspection. No application import, SQL, lock or credentials inside the probe. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {assertQaRemoteMountAtRuntime,assertQaContainerRemoteMountIdentity} from './qa-remote-mount-guard.mjs';

const remote='/srv/sabalanerp-qa/remote';
const probe=String.raw`
  const fs=require('node:fs'), assert=require('node:assert/strict');
  const dir='/app/deployment-remote';
  assert.equal(process.getuid(),0);
  assert.match(fs.readFileSync('/proc/self/status','utf8'),/^CapEff:\s+0+$/m);
  const rows=fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').filter(row=>row.split(' ')[4]===dir);
  assert.equal(rows.length,1);
  assert.ok(rows[0].split(' ')[5].split(',').includes('ro'));
  const root=fs.lstatSync(dir,{bigint:true});
  assert.ok(root.isDirectory());
  const status=file=>{
    try {
      const row=fs.lstatSync(file,{bigint:true});
      if(!row.isDirectory() || row.dev!==root.dev) return 'CONFLICT';
      const shift=BigInt(process.getuid())===row.uid?6n:
        process.getgroups().includes(Number(row.gid)) || BigInt(process.getgid())===row.gid?3n:0n;
      return ((row.mode>>shift)&7n)===7n?'DIRECTORY':'MODE';
    } catch(e) {return ['ENOENT','EACCES','EPERM'].includes(e.code)?e.code:'ERROR';}
  };
  const inquiry=dir+'/inquiry-retirement';
  const results=[status(dir),status(inquiry)];
  const operations=JSON.parse(fs.readFileSync(0,'utf8'));
  for(const operation of operations) {
    for(const extension of ['.rollback.encrypted','.sqlite.encrypted']) {
      for(const suffix of ['','.json','.uploading']) results.push(status(inquiry+'/'+operation+extension+suffix));
    }
  }
  console.log(JSON.stringify({row:rows[0],root:[String(root.dev),String(root.ino)],results}));`;

export function verifyRemoteStat(qa,image,operations) {
  for(const operation of operations) assert.match(operation,/^deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release$/);
  const host=qa.plan.backupHost;
  assertQaRemoteMountAtRuntime(remote,host);
  const before=fs.lstatSync(remote,{bigint:true});
  const result=JSON.parse(qa.docker(['run','--rm','-i','--pull','never','--network','none','--read-only',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--entrypoint','node',
    '--mount','type=bind,source='+remote+',target=/app/deployment-remote,readonly',
    image,'-e',probe],JSON.stringify(operations)));
  assertQaRemoteMountAtRuntime(remote,host);
  assertQaContainerRemoteMountIdentity(result.row,'sabalan-qa-backup@'+host+':/checkpoints');
  const after=fs.lstatSync(remote,{bigint:true});
  for(const root of [before,after]) assert.deepEqual(result.root,[String(root.dev),String(root.ino)]);
  assert.equal(result.results.length,2+operations.length*6);
  if(result.results.includes('EACCES') || result.results.includes('EPERM')) {
    console.error('SYNTHETIC_DIAG:INQUIRY_SEARCH_DENIED:remote-stat');
    throw new Error('REMOTE_STAT_REFUSED');
  }
  assert.equal(result.results[0],'DIRECTORY');
  assert.ok(['DIRECTORY','ENOENT'].includes(result.results[1]));
  assert.ok(result.results.slice(2).every(value=>value==='ENOENT'));
  return result.root;
}
