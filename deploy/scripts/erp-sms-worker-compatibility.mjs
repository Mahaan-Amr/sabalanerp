// Offline comparison only. Neither matching inputs nor an empty list of
// conflicts authenticates a receipt, acquires FD9, or authorizes a worker.
// The protected owner must validate provenance, freshness and the full census
// under its leases, and repeat those checks at the actual transition.
import {isDeepStrictEqual} from 'node:util';

// C-ordered name:checksum lines as in erp-migration-review.mjs. The measured
// history includes measurement modes, then SMS, then grouped departures.
const paper = {count:558,sha256:'10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6'};
const histories = [
  {ledger:{count:561,sha256:'9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22'},
    backendTree:'c64b3ca1b4262d7ad9b3fbb67f754d47d88e7f19'},
  {ledger:{count:559,sha256:'07f8c1c934499b78dd4b0bcd44ffe340af46ad9a158ddea52b87fe77a9cc2218'},
    source:{
      commit:'0804b08c4763beba9dac374fa007fe1d69412d3e',
      tree:'9375577124ca01901001257d8936aee80e1f2dd5',
      backendTree:'1e1a556738af89eef04e913d502eb18170d2a0fb',
    }},
  {ledger:{count:560,sha256:'5535053d0dc2a441ef523e00abb8100cf9033eeec4ea56c193b1922af930a1a4'},
    source:{
      commit:'f70593accb4a2bb61a7033bdc69f53f7faab7da9',
      tree:'89641decfff3b0c7f1928efe87a24a7adc07319f',
      backendTree:'333963eae7574ae24b21ed3e1fcd9543786c5c90',
    }},
];
export const isReviewedSmsLedger = ledger => histories.some(entry=>same(ledger,entry.ledger));
const digest = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const image = value => typeof value==='string' && /^sha256:[a-f0-9]{64}$/.test(value);
const count = value => Number.isSafeInteger(value) && value>=0;
const snapshot = value => count(value?.count) && digest(value.sha256);
const same = isDeepStrictEqual;

// The database observer hashes ordered row identities, statuses, attempt and
// provider evidence, never just counts. Include work at the cutoff (<=), and
// the linked receipt/exit timestamps for dispatch. UNKNOWN covers the entire
// attempt history. The held subset is also pinned by the incident owner.
// Eligibility is evaluated for the proposed policy across both direct and
// scheduled sends. Pending legacy rows remain in the frozen sets on 558.
const queues = ['buyer','delivery','cancellation','hiring'];
function compareQueues(before, after, holds, conflicts) {
  for (const queue of queues) {
    const frozen=before?.preActivation?.[queue];
    if (!snapshot(frozen) || !same(frozen,after?.preActivation?.[queue])) {
      conflicts.push('pre-activation-queue-unproven:'+queue);
    }
  }
  for (const key of ['unknown','effects']) {
    if (!snapshot(before?.[key]) || !same(before[key],after?.[key])) conflicts.push(key+'-ledger-unproven');
  }
  if (!snapshot(holds) || holds.count!==3 || !same(holds,before?.heldBuyerSms)
      || !same(holds,after?.heldBuyerSms) || !same(holds,before?.heldUnknown)
      || !same(holds,after?.heldUnknown) || !(after?.unknown?.count>=holds.count)) {
    conflicts.push('buyer-incident-holds-unproven');
  }
  // Both observations bracket a fenced, quiescent cut. A zero count of
  // eligible rows alone cannot prove that an outstanding submission finished.
  for (const row of [before,after]) {
    if (row?.sending!==0 || row.submitting!==0 || row.eligiblePreActivation!==0
        || row.eligibleUnknown!==0 || row.eligibleHeld!==0 || row.eligibleAtAttemptLimit!==0) {
      conflicts.push('unsafe-or-incomplete-sms-census');
      break;
    }
  }
}

