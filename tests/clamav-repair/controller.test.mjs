import './retention-receipt-binder.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const topologyFailures=['legacy-inquiry-missing','legacy-inquiry-unhealthy','legacy-source-retired'];
const source=fs.readFileSync(new URL('../../deploy/scripts/deploy.sh',import.meta.url),'utf8').replaceAll('\r\n','\n');
test('protected release captures the stopped bank before checkpoint, applies target after journaled mutation, and verifies before reopening',()=>{
 const steps=['phase SERVICES_DRAINED','preserved_clamav_guard identity || exit 1','capture_clamav_checkpoint','run_backend_timed_with_heartbeat "${checkpoint_timeout}" node dist/scripts/deployment-checkpoint.js','phase REMOTE_CHECKPOINT_VERIFIED','phase MUTATION_STARTED','node scripts/clamav-checkpoint.mjs activate','phase RELEASE_STARTED','verify_clamav_repair_runtime\nremaining_mutation_seconds','phase TRAFFIC_OPENED'];
 let previous=-1;
 for(const step of steps) {const index=source.indexOf(step, previous + 1);assert.ok(index>previous,`missing or out of order: ${step}`);previous=index;}
 const restoreScanner=source.slice(source.indexOf('restore_clamav_configuration() {'),source.indexOf('verify_clamav_repair_runtime() {'));
 const createStopped='compose up --no-start --no-deps --no-build --pull never clamav || return 1';
 assert.ok(restoreScanner.includes(createStopped));
 assert.ok(restoreScanner.indexOf(createStopped)<restoreScanner.indexOf('docker cp -a -'));
 assert.doesNotMatch(source,/compose up -d postgres clamav/,'pre-checkpoint must not replace AV');
 assert.match(source,/if \[ "\$\{DEPLOYMENT_CLAMAV_REPAIR\}" = true \] && \[ "\$\{MUTATION_STARTED\}" -eq 0 \]; then[\s\S]*compose start clamav[\s\S]*--no-deps/);
 const rollback=source.slice(source.indexOf('Running the single permitted automatic rollback attempt.'));
 const rollbackSteps=['deployment-rollback.js','deployment-finalize-recovery.js','&& switch_to_previous_images; then',
  'restore_clamav_configuration || exit 1','if start_release_services 300','&& verify_clamav_repair_runtime',
  '&& DEPLOYMENT_GATE_MODE=ROLLBACK','&& control maintenance-off; then'];
 previous=-1;
 for(const step of rollbackSteps) {const index=rollback.indexOf(step,previous+1);assert.ok(index>previous,`missing or out of order during rollback: ${step}`);previous=index;}
 assert.match(source,/PUBLIC_TRAFFIC_OPEN.*[\s\S]*rollback is forbidden because new writes may exist/);
 assert.match(source,/DEPLOYMENT_MODE.*release.*[\s\S]*ClamAV repair requires the complete protected release path/);
});

