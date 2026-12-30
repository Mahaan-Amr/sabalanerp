// Private child of erp_pc03_session.py. No command-line registration route.
// The owner pins the operator files, owns the advisory session and rechecks
// the two independent decisions. This child only receives one installer.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {readMaintenanceRecord,validateMaintenanceResume} from '../../backend/scripts/maintenance-image-binding.mjs';
import {assertLock} from './maintenance-image-selection.mjs';
import {privateDocument,configurationState,digest} from './biometric-registry-state.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {registerPc03UnderLease} from './biometric-registry-host.mjs';

const root='/opt/sabalanerp';
const reports=root+'/reports/deploy';
const sessionPath=reports+'/active-deployment-session.json';
const sha=raw=>createHash('sha256').update(raw).digest('hex');
function check(ok) { if (!ok) throw new Error('ERP_PC03_SESSION_HOLD'); }

export async function registerSessionInput() {
  const input=Buffer.alloc(8192);
  try {
    assertLock(root);
    check(process.platform==='linux' && process.geteuid()===0 && fs.fstatSync(0).isFIFO());
    let length=0;
    for await (const chunk of process.stdin) {
      try {
        check(Buffer.isBuffer(chunk) && length+chunk.length<=input.length);
        length+=chunk.copy(input,length);
      } finally { chunk.fill(0); }
    }
    const split=input.indexOf(10);
    check(split>0 && split<4096 && length>split+1 && length-split-1<=4096);
    const pin=JSON.parse(input.subarray(0,split));
    const {deploymentId,releaseId,targetCommit,phase,bindingSha256,leaseExpiresAt}=pin;
    check(/^deploy-pc03-[a-f0-9]{32}$/.test(deploymentId) && phase==='LEASE_ACQUIRED' &&
      pin.purpose==='biometric-pc03' && pin.owner===pin.purpose && deploymentId!=='deploy-'+releaseId &&
      /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit) &&
      [bindingSha256,pin.approvalSha256,pin.archiveSha256,pin.maintenanceSha256,pin.heartbeat].every(digest) &&
      Number.isSafeInteger(leaseExpiresAt));
    const session=privateDocument(sessionPath,0o600,1024**2);
    const checked=()=>{
      assertLock(root);
      check(same(privateDocument(sessionPath,0o600,1024**2),session) &&
        ['deploymentId','releaseId','targetCommit','purpose','owner','phase'].every(k=>session[k]===pin[k]) &&
        session.bootstrap===false && digest(session.leaseToken) &&
        session.maintenanceImages.planSha256===pin.maintenanceSha256 && leaseExpiresAt>Date.now()+30000);
      const archive=reports+'/deploy-'+releaseId+'.journal.jsonl';
      const original=readPinnedContent(archive,pin.archiveSha256,{maximum:16*1024**2});
      const first=JSON.parse(original.subarray(0,original.indexOf(10)));
      const record=readMaintenanceRecord(reports+'/maintenance-images-'+deploymentId+'.json',session.maintenanceImages);
      const journal=readPinnedContent(reports+'/active-deployment.jsonl',undefined,{maximum:16*1024**2});
      const rows=journal.toString().trimEnd().split('\n').map(line=>JSON.parse(line));
      check(rows.length===3 && rows.every(row=>row.deploymentId===deploymentId) &&
        same(rows.map(r=>r.event),['deployment-prepared','database-lease-acquired','lease-heartbeat']) &&
        rows[0].details.purpose===pin.purpose && rows[0].details.approvalSha256===pin.approvalSha256 &&
        rows[0].details.bindingSha256===bindingSha256 && rows[0].details.archiveSha256===pin.archiveSha256 &&
        rows[2].hash===pin.heartbeat && Date.parse(rows[2].details.leaseExpiresAt)===leaseExpiresAt &&
        same(first.details.maintenanceImages,validateMaintenanceResume(session,rows[0],record,session.maintenanceImages)));
      assertLock(root);
      return sha(journal);
    };
    const before=checked();
    const state=configurationState(reports);
    const current=state.inspectGenerationOne();
    check(current.pending===null);
    await registerPc03UnderLease({command:'register-pc03',action:'add',repository:root,
      sessionPath,deploymentId,releaseId,targetCommit,phase},input.subarray(split+1,length),bindingSha256);
    const after=state.current();
    check(checked()===before && after.generation===2 && digest(after.recoveryReference) &&
      after.recoveryReference!==current.value.recoveryReference);
  } catch { throw new Error('ERP_PC03_SESSION_HOLD'); }
  finally { input.fill(0); }
}
