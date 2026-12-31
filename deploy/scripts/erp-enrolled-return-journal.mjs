import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {digest} from './biometric-registry-state.mjs';

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function check(ok) { if (!ok) throw new Error('ERP_ENROLLED_RETURN_JOURNAL_HOLD'); }

// The caller holds both leases, authenticates the signed return decision and
// compares the complete initial journal. Never infer a create from a name.
export function bindReturnJournal({session,before,cut,decision,expires,observe,append}) {
  const {deploymentId,phase} = session;
  const {inventory,inventorySha256,recoveryReference,stagedIds} = cut;
  const prior = structuredClone(inventory.carriers);
  const last = before.rows.at(-1);
  const excluded = new Set([...prior.map(row=>row.id),...stagedIds]);
  check(['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'].includes(phase) &&
    before.previousHash === last.hash && last.phase === phase && last.deploymentId === deploymentId &&
    last.event === 'lease-heartbeat' && Number.isSafeInteger(expires) &&
    expires <= Date.parse(last.details.leaseExpiresAt) && inventorySha256 === hash(inventory) &&
    [recoveryReference,decision,...excluded].every(digest) && excluded.size === 4 &&
    prior.length === 2 && stagedIds.length === 2 && prior[0].service === 'backend' &&
    /^backend-api-[a-f0-9]{48}$/.test(prior[1].service) &&
    (phase!=='GATES_PASSED' || (Array.isArray(cut.prior?.closedPair) && cut.prior.closedPair.length===2 &&
      cut.prior.closedPair.every((row,i)=>Array.isArray(row) && row.length===6 && row[0]===stagedIds[i] &&
        row.slice(3).every(digest) && Date.parse(row[1])<Date.parse(row[2]) && Date.parse(row[2])<=Date.now()) &&
      before.rows.at(-2)?.event==='phase-transition' && before.rows.at(-2).phase===phase &&
      before.rows.at(-3)?.event==='lease-heartbeat' && before.rows.at(-3).phase==='RELEASE_STARTED')) &&
    !before.rows.some(row=>['TRAFFIC_OPENED','ROLLBACK_STARTED'].includes(row.phase) ||
      (row.phase==='GATES_PASSED' && row.phase!==phase) ||
      /^biometric-(legacy-|enrolled-)/.test(row.event) || row.event === 'maintenance-deactivation-requested'));
  const common = {inventorySha256,recoveryReference,decisionSha256:decision};
  const created = new Map();
  let head = structuredClone(before), index = 0, failed = false;

  function snapshot() {
    check(!failed && Date.now()+30000 < expires && same(observe(),head));
    return structuredClone(head);
  }

  function write(expected,build) {
    snapshot();
    failed = true;
    check(index === expected);
    const [event,details] = build();
    append(head,details,event,expires-30000);
    const after = observe();
    const at = after.rows.at(-1).at;
    const unsigned = {sequence:head.rows.length+1,at,deploymentId,phase,event,previousHash:head.previousHash,details};
    const row = {...unsigned,hash:hash(unsigned)};
    check(Date.parse(head.rows.at(-1).at) <= Date.parse(at) && Date.parse(at) <= Date.now() &&
      Date.now()+30000 < expires && same(after,{...head,rows:[...head.rows,row],previousHash:row.hash,
        size:head.size+Buffer.byteLength(JSON.stringify(row)+'\n')}));
    head = after;
    index++;
    failed = false;
  }

  return Object.freeze({
    prepare() {
      write(0,()=>['biometric-enrolled-return-prepared',{...common,stagedIds:[...stagedIds]}]);
    },
    record(service,id) {
      write(1+created.size,()=>{
        const old = prior[created.size];
        check(old && old.service === service && digest(id) && !excluded.has(id));
        return ['biometric-enrolled-reader-created',{service,originalId:old.id,id,image:old.image}];
      });
      excluded.add(id);
      created.set(service,id);
      return true;
    },
    finish() {
      write(3,()=>['biometric-enrolled-return-completed',{...common,createdIds:[...created.values()]}]);
      return snapshot().previousHash;
    },
    prefix() { snapshot(); return new Map(created); },
    snapshot,
  });
}
