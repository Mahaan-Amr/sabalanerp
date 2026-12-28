import test from 'node:test';
import assert from 'node:assert/strict';
import {compileFunction} from 'node:vm';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path/posix';
import {paperControl,paperRuntime,controlBytes} from '../../deploy/scripts/synthetic-maintenance-capacity.mjs';

// Exercise the real CLI and guard functions without evaluating their entrypoints,
// opening a database or creating files. Only the host observations are simulated.
function functions(script,start,end,names,dependencies) {
  const code=readFileSync(new URL('../../deploy/scripts/'+script,import.meta.url),'utf8').replaceAll('\r\n','\n');
  const a=code.indexOf(start),b=code.indexOf(end,a);
  assert.ok(a>=0 && b>a);
  return compileFunction("'use strict'; let phase;\n"+code.slice(a,b)+'\nreturn {'+names+'};',
    Object.keys(dependencies),{filename:script})(...Object.values(dependencies));
}
const sha=data=>createHash('sha256').update(data).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const root='/opt/sabalanerp', base='/srv/sabalanerp-qa', reports=base+'/'+paperControl.generation;
const operator='27254c6aa9e17c0a0f61d466190133c2bf1c7ecb70ea2f88a15621a8dfe2489f';
const day='20261227090000_attendance_day_completion', paper='20261227100000_paper_delivery_receipt';

async function fixture() {
  const files=new Map(), events=[];
  function write(file,value) {
    assert.ok(!files.has(file));
    const data=JSON.stringify(value)+'\n';
    files.set(file,data);
    return sha(data);
  }
  function read(file,pin) {
    const data=files.get(file);
    assert.equal(sha(data),pin);
    return JSON.parse(data);
  }
  const planFile=base+'/ui-558.json';
  const qaPlanSha256=write(planFile,{applicationCommit:paperControl.blue,
    applicationTree:'b13108d63dc4ddae578943bd429cda4fdd1468b3',networkNamespace:'sabalanerp-qa',
    hostname:'sabalan-qa-558',networkNamespaceIdentity:'net:[21]',engineId:'qa-engine',
    backupHost:'writer.qa',productionBackupHost:'other'});
  const initial={format:'sabalan-qa-prefix-review/v1',operatorSha256:operator,qaPlanSha256,
    witness:'ui',envFile:base+'/ui-558.env',system:'123',oid:'99',postgresId:sha('postgres'),
    engineId:'qa-engine',volumeIdentity:'3:4',physical:{sha256:sha('initial')}};
  const initialReviewFile=base+'/review.json',initialPin=write(initialReviewFile,initial);
  const requestFile=base+'/request.json';
  const requestSha256=write(requestFile,{format:'sabalan-qa-paper-request/v1',initialPin,initialReviewFile,
    target:paperControl.target,image:'sha256:'+sha('control'),qaPlanSha256,releaseAdmission:false,
    controlInput:{file:base+'/input',sha256:sha('input')},layer:{file:base+'/layer',sha256:sha('layer')}});
  const process={execPath:'node',ppid:245,argv:Array(5),cwd:()=>root,umask(){},stdin:{pause(){}},env:{
    WSL_DISTRO_NAME:'sabalan-qa-558-d4e39d4c7a7a',DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:planFile,
    DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:qaPlanSha256}};
  const state={owner:245,birth:11,relations:0};
  const fs={statSync:()=>({uid:0}),fstatSync:()=>({ino:123n}),mkdirSync(){},
    readlinkSync:()=> 'net:[21]',readFileSync:file=>{
      if(file.endsWith('fdinfo/9')) return 'pos: 0\nlock:\t1: FLOCK ADVISORY WRITE '+state.owner+' 08:02:123 0 EOF\n';
      if(file.endsWith('mountinfo')) return '1 2 3 / '+base+'/remote rw - fuse.sshfs source rw\n';
      if(file.endsWith('/stat')) return '245 (python3) '+'1 '.repeat(19)+state.birth;
      assert.equal(file,'/proc/sys/kernel/random/boot_id');
      return 'boot';
    }};
  const guard=functions('synthetic-maintenance-target.mjs','const paperReports=','export function inspectControl',
    'paperClaim,paperStages,paperCounts,ledgers',{assert,paperControl,pinned:read});
  const proof={...initial,reviewSha256:initialPin,completed:439,operations:0,
    backendImage:'sha256:'+sha('backend'),database:'sabalanerp_qa_road_legacy'};
  const noop=()=>{};
  let count,ops=0,latest,prefixPin;
  const qa={postgres:{Id:initial.postgresId},identity:{systemIdentifier:initial.system},
    sql:sql=>sql.includes('string_agg')?guard.ledgers[count]:JSON.stringify({count,unique:count,valid:true,ops,verified:ops,latest})};
  function child(program,args) {
    if(program==='node') {
      prefixPin=write(reports+'/prefix-439.json',proof);
      return {format:'sabalan-qa-seeded-prefix/v1',sha256:prefixPin,releaseAdmission:false};
    }
    const review=read(args.at(-2),args.at(-1));
    const claim=read(review.claim.file,review.claim.sha256);
    guard.paperClaim(review,claim,proof);
    assert.equal(review.stage,guard.paperStages[ops]);
    count=guard.paperCounts[++ops];
    latest=args.at(-1);
    const binding=write(root+'/.deploy-state/synthetic-'+review.operation+'.json',{
      stage:review.stage,operation:review.operation,target:review.target,image:review.image,
      reviewPin:latest,prefixPin,blue:paperControl.blue,payload:paperControl.payload,
      postgres:proof.postgresId,previous:proof.backendImage,plan:proof.qaPlanSha256,
      system:proof.system,oid:proof.oid,database:proof.database});
    return {phase:'SYNTHETIC_MIGRATIONS_VERIFIED',stage:review.stage,prefixPin,reviewPin:latest,
      verifiedCount:count,releaseAdmission:false,binding};
  }
  const api=functions('synthetic-handoff.mjs','const paperReports=','try {\n  if(process.argv[2]',
    'prepare,run,paperGate,paperLaunch,paperFreeze',{process,assert,fs,root,path,sha,digest,randomBytes,
      lock:noop,source:sha,read,write,absent:file=>assert.ok(!files.has(file)),pinOperator:()=>operator,
      maintenancePin:()=>sha('maintenance'),emit:x=>events.push(x),dependencies:()=>({dir:reports,probe:noop}),
      inspect:()=>({plan:{backupHost:'writer.qa'},sql:()=>String(state.relations)}),
      assertProtectedErpRemoteMount:noop,assertStageCapacity:noop,physicalObservation:noop,verifyRemoteStat:noop,
      here:'/operator',inspectControl:noop,observeQaSeedPrefix:()=>qa,child,
      createInterface:()=>({[Symbol.asyncIterator]:noop,close:noop}),physical:()=>({sha256:sha(String(ops))}),
      receive:()=>({stage:guard.paperStages[ops],reviewPin:events.at(-1).reviewPin}),
      readPinnedContent:()=>JSON.stringify({protectedMigrationPlanVerified:true,
        pending:state.pending??({556:[day,paper],557:[paper],558:[]})[count]})});
  await api.prepare(requestFile,requestSha256);
  const {launchFile,launchSha256,freezeSha256}=events[0];
  process.env.SABALAN_PAPER_FREEZE_SHA256=freezeSha256;
  process.argv=['node','handoff',launchFile,launchSha256];
  const launch=read(launchFile,launchSha256);
  const freeze=read(api.paperFreeze,freezeSha256);
  return {api,files,events,state,process,launch,freeze,launchSha256,freezeSha256,read,
    run:()=>api.run(launchFile,launchSha256),write,guard,proof};
}