/**
 * request: {action:'handoff'|'rollback', image, cutSha256}. The cut binds the
 * operation, database incarnation, publication, lease and observation window.
 * The owner supplies separately verified manifest, qualification, incident,
 * database (before/after), supervisor and native evidence for the same cut.
 * native.active and native.observation are separate readbacks from
 * backend-runtime-owner.py:observe_sms_worker_boundary. Pin the first
 * under erpWorkerSha256. Re-read ACTIVE for rollback or supply pinned_active
 * for QUIESCENT after retirement. Neither readback proves FD9 release.
 * Independently bind supervisor identity to the running image and guardian.
 * Both DB receipts include database:{system,sourceOid} as decimal strings.
 * before/after are adjacent observations, not the original deployment backup.
 * Rollback retains the live worker, current rows and exact installed ledger.
 */
export function assessSmsWorkerCompatibility(request, evidence) {
  const conflicts=[];
  const result=()=>({
    format:'sabalan-sms-worker-compatibility/v1', conflicts,
    status:conflicts.length?'blocked':'independent-admission-required',
    productionAdmission:false, workerStartAllowed:false, onlineMutation:false,
  });
  const action=request?.action;
  if (!['handoff','rollback'].includes(action) || !image(request?.image) || !digest(request?.cutSha256)) {
    conflicts.push('invalid-worker-request');
    return result();
  }
  const {manifest,qualification,incident,before,after,supervisor,native}=evidence ?? {};
  const records=[manifest,qualification,incident,before,after,supervisor,native];
  if (records.some(row=>row?.cutSha256!==request.cutSha256 || !digest(row?.receiptSha256))
      || new Set(records.map(row=>row.receiptSha256)).size!==records.length) {
    conflicts.push('independent-cut-evidence-required');
    return result();
  }
  const rollback=action==='rollback';
  const history=histories.find(entry=>same(after.ledger,entry.ledger));
  if (!history) {
    conflicts.push('migration-history-or-downgrade');
    return result();
  }
  const {ledger:tracking}=history;
  // A controller-only commit changes the outer tree. The protected caller
  // resolves both trees from the independently selected commit, never from
  // the manifest or qualification being compared. Only the reviewed backend
  // for each transaction may supply a handoff or retain a grouped owner.
  const selected=request.source;
  // The earlier reviewed Worker remains a rollback identity only.
  const reviewed=tracking.count===561 ? selected?.backendTree===history.backendTree
    : tracking.count===560 && (selected?.backendTree==='96042a381524654adaa19fd05b3b4653a8952421'
      || (rollback && selected?.backendTree==='73acf53a202011f8e3d60f2e59cb546d205ca321'));
  const combined=reviewed
    && [selected.commit,selected.tree].every(id=>typeof id==='string' && /^[a-f0-9]{40}$/.test(id));
  const source=combined ? {commit:selected.commit,tree:selected.tree,backendTree:selected.backendTree} : history.source;
  if (!source || (selected!==undefined && !same(selected,source))) {
    conflicts.push('worker-source-not-reviewed');
    return result();
  }
  if (!rollback && tracking.count===560 && !combined) conflicts.push('worker-handoff-history-unproven');
  if (!same(before.ledger,rollback?tracking:paper)) {
    conflicts.push('migration-history-or-downgrade');
  }
  // Use the immutable SQL timestamp, not a local clock or a replayed migration.
  const cutoff=after.activationMicros;
  if (typeof cutoff!=='string' || !/^[1-9][0-9]{0,15}000$/.test(cutoff)
      || after.activationId!==1 || before.activationId!==(rollback?1:null)
      || before.activationMicros!==(rollback?cutoff:null) || qualification.activationMicros!==cutoff) {
    conflicts.push('activation-boundary-unproven');
  }
  if (!same(manifest.source,source) || manifest.image!==request.image || !digest(manifest.artifactManifestSha256)
      || qualification.image!==request.image || qualification.artifactManifestSha256!==manifest.artifactManifestSha256
      || !same(qualification.source,source) || !same(qualification.ledger,tracking)
      || qualification.action!==action || qualification.maxAttempts!==5
      || !digest(qualification.queueIsolationSha256) || !digest(qualification.currentDataReturnSha256)) {
    conflicts.push('tracking-worker-image-or-qualification-unproven');
  }
  compareQueues(before,after,incident.heldBuyerSms,conflicts);

  // Count every scheduler, including unqualified or restarting instances.
  // A rollback keeps the exact armed owner. A handoff needs an empty interval
  // and terminal proof for the old guardian, descendants and tagged SQL.
  const owners=supervisor.owners;
  const observed=native.observation;
  const active=native.active;
  const identity=rollback ? owners?.[0] : supervisor.retired;
  if (active?.terminalSha256!==null || !digest(active.processSha256)
      || active.processSha256!==identity?.listeningSha256
      || !same(active,{...observed,terminalSha256:null,processSha256:active.processSha256})
      || (rollback ? !same(active,observed) : active.processSha256===observed?.processSha256)) {
    conflicts.push('live-worker-boundary-unproven');
  }
  const decimal=value=>typeof value==='string' && /^[1-9][0-9]*$/.test(value);
  if (observed?.format!=='sabalan-sms-native-observation/v1'
      || !digest(observed.claimSha256) || observed.claimSha256!==identity?.claimSha256
      || typeof observed.commit!=='string' || !/^[a-f0-9]{40}$/.test(observed.commit)
      || observed.commit!==identity.commit || (rollback && observed.commit!==source.commit)
      || !decimal(observed.database?.system) || !decimal(observed.database?.sourceOid)
      || !same(observed.database,before.database) || !same(observed.database,after.database)
      || !decimal(observed.controlLock?.inode) || typeof observed.controlLock.device!=='string'
      || !/^[0-9]+$/.test(observed.controlLock.device) || !same(observed.controlLock,identity.controlLock)
      || !digest(observed.processSha256) || observed.processSha256!==identity.processSha256) {
    conflicts.push('standalone-process-or-native-claim-unproven');
  }
  // The terminal bytes cover both native barriers. They precede actual FD9
  // release. Keep the independent closure and lock witnesses mandatory.
  if (rollback ? observed?.terminalSha256!==null
    : !digest(observed?.terminalSha256) || observed.terminalSha256!==identity?.terminalSha256) {
    conflicts.push('native-terminal-state-mismatch');
  }
  // Strict ordinals from one verified, fenced journal, never host clocks.
  // Cover the whole interval so an intermediate restart cannot disappear
  // between two endpoint observations. The prior claim is already drained
  // at the first SMS snapshot. closedSequence includes verified FD9 release.
  const order=rollback ? [native.activeSequence,before.sequence,after.sequence,native.observedSequence,supervisor.sequence]
    : [native.activeSequence,native.drainedSequence,before.sequence,native.observedSequence,
       supervisor.retired?.closedSequence,after.activationSequence,
       after.sequence,supervisor.sequence];
  if (!order.every((n,i)=>count(n) && (!i || n>order[i-1]))
      || !digest(supervisor.ownershipHistorySha256) || supervisor.peakOwners!==1
      || supervisor.startsDuringCut!==0 || supervisor.ownershipChanges!==(rollback?0:1)) {
    conflicts.push('worker-ownership-interval-unproven');
  }
  if (!Array.isArray(owners) || owners.length!==(rollback?1:0) || supervisor.pendingStarts!==0) {
    conflicts.push('worker-overlap-or-incomplete-census');
  } else if (rollback) {
    const current=owners[0];
    if (current?.role!=='standalone' || current.image!==request.image || !digest(current.claimSha256)
        || current.claimSha256!==before.workerSha256 || current.claimSha256!==after.workerSha256
        || !digest(supervisor.controlLockSha256)) conflicts.push('rollback-must-retain-tracking-owner');
  } else {
    const prior=supervisor.retired;
    if (!image(prior?.image) || prior.image===request.image || !digest(prior.claimSha256)
        || prior.claimSha256!==before.workerSha256 || after.workerSha256!==null
        || !digest(prior.drainSha256) || !digest(prior.descendantClosureSha256)
        || !digest(prior.sqlQuietSha256) || !digest(prior.lockReleaseSha256)) {
      conflicts.push('previous-owner-closure-unproven');
    }
  }
  return result();
}
