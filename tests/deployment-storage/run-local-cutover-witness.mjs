import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireBackend = createRequire(path.join(root, 'backend/package.json'));
const graphDependencies = path.join(root,'packages/contract-product-graph/node_modules');
const compose = ['compose','-f','docker-compose.local.yml'];
const stack = (...args) => run('docker',[...compose,...args]);
const dbCommand = (...args) => [...compose,'exec','-T','postgres',...args];

function run(exe,args,options = {}) {
  const result = spawnSync(exe,args,{cwd:root,maxBuffer:160 * 1024 ** 2,timeout:120_000,...options});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(String(result.stderr) + String(result.stdout).slice(-6000));
  return result.stdout;
}

async function sourceTreeForTest(entry, files = new Set()) {
  if (files.has(entry)) return files;
  files.add(entry);
  const bytes = await fs.readFile(path.join(root, entry),'utf8');
  for (const match of bytes.matchAll(/from ['"](\.[^'"]+)['"]/g)) {
    await sourceTreeForTest(path.posix.join(path.posix.dirname(entry),match[1]),files);
  }
  return files;
}

stack('ps');
const config = JSON.parse(stack('config','--format','json'));
assert.equal(config.name,'sabalanerp-local');
const url = new URL(config.services.backend.environment.DATABASE_URL);
assert.equal(url.hostname,'postgres');
assert.equal(url.port,'5432');
assert.equal(url.pathname,'/sabalanerp');
const database = 'qa_erp_cutover_' + randomUUID().replaceAll('-','');
const temp = await fs.mkdtemp(path.join(root,'backend/node_modules/erp-cutover-'));
let ownsDatabase = false;
try {
  const schema = await fs.readFile(path.join(root,'backend/prisma/schema.prisma'),'utf8');
  const generated = schema.replace(/binaryTargets\s*=\s*\[[^\]]+\]/,
    'output = "./test-client"\n  binaryTargets = ["native","linux-musl-openssl-3.0.x"]');
  assert.notEqual(schema, generated);
  await fs.writeFile(path.join(temp,'schema.prisma'),generated);
  run(process.execPath,[requireBackend.resolve('prisma/build/index.js'),'generate','--schema',path.join(temp,'schema.prisma')]);
  await requireBackend('esbuild').build({
    entryPoints:[path.join(root,'backend/src/services/__tests__/erpCutoverWitness.ts')],platform:'node',bundle:true,
    target:'node20',format:'cjs',outfile:path.join(temp,'witness.cjs'),external:['@prisma/client','pg-native'],
    alias:{'@sabalanerp/contract-product-graph':path.join(root,'packages/contract-product-graph/src/index.ts')},
    nodePaths:[graphDependencies, path.join(root,'backend/node_modules')],
    plugins:[{name:'partner-source',setup(build) {
      build.onResolve({filter:/packages\/partner-sales-contracts$/},() => ({path:path.join(root,'packages/partner-sales-contracts/src/index.ts')}));
    }}],
  });
  const entry = 'tests/deployment-storage/erp-blue-green-edge.test.mjs';
  const files = await sourceTreeForTest(entry);
  const tar = run('tar',['-cf','-',...files,'-C',temp,'witness.cjs','test-client']);
  run('docker',dbCommand('createdb','-U','postgres',database));
  ownsDatabase = true;
  const ddl = run('docker',dbCommand('pg_dump','--schema-only','--no-owner','--no-acl','-U','postgres','sabalanerp'));
  run('docker',dbCommand('psql','-X','-v','ON_ERROR_STOP=1','-U','postgres','-d',database),{input:ddl});
  url.pathname = '/' + database;
  const shell = [
    'set -eu', 'tmp=$(mktemp -d /tmp/sabalan-cutover.XXXXXXXX)', 'trap \'rm -rf -- "$tmp"\' EXIT',
    'cd "$tmp"', 'tar -xf -', 'mkdir -p node_modules/@prisma', 'ln -s ../../test-client node_modules/@prisma/client',
    'export PRISMA_QUERY_ENGINE_LIBRARY="$tmp/test-client/libquery_engine-linux-musl-openssl-3.0.x.so.node"',
    'export ERP_CUTOVER_QA_BUNDLE="file://$tmp/witness.cjs"', 'node --test ' + entry,
  ].join('\n');
  process.stdout.write(run('docker',[...compose,'exec','-T','-e','DATABASE_URL','-e','ERP_CUTOVER_QA_DATABASE','-e','NODE_ENV',
    'frontend','sh','-ec',shell],{input:tar,env:{...process.env,DATABASE_URL:url.href,ERP_CUTOVER_QA_DATABASE:database,NODE_ENV:'test'}}));
} finally {
  try {
    if (ownsDatabase) run('docker',dbCommand('dropdb','-U','postgres',database));
  } finally { await fs.rm(temp,{recursive:true,force:true}); }
}