test('the fresh launch, claim and all five reviews agree with the guard and final handoff',async()=>{
  const {run,events}=await fixture();
  await run();
  assert.deepEqual(events.filter(x=>x.verifiedCount).map(x=>x.verifiedCount),[548,555,556,557,558]);
  assert.equal(events.at(-1).phase,'handoff');
  assert.equal(events.at(-1).releaseAdmission,false);
});

test('reject replaced FD9 owner, PID reuse, nonempty database and mixed API custody before claim',async()=>{
  for(const mutation of [{owner:246},{birth:12},{relations:439},{api:true}]) {
    const {state,run,files,process}=await fixture();
    Object.assign(state,mutation);
    if(mutation.api) process.env.SABALAN_API_FREEZE_SHA256=sha('other');
    await assert.rejects(run,assert.AssertionError);
    assert.ok(!files.has(reports+'/synthetic-handoff/claim.json'));
  }
});

test('reject independently rehashed freeze with expired window, substituted generation or release authority',async()=>{
  for(const change of [{issuedAt:Date.now()-901000},{oid:'98'},{volumeIdentity:'1:2'},
    {system:'456'},{engineId:'other'},{releaseAdmission:true},{launchSha256:sha('other')}]) {
    const {api,freeze,files,write,run,process}=await fixture();
    files.delete(api.paperFreeze);
    process.env.SABALAN_PAPER_FREEZE_SHA256=write(api.paperFreeze,{...freeze,...change});
    await assert.rejects(run,assert.AssertionError);
  }
});

test('a reader plan missing the day and paper suffix cannot complete the generation',async()=>{
  const {state,run,events}=await fixture();
  state.pending=[];
  await assert.rejects(run,assert.AssertionError);
  assert.deepEqual(events.filter(x=>x.verifiedCount).map(x=>x.verifiedCount),[548,555]);
});

