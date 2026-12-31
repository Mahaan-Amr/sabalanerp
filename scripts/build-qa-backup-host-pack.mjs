/** Package reviewed backup host owners without provisioning or running them. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {createRequire, builtinModules} from 'node:module';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
const target=args[0]==='--production'?'production':'qa';
if(target==='production')args.shift();
const wrapperPrefix=target==='qa'?'qa-':'';
const pack=target+'-backup-host-pack';
// The independent issuer and its readers never enter the primary controller pack.
// Preserve module URLs for custody paths. Resolve the graph without running it.
const independentReaders=[
  'backend/scripts/preserved-clamav-policy.mjs',
  'deploy/scripts/biometric-enrollment-review.mjs',
  'deploy/scripts/biometric-independent-response.mjs',
  'deploy/scripts/biometric-installation-issuer.mjs',
  'deploy/scripts/biometric-installation-review.mjs',
  'deploy/scripts/biometric-legacy-archive.mjs',
  'deploy/scripts/biometric-matched-review.mjs',
  'deploy/scripts/biometric-pc03-review.mjs',
  'deploy/scripts/biometric-pc03.mjs',
  'deploy/scripts/biometric-reader-custody.mjs',
  'deploy/scripts/biometric-reader-preview-contract.mjs',
  'deploy/scripts/biometric-reader-proposal.mjs',
  'deploy/scripts/biometric-reader-recovery-pin.mjs',
  'deploy/scripts/biometric-rebind-evidence.mjs',
  'deploy/scripts/biometric-recovery-issuer-policy.mjs',
  'deploy/scripts/biometric-registry-binding.mjs',
  'deploy/scripts/biometric-registry-checkpoint.mjs',
  'deploy/scripts/biometric-registry-issuer-validation.mjs',
  'deploy/scripts/biometric-registry-review.mjs',
  'deploy/scripts/biometric-registry-state.mjs',
  'deploy/scripts/browser-release-routing.mjs',
  'deploy/scripts/canonical-previous-release-configuration.mjs',
  'deploy/scripts/erp-api-carrier.mjs',
  'deploy/scripts/erp-edge-qa-runtime.mjs',
  'deploy/scripts/erp-enrolled-cut.mjs',
  'deploy/scripts/erp-enrollment-fleet.mjs',
  'deploy/scripts/erp-generation-one-boundary.mjs',
  'deploy/scripts/erp-retained-api-recovery.mjs',
  'deploy/scripts/erp-retained-api-staging.mjs',
  'deploy/scripts/erp-worker-definition.mjs',
  'deploy/scripts/erp-worker-independent-member.mjs',
  'deploy/scripts/prebuilt-release-plan.mjs',
  'deploy/scripts/preserved-clamav.mjs',
  'deploy/scripts/production-image-execution-binding.mjs',
  'deploy/scripts/protected-erp-target.mjs',
  'deploy/scripts/qa-remote-mount-guard.mjs',
];
const files=[
  'deploy/scripts/provision-'+wrapperPrefix+'backup-host.sh',
  'deploy/scripts/'+wrapperPrefix+'backup-preflight-client.sh',
  'deploy/scripts/'+wrapperPrefix+'backup-preflight-root.sh',
  'deploy/scripts/'+wrapperPrefix+'backup-retention-root.sh',
  'deploy/scripts/storage-preflight.mjs',
  'scripts/deployment-storage.mjs',
  'scripts/deployment-capacity.mjs',
  // Only the administrator-installed independent host gets custody and
  // restore readers. None are commands of the transfer or operations user.
  ...(target==='production'?[
    'deploy/trust/online-qualification-public-key.pem',
    'deploy/scripts/independent-role-inventory.cjs',
    'deploy/scripts/independent_drill_bootstrap.py',
    'deploy/scripts/independent_drill_seed.py',
    'deploy/scripts/independent_drill_restore.py',
    'deploy/scripts/independent_drill_retire.py',
    'deploy/scripts/erp_sms_custody.py',
    'deploy/scripts/erp_sms_custody_preflight.py',
    'deploy/scripts/erp_sms_install_compare.py',
    'deploy/scripts/erp_sms_initial_archive.py',
    'deploy/scripts/erp_sms_initial_source.py',
    'deploy/scripts/erp_sms_terminal_archive.py',
    'deploy/scripts/erp_sms_restored_custody.py',
    'deploy/scripts/erp_sms_initial_admission.py',
    'deploy/scripts/erp_sms_checkpoint_scope.py',
    'deploy/scripts/erp_sms_admin_channel.py',
    'deploy/scripts/erp_sms_backup_pipe.py',
    'deploy/scripts/erp_biometric_backup_pipe.py',
    'deploy/scripts/erp_sms_return.py',
    'deploy/scripts/erp_worker_custody.py',
    'deploy/scripts/erp_legacy_archive.py',
    'deploy/scripts/erp_biometric_preparation.py',
    ...independentReaders,
  ]:[]),
  'deploy/scripts/backup-checkpoint-retention.cjs',
];
const sourceFiles=files.slice(0,-1);
const entry='backend/src/scripts/backup-checkpoint-retention.ts';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
if(args.length===1&&args[0]==='--inspect'){
  console.log(JSON.stringify({format:'sabalan-'+pack+'-plan/v1',files,entry,
    requires:'--build --output <fresh absolute external directory>',productionAdmission:false,mutated:false}));
}else{
  assert.deepEqual(args.slice(0,2),['--build','--output']);assert.equal(args.length,3);
  assert.ok(path.isAbsolute(args[2]));const output=path.resolve(args[2]);
  const relative=path.relative(root,output);
  assert.ok(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative),'QA pack must be outside checkout');
  assert.ok(!fs.existsSync(output),'Fresh output directory required');
  const sources={};
  function read(relative){
    const file=path.resolve(root,relative),within=path.relative(root,file);
    assert.ok(within&&!within.startsWith('..'+path.sep)&&!path.isAbsolute(within));
    const stat=fs.lstatSync(file);assert.ok(stat.isFile()&&stat.nlink===1);
    const bytes=fs.readFileSync(file);sources[relative]={bytes:bytes.length,sha256:sha(bytes)};
    return bytes;
  }
  const contents=new Map(sourceFiles.map(file=>[file,read(file)]));
  const retentionSource=read(entry).toString('utf8');
  const targetSource=read('backend/src/services/deploymentBackupRetention.ts').toString('utf8');
  assert.ok(retentionSource.includes('backupRetentionTarget(target).root')&&
    retentionSource.includes('assertOriginalBackupStorageLock(target)')&&
    targetSource.includes("QA_BACKUP_CHECKPOINT_ROOT='/srv/sabalanerp-qa-recovery/checkpoints'")&&
    targetSource.includes("QA_BACKUP_STORAGE_LOCK='/run/lock/sabalan-qa-backup-storage.lock'"),
  'QA_RETENTION_SELECTOR_REQUIRED');
  const require=createRequire(path.join(root,'backend/package.json'));
  const esbuild=require('esbuild');
  if(target==='production'){
    const readerGraph=await esbuild.build({absWorkingDir:root,entryPoints:[
      'deploy/scripts/biometric-reader-custody.mjs',
      'deploy/scripts/biometric-installation-issuer.mjs',
      'deploy/scripts/biometric-installation-review.mjs',
    ],bundle:true,platform:'node',format:'esm',write:false,metafile:true,outdir:'unused',logLevel:'silent',
    plugins:[{name:'independent-readers',setup(builder){
      builder.onLoad({filter:/.*/,namespace:'file'},({path:file})=>{
        const relative=path.relative(root,file).split(path.sep).join('/');
        assert.ok(independentReaders.includes(relative),'Unreviewed independent reader source');
        return {contents:contents.get(relative),loader:'js'};
      });
    }}]});
    assert.deepEqual(Object.keys(readerGraph.metafile.inputs).sort(),independentReaders);
    for(const input of Object.values(readerGraph.metafile.inputs))for(const dependency of input.imports)
      if(dependency.external)assert.ok(dependency.path.startsWith('node:')&&builtinModules.includes(dependency.path.slice(5)));
  }
  const result=await esbuild.build({absWorkingDir:root,entryPoints:[entry],bundle:true,platform:'node',target:'node18',format:'cjs',
    write:false,metafile:true,sourcemap:false,logLevel:'silent',plugins:[{name:'qa-retention-source',setup(builder){
      builder.onLoad({filter:/.*/,namespace:'file'},({path:file})=>{
        const relative=path.relative(root,file).replaceAll('\\','/');
        assert.ok(relative===entry||relative.startsWith('backend/src/services/'),'QA owner source outside retention policy');
        assert.ok(!relative.includes('/node_modules/'));const extension=path.extname(file);
        assert.ok(['.ts','.js','.json'].includes(extension));
        return {contents:read(relative).toString('utf8'),loader:extension==='.ts'?'ts':extension==='.json'?'json':'js'};
      });
    }}]});
  assert.equal(result.outputFiles.length,1);
  const builtins=new Set(builtinModules.flatMap(name=>[name,'node:'+name]));
  for(const definition of Object.values(result.metafile.outputs))for(const imported of definition.imports)
    assert.ok(imported.external&&builtins.has(imported.path),'Unpackaged QA owner dependency');
  contents.set(files.at(-1),Buffer.from(result.outputFiles[0].contents));
  for(const [file,bytes] of contents)if(file.endsWith('.sh')){
    const projected=Buffer.from(bytes.toString('utf8').replaceAll('\r\n','\n'));
    assert.ok(!projected.includes(13),'Bare CR in QA shell source');contents.set(file,projected);
  }
  fs.mkdirSync(output,{mode:0o700});const outputs={};
  for(const [relative,bytes] of contents){
    const destination=path.join(output,...relative.split('/'));
    fs.mkdirSync(path.dirname(destination),{recursive:true,mode:0o700});
    const fd=fs.openSync(destination,'wx',0o600);
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    outputs[relative]={bytes:bytes.length,sha256:sha(bytes)};
  }
  const receipt={format:'sabalan-'+pack+'/v1',productionAdmission:false,mutatedHost:false,
    sources,outputs,retentionInputs:Object.keys(result.metafile.inputs).sort(),esbuildVersion:esbuild.version};
  const receiptPath=path.join(output,pack+'-receipt.json');
  fs.writeFileSync(receiptPath,JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
  const manifest=target==='production'?Object.entries(outputs).map(([file,evidence])=>evidence.sha256+'  '+file+'\n').join(''):undefined;
  if(manifest)fs.writeFileSync(path.join(output,pack+'.sha256'),manifest,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({output,receipt:receiptPath,files:files.length,productionAdmission:false,
    ...(manifest?{manifestSha256:sha(manifest)}:{})}));
}
