/** Offline verification of retained UI evidence and the two real Green archives. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {verifyErpNativeRehearsalEvidence} from './erp-edge-native-qualification.mjs';
import {readQualifiedBundle} from './qualified-erp-artifacts.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const green = '7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9';
const candidate = 'e18dd4579e0454de7827dcf6c210cc04d2129a76';
async function verify() {
  const [directory, bundle, bootstrap, promote, repository, reservation] = process.argv.slice(2);
  assert.equal(process.argv.length,8);
  assert.match(reservation,/^[a-f0-9]{64}$/);
  assert.equal(directory,fs.realpathSync(directory));
  const read=(name,limit=65536)=>{
    const file=path.join(directory,name);
    const st=fs.lstatSync(file);
    assert.ok(st.isFile() && st.nlink===1 && st.size>0 && st.size<=limit);
    return fs.readFileSync(file);
  };
  const {raw,value}=await readQualifiedBundle(bundle,green);
  assert.equal(value.commit,candidate);
  const rows=[];
  let plan, engineId;
  for(const [operation,name,pin] of [['bootstrap','bootstrap.json',bootstrap],['promote',candidate+'.json',promote]]) {
    const data=read(name);
    assert.equal(sha(data),pin);
    assert.equal(read(name+'.sha256').toString(),pin+'\n');
    const decision=JSON.parse(data);
    assert.equal(decision.repository,repository);
    assert.equal(decision.operation,operation);
    assert.equal(decision.api,undefined);
    assert.equal(decision.candidateCommit,candidate);
    assert.equal(decision.backendCommit,'f0957f6366df809c5e1ef52571d3385f98a383c9');
    const evidence=read(name+'.run',32*1024**2);
    assert.deepEqual(read(name+'.artifact'),raw);
    verifyErpNativeRehearsalEvidence(decision,evidence,raw);
    const run=JSON.parse(evidence);
    assert.equal(run.api,undefined);
    plan=run.qa.planSha256;
    engineId=JSON.parse(run.qa.rawPlan).engineId;
    delete decision.operation;
    rows.push(decision);
  }
  assert.deepEqual(rows[0],rows[1]);
  const images={};
  for(const role of ['frontend','backend']) images[role]=value.images[role].archiveGraph;
  process.stdout.write(JSON.stringify({format:'held-api-evidence/v1',operatorSha256:sha(fs.readFileSync(fileURLToPath(import.meta.url))),
    observedAt:Date.now(),reservation,bootstrapSha256:bootstrap,promoteSha256:promote,manifestSha256:green,
    uiPlanSha256:plan,engineId,images,evidenceSha256:rows[0].evidenceSha256,releaseAdmission:false})+'\n');
}
verify().catch(()=>{console.error('HELD_API_EVIDENCE_REFUSED');process.exitCode=1;});