test('guard rejects a substituted stage payload or mismatched prefix even after a valid launch',async()=>{
  const {run,events,files,guard,proof}=await fixture();
  await run();
  const review=JSON.parse(files.get(events.find(x=>x.phase==='review').reviewFile));
  const claim=JSON.parse(files.get(review.claim.file));
  for (const change of [{target:'0'.repeat(40)},{image:'sha256:'+sha('other')},
    {layer:{...review.layer,sha256:sha('unreviewed')}},{prefixFile:base+'/old/prefix-439.json'}]) {
    assert.throws(()=>guard.paperClaim({...review,...change},claim,proof),assert.AssertionError);
  }
  for(const change of [{witness:'api'},{reviewSha256:sha('other')},{volumeIdentity:'1:2'},
    {system:'456'},{oid:'11'},{qaPlanSha256:sha('other')},{engineId:'other'},{postgresId:sha('other')}]) {
    assert.throws(()=>guard.paperClaim(review,claim,{...proof,...change}),assert.AssertionError);
  }
  assert.throws(()=>guard.paperClaim(review,{...claim,interrupted:{}},proof),assert.AssertionError);
});


test('runtime requires all five migration seals, their original controller and the same claim',async()=>{
  const {run,events,files,launch,launchSha256,freezeSha256,proof,read}=await fixture();
  await run();
  const handoff=events.at(-1).handoff;
  const completed=read(handoff.file,handoff.sha256);
  const review={...completed,initialReviewFile:launch.initialReviewFile,
    operation:'deploy-20261230T000000Z-0000000000000000-release',stage:'runtime',
    target:paperRuntime.target,image:'sha256:'+sha('runtime')};
  const controls={...paperControl,image:launch.image,input:launch.controlInput.sha256,layer:launch.layer.sha256};
  const pins={...paperRuntime,engine:proof.engineId,launch:launchSha256,freeze:freezeSha256,
    migrationOperator:launch.operatorSha256,claim:completed.claim.sha256,
    prefix:completed.prefixPin,handoff:handoff.sha256};
  const {verifyPaperHandoff}=functions('synthetic-maintenance-target.mjs','const paperReports=',
    'export function inspectControl','verifyPaperHandoff',{assert,paperControl:controls,paperRuntime:pins,
      root,digest,pinned:read,readPinnedContent:(file,pin)=>JSON.stringify(read(file,pin))});
  const rows=completed.stages.map(({operation,seal})=>{
    const {phase,...report}=read(seal.file,seal.sha256);
    return {operation,release:operation.slice(7),target:launch.target,report};
  });
  const verify=(r=review,data=rows)=>verifyPaperHandoff(r,proof,()=>JSON.stringify(data));
  verify();
  for(const changed of [rows.slice(1),[...rows].reverse(),rows.map(row=>({...row,target:review.target})),
    rows.map(row=>({...row,report:{...row.report,releaseAdmission:true}}))])
    assert.throws(()=>verify(review,changed),assert.AssertionError);
  assert.throws(()=>verify({...review,prefixPin:sha('other')}),assert.AssertionError);
  assert.throws(()=>verify({...review,operation:rows[0].operation}),assert.AssertionError);
  for(const {operation} of rows) {
    const file=root+'/.deploy-state/synthetic-'+operation+'.json', original=files.get(file);
    files.set(file,original+' ');
    assert.throws(()=>verify(),assert.AssertionError);
    files.set(file,original);
  }
  assert.throws(()=>controlBytes(paperControl.blue,'runtime',paperControl.image,{rawBytes:paperControl.rawBytes}));
});

for(const prior of ['eca4d68611ea','28726f5e9928']) {
  test('held distro '+prior+' cannot claim a fresh QA generation',async()=>{
    assert.equal(paperControl.generation,'ui-d4e39d4c7a7a418890cb0074ad1f1c4a');
    const {process,run,files}=await fixture();
    process.env.WSL_DISTRO_NAME='sabalan-qa-558-'+prior;
    await assert.rejects(run,assert.AssertionError);
    assert.ok(!files.has(reports+'/synthetic-handoff/claim.json'));
  });
}

test('paper launcher pins the actual seven QA initialization files',()=>{
  const parts=['erp-edge-qa-initialize.mjs','erp-edge-qa-prefix.cjs','erp-edge-qa-seed.mjs','erp-edge-qa-runtime.mjs',
    'erp-edge-qa-host.mjs','erp-edge-qa-capacity.mjs','erp-edge-qa-physical.ps1'];
  const source=name=>readFileSync(new URL('../../deploy/scripts/'+name,import.meta.url));
  assert.equal(sha(parts.map(name=>name+':'+sha(source(name))).join('\n')),operator);
  assert.ok(source('synthetic-handoff.mjs').toString().includes("const paperOperator='"+operator+"';"));
});