// Execute the real controller against fail-closed CLI adapters. All files, leases,
// image state and backup transport are private fixtures; no real deployment occurs.
for(const scenario of ['qualification','remote-tamper','post-mutation','rollback-qualifier','after-open','success','storage-preflight','legacy-signal','runtime-not-closed',...topologyFailures,'incident-success','incident-remote-tamper','incident-post-mutation','incident-after-open','incident-stale-target','incident-updater-refusal','incident-install-interrupted','incident-lease-expired',
 'incident-cutover-required','incident-ledger-checksum','incident-ledger-pending','incident-before-maintenance','incident-acquire-failure','incident-after-acquire','incident-marker-interrupted','incident-target-coordinate-capture','incident-resume-missing-postgres','incident-resume-stopped-postgres','incident-resume-wrong-postgres',
 ...['PREFLIGHT','LEASE_ACQUIRED','MAINTENANCE_REQUESTED-before','MAINTENANCE_REQUESTED','TRAFFIC_BLOCKED','SERVICES_DRAINED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED'].map(phase=>'incident-resume-'+phase)]) test(`complete controller fixture: ${scenario}`,{timeout:120000},async()=>{
 const incident=scenario.startsWith('incident-'), failure=scenario.replace(/^incident-/,'');
 const resumed=failure.startsWith('resume-');
 const os=await import('node:os'),path=await import('node:path'),crypto=await import('node:crypto');
 const {spawnSync,execFileSync}=await import('node:child_process');const {createRequire}=await import('node:module');
 const repository=new URL('../../',import.meta.url).pathname;
 const require=createRequire(import.meta.url),root=fs.mkdtempSync(path.join(os.tmpdir(),'sabalan-clamav-controller-'));
 const fixture=new URL('./controller-fixture.cjs',import.meta.url).pathname;
 const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
 const quote=text=>"'"+text.replaceAll("'","'\\''")+"'";
 let typescript;
 try{typescript=require.resolve('typescript',{paths:[path.join(repository,'backend')]});}catch{typescript=path.resolve(repository,'../typescript.js');}
 assert.ok(fs.existsSync(typescript),'the isolated QA harness must provide TypeScript for the real recovery crypto');
 try {
  for(const dir of ['.git','.deploy-state','bin','secrets','remote','reports','coordination','bank','candidate','candidate-bank','scripts','backend/scripts','deploy/nginx'])fs.mkdirSync(path.join(root,dir),{recursive:true});
  fs.writeFileSync(path.join(root,'deploy/nginx/maintenance.html'),'test-only maintenance');
  fs.writeFileSync(path.join(root,'secrets/local-rollback-key'),'fixture-only-'.repeat(4));
  fs.writeFileSync(path.join(root,'secrets/remote-recovery-public.pem'),'-----BEGIN PUBLIC KEY-----');
  fs.copyFileSync(path.join(repository,'scripts/performance-deployment-environment.mjs'),path.join(root,'scripts/performance-deployment-environment.mjs'));
  fs.copyFileSync(path.join(repository,'scripts/clamav-release-readiness.mjs'),path.join(root,'scripts/clamav-release-readiness.mjs'));
  fs.copyFileSync(path.join(repository,'scripts/clamav-source-migration.mjs'),path.join(root,'scripts/clamav-source-migration.mjs'));
  fs.copyFileSync(path.join(repository,'backend/scripts/clamav-checkpoint.mjs'),path.join(root,'backend/scripts/clamav-checkpoint.mjs'));
  fs.copyFileSync(path.join(repository,'backend/scripts/clamav-incident-policy.mjs'),path.join(root,'backend/scripts/clamav-incident-policy.mjs'));
  const originals={};
  for(const name of ['main','daily','bytecode']){
   fs.writeFileSync(path.join(root,'bank',name+'.cvd'),'original-'+name);
   fs.writeFileSync(path.join(root,'candidate-bank',name+'.cvd'),'target-'+name);
   originals[name+'.cvd']=hash(Buffer.from('original-'+name));
  }
  fs.writeFileSync(path.join(root,'bank/freshclam.dat'),'native-cooldown-fixture');
  execFileSync('tar',['-cpf',path.join(root,'candidate/target-bank.tar'),'-C',path.join(root,'candidate-bank'),'.']);
  const oldImage='sha256:'+'6'.repeat(64),targetImage='sha256:'+'f'.repeat(64),versions={main:63,daily:28157,bytecode:339};
  const proof={image:oldImage,engine:'1.4.5',runtimeVerifier:'native-1.4-daemon-v1',checkedAt:new Date().toISOString(),versions,restoreRehearsalPassed:true,fullReleaseRehearsalPassed:true,updaterHealthy:true,scannerClean:true,eicarRejected:true,configArchiveSha256:hash(Buffer.from('effective-config-fixture')),bankFiles:originals};
  fs.writeFileSync(path.join(root,'proof.json'),JSON.stringify(proof));
  if(incident)fs.writeFileSync(path.join(root,'incident.json'),JSON.stringify({kind:'DEGRADED_CLAMAV_INCIDENT_V1',image:oldImage,engine:'1.4.5',checkedAt:new Date().toISOString(),versions:{...versions,daily:28138},bankFiles:originals,configArchiveSha256:proof.configArchiveSha256,issues:['UPDATER_NOT_LIVE','SIGNATURES_STALE'],reopenOriginal:false}));
  const target={image:targetImage,engine:'1.4.6',checkedAt:new Date().toISOString(),versions,loadedDaily:versions.daily,updaterHealthy:true,signatureVerified:true,loadVerified:true,eicarRejected:true,bankSha256:hash(fs.readFileSync(path.join(root,'candidate/target-bank.tar')))};
  fs.writeFileSync(path.join(root,'candidate/target.json'),JSON.stringify(target));
  if(failure==='stale-target')fs.writeFileSync(path.join(root,'candidate/target.json'),JSON.stringify({...target,versions:{...versions,daily:28138}}));
  if(failure==='updater-refusal')fs.writeFileSync(path.join(root,'candidate/target.json'),JSON.stringify({...target,updaterHealthy:false}));
  fs.writeFileSync(path.join(root,'runtime.json'),JSON.stringify({clamav:oldImage,bankRestored:false}));
  if(resumed){
   const phase=failure.endsWith('-postgres')?'MUTATION_STARTED':failure.slice(7).replace(/-before$/,'');
   const session={deploymentId:'fixture-resume',releaseId:'fixture-release',targetCommit:'a'.repeat(40),owner:'fixture',leaseToken:'fixture-lease',phase,bootstrap:false,controlImage:'sha256:'+'8'.repeat(64),clamavOperation:'incident-recovery',clamavIncidentSnapshotSha256:hash(fs.readFileSync(path.join(root,'incident.json'))),rollbackReleaseSet:Object.fromEntries(['backend','frontend','inquiry','nginx','postgres','clamav'].map((name,i)=>[name,'sha256:'+String(i+1).repeat(64)]))};
   fs.writeFileSync(path.join(root,'reports/active-deployment-session.json'),JSON.stringify(session),{mode:0o600});
   const prepared={sequence:1,at:new Date().toISOString(),deploymentId:session.deploymentId,phase:'PREFLIGHT',event:'deployment-prepared',previousHash:null,details:{clamavOperation:session.clamavOperation,clamavIncidentSnapshotSha256:session.clamavIncidentSnapshotSha256}};
   fs.writeFileSync(path.join(root,'reports/active-deployment.jsonl'),JSON.stringify({...prepared,hash:hash(JSON.stringify(prepared))})+'\n',{mode:0o600});
   const {databaseRoleIdentity}=await import('../../deploy/scripts/protected-database-role-pin.mjs');
   const pin=databaseRoleIdentity({services:{
    backend:{environment:{DATABASE_URL:'postgresql://runtime:fixture@postgres:5432/sabalanerp?schema=public'}},
    deployment:{environment:{DATABASE_URL:'postgresql://postgres:fixture@postgres:5432/sabalanerp?schema=public'}},
    postgres:{environment:{POSTGRES_USER:'postgres',POSTGRES_PASSWORD:'fixture',POSTGRES_DB:'sabalanerp'}},
   }});
   fs.writeFileSync(path.join(root,'.deploy-state','database-roles-'+session.deploymentId+'.sha256'),pin+'\n',{mode:0o400});
   if(!['PREFLIGHT','LEASE_ACQUIRED','MAINTENANCE_REQUESTED-before'].some(value=>failure==='resume-'+value))fs.writeFileSync(path.join(root,'maintenance.json'),JSON.stringify({deploymentId:'fixture-resume'}));
  }
  const environment=path.join(root,'.env.prod');
  fs.writeFileSync(environment,`DEPLOYMENT_SECRET_DIR=${root}/secrets\nDEPLOYMENT_REMOTE_MOUNT_HOST=${root}/remote\nDEPLOYMENT_REPORT_DIR_HOST=${root}/reports\nDEPLOYMENT_OWNER=fixture\nDEPLOYMENT_BACKEND_IMAGE_REPOSITORY=fixture/backend\nDEPLOYMENT_FRONTEND_IMAGE_REPOSITORY=fixture/frontend\nDEPLOYMENT_INQUIRY_IMAGE_REPOSITORY=fixture/inquiry\nDOMAIN=fixture.invalid\nINQUIRY_DOMAIN=inquiry.fixture.invalid\n`);
  if(failure==='cutover-required')fs.appendFileSync(environment,'SHIPMENT_STATEMENT_CUTOVER_REQUIRED=true\n');
  for(const kind of ['git','docker','node','python3'])fs.writeFileSync(path.join(root,'bin',kind),`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} ${kind} "$@"\n`,{mode:0o755});
  const shims={sh:`case "$1" in */deploy/scripts/storage-preflight.sh) printf '%s\\n' '{"kind":"storage-preflight","args":[]}' >> '${root}/commands.jsonl'; [ "$TEST_RELEASE_FAILURE" != storage-preflight ] || exit 47; exit 0;; *) exec /bin/sh "$@";; esac`,flock:'exit 0',curl:'printf 503',df:"printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 900000000 1 899999999 1%% /\\n'",sleep:'exec /bin/sleep 0.02',timeout:'shift; exec "$@"'};
  for(const [name,body]of Object.entries(shims))fs.writeFileSync(path.join(root,'bin',name),'#!/bin/sh\n'+body+'\n',{mode:0o755});
  const result=spawnSync('/bin/sh',[path.join(repository,'deploy/scripts/deploy.sh'),environment],{cwd:root,encoding:'utf8',timeout:110000,env:{...process.env,PATH:path.join(root,'bin')+':'+process.env.PATH,TEST_RELEASE_ROOT:root,TEST_SOURCE_ROOT:repository,TEST_RELEASE_FAILURE:failure,TEST_TYPESCRIPT_JS:typescript,DEPLOYMENT_REPO_ROOT:root,DEPLOYMENT_MODE:'release',DEPLOYMENT_CLAMAV_OPERATION:resumed?'repair':incident?'incident-recovery':'repair',DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE:incident?path.join(root,'incident.json'):'',DEPLOYMENT_CLAMAV_TARGET_IMAGE:resumed?'':targetImage,DEPLOYMENT_CLAMAV_BASE_COMMIT:'a'.repeat(40),DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE:incident?'':path.join(root,'proof.json'),DEPLOYMENT_CLAMAV_READY_FILE:path.join(root,'candidate/target.json')}});
  const expected=resumed||topologyFailures.includes(failure)?1:{qualification:41,'remote-tamper':43,'post-mutation':44,'rollback-qualifier':44,'after-open':46,success:0,'storage-preflight':47,'legacy-signal':48,'runtime-not-closed':1,'stale-target':90,'updater-refusal':90,'install-interrupted':90,'lease-expired':90,'cutover-required':1,'ledger-checksum':1,'ledger-pending':1,'before-maintenance':22,'acquire-failure':23,'after-acquire':1,'marker-interrupted':25,'target-coordinate-capture':90}[failure];
  assert.equal(result.status,expected,`${result.stdout}\n${result.stderr}`);
  const commands=fs.readFileSync(path.join(root,'commands.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const includes=text=>commands.filter(c=>c.args.includes(text));
  const controls=verb=>commands.filter(c=>c.args.includes('dist/scripts/deployment-control.js')&&c.args.at(-1)===verb);
  const legacy=mode=>commands.findIndex(c=>c.kind==='python3'&&c.args[1]===mode);
  const checkpoint=commands.findIndex(c=>c.kind==='docker'&&c.args.includes('dist/scripts/deployment-checkpoint.js'));
  const hostStage=stage=>commands.findIndex(c=>c.kind==='node'&&c.args[0]?.endsWith('/backup-retention-host.mjs')&&c.args.includes(stage));
  const closure=commands.findIndex(c=>c.kind==='docker'&&c.args.includes('sh')&&c.args.includes('-c')&&c.args.at(-1).includes('exec python3 - --assert-closed'));
  if(legacy('--preflight')>=0){
   const storage=commands.findIndex(c=>c.kind==='storage-preflight');
   assert.ok(storage>=0&&storage<legacy('--preflight'),'storage preflight must run before the legacy plan');
  }
  if(checkpoint>=0){
   assert.ok(legacy('--preflight')>=0&&legacy('--forward')>legacy('--preflight')&&legacy('--assert-resolved')>legacy('--forward'));
   assert.ok(closure>legacy('--assert-resolved')&&checkpoint>closure,'checkpoint requires resolved signal and native closure');
   assert.ok(hostStage('BEFORE_CHECKPOINT')>closure&&hostStage('BEFORE_CHECKPOINT')<checkpoint,'independent retention must precede checkpoint');
   if(failure==='remote-tamper'){
    assert.equal(hostStage('AFTER_CHECKPOINT'),-1,'failed checkpoint cannot retire remote data');
    for(const phase of ['LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED','MUTATION_STARTED']){
     assert.equal(includes('DEPLOYMENT_PHASE='+phase).length,0,'failed checkpoint cannot record '+phase);
    }
    assert.equal(includes('dist/scripts/deployment-owned-migrations.js')
     .filter(command=>!command.args.includes('--verify-current')&&!command.args.includes('--verify-plan')).length,0,'failed checkpoint cannot apply owned migrations');
   }
   else assert.ok(hostStage('AFTER_CHECKPOINT')>checkpoint,'retention after capture must follow verified checkpoint');
  }
  const activation=commands.findIndex(c=>c.args.includes('scripts/clamav-checkpoint.mjs')&&c.args.at(-1)==='activate');
  const remotePhase=commands.findIndex(c=>c.args.includes('DEPLOYMENT_PHASE=REMOTE_CHECKPOINT_VERIFIED'));
  if(['post-mutation','rollback-qualifier','after-open','success','install-interrupted','lease-expired'].includes(failure))assert.ok(activation>remotePhase&&remotePhase>=0,'activation requires both verified checkpoints');
  else assert.equal(activation,-1,'failed qualification or checkpoint must never activate');
  assert.equal(includes('dist/scripts/deployment-rollback.js').length,['post-mutation','rollback-qualifier','install-interrupted','lease-expired'].includes(failure)?1:0,'never replay rollback or restore old data after public writes');
  if(incident&&failure==='success'){
   const migrations=includes('dist/scripts/deployment-owned-migrations.js');
   assert.equal(migrations.length,1);
   assert.ok(migrations[0].args.includes('--verify-current'));
   for(const writer of ['dist/scripts/deployment-inquiry.js',
    'dist/scripts/migrate-all-contract-product-graphs.js','--apply']){
    assert.equal(includes(writer).length,0,`incident must leave business data unchanged: ${writer}`);
   }
   assert.equal(includes('node_modules/prisma/build/index.js').filter(command=>command.args.includes('status')).length,0);
  }
  if(topologyFailures.includes(failure)){
   assert.equal(commands.some(c=>c.kind==='storage-preflight'),false,'topology must be proven before storage preflight');
   assert.equal(controls('prepare').length,0);
   assert.equal(checkpoint,-1);
  }
  if(failure==='legacy-source-retired')assert.match(result.stderr,/The dedicated legacy activation path cannot change the Inquiry topology/);
  if(failure==='success'){
   assert.ok(commands.some(c=>c.kind==='docker'&&c.args[0]==='inspect'&&c.args.includes('{{.State.Health.Status}}')&&c.args.at(-1)==='3'.repeat(64)));
  }
  if(failure==='target-coordinate-capture'){
   assert.match(result.stderr,/Backend incident target receipt differs from preflight/);
   assert.equal(checkpoint,-1);
  }
  if(failure==='ledger-checksum'||failure==='ledger-pending')assert.match(result.stderr,/PROTECTED_MIGRATION_(HISTORY_REQUIRES_INSPECTION|CURRENT_LEDGER_INCOMPLETE)/);
  if(failure==='after-acquire'){
   assert.equal(controls('acquire').length,1);
   assert.equal(controls('transition').filter(command=>command.args.includes('DEPLOYMENT_PHASE=MAINTENANCE_REQUESTED')).length,1);
   assert.equal(controls('finish').length,1);
  }
  const beforeBoundary=[...topologyFailures,'cutover-required','ledger-checksum','ledger-pending','before-maintenance','acquire-failure','after-acquire','storage-preflight','legacy-signal','resume-PREFLIGHT','resume-LEASE_ACQUIRED','resume-MAINTENANCE_REQUESTED-before'].includes(failure);
  if(['qualification','stale-target','updater-refusal'].includes(failure)||beforeBoundary)assert.equal(controls('maintenance-on').length,0);
  else if(failure==='remote-tamper'||failure==='rollback-qualifier'||failure==='after-open'||failure==='runtime-not-closed'||(incident&&(['remote-tamper','post-mutation','install-interrupted','lease-expired','marker-interrupted','after-acquire','target-coordinate-capture'].includes(failure)||resumed))){
   assert.ok(fs.existsSync(path.join(root,'maintenance.json')),'failed rollback verification or post-open failure retains maintenance');
   assert.equal(controls('maintenance-off').length,failure==='after-open'?1:0);
  } else assert.equal(fs.existsSync(path.join(root,'maintenance.json')),false);
  if(resumed&&failure.endsWith('-postgres')){
   assert.equal(commands.filter(c=>c.kind==='docker'&&c.args.includes('postgres')&&['up','create','start'].some(verb=>c.args.includes(verb))).length,0);
   assert.ok(fs.existsSync(path.join(root,'reports/active-deployment-session.json')));
   assert.match(result.stderr,/running retained PostgreSQL/);
  }
  if(resumed||beforeBoundary||failure==='marker-interrupted'){
   assert.equal(controls('maintenance-off').length,0,'incident recovery cannot reopen the degraded original');
   assert.equal(commands.filter(c=>c.kind==='docker'&&(c.args.includes('start')||c.args.includes('up'))&&c.args.includes('clamav')).length,0,'incident failure/resume cannot restart the degraded scanner');
   if(beforeBoundary)assert.equal(commands.filter(c=>c.kind==='docker'&&c.args.includes('stop')).length,0,'pre-maintenance failure cannot drain the original');
  }
  const targetRemains=['success','after-open'].includes(failure);
  for(const name of ['main','daily','bytecode'])assert.equal(fs.readFileSync(path.join(root,'bank',name+'.cvd'),'utf8'),(targetRemains?'target-':'original-')+name);
  if(['post-mutation','rollback-qualifier','install-interrupted','lease-expired'].includes(failure)){
   assert.equal(fs.readFileSync(path.join(root,'bank/freshclam.dat'),'utf8'),'native-cooldown-fixture');
   assert.equal(fs.readFileSync(path.join(root,'restored-config.tar'),'utf8'),'effective-config-fixture');
   if(!incident){
    const verification=commands.findIndex(c=>c.kind==='node'&&c.args[1]==='inspect-rollback'&&c.phase==='ROLLBACK_STARTED');
    assert.ok(verification>=0,'healthy rollback must verify the exact restored scanner');
    if(failure==='post-mutation'){
     const gates=commands.findIndex(c=>c.args.includes('dist/scripts/deployment-gates.js')&&c.args.includes('DEPLOYMENT_GATE_MODE=ROLLBACK'));
     const reopen=commands.indexOf(controls('maintenance-off')[0]);
     assert.ok(verification<gates&&gates<reopen,'scanner verification and rollback gates must precede reopening');
    }
   }
   if(incident)assert.equal(commands.filter(c=>c.kind==='node'&&c.args[1]==='inspect-rollback').length,0,'degraded evidence must not be passed to the healthy verifier');
  }
 } finally {
  const pid=path.join(root,'advisory.pid');if(fs.existsSync(pid)){try{process.kill(Number(fs.readFileSync(pid,'utf8')));}catch(error){if(error.code!=='ESRCH')throw error;}}
  fs.rmSync(root,{recursive:true,force:true});
 }
});
