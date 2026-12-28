/** Produce a private, single-COPY context on the authorized offline Linux builder. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {performanceSourceHash} from '../../scripts/performance-source-identity.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const blue='c7cc8358d2a742f1d1623508d14060eabdbc0585';
const git=(...args)=>execFileSync('git',['--no-lazy-fetch','--no-replace-objects',...args],{cwd:root,encoding:'utf8'}).trim();
const sha=data=>createHash('sha256').update(data).digest('hex');
const sources=['scripts/deployment-checkpoint','scripts/deployment-synthetic-migrations','services/directMaintenanceCatalog',
  'services/nativeAccountingAuthority','services/protectedBridgeMigrations','services/runtimeNativeAuthority',
  'services/syntheticInquiryRetirement','services/syntheticMaintenanceIdentity','services/systemRecoveryEngine',
  'services/protectedDatabaseRoleRecovery','scripts/deployment-synthetic-acl'];
const [target,image,destination]=process.argv.slice(2);
assert.equal(process.platform,'linux');
assert.equal(process.argv.length,5);
assert.match(target,/^[a-f0-9]{40}$/);
assert.match(image,/^sha256:[a-f0-9]{64}$/);
assert.equal(git('rev-parse','HEAD'),target);
assert.equal(git('status','--porcelain'),'');
assert.equal(git('merge-base',blue,target),blue);
assert.deepEqual(git('diff','--no-renames','--name-only',blue,target,'--','backend','packages').split('\n').sort(),
  sources.map(name=>'backend/src/'+name+'.ts').sort());
assert.equal(git('rev-parse',target+':backend/prisma/migrations'),'d1a3acc81eb383cfee766828322105fbe403368a');
assert.ok(path.isAbsolute(destination) && path.resolve(destination)===destination && !destination.startsWith(root));
assert.equal(fs.realpathSync(path.dirname(destination)),path.dirname(destination));
process.chdir(root);
const require=createRequire(path.join(root,'backend/package.json'));
const ts=require('typescript');
assert.equal(ts.version,JSON.parse(git('show',target+':backend/package-lock.json')).packages['node_modules/typescript'].version);
const sourceHash=await performanceSourceHash();
const options=ts.convertCompilerOptionsFromJson(JSON.parse(git('show',target+':backend/tsconfig.json')).compilerOptions,root);
assert.deepEqual(options.errors,[]);
const {target:language,module,moduleResolution,esModuleInterop,removeComments,strict,resolveJsonModule}=options.options;
const files=new Map([['.allocation-build-commit',target+'\n']]);
for(const name of sources) {
  const file='backend/src/'+name+'.ts';
  const sourceText=execFileSync('git',['--no-lazy-fetch','--no-replace-objects','cat-file','blob',target+':'+file],{encoding:'utf8'});
  assert.equal(fs.readFileSync(file,'utf8'),sourceText);
  const compiled=ts.transpileModule(sourceText,{fileName:file,reportDiagnostics:true,
    compilerOptions:{target:language,module,moduleResolution,esModuleInterop,removeComments,strict,resolveJsonModule}});
  assert.deepEqual(compiled.diagnostics,[]);
  files.set('dist/'+name+'.js',compiled.outputText);
}
const rows=[...files].map(([file,text])=>({file,bytes:Buffer.byteLength(text),sha256:sha(text)}));
const payloadSha256=sha(JSON.stringify(rows));
const base='sabalan-synthetic-blue:'+image.slice(7);
const recipe=[
  'FROM '+base,
  'LABEL io.sabalan.performance.source-commit='+target,
  'LABEL io.sabalan.performance.source-hash='+sourceHash,
  'LABEL io.sabalan.synthetic.blue='+image,
  'LABEL io.sabalan.synthetic.payload='+payloadSha256,
  'COPY rootfs/ /app/',
  'ENTRYPOINT ["/bin/false"]',
  'CMD []','',
].join('\n');
assert.equal(git('rev-parse','HEAD'),target);
assert.equal(git('status','--porcelain'),'');
fs.mkdirSync(destination,{mode:0o700});
for(const [file,text] of [...files].map(([name,value])=>['rootfs/'+name,value]).concat([['Dockerfile',recipe]])) {
  const out=path.join(destination,file);
  fs.mkdirSync(path.dirname(out),{recursive:true,mode:0o755});
  fs.writeFileSync(out,text,{flag:'wx',mode:0o444});
  fs.chmodSync(out,0o444);
  assert.equal(sha(fs.readFileSync(out)),sha(text));
}
console.log(JSON.stringify({format:'sabalan-synthetic-control-input/v1',blue,image,base,target,sourceHash,
  typescript:ts.version,payloadSha256,recipeSha256:sha(recipe),files:rows,
  payloadBytes:rows.reduce((n,r)=>n+r.bytes,0),releaseAdmission:false}));
