#!/bin/sh
set -eu
# Terminal, offline review only. Never pass this operation into native
# refresh, a legacy release, failure recovery or the Maintenance trap.
# Arguments: private Maintenance plan + SHA256, optionally a separately
# pinned comparison document + SHA256. Pins select bytes, not authority.
if [ "${1:-}" = --review-backend-sms-maintenance ]; then
  shift
  [ "$#" -eq 2 ] || [ "$#" -eq 4 ] || exit 1
  review_root="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)" || exit 1
  exec /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/node --input-type=module - "$review_root" "$@" <<'BACKEND_SMS_REVIEW_NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const [root,planFile,planPin,comparisonFile,comparisonPin]=process.argv.slice(2);
const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const image=value=>typeof value==='string' && /^sha256:[a-f0-9]{64}$/.test(value);
const baseline='0607764cfee13baed3ee7638acd966e5e711daaf';
const legacy='0804b08c4763beba9dac374fa007fe1d69412d3e';
const denied={format:'sabalan-backend-sms-maintenance-review/v1',status:'blocked',stopBeforeMaintenance:true,
  productionAdmission:false,maintenanceAllowed:false,workerStartAllowed:false,
  onlineMutation:false,publicMigrationAuthorized:false,trafficOpenAllowed:false};
function pinned(file,pin,privateFile=false){
  assert.ok(digest(pin) && path.isAbsolute(file) && fs.realpathSync(file)===file);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const before=fs.fstatSync(fd,{bigint:true});
    assert.ok(before.isFile() && before.uid===0n && before.nlink===1n && !(before.mode&0o022n) &&
      before.size>0n && before.size<=8388608n && (!privateFile || (before.mode&0o777n)===0o400n));
    const bytes=fs.readFileSync(fd);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),pin);
    for(const stat of [fs.fstatSync(fd,{bigint:true}),fs.lstatSync(file,{bigint:true})])
      for(const field of ['dev','ino','size','mtimeNs','ctimeNs','uid','mode','nlink'])
        assert.equal(stat[field],before[field]);
    return bytes;
  }finally{fs.closeSync(fd);}
}
async function review(){
  assert.ok(process.platform==='linux' && process.geteuid()===0);
  const plan=JSON.parse(pinned(planFile,planPin,true));
  assert.equal(plan.format,'sabalan-maintenance-image-selection/v2');
  assert.deepEqual(plan.target,{composeFile:'docker-compose.prod.yml',qaPlanSha256:null});
  const candidate=plan.applicationCommit;
  assert.ok(typeof candidate==='string' && /^[a-f0-9]{40}$/.test(candidate) &&
    typeof plan.applicationTree==='string' && /^[a-f0-9]{40}$/.test(plan.applicationTree) &&
    plan.inquirySourceCommit===null && image(plan.images.backend.image));
  // These are Maintenance Git inventory entries, not online host-pack
  // capabilities. Verify the complete evaluator closure before importing it.
  const modules=['deploy.sh','erp-migration-review.mjs','erp-schema-compatibility.mjs',
    'erp-blue-green-candidate.mjs','erp-data-qualification.mjs','browser-release-routing.mjs',
    'erp-sms-worker-compatibility.mjs','../../backend/scripts/maintenance-image-binding.mjs',
    '../../backend/scripts/preserved-clamav-policy.mjs'];
  const file=name=>path.resolve(root,'deploy/scripts',name);
  function verify(){
    for(const name of modules){
      const relative=path.relative(root,file(name));
      pinned(file(name),plan.operations.files[relative]);
    }
  }
  verify();
  const load=name=>import(pathToFileURL(file(name)).href);
  const {maintenanceImageBinding}=await load('../../backend/scripts/maintenance-image-binding.mjs');
  const binding=maintenanceImageBinding(plan,planPin);
  const {reviewMigration,reviewMigrationFleet}=await load('erp-migration-review.mjs');
  const {assessSmsWorkerCompatibility}=await load('erp-sms-worker-compatibility.mjs');
  const {candidateGit}=await load('erp-blue-green-candidate.mjs');
  const git=candidateGit(root);
  assert.equal(git('rev-parse','--verify',candidate+'^{tree}').trim(),plan.applicationTree);
  const target=binding.content.images.backend.image;
  const blockers=new Set(['dedicated-maintenance-executor-unavailable','independent-admission-required',
    'live-fleet-and-holds-required','current-ledger-rollback-unverified','publication-gates-unavailable']);
  const comparison=comparisonFile===undefined?null:JSON.parse(pinned(comparisonFile,comparisonPin,true));
  if(comparisonFile!==undefined){
    assert.equal(comparison.format,'sabalan-backend-sms-comparison/v1');
    assert.equal(comparison.maintenanceSha256,planPin);
    assert.ok(comparison.fleet.api===baseline && comparison.fleet.candidate===candidate);
    assert.ok(image(comparison.previousBackendImage) && comparison.previousBackendImage!==target);
  }else blockers.add('fleet-inventory-required');
  const migration=comparison?reviewMigrationFleet(root,comparison.fleet):reviewMigration(root,baseline,candidate).report;
  assert.ok(migration.productionAdmission===false && migration.onlineMutation===false &&
    migration.route==='protected-maintenance');
  const transition=migration.sourceTransition;
  const [first,last,departures]=transition?.steps??[];
  const sms='20261228170000_sms_tracking';
  const single=candidate===legacy && transition?.migration===sms && transition.after.count===559;
  const grouped=transition?.steps?.length===3 &&
    departures.migration==='20261230160000_multiple_loadings_per_admission' &&
    departures.sqlSha256==='26447b978b3bde7c18a32882d07b2ca9feb54a240e10c23c66e97cae028c1213' &&
    departures.before.count===560 && departures.before.sha256===last.after.sha256 &&
    departures.after.count===561 && departures.after.sha256===transition.after.sha256 &&
    transition.after.count===561 && transition.after.sha256==='9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22';
  const combined=(transition?.steps?.length===2 || grouped) &&
    first.migration==='20261228131500_project_return_measurement_modes' && last.migration===sms &&
    first.before.sha256===transition.before.sha256 && first.after.count===559 &&
    first.after.sha256===last.before.sha256 && last.after.count===560 &&
    (grouped || (last.after.sha256===transition.after.sha256 && transition.after.count===560));
  if(migration.stopBeforeMutation!==true || migration.publicMigrationAuthorized!==false ||
      transition?.before?.count!==558 || !(single || combined)){
    blockers.add('sms-source-transition-unproven');
  }else for(const reason of migration.blockers)blockers.add(reason);

  // The evaluator consumes adjacent observations at an actual fenced cut.
  // Never synthesize the future post-DDL state from a preflight snapshot.
  // A post-SMS code return retains the qualified tracking owner and ledger.
  const worker={};
  for(const action of ['handoff','rollback']){
    const sample=comparison?.[action];
    if(!sample){
      blockers.add(action+'-cut-observations-required');
      continue;
    }
    const source=sample.evidence?.manifest?.source;
    if(source?.commit!==candidate || source.tree!==plan.applicationTree ||
        source.backendTree!==git('rev-parse','--verify',candidate+':backend').trim() ||
        sample.evidence?.after?.ledger?.sha256!==transition?.after?.sha256)
      blockers.add(action+':worker-candidate-mismatch');
    const result=assessSmsWorkerCompatibility({action,image:target,cutSha256:sample.cutSha256,
      source:{commit:candidate,tree:plan.applicationTree,backendTree:git('rev-parse','--verify',candidate+':backend').trim()}},
      sample.evidence);
    assert.ok(result.productionAdmission===false && result.workerStartAllowed===false && result.onlineMutation===false);
    worker[action]={status:result.status,conflicts:result.conflicts};
    for(const reason of result.conflicts)blockers.add(action+':'+reason);
  }
  if(comparison?.handoff && comparison.handoff.evidence?.supervisor?.retired?.image!==comparison.previousBackendImage)
    blockers.add('previous-worker-image-mismatch');
  if(comparison?.handoff && comparison?.rollback){
    const from=comparison.handoff,back=comparison.rollback;
    const held=from.evidence?.incident?.heldBuyerSms;
    if(from.cutSha256===back.cutSha256 || !digest(held?.sha256) ||
        held.sha256!==back.evidence?.incident?.heldBuyerSms?.sha256 ||
        from.evidence?.after?.activationMicros!==back.evidence?.before?.activationMicros ||
        from.evidence?.manifest?.artifactManifestSha256!==back.evidence?.manifest?.artifactManifestSha256)
      blockers.add('worker-return-lineage-unproven');
  }
  verify();
  return {...denied,observationsAuthenticated:false,
    migration:{reason:migration.reason,sourceTransition:migration.sourceTransition,requiredEvidence:migration.requiredEvidence},
    worker,blockers:[...blockers]};
}
try{console.log(JSON.stringify(await review()));}
catch{console.log(JSON.stringify({...denied,blockers:['pinned-backend-sms-review-unavailable']}));}
process.exitCode=1;
BACKEND_SMS_REVIEW_NODE
fi
NATIVE_EDGE=0
NATIVE_REFRESH=0
NATIVE_CONTROL=0
configuration_owner_mode=pending
installation_pin=
installation_hold=0
# No generation-one handoff or dedicated rollback exists yet. The presence
# of a stager or independent approval must never enable this operation.
if [ "${1:-}" = --initialize-biometric-maintenance ]; then
  echo 'BIOMETRIC_INSTALLATION_HANDOFF_UNAVAILABLE' >&2
  exit 1
fi
readonly installation_pin
installation_recovery=
pointer_approval=
configuration_render=base
case "${1:-}" in
  --inspect-biometric-installation) installation_recovery=inspect-installation ;;
  --inspect-early-biometric-installation) installation_recovery=inspect-early-installation ;;
  --reconcile-biometric-installation-pointer)
    # This digest selects an independent decision. It cannot grant authority.
    [ "$#" -eq 5 ] && [ "${#5}" -eq 64 ] && [ "$5" != "$4" ] || exit 1
    case "$5" in *[!0-9a-f]*) exit 1 ;; esac
    pointer_approval="$5"
    installation_recovery=reconcile-installation-pointer
    set -- "$1" "$2" "$3" "$4" ;;
esac
readonly installation_recovery pointer_approval
if [ -n "$installation_recovery" ]; then
  # Only the existing owner may enter. No acquisition or generic resume.
  [ "$#" -eq 4 ] && [ "$2" = /opt/sabalanerp/deploy/.env.prod ] &&
    [ -z "${SABALAN_DATABASE_TRANSPORT:-}" ] && [ -f /etc/sabalan-postgres/pin.json ] &&
    [ -S /run/sabalan-ingress/upstream.sock ] || exit 1
elif [ "${1:-}" != --verify-native-postgres ] && { [ -n "${SABALAN_DATABASE_TRANSPORT:-}" ] || [ -e /run/sabalan-postgres ] || [ -e /etc/sabalan-postgres ]; }; then
  if [ "$#" -eq 7 ] && { [ "$1" = --adopt-erp-edge ] || [ "$1" = --refresh-erp-edge ]; } && [ "$4" = --maintenance-images ] &&
    [ "$5" = /opt/sabalanerp/deploy/.env.prod ] && [ -z "${SABALAN_DATABASE_TRANSPORT:-}" ] &&
    [ -f /etc/sabalan-postgres/pin.json ] && [ -S /run/sabalan-ingress/upstream.sock ]; then
    NATIVE_EDGE=1
  else
    echo 'NATIVE_POSTGRES_RELEASE_NOT_ADMITTED' >&2
    exit 1
  fi
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="${DEPLOYMENT_REPO_ROOT:-$(CDPATH= cd -- "${SCRIPT_DIR}/../.." && pwd)}"
OPERATIONS_ROOT="$(CDPATH= cd -- "${SCRIPT_DIR}/../.." && pwd)"
# Qualification is read-only. Legacy mutation and rollback still require a
# container identity, TCP session attribution and a matching release set.
if [ "${1:-}" = --verify-native-postgres ]; then
  [ "$#" -eq 2 ] || exit 1
  exec python3 -IB "${SCRIPT_DIR}/native_postgres_transport.py" "$2"
fi
SYSTEM_RECOVERY_BACKUP_HOST="${SCRIPT_DIR}/system-recovery-backup-host.mjs"
SYSTEM_RECOVERY_BACKUP=0
SYSTEM_RECOVERY_OWNER_HANDOFF=0
SYSTEM_RECOVERY_OWNER_ACTION=BACKUP
FIRST_ROLE_ROLLBACK_RESUME=0
FIRST_ROLE_FORWARD=0
FIRST_ROLE_FORWARD_RESUME=0
FIRST_ROLE_RUNTIME_RESTRICTED=0
FIRST_ROLE_CATALOG_REPAIR_IMAGE=""
ERP_EDGE_ADOPTION=0
ERP_EDGE_ADOPTION_STARTED=0
ERP_EDGE_TRANSITION=NONE
ERP_EDGE_FALLBACK=0
ERP_EDGE_QUALIFICATION=""
ERP_EDGE_QUALIFICATION_SHA=""
if [ "${1:-}" = "--refresh-erp-edge" ]; then
  [ "$NATIVE_EDGE" = 1 ] && [ "$2" = "--review-sha256" ] || exit 1
  NATIVE_REFRESH=1
  python3 -IB "$SCRIPT_DIR/erp_edge_refresh.py" inherited || exit 1
  refresh_pin="$3"
  shift 3
fi
if [ "${1:-}" = "--adopt-erp-edge" ]; then
  [ "$#" -eq 7 ] && [ "$4" = '--maintenance-images' ] || {
    echo 'Usage: deploy.sh --adopt-erp-edge <native-qualification> <sha256> --maintenance-images <env> <plan> <sha256>' >&2
    exit 1
  }
  case "$2" in /*) ;; *) exit 1;; esac
  if [ "$NATIVE_EDGE" = 1 ]; then
    python3 -IB "$SCRIPT_DIR/erp_edge_refresh.py" inherited || exit 1
  fi
  ERP_EDGE_ADOPTION=1
  ERP_EDGE_QUALIFICATION="$2"
  ERP_EDGE_QUALIFICATION_SHA="$3"
  shift 3
fi
case "${1:-}" in
  --erp-frontend)
    [ "$#" -eq 6 ] || exit 1
    case "$2" in rollback|observe-rollback|retire-slot) ;; *) exit 1;; esac
    [ "$(id -u)" = 0 ] && [ -f "${REPO_ROOT}/.deploy-state/deployment.lock" ] || exit 1
    edge_operation="$2"
    edge_environment="$(realpath -- "$3")"
    shift 3
    exec 9<>"${REPO_ROOT}/.deploy-state/deployment.lock"
    flock -n 9 || { echo 'Another protected release or recovery owns the host.' >&2; exit 1; }
    node "${OPERATIONS_ROOT}/scripts/deployment-storage.mjs" --engine-idle "${REPO_ROOT}"
    exec node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-switch.mjs" "${edge_operation}" "${REPO_ROOT}" "${edge_environment}" "$@"
    ;;
  --first-database-role-cutover)
    [ "$#" -eq 4 ] || { echo 'Usage: deploy.sh --first-database-role-cutover <absolute-env> <absolute-private-plan> <sha256>' >&2; exit 1; }
    case "$2:$3" in /*:/*) ;; *) exit 1;; esac
    FIRST_ROLE_FORWARD=1
    FIRST_ROLE_PLAN="$3"
    FIRST_ROLE_PLAN_SHA256="$4"
    set -- "$2"
    ;;
  --resume-first-role-publication)
    [ "$#" -eq 2 ] || { echo 'Usage: deploy.sh --resume-first-role-publication <absolute-env>' >&2; exit 1; }
    case "$2" in /*) ;; *) exit 1;; esac
    FIRST_ROLE_FORWARD_RESUME=1
    shift
    ;;
  --resume-first-role-rollback)
    { [ "$#" -eq 2 ] || [ "$#" -eq 3 ]; } || { echo 'Usage: deploy.sh --resume-first-role-rollback <absolute-env> [catalog-repair-image]' >&2; exit 1; }
    case "$2" in /*) ;; *) exit 1;; esac
    FIRST_ROLE_ROLLBACK_RESUME=1
    FIRST_ROLE_CATALOG_REPAIR_IMAGE="${3:-}"
    set -- "$2"
    ;;
  --system-recovery-owner)
    [ "$#" -eq 4 ] || exit 1
    exec node "${SYSTEM_RECOVERY_BACKUP_HOST}" launch-owner "${SCRIPT_DIR}/deploy.sh" "$2" "$3" "$4"
    ;;
  --system-recovery-owner-input)
    [ "$#" -eq 4 ] && [ ! -t 0 ] || exit 1
    case "$2" in /*) ;; *) exit 1;; esac
    case "$4" in BACKUP|RESTORE) ;; *) exit 1;; esac
    SYSTEM_RECOVERY_BACKUP=1
    SYSTEM_RECOVERY_OWNER_HANDOFF=1
    SYSTEM_RECOVERY_OWNER_ACTION="$4"
    SYSTEM_RECOVERY_OPERATION_ID="$3"
    shift
    set -- "$1" "$2"
    exec 8<&0 </dev/null
    ;;
  --system-recovery-backup)
    [ "$#" -eq 3 ] || { echo 'Usage: deploy.sh --system-recovery-backup <env> <operation-id>' >&2; exit 1; }
    exec node "${SYSTEM_RECOVERY_BACKUP_HOST}" launch "${SCRIPT_DIR}/deploy.sh" "$2" "$3"
    ;;
  --system-recovery-backup-input)
    [ "$#" -eq 3 ] && [ ! -t 0 ] || exit 1
    case "$2" in /*) ;; *) exit 1;; esac
    SYSTEM_RECOVERY_BACKUP=1
    SYSTEM_RECOVERY_OPERATION_ID="$3"
    shift
    exec 8<&0 </dev/null
    ;;
esac
CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK=0
CUSTOMER_ALLOCATION_ROLLBACK_EVIDENCE=""
if [ "${1:-}" = "--customer-allocation-current-data-rollback" ]; then
  shift
  [ "$#" -eq 2 ] || { echo 'Usage: deploy.sh --customer-allocation-current-data-rollback <env> <historical-GO-evidence-directory>' >&2; exit 1; }
  CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK=1
  CUSTOMER_ALLOCATION_ROLLBACK_EVIDENCE="$2"
fi
CAPTURE_ONLY=0
unset DEPLOYMENT_CAPTURE_PAUSE_STARTED_NS
# Only the private deployment journal supplies a lease token to control containers.
export DEPLOYMENT_LEASE_TOKEN=""
PREBUILT_RELEASE=0
MAINTENANCE_IMAGE_SELECTION=0
CHEQUE_LIFECYCLE_ONLY=0
if [ "${1:-}" = "--customer-cheque-lifecycle-only" ]; then
  CHEQUE_LIFECYCLE_ONLY=1
  shift
fi
unset DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX
unset DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX DEPLOYMENT_MAINTENANCE_UPLOAD_POLICY
unset DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST
unset DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS
unset DEPLOYMENT_FIRST_ROLE_ROLLBACK_RELEASE_ID DEPLOYMENT_FIRST_ROLE_ROLLBACK_BROWSER_BUILD_ID
PREBUILT_RELEASE_PLAN=""
PREBUILT_RELEASE_SHA256=""
MAINTENANCE_RECOVERY_ID=""
MAINTENANCE_RECOVERY_PLAN_SHA256=""
if [ -n "$installation_recovery" ] || [ "${1:-}" = "--resume-maintenance-images" ]; then
  [ "$#" -eq 4 ] || { echo 'Usage: deploy.sh --resume-maintenance-images <env> <deployment-id> <plan-sha256>' >&2; exit 1; }
  MAINTENANCE_IMAGE_SELECTION=1
  MAINTENANCE_RECOVERY_ID="$3"
  MAINTENANCE_RECOVERY_PLAN_SHA256="$4"
  case "${MAINTENANCE_RECOVERY_ID}" in deploy-?*) ;; *) exit 1 ;; esac
  case "${MAINTENANCE_RECOVERY_PLAN_SHA256}" in ''|*[!0-9a-f]*) exit 1 ;; esac
  [ "${#MAINTENANCE_RECOVERY_PLAN_SHA256}" -eq 64 ] || exit 1
  shift
fi
if [ "${1:-}" = "--maintenance-images" ]; then
  MAINTENANCE_IMAGE_SELECTION=1
  PREBUILT_RELEASE=1; shift
  [ "$#" -eq 3 ] || { echo 'Usage: deploy.sh --maintenance-images <env> <private-plan> <sha256>' >&2; exit 1; }
  PREBUILT_RELEASE_PLAN="$2"
  PREBUILT_RELEASE_SHA256="$3"
fi
if [ "${1:-}" = "--prebuilt-release" ]; then
  PREBUILT_RELEASE=1; shift
  [ "$#" -eq 3 ] || { echo 'Usage: deploy.sh --prebuilt-release <env> <private-plan> <sha256>' >&2; exit 1; }
  PREBUILT_RELEASE_PLAN="$2"
  PREBUILT_RELEASE_SHA256="$3"
fi
if [ "${1:-}" = "--capture-only" ]; then CAPTURE_ONLY=1; shift; fi
ENV_FILE="${1:-deploy/.env.prod}"
CAPTURE_ONLY_PLAN="${2:-}"
if [ "${CAPTURE_ONLY}" -eq 1 ]; then [ "$#" -eq 2 ] && [ -n "${CAPTURE_ONLY_PLAN}" ] || { echo "Usage: deploy.sh --capture-only <env> <private-prebuilt-control-plan>" >&2; exit 1; }; fi
OFFLINE_CLAMAV_INCIDENT=0
OFFLINE_CLAMAV_MANIFEST=""
OFFLINE_CLAMAV_MANIFEST_SHA256=""
if [ "${1:-}" = "--offline-clamav-incident" ]; then
  shift
  [ "$#" -eq 3 ] || { echo 'Usage: deploy.sh --offline-clamav-incident <env> <private-source-manifest> <sha256>' >&2; exit 1; }
  ENV_FILE="$1"
  OFFLINE_CLAMAV_INCIDENT=1
  OFFLINE_CLAMAV_MANIFEST="$2"
  OFFLINE_CLAMAV_MANIFEST_SHA256="$3"
fi
if [ -f "${ENV_FILE}" ] && grep -Eq '^[[:space:]]*(export[[:space:]]+)?SABALAN_DATABASE_TRANSPORT[[:space:]]*[:=]' "${ENV_FILE}"; then
  echo 'NATIVE_POSTGRES_RELEASE_NOT_ADMITTED' >&2
  exit 1
fi
DEPLOYMENT_MODE="${DEPLOYMENT_MODE:-release}"
if [ "${FIRST_ROLE_FORWARD}" -eq 1 ] || [ "${FIRST_ROLE_FORWARD_RESUME}" -eq 1 ]; then DEPLOYMENT_MODE=configuration; fi
case "${DEPLOYMENT_MODE}" in
  release|configuration) ;;
  *) echo "DEPLOYMENT_MODE must be release or configuration." >&2; exit 1 ;;
esac
[ "${CAPTURE_ONLY}" -eq 0 ] || [ "${DEPLOYMENT_MODE}" = "release" ] || { echo "Capture-only cannot change configuration." >&2; exit 1; }
if [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${PREBUILT_RELEASE}" -eq 0 ] \
    && [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 0 ] && [ -z "${DEPLOYMENT_CLAMAV_TARGET_IMAGE:-}" ] || {
    echo 'Customer allocation current-data rollback requires a dedicated protected release.' >&2; exit 1;
  }
fi
CONFIGURATION_STATE="${REPO_ROOT}/.deploy-state/biometric-configuration.json"
SYSTEM_RECOVERY_BACKUP_INTENT="${REPO_ROOT}/.deploy-state/system-recovery-backup-active.json"
if [ "${SYSTEM_RECOVERY_BACKUP}" -eq 1 ]; then
  [ "${DEPLOYMENT_MODE}" = release ] && [ -z "${DEPLOYMENT_CLAMAV_TARGET_IMAGE:-}${DEPLOYMENT_CUSTOMER_ALLOCATION_EVIDENCE_DIR:-}" ] || {
    echo 'System Recovery backup requires the unchanged canonical production release.' >&2
    exit 1
  }
fi
CONFIGURATION_ACTIVE=0
DEPLOYMENT_CLAMAV_TARGET_IMAGE="${DEPLOYMENT_CLAMAV_TARGET_IMAGE:-}"
DEPLOYMENT_CLAMAV_REPAIR=false
[ -z "${DEPLOYMENT_CLAMAV_TARGET_IMAGE}" ] || DEPLOYMENT_CLAMAV_REPAIR=true
if [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] && [ "${DEPLOYMENT_MODE}" != release ]; then
  echo "ClamAV repair requires the complete protected release path." >&2; exit 1
fi
[ "${CAPTURE_ONLY}" -eq 0 ] || [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] || {
  echo 'Capture-only cannot change or repair the scanner.' >&2; exit 1
}
export DEPLOYMENT_CLAMAV_REPAIR DEPLOYMENT_CLAMAV_TARGET_IMAGE
DEPLOYMENT_CLAMAV_OPERATION="${DEPLOYMENT_CLAMAV_OPERATION:-repair}"
case "${DEPLOYMENT_CLAMAV_OPERATION}" in repair|incident-recovery) ;; *) echo 'Unknown ClamAV operation.' >&2; exit 1;; esac
if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ] && [ "${DEPLOYMENT_CLAMAV_REPAIR}" != true ]; then
  echo 'Incident recovery requires a qualified immutable ClamAV target.' >&2; exit 1
fi
export DEPLOYMENT_CLAMAV_OPERATION
if [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 1 ]; then
  [ "${DEPLOYMENT_MODE}" = release ] && [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ] && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] || {
    echo 'Offline source delivery requires the complete ClamAV incident release.' >&2; exit 1;
  }
fi
DEPLOY_REMOTE="${DEPLOY_REMOTE:-origin}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
COMPOSE_FILE="docker-compose.prod.yml"
LEGACY_SCANNER_COMPOSE="docker-compose.rollback-legacy.yml"
LEGACY_RELEASE_GRAPH=0
unset DEPLOYMENT_RESTORE_INQUIRY_MODE DEPLOYMENT_INQUIRY_CHECKPOINT_TOPOLOGY
DEPLOYMENT_APPLICATION_TOPOLOGY=legacy-inquiry
DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY=legacy-inquiry
DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY=legacy-inquiry
DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE=""
ADVISORY_LOCK_KEY="741936425"
LOCK_FILE="${REPO_ROOT}/.deploy-state/deployment.lock"
ADVISORY_PID=""
ADVISORY_APPLICATION_NAME=""
MUTATION_STARTED=0
BOOTSTRAP=0
SESSION_PREPARED=0
MAINTENANCE_ACTIVE=0
CAPTURE_MAINTENANCE_PROVEN=0
FINISHED=0
DRAINED_EARLY=0
NATIVE_RUNTIME_CLOSURE_REQUIRED=0
LEGACY_BACKEND_SIGNAL_PENDING=0
DB_LEASE_ACQUIRED=0
PUBLIC_TRAFFIC_OPEN=0
DISPATCH_TRANSITION_REQUIRED=0
DISPATCH_TRANSITION_ATTESTED=0
ROLLBACK_ALREADY_ATTEMPTED=0
FINANCIAL_EVIDENCE_REFERRAL_REQUIRED=0
FINANCIAL_EVIDENCE_DRY_RUN_REPORT=""
FINANCIAL_EVIDENCE_REFERRAL_REPORT=""
if [ -n "${DEPLOYMENT_ONLINE_BOOTSTRAP_REQUEST_FD:-}${DEPLOYMENT_ONLINE_BOOTSTRAP_RESPONSE_FD:-}" ]; then
  echo "Online bootstrap is unavailable in this protected maintenance runner." >&2
  exit 1
fi
if [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ]; then
  [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${DEPLOYMENT_MODE}" = release ] && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] \
    && [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 0 ] && [ "${SYSTEM_RECOVERY_BACKUP}" -eq 0 ] || {
    echo 'Maintenance image selection requires an ordinary full protected release.' >&2; exit 1;
  }
elif [ "${PREBUILT_RELEASE}" -eq 1 ]; then
  [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${DEPLOYMENT_MODE}" = release ] && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] \
    && [ -n "${DEPLOYMENT_ONLINE_BOOTSTRAP_REQUEST_FD:-}" ] && [ -n "${DEPLOYMENT_ONLINE_BOOTSTRAP_RESPONSE_FD:-}" ] || {
    echo 'Prebuilt release requires the same original protected release pipes; configuration, capture and scanner repair cannot substitute.' >&2; exit 1;
  }
fi

DEPLOYMENT_RUNTIME_RELEASE_ID=
export DEPLOYMENT_RUNTIME_RELEASE_ID
unset DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION
unset DEPLOYMENT_CUSTOMER_CHEQUE_MUTATION_DEADLINE_MS
cheque_prior_state=

# A requested activation must use the ordinary protected release path. The
# signed decision and its receipt are required for this invocation only.
unset DEPLOYMENT_CUSTOMER_ALLOCATION_MANIFEST_SHA256
ALLOCATION_EVIDENCE_DIR="${DEPLOYMENT_CUSTOMER_ALLOCATION_EVIDENCE_DIR:-}"
ALLOCATION_AUTHORITY_DIR="${DEPLOYMENT_CUSTOMER_ALLOCATION_AUTHORITY_DIR:-}"
ALLOCATION_APPROVER_SHA256="${DEPLOYMENT_CUSTOMER_ALLOCATION_APPROVER_SHA256:-}"
ALLOCATION_RELEASE_SCRIPT="${OPERATIONS_ROOT}/deploy/scripts/customer-allocation-release.mjs"
CHEQUE_CONTINUITY_ONLY=0
if [ "${DEPLOYMENT_MODE}" = configuration ] || [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] \
  || [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ] || [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  CHEQUE_CONTINUITY_ONLY=1
fi
if [ "${CHEQUE_LIFECYCLE_ONLY}" -eq 1 ]; then
  [ "${CHEQUE_CONTINUITY_ONLY}" -eq 0 ] && [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${SYSTEM_RECOVERY_BACKUP}" -eq 0 ] \
    && [ "${FIRST_ROLE_ROLLBACK_RESUME}" -eq 0 ] || {
    echo 'Cheque intake closure requires an ordinary protected release.' >&2; exit 1;
  }
fi
[ "${DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP:-false}" = false ] || {
  echo 'Initial schema bootstrap is selected by the protected controller.' >&2; exit 1;
}
SEPIDAR_OPENING_SCOPE="${DEPLOYMENT_SEPIDAR_OPENING_SCOPE:-customers}"
case "${SEPIDAR_OPENING_SCOPE}" in customers|cheques|approved-57-customers) ;; *) echo 'Invalid Sepidar opening scope.' >&2; exit 1 ;; esac
SEPIDAR_OPENING_RELEASE_SCRIPT="${OPERATIONS_ROOT}/deploy/scripts/sepidar-opening-release.mjs"
SEPIDAR_OPENING_EVIDENCE_DIR="${DEPLOYMENT_SEPIDAR_OPENING_EVIDENCE_DIR:-}"
SEPIDAR_OPENING_AUTHORITY_DIR="${DEPLOYMENT_SEPIDAR_OPENING_AUTHORITY_DIR:-}"
SEPIDAR_OPENING_APPROVER_SHA256="${DEPLOYMENT_SEPIDAR_OPENING_APPROVER_SHA256:-}"
if [ "${SEPIDAR_OPENING_SCOPE}" = approved-57-customers ]; then
  [ -z "${SEPIDAR_OPENING_APPROVER_SHA256}" ] || { echo 'The approved 57-customer scope uses its recorded accounting authority.' >&2; exit 1; }
  SEPIDAR_OPENING_APPROVER_SHA256=none
fi
SEPIDAR_OPENING_QUALIFICATION_SHA256="${DEPLOYMENT_SEPIDAR_OPENING_QUALIFICATION_SHA256:-}"
allocation_predecessor=""
if [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  [ -z "${ALLOCATION_EVIDENCE_DIR}" ] && [ -n "${ALLOCATION_AUTHORITY_DIR}" ] \
    && [ -n "${ALLOCATION_APPROVER_SHA256}" ] || {
    echo 'Customer allocation rollback requires closure credentials with activation unselected.' >&2
    exit 1
  }
elif [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  [ -n "${ALLOCATION_AUTHORITY_DIR}" ] \
    && [ -n "${ALLOCATION_APPROVER_SHA256}" ] && [ "${ALLOCATION_EVIDENCE_DIR}" != "${ALLOCATION_AUTHORITY_DIR}" ] \
    && [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ] \
    && { [ "${PREBUILT_RELEASE}" -eq 0 ] || [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ]; } \
    && [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 0 ] && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] || {
    echo 'Customer allocation activation requires private evidence and authority custody and an ordinary protected release.' >&2
    exit 1
  }
fi

cd "${REPO_ROOT}"
DEPLOYMENT_PRESERVED_CLAMAV_EVIDENCE_DIR="${REPO_ROOT}/.deploy-state"
export DEPLOYMENT_PRESERVED_CLAMAV_EVIDENCE_DIR

env_value() {
  key="$1"
  awk -F= -v key="${key}" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "${ENV_FILE}"
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || { echo "Required command is missing: $1" >&2; exit 1; }
}

preserved_clamav_guard() {
  [ -n "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ] || return 0
  [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] || { echo 'Scanner preservation cannot repair or replace the scanner.' >&2; return 1; }
  if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
    # Keep the original child owned and renew the existing lease even if its
    # inspector deadline has refused qualification but descendants remain open.
    run_original_owned_with_heartbeat node "${OPERATIONS_ROOT}/deploy/scripts/preserved-clamav.mjs" "$@"
  else
    node "${OPERATIONS_ROOT}/deploy/scripts/preserved-clamav.mjs" "$@"
  fi
}

select_application_topology() {
  case "$1" in
    legacy-inquiry) COMPOSE_PROFILES=legacy-inquiry ;;
    erp-only) COMPOSE_PROFILES= ;;
    *) echo 'Unknown protected application topology.' >&2; return 1 ;;
  esac
  DEPLOYMENT_APPLICATION_TOPOLOGY="$1"
  export DEPLOYMENT_APPLICATION_TOPOLOGY
}

observe_running_application_topology() {
  docker inspect "$1" | node "${OPERATIONS_ROOT}/deploy/scripts/serving-application-topology.mjs" "$1" "${NATIVE_CONTROL}"
}

load_previous_application_topology() {
  DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY="$(session_value previousApplicationTopology || [ "$?" -eq 2 ])" || return 1
  DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY="$(session_value targetApplicationTopology || [ "$?" -eq 2 ])" || return 1
  DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY="${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY:-legacy-inquiry}"
  DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY="${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY:-legacy-inquiry}"
  DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE="$(session_value rollbackReleaseSet.inquiry || [ "$?" -eq 2 ])" || return 1
  case "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" in
    legacy-inquiry) printf '%s\n' "${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" | grep -Eq '^sha256:[a-f0-9]{64}$' || return 1 ;;
    erp-only) [ -z "${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" ] || return 1 ;;
    *) return 1 ;;
  esac
  export DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE
  select_application_topology "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}"
}

application_services() {
  case "$1" in
    legacy-inquiry) printf '%s\n' 'backend frontend inquiry' ;;
    erp-only) printf '%s\n' 'backend frontend' ;;
    *) return 1 ;;
  esac
}

verify_retired_inquiry_runtime() {
  [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = erp-only ] || return 0
  backend_id="$(compose ps -q backend)" || return 1
  protected_project="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "${backend_id}")" || return 1
  [ "${protected_project}" = sabalanerp ] || return 1
  inquiry_mount="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/recovery-sources/inquiry"}}{{print .Destination}}{{end}}{{end}}' "${backend_id}")" || return 1
  if [ -n "${inquiry_mount}" ]; then
    echo 'The ERP-only backend still mounts the live Inquiry store.' >&2
    return 1
  fi
  live_inquiry="$(docker ps -q --filter label=com.docker.compose.project=sabalanerp --filter label=com.docker.compose.service=inquiry)" || return 1
  [ -z "${live_inquiry}" ] || { echo 'A live Inquiry container prevents ERP-only publication.' >&2; return 1; }
  verify_public_maintenance
}

runtime_compose_file() {
  runtime_policy="${DEPLOYMENT_MAINTENANCE_UPLOAD_POLICY:-}"
  if [ -n "${ALLOCATION_EVIDENCE_DIR}" ] || [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then runtime_policy=no-malware-scan; fi
  sh "${OPERATIONS_ROOT}/deploy/scripts/release-compose-file.sh" "${COMPOSE_FILE}" "${LEGACY_RELEASE_GRAPH}" "${runtime_policy}"
}

compose() {
  if [ -n "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ]; then
    preserved_clamav_guard compose "$@" || return 1
  fi
  run_compose "$@"
}

native_release() {
  python3 -IB "${SCRIPT_DIR}/erp_native_release.py" "$@"
}

run_compose() {
  if [ "$configuration_owner_mode" = protected ]; then
    case "$1" in
      config)
        case "$configuration_render" in
          runtime)
            [ "$#" = 3 ] && [ "$2" = --format ] && [ "$3" = json ] || return 1
            configuration_compose config
            return $? ;;
          hash)
            [ "$#" = 1 ] || return 1
            configuration_compose hash
            return $? ;;
        esac
        ;;
      up)
        case " $* " in
          *" backend "*)
            # Do not forward arbitrary Compose flags across the authority boundary.
            [ "$#" = 12 ] && [ "$*" = "up -d --force-recreate --no-deps --no-build --pull never --wait --wait-timeout ${10} backend frontend" ] || return 1
            if [ "${DEPLOYMENT_PHASE:-}" = RELEASE_STARTED ]; then
              configuration_compose create "${10}"
            else
              configuration_compose rollback "${10}"
            fi
            return $? ;;
          *" --no-deps "*) ;;
          *) return 1 ;;
        esac ;;
      create|run|start|restart|build) return 1 ;;
    esac
  fi
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    set -- -f /etc/sabalan-runtime/docker-compose.native-postgres.yml -f /etc/sabalan-runtime/docker-compose.host-ingress.yml "$@"
  fi
  if [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = legacy-inquiry ]; then
    set -- -f "${OPERATIONS_ROOT}/docker-compose.inquiry-legacy.yml" \
      -f "${OPERATIONS_ROOT}/docker-compose.inquiry-control.yml" "$@"
  fi
  if [ "${LEGACY_RELEASE_GRAPH}" -eq 1 ] && [ "${COMPOSE_FILE}" = docker-compose.prod.yml ]; then
    set -- -f "${LEGACY_SCANNER_COMPOSE}" "$@"
  fi
  COMPOSE_PROFILES="${COMPOSE_PROFILES}" docker compose --env-file "${ENV_FILE}" -f "$(runtime_compose_file)" "$@"
}

erp_edge_transition() {
  node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-transition.mjs" "$1" "${REPO_ROOT}" "${SESSION_HOST_PATH}"
}

adopt_erp_edge_under_maintenance() {
  [ "${ERP_EDGE_ADOPTION}" -eq 1 ] || return 0
  [ "${MAINTENANCE_ACTIVE}" -eq 1 ] && [ "${MUTATION_STARTED}" -eq 1 ] && [ "${DB_LEASE_ACQUIRED}" -eq 1 ] \
    && [ "${DEPLOYMENT_PHASE}" = GATES_PASSED ] \
    && [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = erp-only ] && [ "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" = erp-only ] || return 1
  prove_first_role_advisory && verify_public_maintenance && control heartbeat || return 1
  edge_backend="$(compose ps -q backend)" && edge_frontend="$(compose ps -q frontend)" || return 1
  edge_env="$(realpath -- "${ENV_FILE}")" || return 1
  edge_input="$(node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-adoption.mjs" prepare "${REPO_ROOT}" "${edge_env}" \
    "${ERP_EDGE_QUALIFICATION}" "${ERP_EDGE_QUALIFICATION_SHA}" "${edge_backend}" "${edge_frontend}")" || return 1
  eval "${edge_input}"
  set -- -f "${OPERATIONS_ROOT}/deploy/docker-compose.erp-blue-green-edge.yml"
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    export DEPLOYMENT_ERP_EDGE_SCRIPTS_DIR="$edge_stage/deploy/scripts"
    set -- -f /etc/sabalan-runtime/docker-compose.native-postgres.yml -f /etc/sabalan-runtime/docker-compose.host-ingress.yml \
      -f "$edge_stage/deploy/docker-compose.erp-blue-green-edge.yml" -f "$edge_stage/deploy/docker-compose.erp-native-edge.yml"
  fi
  edge_remaining="$(remaining_mutation_seconds)" || return 1
  erp_edge_transition begin-adopt || return 1
  ERP_EDGE_ADOPTION_STARTED=1
  timeout "${edge_remaining}" docker compose -p sabalanerp --env-file "${ENV_FILE}" -f "$(runtime_compose_file)" \
    "$@" up -d --no-deps --no-build --pull never \
    --wait --wait-timeout "${edge_remaining}" erp-release-edge || return 1
  edge_remaining="$(remaining_mutation_seconds)" || return 1
  timeout "${edge_remaining}" docker compose -p sabalanerp --env-file "${ENV_FILE}" -f "$(runtime_compose_file)" \
    "$@" up -d --no-deps --no-build --pull never \
    --force-recreate --wait --wait-timeout "${edge_remaining}" nginx || return 1
  prove_first_role_advisory && verify_public_maintenance || return 1
  run_original_owned_with_heartbeat node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-adoption.mjs" publish "${REPO_ROOT}" "${edge_env}" \
    "${ERP_EDGE_QUALIFICATION}" "${ERP_EDGE_QUALIFICATION_SHA}" "${edge_backend}" "${edge_frontend}" "${DEPLOYMENT_ID}" || return 1
  remaining_mutation_seconds >/dev/null && verify_public_maintenance && erp_edge_transition ready
}

run_control_compose() {
  control_timeout="$1"
  shift
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    set -- -f /etc/sabalan-runtime/docker-compose.native-postgres.yml -f /etc/sabalan-runtime/docker-compose.host-ingress.yml "$@"
  fi
  if [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = legacy-inquiry ] ||
    [ "${DEPLOYMENT_INQUIRY_CHECKPOINT_TOPOLOGY:-}" = legacy-inquiry ] ||
    [ "${DEPLOYMENT_RESTORE_INQUIRY_MODE:-}" = legacy-inquiry ]; then
    set -- -f "${OPERATIONS_ROOT}/docker-compose.inquiry-control.yml" "$@"
  fi
  set -- docker compose --env-file "${ENV_FILE}" -f "$(runtime_compose_file)" ${legacy_control_files} "$@"
  if [ -n "${control_timeout}" ]; then set -- timeout "${control_timeout}" "$@"; fi
  COMPOSE_PROFILES="${COMPOSE_PROFILES}" "$@"
}

verify_prebuilt_release() {
  if [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ]; then
    set -- node "${OPERATIONS_ROOT}/deploy/scripts/maintenance-image-selection.mjs" "${1:-verify}" \
      "${PREBUILT_RELEASE_PLAN}" "${PREBUILT_RELEASE_SHA256}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" \
      "${COMPOSE_FILE}" "${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-production}"
    if [ "$3" = bind ]; then
      : "${SESSION_HOST_PATH:?Maintenance image binding requires the canonical session path.}"
      DEPLOYMENT_MAINTENANCE_REPORT_DIR="${SESSION_HOST_PATH%/*}"
      export DEPLOYMENT_MAINTENANCE_REPORT_DIR
    fi
    if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
      DEPLOYMENT_PREBUILT_ENV_FILE="${ENV_FILE}" run_original_owned_with_heartbeat "$@"
    else
      DEPLOYMENT_PREBUILT_ENV_FILE="${ENV_FILE}" "$@"
    fi
    return $?
  fi
  DEPLOYMENT_PREBUILT_ENV_FILE="${ENV_FILE}" node "${OPERATIONS_ROOT}/deploy/scripts/prebuilt-release-plan.mjs" \
    "${PREBUILT_RELEASE_PLAN}" "${PREBUILT_RELEASE_SHA256}" "${REPO_ROOT}" "${OPERATIONS_ROOT}"
}

customer_allocation_retention_path() {
  coordination_mount="$(docker volume inspect sabalanerp_recovery_coordination --format '{{.Mountpoint}}')" || return 1
  case "${coordination_mount}" in /*) ;; *) return 1;; esac
  printf '%s\n' "${coordination_mount}/customer-allocation-active-retention.json"
}

read_promotion_state() {
  query_name="$1"
  shift
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    native_release read "$query_name" "$@"
    return $?
  fi
  case "$query_name" in
    allocation) compose exec -T postgres sh -c '
    exec env PGCONNECT_TIMEOUT=5 PGOPTIONS="-c statement_timeout=10000 -c default_transaction_read_only=on" \
      psql -XAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
  ' ;;
    cheque) compose exec -T postgres sh -c '
    exec env PGCONNECT_TIMEOUT=5 PGOPTIONS="-c statement_timeout=10000 -c default_transaction_read_only=on" \
      psql -XqAt -v ON_ERROR_STOP=1 -v observed="$1" -v deployment_id="$2" \
        -v check_publication="$3" -U "$POSTGRES_USER" -d "$POSTGRES_DB"
  ' sh "$@" ;;
    admission) compose exec -T postgres sh -c '
    exec env PGCONNECT_TIMEOUT=5 PGOPTIONS="-c statement_timeout=10000 -c default_transaction_read_only=on" \
      psql -XqAt -v ON_ERROR_STOP=1 -v deployment_id="$1" -v release_id="$2" \
        -v build_commit="$3" -v expected="$4" -U "$POSTGRES_USER" -d "$POSTGRES_DB"
  ' sh "$@" ;;
    *) return 1 ;;
  esac
}

verify_allocation_promotion_allowed() {
  if [ "${CAPTURE_ONLY}" -eq 1 ] || [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then return 0; fi
  allocation_control_state="$(read_promotion_state allocation <<'SQL'
SELECT to_regclass('public.customer_allocation_release_control') IS NOT NULL AS present \gset
\if :present
SELECT state FROM public.customer_allocation_release_control WHERE id = 'grouped-allocation';
\else
SELECT 'ABSENT';
\endif
SQL
  )" || return 1
  case "${allocation_control_state}" in
    CLOSED|ABSENT) return 0 ;;
    ACTIVE) echo 'Close the active customer allocation release through verified current-data rollback before promoting different application images.' >&2 ;;
    *) echo 'The customer allocation release state could not be proven.' >&2 ;;
  esac
  return 1
}

customer_cheque_serving_state() {
  read_promotion_state cheque "$1" "${2:-}" "${3:-false}" <<'SQL'
BEGIN READ ONLY;
SELECT to_regclass('public.deployment_operations') IS NOT NULL AS present \gset
\if :present
-- RECOVERY_REQUIRED can follow publication. Its evidence requires continuity
-- even though that phase itself cannot authorize runtime operations.
SELECT count(*) > 0 AS activated, COALESCE(bool_or(d.id = :'deployment_id'), false) AS current_publication
FROM public.deployment_operations AS d
WHERE d.phase IN ('TRAFFIC_OPENED', 'COMPLETED', 'COMPLETED_WITH_NOTIFICATION_FAILURE', 'RECOVERY_REQUIRED')
  AND to_jsonb(d)->'customerChequeAdmission'->'lifecycle' = 'true'::jsonb \gset
\if :check_publication
SELECT CASE WHEN :'current_publication'::boolean THEN 'POSSIBLE' ELSE 'UNPUBLISHED' END;
\else
\if :activated
SET LOCAL SESSION AUTHORIZATION sabalan_application_runtime;
SELECT CASE WHEN public.customer_cheque_receipt_runtime_admitted(
  (:'observed'::jsonb)->>'PERFORMANCE_RELEASE_COMMIT', (:'observed'::jsonb)->>'DEPLOYMENT_RELEASE_ID'
) THEN 'RECEIPT' WHEN public.customer_cheque_lifecycle_runtime_admitted(
  (:'observed'::jsonb)->>'PERFORMANCE_RELEASE_COMMIT', (:'observed'::jsonb)->>'DEPLOYMENT_RELEASE_ID'
) THEN 'LIFECYCLE' ELSE 'UNPROVEN' END;
\else
SELECT 'CLOSED';
\endif
\endif
\else
SELECT CASE WHEN :'check_publication'::boolean THEN 'UNPUBLISHED' ELSE 'SCHEMA_ABSENT' END;
\endif
ROLLBACK;
SQL
}

verify_cheque_promotion_allowed() {
  [ "${CAPTURE_ONLY}" -eq 0 ] || return 0
  cheque_serving_state="$(customer_cheque_serving_state "${DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT}")" || return 1
  case "${cheque_serving_state}" in
    CLOSED|SCHEMA_ABSENT) ;;
    LIFECYCLE|RECEIPT)
      [ "${protected_backend_role}" = RESTRICTED ] \
        && [ "${FIRST_ROLE_FORWARD}" -eq 0 ] \
        && [ "${DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP:-false}" != true ] || {
        echo 'The serving cheque lifecycle requires the established restricted runtime role.' >&2; return 1;
      } ;;
    *) echo 'The serving cheque lifecycle identity could not be proven.' >&2; return 1 ;;
  esac
  [ "${cheque_serving_state}" = "${cheque_prior_state:-${cheque_serving_state}}" ] || {
    echo 'The serving cheque scopes changed after release preparation.' >&2; return 1;
  }
  cheque_prior_state="${cheque_serving_state}"
}

cheque_backend_capability() {
  # Probe the exact installed image without its app entrypoint, volumes or network.
  case "$1" in sha256:*) ;; *) return 1 ;; esac
  for identity_digest in "${1#sha256:}" "$2"; do
    case "${identity_digest}" in ''|*[!0-9a-f]*) return 1 ;; esac
  done
  [ "${#1}" -eq 71 ] && [ "${#2}" -eq 40 ] || return 1
  cheque_migration=20261206100000_customer_cheque_runtime_admission
  cheque_source_files="$(git ls-tree -r --name-only "$2" -- \
    "backend/prisma/migrations/${cheque_migration}/migration.sql" backend/src/services/customerChequeDeployment.ts)" || return 1
  cheque_image_capability="$(timeout 45 docker run --rm --pull never --network none --read-only --entrypoint node "$1" \
    --input-type=module -e '
    import { readFileSync, statSync } from "node:fs";
    const migrations = "/app/prisma/migrations";
    function present(path) {
      try {
        if (!statSync(path).isFile()) throw new Error();
        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    }
    try {
      const service = present("/app/dist/services/customerChequeDeployment.js");
      const migration = present(migrations + "/" + process.argv[2] + "/migration.sql");
      if (!service && !migration) {
        process.stdout.write("ABSENT");
      } else {
        const commit = process.argv[1];
        if (!service || !migration || !present("/app/dist/services/accountingCustomerChequeReceipt.js")
          || readFileSync("/app/.allocation-build-commit", "utf8") !== commit + "\n") throw new Error();
        const { migrationCatalogSha256 } = await import("/app/operations/deploy/scripts/customer-allocation-release.mjs");
        process.stdout.write(migrationCatalogSha256(migrations));
      }
    } catch {
      process.stderr.write("The protected cheque image capability could not be proven.\n");
      process.exitCode = 1;
    }
  ' "$2" "${cheque_migration}")" || return 1
  if [ "${cheque_image_capability}" = ABSENT ]; then
    [ -z "${cheque_source_files}" ] || {
      echo 'The selected image is missing protected cheque files present in its source.' >&2; return 1;
    }
  else
    case "${cheque_image_capability}" in ''|*[!0-9a-f]*) return 1 ;; esac
    [ "${#cheque_image_capability}" -eq 64 ] && [ -n "${cheque_source_files}" ] || return 1
  fi
  printf '%s\n' "${cheque_image_capability}"
}

prepare_cheque_admission() {
  cheque_mode=ordinary
  if [ "${CHEQUE_LIFECYCLE_ONLY}" -eq 1 ]; then
    case "${cheque_prior_state}" in
      LIFECYCLE|RECEIPT) cheque_mode=lifecycle-only ;;
      *) echo 'Cheque intake closure requires an already admitted lifecycle.' >&2; return 1 ;;
    esac
  fi
  [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${FIRST_ROLE_FORWARD}" -eq 0 ] \
    && [ "${cheque_prior_state}" != SCHEMA_ABSENT ] \
    && [ "${protected_backend_role}" = RESTRICTED ] || return 0
  if [ "${CHEQUE_CONTINUITY_ONLY}" -eq 1 ]; then
    [ "${cheque_prior_state}" != CLOSED ] || return 0
    cheque_mode=continuity
  fi
  cheque_catalog_sha256="$(cheque_backend_capability "${DEPLOYMENT_BACKEND_IMAGE}" "${DEPLOYMENT_TARGET_COMMIT}")" || return 1
  if [ "${cheque_catalog_sha256}" = ABSENT ]; then
    [ "${cheque_prior_state}" = CLOSED ] || {
      echo 'The selected backend must support the admitted cheque lifecycle.' >&2; return 1;
    }
    echo 'The selected backend predates protected cheque admission. Cheque receipt stays closed.' >&2
    return 0
  fi
  retained_cheque_commit="$(node -e '
    const retained = JSON.parse(process.env.DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT);
    process.stdout.write(retained.PERFORMANCE_RELEASE_COMMIT || "");
  ')" || return 1
  retained_cheque_capability="$(cheque_backend_capability "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" "${retained_cheque_commit}")" || return 1
  if [ "${retained_cheque_capability}" = ABSENT ]; then
    [ "${cheque_prior_state}" = CLOSED ] || {
      echo 'The retained backend must support the admitted cheque lifecycle.' >&2; return 1;
    }
    echo 'This release establishes a cheque-capable rollback baseline. Cheque receipt stays closed.' >&2
    return 0
  fi
  # The existing control-image contract records these scopes and the manifest digest
  # in its prepared session and verifies them against its owned checkpoint.
  DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION="$(node "${OPERATIONS_ROOT}/deploy/scripts/customer-cheque-release.mjs" \
    prepare-admission "${cheque_mode}" "${cheque_prior_state}" "${cheque_catalog_sha256}")" || return 1
  [ -n "${DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION}" ]
}

verify_cheque_admission_readback() {
  cheque_admission_readback="$(read_promotion_state admission "${DEPLOYMENT_ID}" "${DEPLOYMENT_RELEASE_ID}" "${DEPLOYMENT_TARGET_COMMIT}" "${DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION}" <<'SQL'
SELECT 'READY' FROM public.deployment_operations AS d
WHERE d.id = :'deployment_id' AND d."releaseId" = :'release_id' AND d."targetCommit" = :'build_commit'
  AND d."activeKey" = 'production' AND d.phase = 'GATES_PASSED'
  AND d."leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'
  AND d."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
  AND d."checkpointJson"->>'deploymentId' = d.id AND d."checkpointJson"->>'releaseId' = d."releaseId"
  AND d."checkpointJson"->>'checksum' ~ '^[0-9a-f]{64}$'
  AND d."customerChequeAdmission" = (:'expected'::jsonb || jsonb_build_object(
    'format', 'sabalan-customer-cheque-admission/v1', 'deploymentId', d.id, 'releaseId', d."releaseId",
    'buildCommit', d."targetCommit", 'checkpointSha256', d."checkpointJson"->>'checksum'
  ));
SQL
  )" || return 1
  [ "${cheque_admission_readback}" = READY ] || {
    echo 'The protected cheque admission decision and verified checkpoint could not be read back.' >&2; return 1;
  }
}

verify_cheque_rollback_runtime() {
  rollback_backend_id="$(compose ps -q backend)" || return 1
  rollback_cheque_inspect="$(docker inspect --type container "${rollback_backend_id}")" || return 1
  rollback_cheque_runtime="$(printf '%s\n' "${rollback_cheque_inspect}" | node "${OPERATIONS_ROOT}/scripts/performance-deployment-environment.mjs" capture)" || return 1
  rollback_cheque_state="$(customer_cheque_serving_state "${rollback_cheque_runtime}")" || return 1
  case "${rollback_cheque_state}" in
    CLOSED|SCHEMA_ABSENT) return 0 ;;
    LIFECYCLE|RECEIPT)
      if [ "$NATIVE_CONTROL" -eq 1 ]; then
        verify_database_role_pin "$rollback_backend_id" || return 1
      else
        verify_database_role_pin "${rollback_backend_id}" "$(compose ps -q postgres)" || return 1
      fi
      printf '%s\n' "${rollback_cheque_inspect}" | node "${OPERATIONS_ROOT}/deploy/scripts/customer-cheque-release.mjs" verify-retained \
        "${SESSION_HOST_PATH}" "${DEPLOYMENT_ID}" || return 1
      retained_cheque_commit="$(session_value rollbackPerformanceEnvironment.PERFORMANCE_RELEASE_COMMIT)" || return 1
      [ "$(docker exec "${rollback_backend_id}" cat /app/.allocation-build-commit)" = "${retained_cheque_commit}" ] || return 1
      return 0 ;;
    *) echo 'The retained release must preserve admitted cheque lifecycle operations before traffic can reopen.' >&2 ;;
  esac
  return 1
}

customer_cheque_interrupted_publication() {
  if session_value customerChequeQualification.manifestSha256 >/dev/null; then
    customer_cheque_serving_state '{}' "${DEPLOYMENT_ID}" true
  else
    [ "$?" -eq 2 ] || return 1
    printf '%s\n' UNPUBLISHED
  fi
}

select_customer_allocation_predecessor() {
  allocation_reference="$(customer_allocation_retention_path)" || return 1
  node "${OPERATIONS_ROOT}/deploy/scripts/lib/customer-allocation-current-data.mjs" select \
    "${CUSTOMER_ALLOCATION_ROLLBACK_EVIDENCE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" \
    "${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}" "${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" "${allocation_reference}"
}

capture_remaining_seconds() {
  [ "${CAPTURE_ONLY}" -eq 1 ] && [ -n "${capture_pause_started:-}" ] || return 1
  node -e 'const elapsed=process.hrtime.bigint()-BigInt(process.argv[1]);if(elapsed<0n)process.exit(1);const left=(900000000000n-elapsed)/1000000000n;const requested=BigInt(process.argv[2]);if(left<=0n||requested<=0n)process.exit(1);process.stdout.write((left<requested?left:requested).toString())' "${capture_pause_started}" "$1"
}

refresh_runtime_mount() (
  [ "$MAINTENANCE_ACTIVE" = 1 ] && [ "$DB_LEASE_ACQUIRED" = 1 ] && verify_public_maintenance || return 1
  mounted=$edge_stage
  if [ "$MUTATION_STARTED" = 1 ] && [ "$DEPLOYMENT_PHASE" != ROLLBACK_STARTED ]; then
    [ "$DEPLOYMENT_PHASE" = RELEASE_STARTED ] || return 1
    mounted=$refresh_stage
  fi
  export DEPLOYMENT_ERP_EDGE_SCRIPTS_DIR="$mounted/deploy/scripts"
  # Nginx keeps its original mount and static private upstream address.
  prove_first_role_advisory && timeout "$1" docker compose -p sabalanerp --env-file "$ENV_FILE" -f "$(runtime_compose_file)" \
    -f /etc/sabalan-runtime/docker-compose.native-postgres.yml -f /etc/sabalan-runtime/docker-compose.host-ingress.yml \
    -f "$mounted/deploy/docker-compose.erp-blue-green-edge.yml" -f "$mounted/deploy/docker-compose.erp-native-edge.yml" \
    up -d --no-deps --no-build --pull never --wait --wait-timeout "$1" --force-recreate erp-release-edge || return 1
  prove_first_role_advisory && verify_public_maintenance &&
    node "$SCRIPT_DIR/erp-edge-fallback.mjs" restore "$REPO_ROOT" "$(compose ps -q nginx)"
)

start_release_services() {
  configuration_render=runtime verify_database_role_pin || return 1
  wait_seconds="$1"
  if [ "${CAPTURE_ONLY}" -eq 1 ]; then
    [ "${MUTATION_STARTED}" -eq 0 ] && [ "${MAINTENANCE_ACTIVE}" -eq 1 ] && [ -n "${CAPTURE_ONLY_SNAPSHOT:-}" ] && [ -n "${capture_pause_started:-}" ] || return 1
    capture_wait_seconds="$(capture_remaining_seconds "${wait_seconds}")" || return 1
    if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
      run_original_owned_with_heartbeat node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" start-original \
        "${CAPTURE_ONLY_SNAPSHOT}" "${ENV_FILE}" "${REPO_ROOT}/${COMPOSE_FILE}" "${capture_wait_seconds}" "${capture_pause_started}" "${SESSION_HOST_PATH}"
    else
      node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" start-original \
        "${CAPTURE_ONLY_SNAPSHOT}" "${ENV_FILE}" "${REPO_ROOT}/${COMPOSE_FILE}" "${capture_wait_seconds}" "${capture_pause_started}" "${SESSION_HOST_PATH}"
    fi
    return $?
  fi
  active_apps="$(application_services "${DEPLOYMENT_APPLICATION_TOPOLOGY}")" || return 1
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    [ "$active_apps" = "backend frontend" ] && prove_first_role_advisory || return 1
    compose up -d --force-recreate --no-deps --no-build --pull never --wait --wait-timeout "$wait_seconds" backend frontend || return 1
    if [ "$NATIVE_REFRESH" = 1 ]; then
      refresh_runtime_mount "$wait_seconds" || return 1
    else
      compose up -d --force-recreate --no-deps --no-build --pull never --wait --wait-timeout "$wait_seconds" nginx || return 1
    fi
    configuration_render=runtime verify_database_role_pin "$(compose ps -q backend)" && verify_retired_inquiry_runtime || return 1
    return 0
  fi
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ] && [ "${DEPLOYMENT_PHASE:-}" = ROLLBACK_STARTED ]; then
    echo 'Original incident state was restored; its known-unhealthy scanner cannot authorize reopening. Maintenance is retained.' >&2
    return 1
  fi
  if [ -n "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ]; then
    preserved_clamav_guard health || return 1
    compose up -d --no-deps --no-build --wait --wait-timeout "${wait_seconds}" postgres ${active_apps} || return 1
  elif [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    # PostgreSQL stays on its existing container for this scanner operation.
    compose up -d --no-deps --no-build --wait --wait-timeout "${wait_seconds}" clamav ${active_apps} || return 1
  elif [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] && [ "${MUTATION_STARTED}" -eq 0 ]; then
    # A failed preflight/checkpoint must restart the exact old container, never apply target config.
    compose start clamav || return 1
    compose up -d --no-deps --no-build --wait --wait-timeout "${wait_seconds}" postgres ${active_apps} || return 1
  elif [ "${LEGACY_RELEASE_GRAPH}" -eq 1 ]; then
    printf '%s\n' "${DEPLOYMENT_CLAMAV_IMAGE}" | grep -Eq '^sha256:[a-f0-9]{64}$' || return 1
    if [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ]; then
      compose up -d --no-build --wait --wait-timeout "${wait_seconds}" postgres clamav ${active_apps} || return 1
    else
      # The scanner used by the retained release is never recreated here.
      legacy_scanner_id="$(compose ps -a -q clamav)" || return 1
      [ -n "${legacy_scanner_id}" ] || return 1
      [ "$(docker inspect --format '{{.Image}}' "${legacy_scanner_id}")" = "${DEPLOYMENT_CLAMAV_IMAGE}" ] || return 1
      if [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ] && [ "${DEPLOYMENT_PHASE:-}" = RELEASE_STARTED ]; then
        [ "$(docker inspect --format '{{.Id}}' "${legacy_scanner_id}")" = "${CUSTOMER_ALLOCATION_RETAINED_SCANNER}" ] || return 1
      fi
      compose start --wait --wait-timeout "${wait_seconds}" clamav || return 1
      compose up -d --no-deps --no-build --wait --wait-timeout "${wait_seconds}" postgres ${active_apps} || return 1
    fi
  else
    compose up -d --no-build --wait --wait-timeout "${wait_seconds}" postgres ${active_apps} || return 1
  fi
  # Nginx resolves Compose service names when its workers start. Recreate it
  # after application containers have their final addresses so rollout and
  # rollback cannot reopen traffic through stale upstream IPs.
  if [ "${ERP_EDGE_FALLBACK}" -eq 1 ] && { [ "${MUTATION_STARTED}" -eq 0 ] || [ "${DEPLOYMENT_PHASE:-}" = ROLLBACK_STARTED ]; }; then
    docker compose -p sabalanerp --env-file "${ENV_FILE}" -f "$(runtime_compose_file)" \
      -f "${OPERATIONS_ROOT}/deploy/docker-compose.erp-blue-green-edge.yml" up -d --no-deps --no-build --pull never \
      --force-recreate --wait --wait-timeout "${wait_seconds}" nginx || return 1
    node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-fallback.mjs" restore "${REPO_ROOT}" "$(compose ps -q nginx)" || return 1
    if [ "${ERP_EDGE_TRANSITION}" = DETACH_PENDING ]; then
      erp_edge_transition abort || return 1
      ERP_EDGE_TRANSITION=NONE
    fi
  else
    compose up -d --no-deps --force-recreate --wait --wait-timeout "${wait_seconds}" nginx || return 1
  fi
  verify_database_role_pin "$(compose ps -q backend)" "$(compose ps -q postgres)" || return 1
  verify_retired_inquiry_runtime || return 1
}

native_gate_identity() {
  python3 -IB "$SCRIPT_DIR/erp_ingress_gate.py" check "$DEPLOYMENT_ID" "$DEPLOYMENT_GATE_MODE" "$gate_nginx" "$DEPLOYMENT_PREVIOUS_NGINX_IMAGE"
}

prepare_gate_network() {
  gate_files=""
  gate_hosts=""
  gate_start=""
  if [ "$NATIVE_EDGE" = 1 ] && [ "$#" -eq 2 ] && [ "$1" = node ] && [ "$2" = dist/scripts/deployment-gates.js ]; then
    [ "$NATIVE_CONTROL" = 1 ] && [ "$MAINTENANCE_ACTIVE" = 1 ] && [ "$DB_LEASE_ACQUIRED" = 1 ] || return 1
    gate_nginx="$(compose ps -q nginx)" || return 1
    gate_start="$(native_gate_identity)" || return 1
    [ -n "$gate_start" ] || return 1
    gate_prefix="/opt/sabalanerp/.deploy-state/ingress-$DEPLOYMENT_ID-$DEPLOYMENT_GATE_MODE-$gate_nginx"
    gate_files="-f $gate_prefix.yml"
    gate_hosts="--volume $gate_prefix.hosts:/etc/hosts:ro"
  fi
}

run_backend() {
  prepare_gate_network "$@" || return 1
  # The marker writer uses the host journal and filesystem only. It must
  # still be able to close public traffic if a later pin check fails.
  if [ "$#" -ne 3 ] || [ "$1" != node ] || [ "$2" != dist/scripts/deployment-control.js ] \
    || { [ "$3" != maintenance-on ] && [ "$3" != reclose-first-role-forward ]; }; then
    verify_database_role_pin || return 1
  fi
  legacy_control_files=""
  if [ "${COMPOSE_FILE}" = docker-compose.prod.yml ] \
    && { [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] || \
      { [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ] && [ "${LEGACY_RELEASE_GRAPH}" -eq 1 ]; } || \
      { [ "${SYSTEM_RECOVERY_BACKUP}" -eq 1 ] && [ "${LEGACY_RELEASE_GRAPH}" -eq 1 ]; }; }; then
    legacy_control_files="-f ${LEGACY_SCANNER_COMPOSE}"
  fi
  backend_pull_policy=""
  if [ "${SYSTEM_RECOVERY_BACKUP}" -eq 1 ] || [ -n "${DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX:-}" ]; then backend_pull_policy="--pull=never"; fi
  owner_container_option=""
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-}" = RESTORE ] && [ "$#" -ge 4 ] \
    && [ "$1" = sh ] && [ "$2" = scripts/with-backend-control-ownership.sh ] \
    && [ "$3" = node ] && [ "$4" = dist/scripts/system-recovery-owner.js ]; then
    owner_container_option="--name ${SYSTEM_RECOVERY_OWNER_CONTAINER}"
  fi
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-}" = RESTORE ] && [ "${DEPLOYMENT_GATE_MODE:-}" = APPLICATION_RECOVERY ] \
    && [ "$#" -eq 2 ] && [ "$1" = node ] && [ "$2" = dist/scripts/deployment-gates.js ]; then
    owner_container_option="--name ${SYSTEM_RECOVERY_GATES_CONTAINER}"
  fi
  control_execution_image="${DEPLOYMENT_TARGET_BACKEND_IMAGE}"
  if [ "${FIRST_ROLE_ROLLBACK_RESUME}" -eq 1 ] && [ -n "${FIRST_ROLE_CATALOG_REPAIR_IMAGE}" ] \
    && [ "$#" -eq 3 ] && [ "$1" = node ] && [ "$2" = dist/scripts/deployment-control.js ] && [ "$3" = restore-first-role-grants ]; then
    control_execution_image="${FIRST_ROLE_CATALOG_REPAIR_IMAGE}"
  fi
  # Return after the one-off environment unwinds, before the parent EXIT trap can run.
  DEPLOYMENT_BACKEND_IMAGE="${control_execution_image}" BACKEND_DB_CONNECTION_LIMIT=2 DATABASE_APPLICATION_NAME=sabalanerp-deployment \
    run_control_compose '' $gate_files run -T --rm --no-deps $gate_hosts ${backend_pull_policy} ${owner_container_option} \
      --label "io.sabalan.deployment.id=${DEPLOYMENT_ID}" \
      -e "BACKEND_RUNTIME_ROLE=control" \
      -e DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX \
      -e DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX \
      -e DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX \
      -e DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST \
      -e DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST \
      -e DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS \
      -e DEPLOYMENT_FIRST_ROLE_ROLLBACK_RELEASE_ID \
      -e DEPLOYMENT_FIRST_ROLE_ROLLBACK_BROWSER_BUILD_ID \
      -e "DEPLOYMENT_FIRST_ROLE_CREDENTIAL_FILE=/run/deployment-secrets/first-database-role-cutover/runtime-credential" \
      -e "DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_SHA256=${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_SHA256:-}" \
      -e "DEPLOYMENT_CLAMAV_REPAIR=${DEPLOYMENT_CLAMAV_REPAIR}" \
      -e "DEPLOYMENT_CLAMAV_OPERATION=${DEPLOYMENT_CLAMAV_OPERATION}" \
      -e "DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256=${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256:-}" \
      -e "DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256=${DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256:-}" \
      -e "DEPLOYMENT_CLAMAV_TARGET_IMAGE=${DEPLOYMENT_CLAMAV_TARGET_IMAGE}" \
      -e "DEPLOYMENT_ID=${DEPLOYMENT_ID}" \
      -e "DEPLOYMENT_MODE=${DEPLOYMENT_MODE}" \
      -e "DEPLOYMENT_RELEASE_ID=${DEPLOYMENT_RELEASE_ID}" \
      -e "DEPLOYMENT_TARGET_COMMIT=${DEPLOYMENT_TARGET_COMMIT}" \
      -e DEPLOYMENT_LEASE_TOKEN \
      -e DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION \
      -e DEPLOYMENT_CUSTOMER_CHEQUE_MUTATION_DEADLINE_MS \
      -e "DEPLOYMENT_OWNER=${DEPLOYMENT_OWNER}" \
      -e "DEPLOYMENT_PHASE=${DEPLOYMENT_PHASE:-}" \
      -e "DEPLOYMENT_RESULT=${DEPLOYMENT_RESULT:-}" \
      -e "DEPLOYMENT_ORIGINAL_RESULT=${DEPLOYMENT_ORIGINAL_RESULT:-}" \
      -e "DEPLOYMENT_GATE_MODE=${DEPLOYMENT_GATE_MODE:-}" \
      -e "SYSTEM_RECOVERY_POSTGRES_IMAGE_ID=${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}" \
      -e "SYSTEM_RECOVERY_OPERATION_ID=${SYSTEM_RECOVERY_OPERATION_ID:-}" \
      -e "SYSTEM_RECOVERY_RUNTIME_BEFORE=${SYSTEM_RECOVERY_RUNTIME_BEFORE:-}" \
      -e "SYSTEM_RECOVERY_RUNTIME_AFTER=${SYSTEM_RECOVERY_RUNTIME_AFTER:-}" \
      -e "DEPLOYMENT_LEASE_MS=1200000" \
      -e "DEPLOYMENT_CONTROL_IMAGE=${DEPLOYMENT_TARGET_BACKEND_IMAGE}" \
      -e "DEPLOYMENT_BACKEND_IMAGE=${DEPLOYMENT_BACKEND_IMAGE}" \
      -e DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT \
      -e "DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP=${DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP:-false}" \
      -e "DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE=${DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE:-false}" \
      -e "DEPLOYMENT_PREVIOUS_BACKEND_IMAGE=${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE=${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE=${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY=${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" \
      -e "DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY=${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" \
      -e "INQUIRY_RECOVERY_MODE=${DEPLOYMENT_RESTORE_INQUIRY_MODE:-${DEPLOYMENT_APPLICATION_TOPOLOGY}}" \
      -e "DEPLOYMENT_PREVIOUS_NGINX_IMAGE=${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE=${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE=${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}" \
      -e "DEPLOYMENT_REMOTE_RETENTION_RECEIPT=${DEPLOYMENT_REMOTE_RETENTION_RECEIPT:-}" \
      -e "DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256=${DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256:-}" \
      -e "INQUIRY_ALREADY_DRAINED=true" \
      -e "SYSTEM_RECOVERY_MUTATION_STARTED_NS=${SYSTEM_RECOVERY_MUTATION_STARTED_NS:-}" \
      deployment "$@" || return "$?"
  [ -z "$gate_start" ] || [ "$(native_gate_identity)" = "$gate_start" ] || return 1
}

dispatch_volume_transition() {
  transition_mode="$1"
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    [ "${transition_mode}" != stage ] || transition_mode=verify-mounted
  fi
  # Until the helper proves an already mounted volume, recovery must assume
  # the old backend could have unmounted layer files. A failed stage may have
  # allocated the new volume without returning its legacy result yet.
  DISPATCH_TRANSITION_REQUIRED=1
  transition_backend="$(compose ps -a -q backend)"
  [ -n "${transition_backend}" ] || { echo 'DISPATCH_TRANSITION_UNPROVEN' >&2; return 1; }
  transition_backend="$(docker inspect --format '{{.Id}}' "${transition_backend}")" || return 1
  transition_result="$(python3 -B "${OPERATIONS_ROOT}/deploy/scripts/dispatch-volume-transition.py" \
    "${transition_mode}" "${REPO_ROOT}/${COMPOSE_FILE}" "${ENV_FILE}" \
    "${transition_backend}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}")" || return 1
  case "${transition_result}" in
    legacy) DISPATCH_TRANSITION_REQUIRED=1;;
    mounted) DISPATCH_TRANSITION_REQUIRED=0;;
    *) echo 'DISPATCH_TRANSITION_UNPROVEN' >&2; return 1;;
  esac
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ] && [ "${DISPATCH_TRANSITION_REQUIRED}" -ne 0 ]; then
    echo 'ClamAV incident recovery requires the existing dispatch storage mount.' >&2; return 1
  fi
  if [ "${transition_mode}" = attest ]; then DISPATCH_TRANSITION_ATTESTED=1; fi
}

# QA only: prove the remote bind in the controller, Docker daemon and the
# actual one-off deployment container. A local directory under an SSHFS mount
# in another mount namespace must never satisfy remote checkpoint admission.
assert_qa_remote_checkpoint_mount() {
  [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}" ] || return 0
  qa_mountinfo="$(run_backend node -e 'process.stdout.write(require("node:fs").readFileSync("/proc/self/mountinfo", "utf8"))')" || return 1
  printf '%s\n' "${qa_mountinfo}" | node "${OPERATIONS_ROOT}/deploy/scripts/qa-remote-mount-guard.mjs" \
    --container "${DEPLOYMENT_REMOTE_MOUNT_HOST}" "$(env_value DEPLOYMENT_BACKUP_HOST)"
}

run_backend_timed() {
  verify_database_role_pin || return 1
  duration="$1"
  shift
  prepare_gate_network "$@" || return 1
  legacy_control_files=""
  backend_pull_policy=""
  if [ -n "${DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX:-}" ]; then backend_pull_policy="--pull=never"; fi
  if [ "${COMPOSE_FILE}" = docker-compose.prod.yml ] \
    && { [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] || \
      { [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ] && [ "${LEGACY_RELEASE_GRAPH}" -eq 1 ]; }; }; then
    legacy_control_files="-f ${LEGACY_SCANNER_COMPOSE}"
  fi
  DEPLOYMENT_BACKEND_IMAGE="${DEPLOYMENT_TARGET_BACKEND_IMAGE}" \
    BACKEND_DB_CONNECTION_LIMIT=2 \
    DATABASE_APPLICATION_NAME=sabalanerp-deployment \
    run_control_compose "${duration}" $gate_files run -T --rm --no-deps $gate_hosts ${backend_pull_policy} \
      --label "io.sabalan.deployment.id=${DEPLOYMENT_ID}" \
      -e "BACKEND_RUNTIME_ROLE=control" \
      -e DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX \
      -e DEPLOYMENT_MAINTENANCE_IMAGE_BINDING_HEX \
      -e DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS \
      -e "DEPLOYMENT_GATE_MODE=${DEPLOYMENT_GATE_MODE:-}" \
      -e "DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_SHA256=${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_SHA256:-}" \
      -e "DEPLOYMENT_CLAMAV_REPAIR=${DEPLOYMENT_CLAMAV_REPAIR}" \
      -e "DEPLOYMENT_CLAMAV_OPERATION=${DEPLOYMENT_CLAMAV_OPERATION}" \
      -e "DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256=${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256:-}" \
      -e "DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256=${DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256:-}" \
      -e "DEPLOYMENT_CLAMAV_TARGET_IMAGE=${DEPLOYMENT_CLAMAV_TARGET_IMAGE}" \
      -e "DEPLOYMENT_ID=${DEPLOYMENT_ID}" \
      -e "DEPLOYMENT_MODE=${DEPLOYMENT_MODE}" \
      -e "DEPLOYMENT_RELEASE_ID=${DEPLOYMENT_RELEASE_ID}" \
      -e "DEPLOYMENT_TARGET_COMMIT=${DEPLOYMENT_TARGET_COMMIT}" \
      -e DEPLOYMENT_LEASE_TOKEN \
      -e "DEPLOYMENT_OWNER=${DEPLOYMENT_OWNER}" \
      -e "DEPLOYMENT_PHASE=${DEPLOYMENT_PHASE:-}" \
      -e "DEPLOYMENT_LEASE_MS=1200000" \
      -e "DEPLOYMENT_CONTROL_IMAGE=${DEPLOYMENT_TARGET_BACKEND_IMAGE}" \
      -e "DEPLOYMENT_BACKEND_IMAGE=${DEPLOYMENT_BACKEND_IMAGE}" \
      -e "DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP=${DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP:-false}" \
      -e "DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE=${DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE:-false}" \
      -e "DEPLOYMENT_PREVIOUS_BACKEND_IMAGE=${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE=${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE=${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY=${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" \
      -e "DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY=${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" \
      -e "INQUIRY_RECOVERY_MODE=${DEPLOYMENT_RESTORE_INQUIRY_MODE:-${DEPLOYMENT_APPLICATION_TOPOLOGY}}" \
      -e "DEPLOYMENT_PREVIOUS_NGINX_IMAGE=${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE=${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}" \
      -e "DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE=${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}" \
      -e "DEPLOYMENT_REMOTE_RETENTION_RECEIPT=${DEPLOYMENT_REMOTE_RETENTION_RECEIPT:-}" \
      -e "DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256=${DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256:-}" \
      -e "INQUIRY_ALREADY_DRAINED=true" \
      deployment "$@" || return "$?"
  [ -z "$gate_start" ] || [ "$(native_gate_identity)" = "$gate_start" ] || return 1
}

run_backend_timed_with_heartbeat() {
  duration="$1"
  shift
  run_backend_timed "${duration}" "$@" </dev/null &
  timed_pid=$!
  heartbeat_elapsed=0
  while kill -0 "${timed_pid}" 2>/dev/null; do
    sleep 5
    heartbeat_elapsed=$((heartbeat_elapsed + 5))
    if [ "${heartbeat_elapsed}" -ge 60 ] && kill -0 "${timed_pid}" 2>/dev/null; then
      if ! control heartbeat; then
        kill -TERM "${timed_pid}" 2>/dev/null || true
        wait "${timed_pid}" 2>/dev/null || true
        echo "Deployment lease heartbeat failed while checkpoint work was active." >&2
        return 1
      fi
      heartbeat_elapsed=0
    fi
  done
  set +e
  wait "${timed_pid}"
  timed_status=$?
  set -e
  return "${timed_status}"
}

# A protected file guardian may own unresolved native work. Lease loss never
# kills/disowns this original child or turns a timeout into completion.
run_original_owned_with_heartbeat() {
  "$@" </dev/null &
  owned_pid=$!
  owned_heartbeat_elapsed=0
  owned_heartbeat_failed=0
  while kill -0 "${owned_pid}" 2>/dev/null; do
    sleep 5
    owned_heartbeat_elapsed=$((owned_heartbeat_elapsed + 5))
    if [ "${owned_heartbeat_elapsed}" -ge 60 ] && kill -0 "${owned_pid}" 2>/dev/null; then
      if ! control heartbeat >&2; then
        owned_heartbeat_failed=1
        echo "Protected original child remains owned; lease renewal failed." >&2
      fi
      owned_heartbeat_elapsed=0
    fi
  done
  set +e
  wait "${owned_pid}"
  owned_status=$?
  set -e
  [ "${owned_heartbeat_failed}" -eq 0 ] || return 1
  return "${owned_status}"
}

wait_for_cutover_approval() {
  approval_message="${3:-independently signed live cohort approval}"
  approval_path="$1"
  duration="$2"
  elapsed=0
  heartbeat_elapsed=0
  while [ ! -f "${approval_path}" ]; do
    [ "${elapsed}" -lt "${duration}" ] || {
      echo "Timed out waiting for the ${approval_message}." >&2
      return 1
    }
    sleep 5
    elapsed=$((elapsed + 5))
    heartbeat_elapsed=$((heartbeat_elapsed + 5))
    if [ "${heartbeat_elapsed}" -ge 60 ]; then
      control heartbeat || return 1
      heartbeat_elapsed=0
    fi
  done
}

protected_compose_config() {
  # The credential-bearing rendering goes only to private helper stdin.
  if [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = legacy-inquiry ]; then
    COMPOSE_PROFILES=deployment,legacy-inquiry run_compose config --format json
  else
    COMPOSE_PROFILES=deployment run_compose config --format json
  fi
}

protected_runtime_role() {
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    verify_database_role_pin || return 1
    (NATIVE_CONTROL=0; protected_runtime_role)
    return $?
  fi
  protected_compose_config | node "${OPERATIONS_ROOT}/deploy/scripts/protected-database-role-pin.mjs" runtime-role
}

database_role_pin_path() {
  case "${DEPLOYMENT_ID:-}" in ''|*[!a-zA-Z0-9_-]*) return 1;; esac
  role_suffix=""
  if [ "${FIRST_ROLE_RUNTIME_RESTRICTED}" -eq 1 ]; then role_suffix="-restricted"; fi
  printf '%s\n' "${REPO_ROOT}/.deploy-state/database-roles-${DEPLOYMENT_ID}${role_suffix}.sha256"
}

verify_database_role_pin() {
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    protected_compose_config | python3 -IB "$SCRIPT_DIR/native_postgres_transport.py" --check-control "$DEPLOYMENT_ID" "$@"
    return $?
  fi
  database_role_pin="$(database_role_pin_path)" || return 1
  protected_compose_config | node "${OPERATIONS_ROOT}/deploy/scripts/protected-database-role-pin.mjs" verify "${database_role_pin}" "$@"
}

run_customer_allocation_controller() {
  verify_database_role_pin || return 1
  allocation_mode="$1"
  allocation_control_image="$2"
  allocation_close_digest="${3:-}"
  if [ "${allocation_mode}" = activate ]; then
    set -- --mount "type=bind,src=${ALLOCATION_EVIDENCE_DIR},dst=/allocation-evidence,readonly"
  elif [ "${allocation_mode}" = close ]; then
    set --
  else
    return 1
  fi
  protected_compose_config | node "${ALLOCATION_RELEASE_SCRIPT}" input \
    "${allocation_predecessor}" "${ALLOCATION_AUTHORITY_DIR}" "${ALLOCATION_APPROVER_SHA256}" \
    "${allocation_mode}" "${allocation_request:-}" "${allocation_close_digest}" \
    | docker run --rm -i --pull never --network "${allocation_network}" \
      --user "$(id -u):$(id -g)" --read-only --cap-drop ALL --security-opt no-new-privileges \
      --label "io.sabalan.deployment.id=${DEPLOYMENT_ID}" \
      --mount "type=bind,src=${ALLOCATION_AUTHORITY_DIR},dst=/allocation-authority,readonly" "$@" \
      "${allocation_control_image}" node /app/operations/deploy/scripts/customer-allocation-release.mjs "${allocation_mode}"
}

run_sepidar_opening_controller() {
  verify_database_role_pin || return 1
  sepidar_stage="$1"
  sepidar_candidate_id="$(docker image inspect --format '{{.Id}}' "${DEPLOYMENT_TARGET_BACKEND_IMAGE}")" || return 1
  if [ "${SEPIDAR_OPENING_SCOPE}" = approved-57-customers ]; then
    [ "${sepidar_stage}" = activate ] || return 1
    protected_compose_config | node "${OPERATIONS_ROOT}/deploy/scripts/sepidar-opening-credential.mjs" enroll \
      "${REPO_ROOT}" "${SEPIDAR_OPENING_EVIDENCE_DIR}" "${sepidar_candidate_id}" \
      "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" "${SEPIDAR_OPENING_QUALIFICATION_SHA256}"
    return $?
  fi
  protected_compose_config | node "${SEPIDAR_OPENING_RELEASE_SCRIPT}" input \
    "${SEPIDAR_OPENING_APPROVER_SHA256}" "${SEPIDAR_OPENING_QUALIFICATION_SHA256}" \
    "${sepidar_candidate_id}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" "${SEPIDAR_OPENING_SCOPE}" \
    | docker run --rm -i --pull never --network "${sepidar_opening_network}" \
      --user "$(id -u):$(id -g)" --read-only --cap-drop ALL --security-opt no-new-privileges \
      --label "io.sabalan.deployment.id=${DEPLOYMENT_ID}" \
      --mount "type=bind,src=${SEPIDAR_OPENING_EVIDENCE_DIR},dst=/sepidar-opening-evidence,readonly" \
      --mount "type=bind,src=${SEPIDAR_OPENING_AUTHORITY_DIR},dst=/sepidar-opening-authority,readonly" \
      "${sepidar_candidate_id}" node /app/operations/deploy/scripts/sepidar-opening-release.mjs "${sepidar_stage}"
}

retire_sepidar_opening_credential() {
  sepidar_owner_directory="${REPO_ROOT}/.deploy-state/sepidar-opening-owner"
  if [ -e "${sepidar_owner_directory}" ] || [ -L "${sepidar_owner_directory}" ]; then
    sepidar_credential_runner="${OPERATIONS_ROOT}/deploy/scripts/sepidar-opening-credential.mjs"
    sepidar_original_id="$(node "${sepidar_credential_runner}" identify "${REPO_ROOT}")" || return 1
    [ -n "${sepidar_original_id}" ] || return 0
    if [ -n "${ADVISORY_PID}" ]; then
      [ "${DEPLOYMENT_ID}" = "${sepidar_original_id}" ] && prove_first_role_advisory || return 1
      node "${sepidar_credential_runner}" retire "${REPO_ROOT}"
    else
      (
        DEPLOYMENT_ID="${sepidar_original_id}"
        try_acquire_advisory || exit 1
        trap 'kill "${ADVISORY_PID}" 2>/dev/null || true; wait "${ADVISORY_PID}" 2>/dev/null || true; release_advisory_database_session' EXIT
        prove_first_role_advisory && node "${sepidar_credential_runner}" retire "${REPO_ROOT}"
      )
    fi
  fi
}

control() {
  case "${1:-}" in prepare|prepare-first-database-role-cutover|maintenance-on) preserved_clamav_guard identity || return 1;; maintenance-off) preserved_clamav_guard health || return 1;; esac
  case "${1:-}" in
    # These responses contain the raw lease token. The controller keeps the
    # corresponding durable events in the host journal.
    prepare|prepare-first-database-role-cutover|acquire|bootstrap-enable|bootstrap-adopt|local-transition|heartbeat|transition|finish)
      run_backend node dist/scripts/deployment-control.js "$@" >/dev/null ;;
    *) run_backend node dist/scripts/deployment-control.js "$@" ;;
  esac
}

verify_incident_target() {
  node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" verify-incident "$1" \
    "${DEPLOYMENT_CLAMAV_TARGET_IMAGE}" "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE}" "$2" ${3:+"$3"}
}

require_bound_incident_target() {
  actual_receipt_sha256="$(verify_incident_target "$@")" || return 1
  [ "${actual_receipt_sha256}" = "${DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256}" ] || {
    echo 'ClamAV incident target receipt changed after preflight.' >&2; return 1
  }
}

enter_maintenance() {
  verify_database_role_pin || return 1
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    [ "$DB_LEASE_ACQUIRED" -eq 1 ] && [ "$DEPLOYMENT_PHASE" = MAINTENANCE_REQUESTED ] && prove_first_role_advisory || return 1
    control maintenance-on || return 1
    MAINTENANCE_ACTIVE=1
  elif [ "${FIRST_ROLE_FORWARD}" -eq 1 ]; then
    control maintenance-on || return 1
    MAINTENANCE_ACTIVE=1
  elif [ "${ERP_EDGE_FALLBACK}" -eq 1 ] || [ "${CAPTURE_ONLY}" -eq 1 ] || { [ "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" = legacy-inquiry ] &&
    [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = erp-only ]; }; then
    # The predecessor continues routing both origins until its mounted marker
    # is proven. Candidate routing may only start after the retirement archive.
    MAINTENANCE_ACTIVE=1
    control maintenance-on
  elif [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    require_bound_incident_target "${DEPLOYMENT_CLAMAV_READY_FILE}" "${incident_runway_seconds}" || return 1
    # Make the durable boundary own every subsequent runtime change. A crash
    # before the shell flag is set is detected through the marker and journal.
    control maintenance-on
    MAINTENANCE_ACTIVE=1
    compose up -d --no-deps --force-recreate nginx
  elif [ -n "${DEPLOYMENT_PREMUTATION_MAINTENANCE_HANDOFF_SHA256:-}" ]; then
    [ "${DEPLOYMENT_MODE}" = release ] && [ "${DB_LEASE_ACQUIRED}" -eq 1 ] \
      && [ "${DEPLOYMENT_PHASE}" = MAINTENANCE_REQUESTED ] || return 1
    verify_public_maintenance || return 1
    node "${OPERATIONS_ROOT}/deploy/scripts/premutation-maintenance-handoff.mjs" \
      "${DEPLOYMENT_PREMUTATION_MAINTENANCE_HANDOFF_SHA256}" || return 1
    MAINTENANCE_ACTIVE=1
    control maintenance-on || return 1
  else
    compose up -d --no-deps --force-recreate nginx
    control maintenance-on
    MAINTENANCE_ACTIVE=1
  fi
  verify_public_maintenance || return 1
  if [ "${CAPTURE_ONLY}" -eq 1 ]; then CAPTURE_MAINTENANCE_PROVEN=1; fi
}

phase() {
  DEPLOYMENT_PHASE="$1"
  export DEPLOYMENT_PHASE
  if [ "${BOOTSTRAP}" -eq 1 ]; then
    control local-transition
  else
    control transition || return 1
    control heartbeat
  fi
}

remaining_mutation_seconds() {
  elapsed_now=$(( $(date +%s) - mutation_started_at ))
  remaining_now=$((900 - elapsed_now))
  [ "${remaining_now}" -gt 0 ] || { echo "Post-mutation verification exceeded 15 minutes." >&2; return 1; }
  echo "${remaining_now}"
}

image_of_service() {
  if [ "$1" = frontend ] && [ -f "${REPO_ROOT}/.deploy-state/erp-blue-green/adopted.json" ] \
    && [ ! -e "${REPO_ROOT}/.deploy-state/erp-blue-green/protected-detach.json" ]; then
    node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-fallback.mjs" frontend-image "${REPO_ROOT}"
    return $?
  fi
  container_id="$(compose ps -q "$1")"
  [ -n "${container_id}" ] || { echo "The current $1 container is unavailable; a rollback release cannot be proven." >&2; return 1; }
  docker inspect --format '{{.Image}}' "${container_id}"
}

session_value() {
  node -e 'const fs=require("fs"); const value=process.argv[2].split(".").reduce((item,key)=>item?.[key], JSON.parse(fs.readFileSync(process.argv[1],"utf8"))); if (value === undefined || value === null) process.exit(2); process.stdout.write(String(value));' "${SESSION_HOST_PATH}" "$1"
}

verify_public_maintenance() {
  domain="$(env_value DOMAIN)"
  inquiry_domain="$(env_value INQUIRY_DOMAIN)"
  for public_domain in "${domain}" "${inquiry_domain}"; do
    if [ -n "${DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX:-}" ]; then
      status="$(curl --disable --noproxy '*' --proto '=https' --connect-timeout 5 --max-time 12 -sS -o /dev/null -w '%{http_code}' -- "https://${public_domain}/" || true)"
    else
      status="$(curl -k -sS -o /dev/null -w '%{http_code}' "https://${public_domain}/" || true)"
    fi
    [ "${status}" = "503" ] || { echo "Maintenance boundary was not proven for ${public_domain} (HTTP ${status})." >&2; return 1; }
  done
}

confirm_first_role_rollback_traffic() {
  DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST="$(env_value DOMAIN)"
  DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST="$(env_value INQUIRY_DOMAIN)"
  export DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST
  [ "${DEPLOYMENT_PHASE:-}" = ROLLBACK_STARTED ] && [ "${DB_LEASE_ACQUIRED}" -eq 1 ] || return 1
  verify_database_role_pin "$(compose ps -q backend)" "$(compose ps -q postgres)" || return 1
  role_report_dir="${SESSION_HOST_PATH%/*}"
  if [ ! -e "${role_report_dir}/first-role-cutover-open-intent.json" ]; then
    if [ -f "${role_report_dir}/first-role-cutover-open-intent-${DEPLOYMENT_ID}.json" ]; then
      control confirm-first-role-rollback
      return $?
    fi
    verify_public_maintenance || return 1
  fi
  # A previously verified public readback may have reached the database terminal state before the owner died.
  if [ -f "${role_report_dir}/first-role-rollback-public-${DEPLOYMENT_ID}.json" ] \
    && control confirm-first-role-rollback; then return 0; fi
  control reopen-first-role-rollback || return 1
  node "${OPERATIONS_ROOT}/deploy/scripts/first-role-cutover-public-readback.mjs" \
    "${REPO_ROOT}" "${role_report_dir}" "${DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST}" "${DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST}" || return 1
  control confirm-first-role-rollback
}

start_first_role_runtime() (
  DEPLOYMENT_RELEASE_ID="${role_original_release}" DEPLOYMENT_BROWSER_BUILD_ID="${role_original_browser}"
  export DEPLOYMENT_RELEASE_ID DEPLOYMENT_BROWSER_BUILD_ID
  verify_database_role_pin || return 1
  compose up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout "$1" backend || return 1
  compose start --wait --wait-timeout "$1" frontend inquiry || return 1
  compose restart -t 30 nginx || return 1
  role_nginx="$(compose ps -q nginx)" || return 1
  role_deadline=$(( $(date +%s) + $1 ))
  while [ "$(docker inspect --format '{{.State.Health.Status}}' "${role_nginx}")" != healthy ]; do
    [ "$(date +%s)" -lt "${role_deadline}" ] || return 1
    sleep 2
  done
  verify_database_role_pin "$(compose ps -q backend)" "$(compose ps -q postgres)"
)

prove_first_role_advisory() {
  [ -n "${ADVISORY_PID}" ] && kill -0 "${ADVISORY_PID}" 2>/dev/null || return 1
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    native_release check-edge "$DEPLOYMENT_ID" "$ADVISORY_PID"
    return $?
  fi
  [ "$(compose exec -T postgres sh -c '
    exec psql -XAtq -v ON_ERROR_STOP=1 -v "holder=$1" -U "$POSTGRES_USER" -d postgres
  ' sh "${ADVISORY_APPLICATION_NAME}" <<'SQL'
SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
  AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1
  AND a.datname = 'postgres' AND a.application_name = :'holder';
SQL
  )" = 1 ]
}

verify_first_role_runtime() {
  for role_service in backend frontend inquiry nginx postgres; do
    [ "$(docker inspect --format '{{.Image}} {{.State.Health.Status}}' "$(compose ps -q "${role_service}")")" = "$(session_value "rollbackReleaseSet.${role_service}") healthy" ] || return 1
  done
  DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS="$(docker inspect "$(compose ps -q backend)" "$(compose ps -q frontend)" | node -e '
    const [backend, frontend, ...extra]=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
    const [release,browser,commit]=process.argv.slice(1);
    const networks=Object.values(backend?.NetworkSettings?.Networks||{});
    if(extra.length || networks.length!==1 || !require("node:net").isIP(networks[0].IPAddress)
      || !["DEPLOYMENT_RELEASE_ID="+release,"APP_COMMIT="+commit].every(entry=>backend.Config.Env.includes(entry))
      || !frontend?.Config?.Env?.includes("SABALAN_BROWSER_BUILD_ID="+browser)
      || frontend.Config.Labels?.["io.sabalan.browser.build-id"]!==browser)process.exit(1);
    process.stdout.write(networks[0].IPAddress);
  ' "${role_original_release}" "${role_original_browser}" "${APP_COMMIT}")" || return 1
  export DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS
  verify_database_role_pin "$(compose ps -q backend)" "$(compose ps -q postgres)"
}

confirm_first_role_forward_traffic() {
  DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST="$(env_value DOMAIN)" || return 1
  DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST="$(env_value INQUIRY_DOMAIN)" || return 1
  export DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST
  [ "${DEPLOYMENT_PHASE}" = GATES_PASSED ] || return 1
  role_report_dir="${SESSION_HOST_PATH%/*}"
  if ! prove_first_role_advisory || ! verify_first_role_runtime \
    || ! node "${OPERATIONS_ROOT}/deploy/scripts/first-role-cutover-rollback-host.mjs" verify-restricted-environment \
      "${REPO_ROOT}" "${role_report_dir}" "${ENV_FILE}"; then
    hold_unconfirmed_first_role_traffic || return 1
    return 1
  fi
  if [ -f "${role_report_dir}/first-role-forward-public-${DEPLOYMENT_ID}.json" ] \
    && control confirm-first-role-forward; then return 0; fi
  if [ -n "${mutation_started_at:-}" ] && ! remaining_mutation_seconds >/dev/null; then
    hold_unconfirmed_first_role_traffic || return 1
    return 1
  fi
  if ! control open-first-role-forward; then
    control reclose-first-role-forward && verify_public_maintenance || true
    return 1
  fi
  if ! node "${OPERATIONS_ROOT}/deploy/scripts/first-role-cutover-public-readback.mjs" \
    "${REPO_ROOT}" "${role_report_dir}" "${DEPLOYMENT_FIRST_ROLE_PRIMARY_HOST}" "${DEPLOYMENT_FIRST_ROLE_INQUIRY_HOST}"; then
    control reclose-first-role-forward && verify_public_maintenance || return 1
    return 1
  fi
  if prove_first_role_advisory && verify_first_role_runtime && control confirm-first-role-forward; then return 0; fi
  control reclose-first-role-forward && verify_public_maintenance || return 1
  return 1
}

hold_unconfirmed_first_role_traffic() {
  if [ -e "${SESSION_HOST_PATH%/*}/first-role-cutover-open-intent.json" ]; then
    control reclose-first-role-forward && verify_public_maintenance || return 1
  fi
}

complete_first_role_forward() {
  phase MUTATION_STARTED || return 1
  MUTATION_STARTED=1
  mutation_started_at="$(date +%s)"
  prove_first_role_advisory && verify_public_maintenance && control heartbeat || return 1
  control stage-first-role-grants || return 1
  remaining_mutation_seconds >/dev/null && prove_first_role_advisory && verify_public_maintenance || return 1
  control activate-first-role-login || return 1
  remaining_mutation_seconds >/dev/null && prove_first_role_advisory && verify_public_maintenance || return 1
  role_postgres="$(docker inspect --format '{{.Id}}' "$(compose ps -q postgres)")" || return 1
  [ "${role_postgres}" = "${role_original_postgres}" ] || return 1
  node "${OPERATIONS_ROOT}/deploy/scripts/first-role-cutover-rollback-host.mjs" apply-environment \
    "${REPO_ROOT}" "${SESSION_HOST_PATH%/*}" "${ENV_FILE}" "${role_postgres}" "${role_secret_dir}/runtime-credential" || return 1
  FIRST_ROLE_RUNTIME_RESTRICTED=1
  verify_database_role_pin && phase MIGRATIONS_APPLIED && phase RELEASE_STARTED || return 1
  role_wait="$(remaining_mutation_seconds)" || return 1
  [ "${role_wait}" -le 300 ] || role_wait=300
  run_original_owned_with_heartbeat start_first_role_runtime "${role_wait}" || return 1
  [ "$(docker inspect --format '{{.Id}}' "$(compose ps -q postgres)")" = "${role_original_postgres}" ] || return 1
  verify_first_role_runtime && verify_public_maintenance || return 1
  role_wait="$(remaining_mutation_seconds)" || return 1
  DEPLOYMENT_GATE_MODE=RELEASE run_backend_timed_with_heartbeat "${role_wait}" node dist/scripts/deployment-gates.js || return 1
  remaining_mutation_seconds >/dev/null && phase GATES_PASSED && verify_public_maintenance || return 1
  confirm_first_role_forward_traffic
}

load_first_role_session() {
  [ "$(session_value purpose)" = first-database-role-cutover ] && [ "$(session_value bootstrap)" = false ] || return 1
  DEPLOYMENT_MODE=configuration
  DEPLOYMENT_ID="$(session_value deploymentId)" || return 1
  database_role_pin_path >/dev/null || return 1
  DEPLOYMENT_RELEASE_ID="$(session_value releaseId)" || return 1
  DEPLOYMENT_OWNER="$(session_value owner)" || return 1
  DEPLOYMENT_TARGET_COMMIT="$(session_value targetCommit)" || return 1
  APP_COMMIT="${DEPLOYMENT_TARGET_COMMIT}"
  DEPLOYMENT_TARGET_BACKEND_IMAGE="$(session_value controlImage)" || return 1
  DEPLOYMENT_LEASE_TOKEN="$(session_value leaseToken)" || return 1
  role_original_release="$(session_value firstRoleRuntime.releaseId)" || return 1
  role_original_browser="$(session_value firstRoleRuntime.browserBuildId)" || return 1
  DEPLOYMENT_FIRST_ROLE_ROLLBACK_RELEASE_ID="${role_original_release}"
  DEPLOYMENT_FIRST_ROLE_ROLLBACK_BROWSER_BUILD_ID="${role_original_browser}"
  for value in "${role_original_release}" "${role_original_browser}"; do
    printf '%s\n' "${value}" | grep -Eq '^[A-Za-z0-9_-]{1,160}$' || return 1
  done
  DEPLOYMENT_PHASE="$(session_value phase)" || return 1
  DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX="$(node --input-type=module -e '
    import path from "node:path";
    const [operations, root, sessionFile] = process.argv.slice(1);
    const { assertFirstRoleHostLock, readFirstRolePrivateFile } = await import(path.join(operations, "deploy/scripts/first-role-cutover-host-environment.mjs"));
    assertFirstRoleHostLock(root);
    const session = JSON.parse(readFirstRolePrivateFile(sessionFile).bytes);
    const binding = session.firstRoleCutover;
    if (session.purpose !== "first-database-role-cutover" || !binding || Object.keys(binding).sort().join(",") !== "afterEnvironmentSha256,beforeEnvironmentSha256,beforeSha256,migrationSha256,stagedSha256"
        || !Object.values(binding).every(hash => /^[a-f0-9]{64}$/.test(hash)) || !/^[a-f0-9]{64}$/.test(session.leaseToken)
        || !/^sha256:[a-f0-9]{64}$/.test(session.controlImage) || !/^[a-f0-9]{40}$/.test(session.targetCommit)) process.exit(1);
    process.stdout.write(Buffer.from(JSON.stringify(binding)).toString("hex"));
  ' "${OPERATIONS_ROOT}" "${REPO_ROOT}" "${SESSION_HOST_PATH}")" || return 1
  DEPLOYMENT_PREVIOUS_BACKEND_IMAGE="$(session_value rollbackReleaseSet.backend)" || return 1
  DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE="$(session_value rollbackReleaseSet.frontend)" || return 1
  load_previous_application_topology || return 1
  DEPLOYMENT_PREVIOUS_NGINX_IMAGE="$(session_value rollbackReleaseSet.nginx)" || return 1
  DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE="$(session_value rollbackReleaseSet.postgres)" || return 1
  export DEPLOYMENT_MODE DEPLOYMENT_ID DEPLOYMENT_RELEASE_ID DEPLOYMENT_OWNER DEPLOYMENT_TARGET_COMMIT APP_COMMIT
  export DEPLOYMENT_FIRST_ROLE_ROLLBACK_RELEASE_ID DEPLOYMENT_FIRST_ROLE_ROLLBACK_BROWSER_BUILD_ID
  export DEPLOYMENT_TARGET_BACKEND_IMAGE DEPLOYMENT_LEASE_TOKEN DEPLOYMENT_PHASE DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX
  export DEPLOYMENT_PREVIOUS_BACKEND_IMAGE DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE
  export DEPLOYMENT_PREVIOUS_NGINX_IMAGE DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE
  for image in "${DEPLOYMENT_TARGET_BACKEND_IMAGE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" "${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}" \
    "${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" "${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}" "${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}"; do
    printf '%s\n' "${image}" | grep -Eq '^sha256:[a-f0-9]{64}$' || return 1
    [ "$(docker image inspect --format '{{.Id}}' "${image}")" = "${image}" ] || return 1
  done
  DB_LEASE_ACQUIRED=1
  switch_to_previous_images || return 1
}

resume_first_role_forward_publication() {
  load_first_role_session || return 1
  [ "${DEPLOYMENT_PHASE}" = GATES_PASSED ] || return 1
  FIRST_ROLE_RUNTIME_RESTRICTED=1
  if ! verify_database_role_pin "$(compose ps -q backend)" "$(compose ps -q postgres)" || ! try_acquire_advisory; then
    hold_unconfirmed_first_role_traffic || return 1
    return 1
  fi
  confirm_first_role_forward_traffic
}

recover_first_role_before_mutation() {
  case "${DEPLOYMENT_PHASE}" in
    LEASE_ACQUIRED|MAINTENANCE_REQUESTED|TRAFFIC_BLOCKED|SERVICES_DRAINED|LOCAL_CHECKPOINT_VERIFIED|REMOTE_CHECKPOINT_VERIFIED) ;;
    *) return 1 ;;
  esac
  [ "${LEGACY_BACKEND_SIGNAL_PENDING}" -eq 0 ] || return 1
  if [ -z "${ADVISORY_PID}" ]; then try_acquire_advisory || return 1; fi
  prove_first_role_advisory && control heartbeat && control maintenance-on && verify_public_maintenance || return 1
  FIRST_ROLE_RUNTIME_RESTRICTED=0
  verify_database_role_pin && run_original_owned_with_heartbeat start_first_role_runtime 300 \
    && verify_first_role_runtime || return 1
  unset DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS
  DEPLOYMENT_GATE_MODE=PREVIOUS_UNCHANGED run_backend_timed_with_heartbeat 300 node dist/scripts/deployment-gates.js \
    && verify_public_maintenance && prove_first_role_advisory && control reopen-first-role-before-mutation || return 1
  for role_domain in "$(env_value DOMAIN)" "$(env_value INQUIRY_DOMAIN)"; do
    if [ "$(curl --disable --noproxy '*' --proto '=https' --connect-timeout 5 --max-time 12 -sS -o /dev/null -w '%{http_code}' -- "https://${role_domain}/")" != 200 ]; then
      control maintenance-on && verify_public_maintenance || return 1
      return 1
    fi
  done
  if DEPLOYMENT_PHASE=ABORTED control finish; then return 0; fi
  control maintenance-on && verify_public_maintenance || return 1
  return 1
}

resume_first_role_rollback() {
  load_first_role_session || return 1
  if [ -n "${FIRST_ROLE_CATALOG_REPAIR_IMAGE}" ]; then
    [ "${DEPLOYMENT_PHASE}" = ROLLBACK_STARTED ] || return 1
    printf '%s\n' "${FIRST_ROLE_CATALOG_REPAIR_IMAGE}" | grep -Eq '^sha256:[a-f0-9]{64}$' || return 1
    docker image inspect "${DEPLOYMENT_TARGET_BACKEND_IMAGE}" "${FIRST_ROLE_CATALOG_REPAIR_IMAGE}" | node -e '
      const [original, repaired, ...rest]=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
      const [source,target,revision]=process.argv.slice(1);
      const labels=repaired?.Config?.Labels||{};
      const oldLayers=original?.RootFS?.Layers||[], newLayers=repaired?.RootFS?.Layers||[];
      if(rest.length||original?.Id!==source||repaired?.Id!==target||oldLayers.length+1!==newLayers.length
        ||!oldLayers.every((layer,index)=>layer===newLayers[index])
        ||labels["io.sabalan.first-role.catalog-repair.base"]!==source
        ||labels["io.sabalan.first-role.catalog-repair.revision"]!==revision)process.exit(1);
    ' "${DEPLOYMENT_TARGET_BACKEND_IMAGE}" "${FIRST_ROLE_CATALOG_REPAIR_IMAGE}" "$(git -C "${OPERATIONS_ROOT}" rev-parse HEAD)" || return 1
    echo "Using the catalog formatting repair ${FIRST_ROLE_CATALOG_REPAIR_IMAGE} only for the owned ACL restoration."
  fi
  case "${DEPLOYMENT_PHASE}" in
    MUTATION_STARTED|MIGRATIONS_APPLIED|RELEASE_STARTED|GATES_PASSED|ROLLBACK_STARTED) ;;
    *) recover_first_role_before_mutation; return $? ;;
  esac
  FIRST_ROLE_RUNTIME_RESTRICTED=0
  role_report_dir="${SESSION_HOST_PATH%/*}"
  role_canonical_env="${ENV_FILE}"
  role_host="${OPERATIONS_ROOT}/deploy/scripts/first-role-cutover-rollback-host.mjs"
  ENV_FILE="$(node "${role_host}" original-environment "${REPO_ROOT}" "${role_report_dir}" "${role_canonical_env}")" || return 1
  verify_database_role_pin || return 1
  [ "$(image_of_service postgres)" = "${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}" ] || return 1
  if [ -z "${ADVISORY_PID}" ]; then
    try_acquire_advisory || return 1
  else
    prove_first_role_advisory || return 1
  fi
  if [ ! -e "${role_report_dir}/first-role-cutover-open-intent.json" ] \
    && [ ! -e "${role_report_dir}/first-role-cutover-open-intent-${DEPLOYMENT_ID}.json" ]; then
    verify_public_maintenance && control heartbeat || return 1
    mutation_started_at="$(date +%s)"
    drain_release_for_rollback || return 1
    if [ "${DEPLOYMENT_PHASE}" != ROLLBACK_STARTED ]; then phase ROLLBACK_STARTED || return 1; fi
    control restore-first-role-grants || return 1
    node "${role_host}" restore-environment "${REPO_ROOT}" "${role_report_dir}" "${role_canonical_env}" \
      "$(compose ps -q postgres)" || return 1
    ENV_FILE="${role_canonical_env}"
    verify_database_role_pin && control heartbeat || return 1
    role_wait="$(remaining_mutation_seconds)" || return 1
    [ "${role_wait}" -le 300 ] || role_wait=300
    run_original_owned_with_heartbeat start_first_role_runtime "${role_wait}" || return 1
    DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS="$(docker inspect "$(compose ps -q backend)" | node -e '
      const rows=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
      const networks=Object.values(rows[0]?.NetworkSettings?.Networks||{});
      if(rows.length!==1 || networks.length!==1 || !require("node:net").isIP(networks[0].IPAddress))process.exit(1);
      process.stdout.write(networks[0].IPAddress);
    ')" || return 1
    export DEPLOYMENT_FIRST_ROLE_CUTOVER_RUNTIME_ADDRESS
    role_wait="$(remaining_mutation_seconds)" || return 1
    DEPLOYMENT_GATE_MODE=ROLLBACK run_backend_timed_with_heartbeat "${role_wait}" node dist/scripts/deployment-gates.js || return 1
    remaining_mutation_seconds >/dev/null || return 1
  else
    # Once publication intent exists this owner may only read back the restored release.
    [ "${ENV_FILE}" = "${role_canonical_env}" ] && [ "${DEPLOYMENT_PHASE}" = ROLLBACK_STARTED ] || return 1
  fi
  for service in backend frontend inquiry nginx postgres; do
    [ "$(image_of_service "${service}")" = "$(session_value "rollbackReleaseSet.${service}")" ] || return 1
  done
  docker inspect "$(compose ps -q backend)" "$(compose ps -q frontend)" | node -e '
    const rows=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
    const [release,browser,commit]=process.argv.slice(1);
    const env=rows[0]?.Config?.Env;
    if(rows.length!==2 || !Array.isArray(env) || !["DEPLOYMENT_RELEASE_ID="+release,
      "APP_COMMIT="+commit].every(entry=>env.includes(entry))
      || !rows[1]?.Config?.Env?.includes("SABALAN_BROWSER_BUILD_ID="+browser))process.exit(1);
  ' "${role_original_release}" "${role_original_browser}" "${APP_COMMIT}" || return 1
  confirm_first_role_rollback_traffic
}

assert_native_runtime_closed() {
  # An interrupted legacy signal is a durable hold, never inferred closure.
  python3 "${OPERATIONS_ROOT}/deploy/scripts/legacy-backend-signal.py" --assert-resolved \
    "${REPO_ROOT}/${COMPOSE_FILE}" "${ENV_FILE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE:-}" \
    "${REPO_ROOT}/.deploy-state/legacy-backend-drain-${DEPLOYMENT_ID}.json" || return 1
  # Stream the frozen operations bundle's read-only checker, so configuration
  # mode can inspect an older image without requiring a newly built executable.
  # FD9 excludes every cooperating runtime/control owner during the check.
  run_backend sh -c '
    set -eu
    umask 077
    coordination="${RECOVERY_COORDINATION_DIR:-/app/recovery-coordination}"
    case "$coordination" in /*) ;; *) exit 64 ;; esac
    lock="$coordination/deployment-runtime-control.lock"
    [ ! -L "$lock" ] && { [ ! -e "$lock" ] || [ -f "$lock" ]; } || exit 64
    exec 9>>"$lock"
    flock --nonblock 9 || exit 75
    export BACKEND_CONTROL_LOCK_FD=9 BACKEND_CONTROL_LOCK_FILE="$lock"
    exec python3 - --assert-closed
  ' < "${OPERATIONS_ROOT}/deploy/scripts/backend-runtime-owner.py"
}

assert_original_legacy_still_stopped() {
  python3 "${OPERATIONS_ROOT}/deploy/scripts/legacy-backend-signal.py" --assert-current-stopped \
    "${REPO_ROOT}/${COMPOSE_FILE}" "${ENV_FILE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE:-}" \
    "${REPO_ROOT}/.deploy-state/legacy-backend-drain-${DEPLOYMENT_ID}.json" "${SESSION_HOST_PATH}"
}

# Installation may not fall through to a service-name based Compose stop.
# A future executor must hold the live admission across every exact-ID stop,
# durably fence retries and stop retained APIs before their standalone owner.
drain_installation_readers() {
  echo 'BIOMETRIC_INSTALLATION_DRAIN_UNAVAILABLE' >&2
  return 1
}

drain_current_services() {
  if [ -n "$installation_pin" ]; then
    [ "$installation_hold" = 1 ] && [ "$DRAINED_EARLY" = 0 ] && [ "$NATIVE_REFRESH" = 1 ] &&
      [ "$NATIVE_CONTROL" = 1 ] && [ "$DEPLOYMENT_PHASE" = TRAFFIC_BLOCKED ] || return 1
    installation_boundary installation-drain-check || return 1
    NATIVE_RUNTIME_CLOSURE_REQUIRED=1
    LEGACY_BACKEND_SIGNAL_PENDING=1
    drain_installation_readers || return 1
    assert_original_legacy_still_stopped && assert_native_runtime_closed || return 1
    native_release check-edge-quiet "$DEPLOYMENT_ID" "$ADVISORY_PID" <"$SESSION_HOST_PATH" || return 1
    installation_boundary installation-drained || return 1
    assert_original_legacy_still_stopped && assert_native_runtime_closed || return 1
    native_release check-edge-quiet "$DEPLOYMENT_ID" "$ADVISORY_PID" <"$SESSION_HOST_PATH" || return 1
    LEGACY_BACKEND_SIGNAL_PENDING=0
    return 0
  fi
  if [ "${DB_LEASE_ACQUIRED}" -eq 0 ]; then
    python3 "${OPERATIONS_ROOT}/deploy/scripts/legacy-backend-signal.py" --assert-unleased-drain-allowed \
      "${REPO_ROOT}/${COMPOSE_FILE}" "${ENV_FILE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE:-}" \
      "${REPO_ROOT}/.deploy-state/legacy-backend-drain-${DEPLOYMENT_ID}.json" || return 1
  fi
  old_backend_container="$(compose ps -q backend)"
  old_backend_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${old_backend_container}")"
  NATIVE_RUNTIME_CLOSURE_REQUIRED=1
  if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
    [ "${MAINTENANCE_ACTIVE}" -eq 1 ] && [ "${DEPLOYMENT_PHASE}" = TRAFFIC_BLOCKED ] || return 1
    verify_public_maintenance || return 1
    control heartbeat || return 1
    LEGACY_BACKEND_SIGNAL_PENDING=1
    run_original_owned_with_heartbeat python3 "${OPERATIONS_ROOT}/deploy/scripts/legacy-backend-signal.py" --forward \
      "${REPO_ROOT}/${COMPOSE_FILE}" "${ENV_FILE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" \
      "${REPO_ROOT}/.deploy-state/legacy-backend-drain-${DEPLOYMENT_ID}.json" "${SESSION_HOST_PATH}" || return 1
    assert_original_legacy_still_stopped || return 1
  fi
  drained_apps="$(application_services "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}")" || return 1
  COMPOSE_PROFILES=legacy-inquiry compose stop -t 300 ${drained_apps} || return 1
  assert_native_runtime_closed || return 1
  if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then assert_original_legacy_still_stopped || return 1; fi
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    native_release check-edge-quiet "$DEPLOYMENT_ID" "$ADVISORY_PID" <"$SESSION_HOST_PATH"
    return $?
  fi
  remaining_old_sessions="$(compose exec -T postgres sh -c "psql -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"SELECT count(*) FROM pg_stat_activity WHERE client_addr = '${old_backend_ip}'::inet\"")"
  [ "${remaining_old_sessions}" = "0" ] || { echo "The previous backend retained ${remaining_old_sessions} database sessions after drain." >&2; return 1; }
  utilization="$(compose exec -T postgres sh -c 'psql -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT round(100.0 * count(*) / current_setting('"'"'max_connections'"'"')::int, 2) FROM pg_stat_activity"')"
  awk -v value="${utilization}" 'BEGIN { exit !(value < 85) }' || { echo "Database connection utilization remains ${utilization}% after drain; mutation is forbidden." >&2; return 1; }
}

drain_release_for_rollback() {
  rollback_backend_container="$(compose ps -q backend)" || return 1
  rollback_backend_ip=""
  if [ -n "${rollback_backend_container}" ]; then
    rollback_backend_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${rollback_backend_container}")" || return 1
  fi
  NATIVE_RUNTIME_CLOSURE_REQUIRED=1
  rollback_apps="$(application_services "${DEPLOYMENT_APPLICATION_TOPOLOGY}")" || return 1
  compose stop -t 300 ${rollback_apps} || return 1
  assert_native_runtime_closed || return 1
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    native_release check-edge-rollback "$DEPLOYMENT_ID" "$ADVISORY_PID" <"$SESSION_HOST_PATH"
    return $?
  fi
  if [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ]; then
    rollback_clamav_container="$(compose ps -aq clamav)" || return 1
    compose stop -t 60 clamav || return 1
    current_clamav_container="$(compose ps -aq clamav)" || return 1
    [ "${current_clamav_container}" = "${rollback_clamav_container}" ] || return 1
    if [ -n "${rollback_clamav_container}" ]; then
      rollback_clamav_status="$(docker inspect --format '{{.State.Status}}' "${rollback_clamav_container}")" || return 1
      case "${rollback_clamav_status}" in
        created|exited|dead) ;;
        *) echo 'ClamAV shutdown was not proven; rollback cannot restore its bank.' >&2; return 1 ;;
      esac
    fi
  fi
  if [ -n "${rollback_backend_ip}" ]; then
    rollback_sessions="$(compose exec -T postgres sh -c "psql -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"SELECT count(*) FROM pg_stat_activity WHERE client_addr = '${rollback_backend_ip}'::inet\"")" || return 1
    [ "${rollback_sessions}" = "0" ] || { echo "The failed release retained ${rollback_sessions} database sessions; rollback promotion is unsafe." >&2; return 1; }
  fi
}

try_acquire_advisory() {
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    python3 -IB "$SCRIPT_DIR/erp_native_release.py" hold-edge "$DEPLOYMENT_ID" "$$" </dev/null &
    ADVISORY_PID=$!
    export SABALAN_EDGE_ADVISORY_PID="$ADVISORY_PID"
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "$ADVISORY_PID" 2>/dev/null || return 1
      if [ -f "$REPO_ROOT/.deploy-state/edge-advisory-$DEPLOYMENT_ID.json" ]; then
        prove_first_role_advisory || return 1
        return 0
      fi
      sleep 1
    done
    return 1
  fi
  lock_token="SABALAN_DEPLOYMENT_LOCK_${DEPLOYMENT_ID}"
  ADVISORY_APPLICATION_NAME="sabalan-lock-${DEPLOYMENT_ID}"
  rm -f "${REPO_ROOT}/.deploy-state/advisory-lock.log"
  docker compose --env-file "${ENV_FILE}" -f "$(runtime_compose_file)" exec -T \
    -e "PGAPPNAME=${ADVISORY_APPLICATION_NAME}" postgres sh -c \
    "psql -At -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c \"SELECT pg_advisory_lock(741936425); SELECT '${lock_token}'; SELECT pg_sleep(21600);\"" \
    >"${REPO_ROOT}/.deploy-state/advisory-lock.log" 2>&1 &
  ADVISORY_PID=$!
  attempt=0
  while [ "${attempt}" -lt 10 ]; do
    attempt=$((attempt + 1))
    holder_count="$(compose exec -T postgres sh -c \
      "psql -At -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c \"SELECT count(*) FROM pg_locks lock JOIN pg_stat_activity activity ON activity.pid = lock.pid WHERE activity.application_name = '${ADVISORY_APPLICATION_NAME}' AND lock.locktype = 'advisory' AND lock.granted;\"" \
      2>/dev/null || printf '0')"
    if [ "${holder_count}" = "1" ] && kill -0 "${ADVISORY_PID}" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  kill "${ADVISORY_PID}" >/dev/null 2>&1 || true
  wait "${ADVISORY_PID}" >/dev/null 2>&1 || true
  release_advisory_database_session
  ADVISORY_PID=""
  return 1
}

release_advisory_database_session() {
  [ -n "${ADVISORY_APPLICATION_NAME}" ] || return 0
  compose exec -T postgres sh -c \
    "psql -At -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c \"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '${ADVISORY_APPLICATION_NAME}' AND pid <> pg_backend_pid();\"" \
    >/dev/null 2>&1 || true
  ADVISORY_APPLICATION_NAME=""
}

cleanup_locks() {
  if [ -n "${ADVISORY_PID}" ]; then
    kill "${ADVISORY_PID}" >/dev/null 2>&1 || true
    wait "${ADVISORY_PID}" >/dev/null 2>&1 || true
    ADVISORY_PID=""
  fi
  release_advisory_database_session
  if [ "$NATIVE_EDGE" != 1 ]; then flock -u 9 >/dev/null 2>&1 || true; fi
}

# Rendering the control service for a heartbeat cannot request a second
# registry lease. It never creates an application container.
configuration_compose() (
  [ "$configuration_owner_mode" = protected ] && [ "$NATIVE_CONTROL" = 1 ] &&
    [ "$DB_LEASE_ACQUIRED" = 1 ] && [ "$BOOTSTRAP" = 0 ] && [ "$CONFIGURATION_ACTIVE" = 0 ] &&
    [ "$ENV_FILE" = /opt/sabalanerp/deploy/.env.prod ] && [ "$REPO_ROOT" = /opt/sabalanerp ] &&
    [ "$DEPLOYMENT_APPLICATION_TOPOLOGY" = erp-only ] && [ "$LEGACY_RELEASE_GRAPH" = 0 ] &&
    [ "$(runtime_compose_file)" = docker-compose.prod.yml ] || return 1
  configuration_render=base
  case "$1" in
    create|rollback) [ "$MAINTENANCE_ACTIVE" = 1 ] && verify_public_maintenance || return 1 ;;
    config|hash) ;;
    *) return 1 ;;
  esac
  { prove_first_role_advisory && control heartbeat && prove_first_role_advisory; } >/dev/null || return 1
  configuration_owner compose "$@" || return 1
  prove_first_role_advisory >/dev/null || return 1
  case "$1" in create|rollback) verify_public_maintenance || return 1 ;; esac
)

configuration_owner() (
  owner_command="$1"
  # Only the native FD9 owner drives this cut through the pinned bootstrap.
  [ "$owner_command" != installation-drain ] || return 1
  shift
  # Only Node builtins run until the independently supplied plan covers the
  # executable closure. No new release plan is needed to recover an unbound
  # legacy session. Never use session fields as a source of code identity.
  NODE_OPTIONS= NODE_PATH= node --input-type=module - "$OPERATIONS_ROOT" "$PREBUILT_RELEASE_PLAN" \
    "$PREBUILT_RELEASE_SHA256" "$MAINTENANCE_RECOVERY_ID" "$MAINTENANCE_RECOVERY_PLAN_SHA256" \
    "$MAINTENANCE_IMAGE_SELECTION" "$owner_command" "$REPO_ROOT" "$SESSION_HOST_PATH" \
    "${DEPLOYMENT_ID:-}" "${DEPLOYMENT_RELEASE_ID:-}" "${DEPLOYMENT_TARGET_COMMIT:-}" "${DEPLOYMENT_PHASE:-PREFLIGHT}" "$@" <<'CONFIGURATION_OWNER_NODE'
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const [root,planFile,planHash,recoveryId,recoveryHash,maintenance,...args]=process.argv.slice(2);
const [command,repository,session]=args;
const reports=path.dirname(session);
const exists=file=>Boolean(fs.lstatSync(file,{throwIfNoEntry:false}));
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const digest=/^[a-f0-9]{64}$/;
function read(file,max,mode){
  assert.ok(path.isAbsolute(file) && fs.realpathSync(file)===file);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const before=fs.fstatSync(fd,{bigint:true});
    assert.ok(before.isFile() && before.uid===0n && before.nlink===1n && !(before.mode&0o022n) &&
      before.size>0n && before.size<=BigInt(max));
    if(mode!==undefined)assert.equal(before.mode&0o777n,mode);
    const raw=fs.readFileSync(fd);
    for(const observed of [fs.fstatSync(fd,{bigint:true}),fs.lstatSync(file,{bigint:true})])
      for(const field of ['dev','ino','size','mtimeNs','ctimeNs','uid','mode','nlink'])
        assert.equal(observed[field],before[field]);
    return raw;
  }finally{fs.closeSync(fd);}
}
function checkLock(){
  const file=path.join(repository,'.deploy-state/deployment.lock');
  const bound=fs.fstatSync(9,{bigint:true}),named=fs.lstatSync(file,{bigint:true});
  assert.ok(fs.realpathSync(file)===file && bound.isFile() && bound.uid===0n && bound.nlink===1n &&
    !(bound.mode&0o022n) && bound.dev===named.dev && bound.ino===named.ino);
  const info=fs.readFileSync('/proc/self/fdinfo/9','utf8');
  assert.ok([...info.matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm)]
    .some(match=>match[1]===String(bound.ino)));
}
async function run(){
  const enrolled=exists('/var/lib/sabalanerp/biometric-registry') ||
    exists(path.join(reports,'protected-configuration.current.json'));
  const rendering=command==='release-worker-render' || command==='release-worker-stage';
  const earlyReturn=command==='early-rollback-carriers';
  const returning=earlyReturn || command==='enrolled-rollback-carriers';
  if(returning){
    assert.ok(maintenance==='1' && !recoveryId && !recoveryHash && args.length===8 && args[7]===planHash &&
      exists(session) && (earlyReturn ? args[6]==='MUTATION_STARTED' &&
      !exists(path.join(reports,'protected-configuration.current.json')) :
      enrolled && ['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'].includes(args[6])));
    checkLock();
  }
  const comparingPc03=command==='pc03-preflight';
  if(comparingPc03){
    assert.ok(maintenance==='1' && !recoveryId && !recoveryHash && args.length===7 &&
      !enrolled && exists(session) && args[6]==='LEASE_ACQUIRED');
    checkLock();
  }
  const verifyingEnrollment=command==='verify-enrollment';
  if(verifyingEnrollment){
    assert.ok(maintenance==='1' && !recoveryId && !recoveryHash && args.length===7 &&
      enrolled && exists(session) && args[6]==='GATES_PASSED');
    checkLock();
  }
  if(rendering){
    assert.ok(maintenance==='1' && !recoveryId && !recoveryHash && args.length===7 &&
      enrolled && exists(session) && args[6]==='RELEASE_STARTED');
    checkLock();
  }
  const early=command==='inspect-early-installation';
  const repairing=command==='reconcile-installation-pointer';
  const recovering=early || command==='inspect-installation' || repairing;
  if(recovering){
    assert.ok(maintenance==='1' && recoveryId && recoveryHash && args.length===(repairing?8:7) && exists(session));
    if(repairing)assert.ok(digest.test(args[7]) && args[7]!==recoveryHash &&
      !exists(path.join(reports,'protected-configuration.current.json')) && enrolled);
    checkLock();
  }
  const installing=['installation-preflight','installation-inventory','installation-drain-check','installation-drain','installation-drained','installation-drain-recover','installation-prepare','installation-stage','installation-initialize'].includes(command);
  if(installing){
    assert.ok(maintenance==='1' && !recoveryId && !recoveryHash && args.length===8 && digest.test(args[7]));
    assert.equal(enrolled,command==='installation-initialize');
  }
  // An interrupted cut belongs exclusively to installation recovery, even
  // before the first directory exists or after generation one was committed.
  if(command==='status'||command==='legacy'){
    const active=path.join(reports,'active-deployment.jsonl');
    if(exists(active)){
      const raw=read(active,16*1024**2).toString();
      // A stopped pre-drain inventory belongs to the installation owner.
      if(raw.includes('biometric-installation-') || (command==='status' && raw.includes('biometric-reader-inventory'))){
        assert.ok(raw.endsWith('\n'));
        for(const line of raw.slice(0,-1).split('\n')){
          const {event}=JSON.parse(line);
          assert.ok(!event.startsWith('biometric-installation-') &&
            !(command==='status' && event==='biometric-reader-inventory'));
        }
      }
    }
  }
  if(!enrolled && !returning && !installing && !recovering && !comparingPc03){
    assert.ok(command==='legacy' || command==='status');
    if(command==='legacy')checkLock();
    if(exists(session)){
      const first=read(path.join(reports,'active-deployment.jsonl'),16*1024**2).toString().split('\n',1)[0];
      assert.equal(JSON.parse(first).details?.protectedConfigurationRequired,undefined);
    }
    if(command==='status')process.stdout.write('legacy');
    return;
  }
  assert.notEqual(command,'legacy');
  checkLock();
  let raw,expected;
  if(recoveryId){
    assert.ok(maintenance==='1' && /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(recoveryId) && exists(session));
    const record=JSON.parse(read(path.join(reports,'maintenance-images-'+recoveryId+'.json'),12*1024**2));
    assert.equal(record.format,'sabalan-maintenance-image-record/v1');
    assert.equal(record.binding.planSha256,recoveryHash);
    raw=Buffer.from(record.planRawBase64,'base64');
    expected=recoveryHash;
  }else{
    assert.ok(planFile && planHash);
    raw=read(planFile,8*1024**2,0o400n);
    expected=planHash;
  }
  assert.match(expected,digest);
  assert.equal(hash(raw),expected);
  const plan=JSON.parse(raw),files=plan.operations.files;
  const runner='deploy/scripts/protected-configuration.mjs';
  const policy='deploy/scripts/prebuilt-release-plan.mjs';
  const verified=new Set();
  function verify(name){
    assert.ok(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name) &&
      !name.split('/').some(part=>part==='.'||part==='..') && Object.hasOwn(files,name));
    assert.match(files[name],digest);
    const bytes=read(path.join(root,name),128*1024**2);
    assert.equal(hash(bytes),files[name]);
    verified.add(name);
    return bytes;
  }
  if(maintenance==='1'){
    assert.match(plan.format,/^sabalan-maintenance-image-selection\/v[12]$/);
    if(exists(session)){
      const saved=JSON.parse(read(session,1024**2,0o600n));
      if(recoveryId)assert.equal(saved.deploymentId,recoveryId);
      assert.equal(saved.maintenanceImages?.planSha256,expected);
      if(recovering){
        assert.ok(saved.bootstrap===false && (saved.phase==='MUTATION_STARTED' ||
          (early && saved.phase==='REMOTE_CHECKPOINT_VERIFIED')));
        args.splice(3,4,recoveryId,saved.releaseId,saved.targetCommit,saved.phase);
      }
    }
  }else{
    assert.match(plan.format,/^sabalan-prebuilt-protected-release-plan\/v[12]$/);
    const pipes=['DEPLOYMENT_ONLINE_BOOTSTRAP_REQUEST_FD','DEPLOYMENT_ONLINE_BOOTSTRAP_RESPONSE_FD'].map(key=>{
      const value=process.env[key];
      assert.match(value,/^[1-9][0-9]*$/);
      const fd=Number(value);
      assert.ok(fd>=3 && fs.fstatSync(fd).isFIFO());
      return fd;
    });
    assert.notEqual(pipes[0],pipes[1]);
    assert.match(plan.operations.receiptSha256,digest);
    const receiptBytes=read(path.join(root,'host-pack-receipt.json'),8*1024**2);
    assert.equal(hash(receiptBytes),plan.operations.receiptSha256);
    const receipt=JSON.parse(receiptBytes);
    assert.ok(receipt.format==='sabalan-online-controller-host-pack/v1' && receipt.packagingComplete===true);
    assert.deepEqual(Object.fromEntries(Object.entries(receipt.outputs).map(([name,pin])=>[name,pin.sha256])),files);
  }
  // A tracked source tree alone cannot authenticate a separately compiled dist.
  for(const service of ['biometricRegistryRecovery','biometricWorkstationRegistry',
    'deploymentHostJournal','deploymentCheckpointStorage'])verify('backend/dist/services/'+service+'.js');
  for(const name of ['deploy/scripts/deploy.sh',policy,'deploy/scripts/preserved-clamav.mjs',
    'backend/scripts/preserved-clamav-policy.mjs','deploy/scripts/production-image-execution-binding.mjs'])verify(name);
  const url=name=>pathToFileURL(path.join(root,name)).href;
  if(installing || comparingPc03)args.push(expected);
  // Before prepare there is no saved session. Pass only the original
  // launcher-selected plan path, never a path from the incoming decision.
  if(command==='installation-preflight')args.push(planFile);
  process.argv.splice(1,process.argv.length-1,path.join(root,runner),...args);
  const {configurationImports,validateConfigurationHostFiles,registryModules,registryServices}=await import(url(policy));
  if(maintenance!=='1')validateConfigurationHostFiles(files,{registryRequired:true});
  const pending=new Set([runner,...registryModules]);
  for(const name of pending)
    for(const dependency of configurationImports(name,verify(name),true))pending.add(dependency);
  verify('deploy/scripts/native_postgres.py');
  for(const service of registryServices)assert.ok(verified.has('backend/dist/services/'+service+'.js'));
  checkLock();
  // The externally pinned plan must also agree with the original session,
  // the first deployment row and the saved record. Do not execute resume.
  let checkCut;
  if(returning || comparingPc03 || verifyingEnrollment || rendering || recovering || (installing && command!=='installation-preflight')){
    const binding='backend/scripts/maintenance-image-binding.mjs';
    verify(binding);
    verify('backend/scripts/preserved-clamav-policy.mjs');
    const {readMaintenanceRecord,validateMaintenanceResume,maintenanceImageBinding}=await import(url(binding));
    const original=read(session,1024**2,0o600n);
    const inherited=maintenanceImageBinding(plan,expected);
    assert.deepEqual(inherited.content.target,{composeFile:'docker-compose.prod.yml',qaPlanSha256:null});
    checkCut=()=>{
      const current=read(session,1024**2,0o600n);
      assert.ok(current.equals(original));
      const saved=JSON.parse(current);
      assert.equal(saved.deploymentId,args[3]);
      const first=JSON.parse(read(path.join(reports,'active-deployment.jsonl'),16*1024**2).toString().split('\n',1)[0]);
      const record=readMaintenanceRecord(path.join(reports,'maintenance-images-'+saved.deploymentId+'.json'),inherited);
      assert.deepEqual(validateMaintenanceResume(saved,first,record,inherited),inherited);
    };
    checkCut();
    checkLock();
  }
  const runnerModule=await import(url(runner));
  assert.ok(!process.exitCode);
  checkLock();
  for(const name of verified)verify(name);
  if(command==='compose')runnerModule.releaseComposeResult();
  if(returning){
    checkCut();
    checkLock();
    runnerModule.releaseEnrolledReturn();
  }
  if(command==='installation-preflight'){
    assert.ok(read(planFile,8*1024**2,0o400n).equals(raw));
    assert.ok(!exists(session));
  }
  if(checkCut){checkCut();checkLock();}
  if(recovering){
    const enrolled=runnerModule.releaseInstallationResult();
    // The native transition owner compares its own observation against
    // this independently verified result. A digest can only veto the cut.
    const expectedCut=process.env.SABALAN_EXPECT_ENROLLED_CUT_SHA256;
    if(expectedCut!==undefined){
      assert.ok(command==='inspect-installation' && enrolled && digest.test(expectedCut));
      assert.equal(hash(JSON.stringify([enrolled.stagedFleetSha256,enrolled.completionHash,
        enrolled.recoveryReference])),expectedCut);
    }
  }
}
try{await run();}catch{
  console.error('Protected configuration requires the original verified operations files and deployment lock.');
  process.exitCode=1;
}
CONFIGURATION_OWNER_NODE
)

legacy_configuration_only() {
  [ "${configuration_owner_mode:-}" = legacy ] && configuration_owner legacy
}

installation_boundary() {
  [ -n "$installation_pin" ] && [ "$installation_hold" = 1 ] &&
    [ "$configuration_owner_mode" = legacy ] && [ "$CONFIGURATION_ACTIVE" = 0 ] &&
    [ "$MAINTENANCE_ACTIVE" = 1 ] && [ "$DB_LEASE_ACQUIRED" = 1 ] && [ "$BOOTSTRAP" = 0 ] &&
    prove_first_role_advisory && verify_public_maintenance && control heartbeat &&
    configuration_owner "$1" "$installation_pin" && prove_first_role_advisory && verify_public_maintenance
}

configuration_boundary() {
  if [ "${configuration_owner_mode}" = legacy ]; then
    # An enrollment change cannot opt the active session into a different owner.
    legacy_configuration_only
    return $?
  fi
  [ "${configuration_owner_mode}" = protected ] && [ "${CONFIGURATION_ACTIVE}" -eq 0 ] &&
    [ "${MAINTENANCE_ACTIVE}" -eq 1 ] && [ "${DB_LEASE_ACQUIRED}" -eq 1 ] &&
    [ "${BOOTSTRAP}" -eq 0 ] && prove_first_role_advisory && verify_public_maintenance &&
    control heartbeat && configuration_owner "$1" && prove_first_role_advisory &&
    verify_public_maintenance && control heartbeat
}

cleanup_configuration_snapshot() {
  if [ "${CONFIGURATION_ACTIVE}" -eq 1 ]; then
    if node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" cleanup "${REPO_ROOT}"; then
      CONFIGURATION_ACTIVE=0
    else
      echo "Verified release retained; protected configuration state requires inspection before another deployment." >&2
    fi
  fi
}

switch_to_previous_images() {
  scanner_journal="${REPO_ROOT}/.deploy-state/customer-allocation-rollback-${DEPLOYMENT_ID}.scanner.json"
  if [ -e "${scanner_journal}" ] || [ -L "${scanner_journal}" ]; then
    [ "${DB_LEASE_ACQUIRED}" -eq 1 ] && [ "${DEPLOYMENT_PHASE:-}" = ROLLBACK_STARTED ] || return 1
    run_original_owned_with_heartbeat node "${OPERATIONS_ROOT}/deploy/scripts/lib/customer-allocation-current-data.mjs" \
      stop-staged-scanner "${scanner_journal}" || return 1
  fi
  if [ "${CONFIGURATION_ACTIVE}" -eq 1 ]; then
    legacy_configuration_only || return 1
    node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" persist "${REPO_ROOT}" previous || return 1
    configuration_exports="$(node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" exports "${REPO_ROOT}" previous)" || return 1
    eval "${configuration_exports}"
  fi
  DEPLOYMENT_BACKEND_IMAGE="${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}"
  DEPLOYMENT_FRONTEND_IMAGE="${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}"
  select_application_topology "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" || return 1
  DEPLOYMENT_INQUIRY_IMAGE="${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}"
  DEPLOYMENT_NGINX_IMAGE="${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}"
  DEPLOYMENT_POSTGRES_IMAGE="${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}"
  DEPLOYMENT_CLAMAV_IMAGE="${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}"
  LEGACY_RELEASE_GRAPH=0
  [ -z "${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}" ] || LEGACY_RELEASE_GRAPH=1
  export DEPLOYMENT_BACKEND_IMAGE DEPLOYMENT_FRONTEND_IMAGE DEPLOYMENT_INQUIRY_IMAGE DEPLOYMENT_NGINX_IMAGE DEPLOYMENT_POSTGRES_IMAGE DEPLOYMENT_CLAMAV_IMAGE
  # Values are journaled before mutation and emitted only after strict hash/digest validation.
  rollback_runtime_exports="$(node scripts/performance-deployment-environment.mjs restore "${SESSION_HOST_PATH}")" || return 1
  eval "${rollback_runtime_exports}"
}

clamav_unit_name() { printf 'clamav-checkpoint-%s' "${DEPLOYMENT_ID}"; }

capture_clamav_checkpoint() {
  [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] || return 0
  compose stop -t 60 clamav || return 1
  clamav_container="$(compose ps -aq clamav)"
  [ "$(docker inspect --format '{{.State.Running}}' "${clamav_container}")" = false ] || return 1
  clamav_unit="${REPO_ROOT}/.deploy-state/$(clamav_unit_name)"
  mkdir -m 700 "${clamav_unit}"
  docker cp "${clamav_container}:/etc/clamav/." - >"${clamav_unit}/config.tar"
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    cp "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE}" "${clamav_unit}/incident-snapshot.json"
  else
    cp "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE}" "${clamav_unit}/rollback-proof.json"
  fi
  cp "${DEPLOYMENT_CLAMAV_READY_FILE}" "${clamav_unit}/target.json"
  cp "$(dirname "${DEPLOYMENT_CLAMAV_READY_FILE}")/target-bank.tar" "${clamav_unit}/target-bank.tar"
  docker cp "${clamav_unit}" "$(compose ps -aq backend):/app/recovery-coordination/"
  run_backend node scripts/clamav-checkpoint.mjs capture
}

restore_clamav_configuration() {
  [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] || return 0
  # deployment-rollback has already authenticated this unit against the decrypted checkpoint.
  # Never start the old scanner with the target bank or target configuration.
  clamav_config="${REPO_ROOT}/.deploy-state/$(clamav_unit_name)-restore.tar"
  docker cp "$(compose ps -aq backend):/app/recovery-coordination/$(clamav_unit_name)/config.tar" "${clamav_config}" || return 1
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" != incident-recovery ]; then
    DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE="${REPO_ROOT}/.deploy-state/$(clamav_unit_name)-rollback-proof.json"
    docker cp "$(compose ps -aq backend):/app/recovery-coordination/$(clamav_unit_name)/rollback-proof.json" "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE}" || return 1
    export DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE
  fi
  compose up --no-start --no-deps --no-build --pull never clamav || return 1
  docker cp -a - "$(compose ps -aq clamav):/etc/clamav/" <"${clamav_config}"
}

verify_clamav_repair_runtime() {
  [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] || return 0
  clamav_runtime_timeout=120
  if [ "${MUTATION_STARTED}" -eq 1 ] && [ "${DEPLOYMENT_PHASE:-}" != ROLLBACK_STARTED ]; then
    clamav_runtime_timeout="$(remaining_mutation_seconds)" || return 1
  fi
  if [ "${DEPLOYMENT_PHASE:-}" = ROLLBACK_STARTED ]; then
    timeout "${clamav_runtime_timeout}" node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" inspect-rollback "$(compose ps -q clamav)" "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE}" >"${DEPLOYMENT_REPORT_DIR_HOST}/clamav-runtime-${DEPLOYMENT_ID}.json"
  else
    installed_receipt="${REPO_ROOT}/.deploy-state/$(clamav_unit_name)/target.json"
    set -- inspect "$(compose ps -q clamav)"
    if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
      set -- inspect "$2" "${installed_receipt}" "${DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256}"
    fi
    timeout "${clamav_runtime_timeout}" node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" "$@" >"${DEPLOYMENT_REPORT_DIR_HOST}/clamav-runtime-${DEPLOYMENT_ID}.json"
  fi
}

refresh_performance_database_identity() {
  identity_name="performance-database-${DEPLOYMENT_ID}.json"
  if [ "${MUTATION_STARTED}" -eq 1 ]; then
    identity_remaining="$(remaining_mutation_seconds)" || return 1
    run_backend_timed "${identity_remaining}" node dist/scripts/deployment-performance-identity.js "/app/deployment-reports/${identity_name}"
  else
    run_backend node dist/scripts/deployment-performance-identity.js "/app/deployment-reports/${identity_name}" --before-migrations
  fi
  identity_path="${DEPLOYMENT_REPORT_DIR_HOST}/${identity_name}"
  PERFORMANCE_RELEASE_SCHEMA_HASH="$(node -e 'const v=require("fs").readFileSync(process.argv[1],"utf8");const h=JSON.parse(v).schemaHash;if(!/^[a-f0-9]{64}$/.test(h))process.exit(1);process.stdout.write(h)' "${identity_path}")"
  PERFORMANCE_RELEASE_POLICY_HASH="$(node -e 'const v=require("fs").readFileSync(process.argv[1],"utf8");const h=JSON.parse(v).policyHash;if(!/^[a-f0-9]{64}$/.test(h))process.exit(1);process.stdout.write(h)' "${identity_path}")"
  export PERFORMANCE_RELEASE_SCHEMA_HASH PERFORMANCE_RELEASE_POLICY_HASH
  # The first schema observation precedes the database lease. Complete its
  # protected runtime hash immediately after acquisition, before maintenance.
  if [ "$configuration_owner_mode" = protected ] && [ "$DB_LEASE_ACQUIRED" = 0 ]; then return 0; fi
  refresh_runtime_hash
}

refresh_runtime_hash() {
  if [ "$configuration_owner_mode" = protected ]; then
    PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH="$(configuration_render=hash compose config)" || return 1
    [ "${#PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH}" = 64 ] || return 1
    case "$PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH" in *[!0-9a-f]*) return 1 ;; esac
  else
    PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH="$(compose config | grep -v -e 'PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH:' -e 'PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH:' | node -e "const c=require('node:crypto');let b='';process.stdin.on('data',d=>b+=d);process.stdin.on('end',()=>process.stdout.write(c.createHash('sha256').update(b).digest('hex')))")"
  fi
  if [ -n "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ]; then
    PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH="$(preserved_clamav_guard infrastructure "${PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH}")" || return 1
  fi
  PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH="${PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH}"
  export PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH
}

finish_with_notification_result() {
  original_result="$1"
  DEPLOYMENT_RESULT="${original_result}"
  export DEPLOYMENT_RESULT
  if run_backend node dist/scripts/deployment-notify.js; then
    DEPLOYMENT_PHASE="${original_result}"
    export DEPLOYMENT_PHASE
  else
    DEPLOYMENT_PHASE="COMPLETED_WITH_NOTIFICATION_FAILURE"
    DEPLOYMENT_ORIGINAL_RESULT="${original_result}"
    export DEPLOYMENT_PHASE DEPLOYMENT_ORIGINAL_RESULT
  fi
  control finish
  FINISHED=1
}

host_backup_retention() {
  retention_stage="$1"
  case "${retention_stage}" in BEFORE_CHECKPOINT|AFTER_CHECKPOINT) ;; *) return 1;; esac
  run_backend node dist/scripts/deployment-retention-local.js export-holds "${retention_stage}" || return 1
  case "${DEPLOYMENT_REPORT_DIR_HOST}" in /*) retention_host_root="${DEPLOYMENT_REPORT_DIR_HOST}";; *) retention_host_root="${REPO_ROOT}/${DEPLOYMENT_REPORT_DIR_HOST#./}";; esac
  retention_name="remote-retention-${DEPLOYMENT_ID}-${retention_stage}.json"
  node "${OPERATIONS_ROOT}/deploy/scripts/backup-retention-host.mjs" "${ENV_FILE}" "${DEPLOYMENT_ID}" "${retention_stage}" "${retention_host_root}/${retention_name}" "${retention_host_root}/retention-holds-${DEPLOYMENT_ID}-${retention_stage}.json"
}

bind_host_backup_retention_receipt() {
  retention_stage="$1"
  case "${retention_stage}" in BEFORE_CHECKPOINT|AFTER_CHECKPOINT) ;; *) return 1;; esac
  case "${DEPLOYMENT_REPORT_DIR_HOST}" in /*) retention_host_root="${DEPLOYMENT_REPORT_DIR_HOST}";; *) retention_host_root="${REPO_ROOT}/${DEPLOYMENT_REPORT_DIR_HOST#./}";; esac
  retention_name="remote-retention-${DEPLOYMENT_ID}-${retention_stage}.json"
  DEPLOYMENT_REMOTE_RETENTION_RECEIPT="/app/deployment-reports/${retention_name}"
  DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256="$(node -e 'const fs=require("fs"),c=require("crypto"),p=process.argv[1];const a=fs.lstatSync(p,{bigint:true});if(!a.isFile()||a.uid!==0n||a.nlink!==1n||(a.mode&511n)!==256n||a.size>8388608n||fs.realpathSync(p)!==p)process.exit(1);const raw=fs.readFileSync(p),b=fs.lstatSync(p,{bigint:true});for(const k of ["dev","ino","size","mtimeNs","ctimeNs"])if(a[k]!==b[k])process.exit(1);process.stdout.write(c.createHash("sha256").update(raw).digest("hex"))' "${retention_host_root}/${retention_name}")" || return 1
  export DEPLOYMENT_REMOTE_RETENTION_RECEIPT DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256
}

capture_only_services() {
  ids=""
  retained_apps="$(application_services "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}")" || return 1
  set -- ${retained_apps} nginx postgres
  if [ "${LEGACY_RELEASE_GRAPH}" -eq 1 ]; then set -- "$@" clamav; fi
  for service in "$@"; do
    id="$(compose ps -a -q "${service}")"; [ -n "${id}" ] || return 1
    ids="${ids} ${id}"
  done
  docker inspect ${ids}
}

verify_capture_only_configuration() {
  [ "${CAPTURE_ONLY}" -eq 1 ] || return 0
  observed_control="$(docker image inspect "${DEPLOYMENT_TARGET_BACKEND_IMAGE}" | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" plan "${CAPTURE_ONLY_PLAN}" "${OPERATIONS_ROOT}")" || return 1
  [ "${observed_control}" = "${DEPLOYMENT_TARGET_BACKEND_IMAGE}" ] || return 1
  capture_only_services | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" verify "${CAPTURE_ONLY_SNAPSHOT}" "${ENV_FILE}"
}

complete_capture_only() {
  [ "${CAPTURE_ONLY}" -eq 1 ] && [ "${MUTATION_STARTED}" -eq 0 ] && [ "${BOOTSTRAP}" -eq 0 ] && [ "${DB_LEASE_ACQUIRED}" -eq 1 ] || return 1
  assert_native_runtime_closed || return 1
  switch_to_previous_images || return 1
  start_release_services 300 || return 1
  verify_capture_only_configuration || return 1
  capture_remaining_seconds 900 >/dev/null || return 1
  DEPLOYMENT_GATE_MODE=PREVIOUS_UNCHANGED run_backend node dist/scripts/deployment-gates.js || return 1
  verify_cheque_rollback_runtime || return 1
  capture_remaining_seconds 900 >/dev/null || return 1
  control maintenance-off || return 1
  MAINTENANCE_ACTIVE=0
  PUBLIC_TRAFFIC_OPEN=1
  capture_pause_seconds="$(node -e 'const n=process.hrtime.bigint()-BigInt(process.argv[1]);if(n<0n)process.exit(1);process.stdout.write(((n+999999999n)/1000000000n).toString())' "${capture_pause_started}")"
  finish_with_notification_result ABORTED || return 1
  capture_qualification_code=0
  node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" complete "${CAPTURE_ONLY_SNAPSHOT}" "${CAPTURE_ONLY_OUTPUT}" "${capture_pause_seconds}" || capture_qualification_code=$?
  cleanup_locks
  trap - EXIT INT TERM
  echo "Fresh COMPLETE checkpoint captured; unchanged release reopened. Pause ${capture_pause_seconds}s. No deployment mutation or publication occurred."
  return "${capture_qualification_code}"
}

recover_failure() {
  exit_code="$1"
  trap - EXIT INT TERM
  if [ "$installation_hold" = 1 ]; then
    # The old checkpoint cannot restore a newly enrolled registry. Do not
    # finish, persist previous, restart old carriers or clear the marker.
    verify_public_maintenance || control maintenance-on || true
    echo 'Biometric installation requires dedicated recovery. Preserve the journal and both recovery references.' >&2
    cleanup_locks
    exit 1
  fi
  echo "Deployment failed; entering deterministic recovery (exit ${exit_code})." >&2
  if [ "${SESSION_PREPARED}" -eq 1 ] && [ -e "${REPO_ROOT}/.deploy-state/erp-blue-green/ingress-transition.json" ]; then
    edge_recovery_transition="$(erp_edge_transition reconcile)" || {
      control maintenance-on || true
      echo 'ERP ingress authority is unproven. Retaining maintenance and the protected journal.' >&2
      cleanup_locks
      exit "${exit_code}"
    }
    case "${edge_recovery_transition}" in
      ADOPTION_PENDING) ERP_EDGE_ADOPTION_STARTED=1 ;;
      DETACH_PENDING) ERP_EDGE_TRANSITION=DETACH_PENDING ;;
      POSSIBLY_OPEN) PUBLIC_TRAFFIC_OPEN=1 ;;
    esac
  fi
  if [ "${ERP_EDGE_ADOPTION_STARTED}" -eq 1 ] && [ "${PUBLIC_TRAFFIC_OPEN}" -eq 0 ]; then
    # Restore the original direct ingress under its existing marker before
    # allowing the protected controller to run its ordinary release rollback.
    if ! control maintenance-on || ! verify_public_maintenance \
      || ! compose up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 60 nginx \
      || ! verify_public_maintenance || ! erp_edge_transition abort; then
      echo 'ERP edge adoption could not prove the protected rollback ingress. Maintenance remains active.' >&2
      cleanup_locks
      exit "${exit_code}"
    fi
  fi
  if [ "${SESSION_PREPARED}" -eq 1 ] && ! retire_sepidar_opening_credential; then
    echo 'The original Sepidar controller login has not been proven retired. Protected recovery is retained.' >&2
    cleanup_locks
    exit "${exit_code}"
  fi

  if [ "${SESSION_PREPARED}" -eq 0 ]; then
    if [ "${CONFIGURATION_ACTIVE}" -eq 1 ]; then
      legacy_configuration_only || exit 1
      node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" persist "${REPO_ROOT}" previous || exit 1
      node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" cleanup "${REPO_ROOT}" || exit 1
    fi
    cleanup_locks
    exit "${exit_code}"
  fi

  if [ "$(session_value purpose 2>/dev/null || true)" = first-database-role-cutover ]; then
    if [ -e "${SESSION_HOST_PATH%/*}/first-role-cutover-open-intent.json" ] \
      || [ -e "${SESSION_HOST_PATH%/*}/first-role-cutover-open-intent-${DEPLOYMENT_ID}.json" ]; then
      if [ "${FIRST_ROLE_RUNTIME_RESTRICTED}" -eq 1 ]; then
        control reclose-first-role-forward && verify_public_maintenance || true
      fi
      echo 'Public traffic may have opened. Preserve the first-role publication intent for its dedicated readback resume.' >&2
    elif [ "${MUTATION_STARTED}" -eq 1 ] && [ "${LEGACY_BACKEND_SIGNAL_PENDING}" -eq 0 ] && resume_first_role_rollback; then
      echo 'The first-role rollback restored and verified the previous release.' >&2
    elif [ "$(session_value phase 2>/dev/null || true)" = PREFLIGHT ] && [ "${MAINTENANCE_ACTIVE}" -eq 0 ] \
      && control cancel-preflight; then
      echo 'The first-role preflight was cancelled before maintenance.' >&2
    elif [ "${MUTATION_STARTED}" -eq 0 ] && resume_first_role_rollback; then
      echo 'The unchanged runtime passed gates and the first-role operation was aborted before mutation.' >&2
    else
      echo 'The first-role cutover retains its checkpoint, ownership journal and public boundary for controlled recovery.' >&2
    fi
    cleanup_locks
    exit "${exit_code}"
  fi

  # The DB transition commits before the host phase file and journal. Resolve
  # that crash window before allowing a restore of pre-publication data.
  if [ "${PUBLIC_TRAFFIC_OPEN}" -eq 0 ]; then
    cheque_publication="$(customer_cheque_interrupted_publication)" || cheque_publication=UNPROVEN
    case "${cheque_publication}" in
      POSSIBLE) PUBLIC_TRAFFIC_OPEN=1 ;;
      UNPUBLISHED) ;;
      *)
        control maintenance-on && verify_public_maintenance || true
        echo 'Cheque publication could not be excluded. Retaining maintenance and the deployment journal for recovery.' >&2
        cleanup_locks
        exit "${exit_code}" ;;
    esac
  fi

  if [ "${PUBLIC_TRAFFIC_OPEN}" -eq 1 ]; then
    echo "Traffic had opened after all gates; rollback is forbidden because new writes may exist. Returning to maintenance." >&2
    control maintenance-on || true
    MAINTENANCE_ACTIVE=1
    DEPLOYMENT_PHASE=RECOVERY_REQUIRED
    DEPLOYMENT_RESULT=RECOVERY_REQUIRED
    export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
    control finish || true
    run_backend node dist/scripts/deployment-notify.js || true
    cleanup_locks
    echo "The proven release is retained with all writes; maintenance remains active pending journal recovery." >&2
    exit "${exit_code}"
  fi

  if [ "${LEGACY_BACKEND_SIGNAL_PENDING}" -eq 1 ]; then
    control maintenance-on || true
    MAINTENANCE_ACTIVE=1
    DEPLOYMENT_PHASE=RECOVERY_REQUIRED
    DEPLOYMENT_RESULT=RECOVERY_REQUIRED
    export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
    control finish || true
    cleanup_locks
    echo 'Legacy shutdown was not proven; no automatic reopen or rollback is permitted.' >&2
    exit "${exit_code}"
  fi

  if [ "${CAPTURE_ONLY}" -eq 1 ] && [ "${MAINTENANCE_ACTIVE}" -eq 1 ] \
    && [ "${CAPTURE_MAINTENANCE_PROVEN}" -eq 0 ]; then
    control maintenance-on || true
    DEPLOYMENT_PHASE=RECOVERY_REQUIRED
    DEPLOYMENT_RESULT=RECOVERY_REQUIRED
    export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
    if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then control finish || true; fi
    cleanup_locks
    echo 'Capture maintenance boundary was not proven; no automatic reopen is permitted.' >&2
    exit "${exit_code}"
  fi

  if [ "${ROLLBACK_ALREADY_ATTEMPTED}" -eq 1 ]; then
    control maintenance-on || true
    DEPLOYMENT_PHASE=RECOVERY_REQUIRED
    DEPLOYMENT_RESULT=RECOVERY_REQUIRED
    export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
    control finish || true
    run_backend node dist/scripts/deployment-notify.js || true
    cleanup_locks
    echo "An interrupted rollback is never replayed blindly; maintenance remains active for controlled recovery." >&2
    exit "${exit_code}"
  fi

  if [ "${MUTATION_STARTED}" -eq 0 ]; then
    if [ "${DISPATCH_TRANSITION_REQUIRED}" -eq 1 ] && [ "${DISPATCH_TRANSITION_ATTESTED}" -eq 0 ]; then
      if [ "${MAINTENANCE_ACTIVE}" -eq 1 ] || [ "${DEPLOYMENT_PHASE:-}" = MAINTENANCE_REQUESTED ] \
        || [ "${DEPLOYMENT_PHASE:-}" = TRAFFIC_BLOCKED ] || [ "${DEPLOYMENT_PHASE:-}" = SERVICES_DRAINED ]; then
        control maintenance-on || true
        MAINTENANCE_ACTIVE=1
        DEPLOYMENT_PHASE=RECOVERY_REQUIRED
        DEPLOYMENT_RESULT=RECOVERY_REQUIRED
        export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
        if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then control finish || true; fi
        cleanup_locks
        echo 'Unattested legacy dispatch layer; maintenance remains active for protected recovery.' >&2
        exit "${exit_code}"
      fi
      # The old backend has never been recreated or stopped. Preserve it as-is.
      if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
        DEPLOYMENT_PHASE=ABORTED DEPLOYMENT_RESULT=ABORTED control finish || true
      else
        control cancel-preflight || true
      fi
      cleanup_locks
      echo 'Unattested dispatch transition aborted before maintenance; original backend remains running.' >&2
      exit "${exit_code}"
    fi
    if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
      incident_boundary="$(control incident-boundary-state)" || { cleanup_locks; exit "${exit_code}"; }
      if [ "${incident_boundary}" = PRE_MAINTENANCE ]; then
        # Cancel only this operation. Do not recreate nginx, start the scanner,
        # drain services or turn maintenance on to recover an untouched release.
        if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
          DEPLOYMENT_PHASE=ABORTED DEPLOYMENT_RESULT=ABORTED control finish || true
        else
          control cancel-preflight || true
        fi
        cleanup_locks
        echo 'Incident preparation failed before maintenance; the running original was left untouched.' >&2
        exit "${exit_code}"
      fi
      [ "${incident_boundary}" = PROTECTED ] || { cleanup_locks; exit "${exit_code}"; }
      control maintenance-on || true
      MAINTENANCE_ACTIVE=1
      # No original data is changed, but a known-degraded release cannot be
      # claimed healthy merely because the remote checkpoint failed.
      DEPLOYMENT_PHASE=RECOVERY_REQUIRED
      DEPLOYMENT_RESULT=RECOVERY_REQUIRED
      export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
      if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then control finish || true; fi
      run_backend node dist/scripts/deployment-notify.js || true
      cleanup_locks
      echo 'Incident preparation failed within maintenance; original data is retained and recovery remains required.' >&2
      exit "${exit_code}"
    fi
    control maintenance-on || true
    MAINTENANCE_ACTIVE=1
    switch_to_previous_images || exit 1
    if { [ "${NATIVE_RUNTIME_CLOSURE_REQUIRED}" -eq 0 ] || assert_native_runtime_closed; } \
      && start_release_services 300 \
      && verify_capture_only_configuration \
      && { [ "${CAPTURE_ONLY}" -eq 0 ] || capture_remaining_seconds 900 >/dev/null; } \
      && DEPLOYMENT_GATE_MODE=PREVIOUS_UNCHANGED run_backend node dist/scripts/deployment-gates.js \
      && verify_cheque_rollback_runtime \
      && { [ "${CAPTURE_ONLY}" -eq 0 ] || capture_remaining_seconds 900 >/dev/null; }; then
      if ! configuration_boundary unchanged || ! control maintenance-off; then
        DEPLOYMENT_PHASE=RECOVERY_REQUIRED; DEPLOYMENT_RESULT=RECOVERY_REQUIRED
        export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
        if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then control finish || true; fi
        cleanup_locks
        exit "${exit_code}"
      fi
      PUBLIC_TRAFFIC_OPEN=1
      MAINTENANCE_ACTIVE=0
      if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
        finish_with_notification_result ABORTED || true
      else
        control cancel-preflight || true
        DEPLOYMENT_RESULT=ABORTED run_backend node dist/scripts/deployment-notify.js || true
      fi
      cleanup_locks
      cleanup_configuration_snapshot
      echo "Deployment aborted before mutation; the unchanged previous release passed gates and was reopened." >&2
      exit "${exit_code}"
    fi
    DEPLOYMENT_PHASE=RECOVERY_REQUIRED
    DEPLOYMENT_RESULT=RECOVERY_REQUIRED
    export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
    if [ "${DB_LEASE_ACQUIRED}" -eq 1 ]; then
      control finish || true
    else
      echo "The preflight host journal is retained so the next invocation retries recovery before starting a new deployment." >&2
    fi
    run_backend node dist/scripts/deployment-notify.js || true
    cleanup_locks
    echo "The unchanged previous release did not pass mandatory gates; maintenance remains active." >&2
    exit "${exit_code}"
  fi

  echo "Mutation had started. Running the single permitted automatic rollback attempt." >&2
  if verify_database_role_pin \
    && drain_release_for_rollback \
    && {
      DEPLOYMENT_PHASE="ROLLBACK_STARTED"
      export DEPLOYMENT_PHASE
      if [ "${BOOTSTRAP}" -eq 1 ]; then control local-transition; else control transition; fi
    } \
    && verify_database_role_pin \
    && configuration_boundary record \
    && DEPLOYMENT_RESTORE_INQUIRY_MODE="${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" run_backend sh scripts/with-backend-control-ownership.sh node dist/scripts/deployment-rollback.js \
    && DEPLOYMENT_RESTORE_INQUIRY_MODE="${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" run_backend sh scripts/with-backend-control-ownership.sh node dist/scripts/deployment-finalize-recovery.js \
    && switch_to_previous_images; then
    restore_clamav_configuration || exit 1
    if start_release_services 300 \
      && verify_clamav_repair_runtime \
      && DEPLOYMENT_GATE_MODE=ROLLBACK run_backend node dist/scripts/deployment-gates.js; then
      referral_ready=1
      if [ "${FINANCIAL_EVIDENCE_REFERRAL_REQUIRED}" -eq 1 ]; then
        if ! run_backend node dist/scripts/reconcile-contract-financial-evidence.js \
          --refer-from="/app/deployment-reports/${FINANCIAL_EVIDENCE_DRY_RUN_REPORT}" \
          --output="/app/deployment-reports/${FINANCIAL_EVIDENCE_REFERRAL_REPORT}"; then
          referral_ready=0
          echo "Rollback succeeded, but durable financial-evidence referral failed; maintenance remains active." >&2
        fi
      fi
      if [ "${referral_ready}" -eq 1 ] && verify_cheque_rollback_runtime && configuration_boundary verify && control maintenance-off; then
        MAINTENANCE_ACTIVE=0
        finish_with_notification_result ROLLED_BACK || true
        cleanup_locks
        cleanup_configuration_snapshot
        echo "Automatic rollback completed and the verified previous release was reopened." >&2
        exit "${exit_code}"
      fi
    fi
  fi

  DEPLOYMENT_PHASE="RECOVERY_REQUIRED"
  DEPLOYMENT_RESULT="RECOVERY_REQUIRED"
  export DEPLOYMENT_PHASE DEPLOYMENT_RESULT
  if [ "${BOOTSTRAP}" -eq 1 ]; then
    control finish || true
  else
    control finish || true
  fi
  run_backend node dist/scripts/deployment-notify.js || true
  cleanup_locks
  echo "Automatic rollback could not be proven. Maintenance remains active; controlled recovery is required." >&2
  exit "${exit_code}"
}

# Terminal recovery branch before the recovery trap, chmod, lock creation,
# storage housekeeping or any generic resume. The live owner renews its own
# heartbeat first. This child must never take over, finish or release it.
installation_under_hold() {
  [ "$REPO_ROOT" = /opt/sabalanerp ] && [ "$DEPLOYMENT_MODE" = release ] &&
    [ "$MAINTENANCE_IMAGE_SELECTION" = 1 ] && [ -n "$MAINTENANCE_RECOVERY_ID" ] &&
    [ "$(id -u)" = 0 ] && [ -z "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-}" ] || return 1
  SESSION_HOST_PATH="$REPO_ROOT/reports/deploy/active-deployment-session.json"
  # Separate terminal action. Inspection failures never enter this branch.
  if [ "$installation_recovery" = reconcile-installation-pointer ]; then
    result="$(configuration_owner reconcile-installation-pointer "$pointer_approval")" || return 1
    [ "$result" = committed ] || return 1
    echo 'Generation-one pointer confirmed. Maintenance hold retained.'
    return 0
  fi
  # Never reinterpret a failed sealed inspection as a pre-seal interruption.
  observation="$(configuration_owner "$installation_recovery")" || return 1
  case "$installation_recovery" in
    inspect-early-installation)
      case "$observation" in no-registration|started-incomplete|storage-incomplete|stored-unsealed) ;; *) return 1 ;; esac ;;
    inspect-installation)
      case "$observation" in sealed-absent|published-pending|pointer-pending|pointer-evidence-pending|committed) ;; *) return 1 ;; esac ;;
    *) return 1 ;;
  esac
  printf 'Biometric installation observation: %s. Maintenance hold retained.\n' "$observation"
}
if [ -n "$installation_recovery" ]; then
  installation_under_hold || {
    echo 'Biometric installation state unconfirmed. Preserve maintenance and custody. Do not retry automatically.' >&2
    exit 1
  }
  exit 0
fi

trap 'recover_failure $?' EXIT
trap 'exit 130' INT TERM

for command in git docker awk curl df flock grep mkdir node python3 timeout; do require_command "${command}"; done

if [ ! -f "${ENV_FILE}" ]; then
  echo "Missing env file: ${ENV_FILE}" >&2
  exit 1
fi
if [ ! -d .git ]; then
  echo "Deployment must run in the production git clone." >&2
  exit 1
fi
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Working tree has local changes. Deployment stopped before any state change." >&2
  exit 1
fi
if [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-}" ]; then
  [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ] \
    && { [ "${PREBUILT_RELEASE}" -eq 0 ] || [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ]; } && [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 0 ] \
    && [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}" ] \
    && [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-}" ] || {
    echo 'QA_REHEARSAL_MODE_INVALID' >&2; exit 1;
  }
  COMPOSE_FILE="$(node "${OPERATIONS_ROOT}/deploy/scripts/qa-rehearsal-target.mjs" \
    "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE}" "${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256}" \
    "${REPO_ROOT}" "${ENV_FILE}")" || exit 1
  [ "${COMPOSE_FILE}" = docker-compose.rehearsal.yml ] || { echo 'QA_REHEARSAL_COMPOSE_INVALID' >&2; exit 1; }
fi
unset COMPOSE_PROFILES
# The QA recovery owner repeats the selector before the controller takes the
# host lock. These markers only select the baseline for that environment.
# The locked fallback still verifies the publication and support deadlines.
qa_edge_selector_baseline() {
  [ "${ERP_EDGE_ADOPTION}" -eq 1 ] && return 0
  [ -f "$1/adopted.json" ] && [ ! -L "$1/adopted.json" ] \
    && [ ! -e "$1/protected-detach.json" ] && [ ! -L "$1/protected-detach.json" ]
}
if [ "${COMPOSE_FILE}" = docker-compose.rehearsal.yml ] && [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ] \
  && [ "$(env_value DEPLOYMENT_APPLICATION_TOPOLOGY)" = erp-only ] \
  && qa_edge_selector_baseline "${REPO_ROOT}/.deploy-state/erp-blue-green"; then
  select_application_topology erp-only || exit 1
else
  select_application_topology legacy-inquiry || exit 1
fi
if [ "${SYSTEM_RECOVERY_BACKUP}" -eq 1 ] && [ "${COMPOSE_FILE}" = docker-compose.prod.yml ]; then
  export COMPOSE_PROJECT_NAME=sabalanerp
fi
if [ "${FIRST_ROLE_FORWARD}" -eq 1 ] || [ "${FIRST_ROLE_FORWARD_RESUME}" -eq 1 ] || [ "${FIRST_ROLE_ROLLBACK_RESUME}" -eq 1 ]; then
  [ "${COMPOSE_FILE}" = docker-compose.prod.yml ] && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] \
    && [ "${DEPLOYMENT_CLAMAV_OPERATION}" = repair ] && [ "${DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP:-false}" = false ] \
    && [ -z "${ALLOCATION_EVIDENCE_DIR}${SEPIDAR_OPENING_EVIDENCE_DIR}${SEPIDAR_OPENING_AUTHORITY_DIR}${SEPIDAR_OPENING_APPROVER_SHA256}${SEPIDAR_OPENING_QUALIFICATION_SHA256}${DEPLOYMENT_BIOMETRIC_PROVISIONING_FILE:-}" ] || {
      echo 'First-role cutover is a dedicated existing-release production operation.' >&2; exit 1;
    }
  export COMPOSE_PROJECT_NAME=sabalanerp
  ENV_FILE="$(realpath -- "${ENV_FILE}")" || exit 1
fi
DEPLOYMENT_SECRET_DIR="$(env_value DEPLOYMENT_SECRET_DIR)"
DEPLOYMENT_REMOTE_MOUNT_HOST="$(env_value DEPLOYMENT_REMOTE_MOUNT_HOST)"
DEPLOYMENT_REPORT_DIR_HOST="$(env_value DEPLOYMENT_REPORT_DIR_HOST)"
DEPLOYMENT_OWNER="$(env_value DEPLOYMENT_OWNER)"
[ -n "${DEPLOYMENT_SECRET_DIR}" ] && [ -n "${DEPLOYMENT_REMOTE_MOUNT_HOST}" ] && [ -n "${DEPLOYMENT_REPORT_DIR_HOST}" ] && [ -n "${DEPLOYMENT_OWNER}" ] || {
  echo "Deployment storage, report, secret, and owner settings are mandatory." >&2
  exit 1
}
secret_path="${DEPLOYMENT_SECRET_DIR}/local-rollback-key"
[ -f "${secret_path}" ] || { echo "Missing deployment secret file: ${secret_path}" >&2; exit 1; }
[ "$(wc -c < "${secret_path}" | tr -d ' ')" -ge 32 ] || { echo "Deployment secret ${secret_path} is too short." >&2; exit 1; }
public_key_path="${DEPLOYMENT_SECRET_DIR}/remote-recovery-public.pem"
[ -f "${public_key_path}" ] && grep -q 'BEGIN PUBLIC KEY' "${public_key_path}" || {
  echo "Missing or invalid off-server recovery public key: ${public_key_path}" >&2
  exit 1
}
protected_backend_role="$(protected_runtime_role)" || exit 1
if [ "${SYSTEM_RECOVERY_BACKUP}" -eq 0 ] && [ "${protected_backend_role}" = RESTRICTED ]; then
  node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" verify \
    "$(realpath -- "${ENV_FILE}")" "$(realpath -- "${DEPLOYMENT_SECRET_DIR}/system-recovery-owner-private.pem")"
fi
[ -d "${DEPLOYMENT_REMOTE_MOUNT_HOST}" ] && [ -r "${DEPLOYMENT_REMOTE_MOUNT_HOST}" ] && [ -w "${DEPLOYMENT_REMOTE_MOUNT_HOST}" ] || {
  echo "Independent remote checkpoint mount is unavailable: ${DEPLOYMENT_REMOTE_MOUNT_HOST}" >&2
  exit 1
}

# This host file is bind-mounted into nginx. A restrictive checkout or copy
# mode must never turn the intended public 503 boundary into nginx's 403 page.
chmod 0644 "${REPO_ROOT}/deploy/nginx/maintenance.html"

mkdir -p "${REPO_ROOT}/.deploy-state"
if [ "$NATIVE_EDGE" = 1 ]; then
  python3 -IB "$SCRIPT_DIR/erp_edge_refresh.py" inherited || exit 1
else
  exec 9>"${LOCK_FILE}"
  if ! flock -n 9; then
    echo "Another host deployment owns ${LOCK_FILE}; no state was changed." >&2
    exit 1
  fi
fi
node "${OPERATIONS_ROOT}/scripts/deployment-storage.mjs" --engine-idle "${REPO_ROOT}"
case "${DEPLOYMENT_REPORT_DIR_HOST}" in
  /*) SESSION_HOST_PATH="${DEPLOYMENT_REPORT_DIR_HOST}/active-deployment-session.json" ;;
  *) SESSION_HOST_PATH="${REPO_ROOT}/${DEPLOYMENT_REPORT_DIR_HOST#./}/active-deployment-session.json" ;;
esac
if [ "$NATIVE_EDGE" -eq 1 ]; then
  [ "$REPO_ROOT" = /opt/sabalanerp ] && [ "$COMPOSE_FILE" = docker-compose.prod.yml ] &&
    [ "$DEPLOYMENT_MODE" = release ] && [ "$MAINTENANCE_IMAGE_SELECTION" -eq 1 ] &&
    [ "$protected_backend_role" = RESTRICTED ] && [ ! -e "$SESSION_HOST_PATH" ] &&
    [ -z "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}" ] || exit 1
  if [ "$NATIVE_REFRESH" = 1 ]; then
    refresh_data="$(python3 -IB "$SCRIPT_DIR/erp_edge_refresh.py" check "$refresh_pin" "$PREBUILT_RELEASE_SHA256")" || exit 1
    read -r NATIVE_ROLLBACK_POSTGRES SABALAN_POSTGRES_SOCKET_GID edge_sha edge_commit edge_backend_image edge_frontend_image refresh_sha <<EOF
$refresh_data
EOF
    edge_stage="/var/lib/sabalan-blue-green/$edge_sha"
    refresh_stage="/var/lib/sabalan-blue-green/$refresh_sha"
    SABALAN_NATIVE_STORAGE_OPERATOR="$OPERATIONS_ROOT"
    SABALAN_NATIVE_STORAGE_COMMIT="$refresh_sha"
    [ "$OPERATIONS_ROOT" = "/var/lib/sabalan-blue-green/operator-$refresh_sha" ] &&
      [ "$(git -C "$OPERATIONS_ROOT" rev-parse HEAD)" = "$refresh_sha" ] && [ "$(git rev-parse HEAD)" = "$edge_commit" ] || exit 1
    export SABALAN_POSTGRES_SOCKET_GID
    NATIVE_CONTROL=1
    select_application_topology erp-only || exit 1
  else
    [ ! -e "$REPO_ROOT/.deploy-state/erp-blue-green" ] || exit 1
  fi
fi
ERP_EDGE_TRANSITION="$(erp_edge_transition reconcile)" || exit 1
if [ "${ERP_EDGE_TRANSITION}" = ADOPTION_PENDING ]; then ERP_EDGE_ADOPTION_STARTED=1; fi
if [ "${ERP_EDGE_ADOPTION}" -eq 1 ]; then
  enrollment="$(node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-adoption.mjs" verify "${REPO_ROOT}" "$(realpath -- "${ENV_FILE}")" \
    "${ERP_EDGE_QUALIFICATION}" "${ERP_EDGE_QUALIFICATION_SHA}" '-' '-')" || exit 1
  if [ "$NATIVE_EDGE" -eq 1 ]; then
    read -r NATIVE_ROLLBACK_POSTGRES SABALAN_POSTGRES_SOCKET_GID edge_sha edge_commit edge_backend_image edge_frontend_image <<EOF
$enrollment
EOF
    edge_stage="/var/lib/sabalan-blue-green/$edge_sha"
    SABALAN_NATIVE_STORAGE_OPERATOR="$OPERATIONS_ROOT"
    SABALAN_NATIVE_STORAGE_COMMIT="$edge_sha"
    [ "$OPERATIONS_ROOT" = "/var/lib/sabalan-blue-green/operator-$edge_sha" ] &&
      [ "$(git -C "$OPERATIONS_ROOT" rev-parse HEAD)" = "$edge_sha" ] && [ "$(git rev-parse HEAD)" = "$edge_commit" ] || exit 1
    export SABALAN_POSTGRES_SOCKET_GID
    NATIVE_CONTROL=1
    select_application_topology erp-only || exit 1
  fi
fi
if [ "${CAPTURE_ONLY}" -eq 0 ] && [ -f "${REPO_ROOT}/.deploy-state/erp-blue-green/adopted.json" ] \
  && [ ! -e "${REPO_ROOT}/.deploy-state/erp-blue-green/protected-detach.json" ]; then
  [ "${ERP_EDGE_ADOPTION}" -eq 0 ] && [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ] || {
    echo 'The serving ERP edge needs its ordinary protected image-selection fallback.' >&2
    exit 1
  }
  edge_fallback_env="$(node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-fallback.mjs" environment "${REPO_ROOT}")"
  eval "${edge_fallback_env}"
  if [ "$NATIVE_REFRESH" = 1 ]; then
    [ "$ERP_EDGE_FALLBACK" = 1 ] && [ "$ERP_EDGE_TRANSITION" = NONE ] || exit 1
    # Keep the existing edge and its history attached throughout the refresh.
    ERP_EDGE_FALLBACK=0
  fi
fi
if [ -n "${MAINTENANCE_RECOVERY_ID}" ] && [ ! -f "${SESSION_HOST_PATH}" ]; then
  echo 'The requested maintenance recovery session is unavailable.' >&2
  exit 1
fi
retire_sepidar_opening_credential || exit 1
if [ -e "${SYSTEM_RECOVERY_BACKUP_INTENT}" ] || [ -L "${SYSTEM_RECOVERY_BACKUP_INTENT}" ]; then
  echo 'An unresolved System Recovery backup owns the protected boundary. Preserve its intent and journal for controlled recovery.' >&2
  exit 1
fi
if [ "${FIRST_ROLE_ROLLBACK_RESUME}" -eq 1 ]; then
  trap 'cleanup_locks' EXIT
  [ -z "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}${ALLOCATION_EVIDENCE_DIR}${SEPIDAR_OPENING_EVIDENCE_DIR}" ] \
    && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] || exit 1
  if resume_first_role_rollback; then
    echo 'The exact previous release was verified on both origins and the first-role rollback was finalized.'
    exit 0
  fi
  echo 'First-role rollback was not finalized. The original ownership evidence is retained.' >&2
  exit 1
fi
if [ "${FIRST_ROLE_FORWARD_RESUME}" -eq 1 ]; then
  trap 'cleanup_locks' EXIT
  if resume_first_role_forward_publication; then
    echo 'The restricted database role was verified on both origins and first-role publication was finalized.'
    exit 0
  fi
  echo 'First-role publication was not finalized. The original ownership evidence is retained.' >&2
  exit 1
fi
node "${OPERATIONS_ROOT}/deploy/scripts/first-role-cutover-host-guard.mjs" "${SESSION_HOST_PATH}" || exit 1
if [ "${SYSTEM_RECOVERY_BACKUP}" -eq 1 ]; then
  # shellcheck source=deploy/scripts/system-recovery-backup-host.sh
  . "${SCRIPT_DIR}/system-recovery-backup-host.sh"
  run_system_recovery_backup
  exit 0
fi

configuration_owner_mode="$(configuration_owner status)" || exit 1
if [ -n "$installation_pin" ]; then
  [ "$configuration_owner_mode" = legacy ] && [ "$NATIVE_REFRESH" = 1 ] && [ "$NATIVE_CONTROL" = 1 ] &&
    [ "$DEPLOYMENT_MODE" = release ] && [ "$CAPTURE_ONLY" = 0 ] && [ "$MAINTENANCE_IMAGE_SELECTION" = 1 ] &&
    [ ! -e "$CONFIGURATION_STATE" ] && [ ! -L "$CONFIGURATION_STATE" ] &&
    [ ! -e "$SESSION_HOST_PATH" ] && [ ! -L "$SESSION_HOST_PATH" ] &&
    DEPLOYMENT_PHASE=PREFLIGHT configuration_owner installation-preflight "$installation_pin" || exit 1
fi
case "$configuration_owner_mode" in
  protected)
    [ "$NATIVE_CONTROL" = 1 ] && [ "$DEPLOYMENT_MODE" = release ] && [ "$CAPTURE_ONLY" -eq 0 ] &&
      [ ! -e "$CONFIGURATION_STATE" ] && [ ! -L "$CONFIGURATION_STATE" ] || exit 1 ;;
  legacy) ;;
  *) exit 1 ;;
esac

if [ -f "${SESSION_HOST_PATH}" ]; then
  [ "${FIRST_ROLE_FORWARD}" -eq 0 ] || { echo 'An earlier protected operation owns the deployment session.' >&2; exit 1; }
  maintenance_resume="$(node "${OPERATIONS_ROOT}/deploy/scripts/maintenance-image-selection.mjs" resume "${SESSION_HOST_PATH}" \
    "${MAINTENANCE_RECOVERY_ID}" "${MAINTENANCE_RECOVERY_PLAN_SHA256}")" || exit 1
  eval "${maintenance_resume}"
  preservation_resume="$(node "${OPERATIONS_ROOT}/deploy/scripts/preserved-clamav.mjs" resume "${SESSION_HOST_PATH}")" || exit 1
  eval "${preservation_resume}"
  preserved_clamav_guard identity || exit 1
  echo "An interrupted deployment journal was found; automatic recovery runs before any new deployment." >&2
  DEPLOYMENT_ID="$(session_value deploymentId)"
  verify_database_role_pin || exit 1
  DEPLOYMENT_RELEASE_ID="$(session_value releaseId)"
  DEPLOYMENT_TARGET_COMMIT="$(session_value targetCommit)"
  DEPLOYMENT_OWNER="$(session_value owner)"
  DEPLOYMENT_PHASE="$(session_value phase)"
  DEPLOYMENT_TARGET_BACKEND_IMAGE="$(session_value controlImage)"
  DEPLOYMENT_LEASE_TOKEN="$(session_value leaseToken)" || exit 1
  [ -n "${DEPLOYMENT_LEASE_TOKEN}" ] || { echo 'Interrupted deployment recovery lacks its journaled lease token.' >&2; exit 1; }
  export DEPLOYMENT_LEASE_TOKEN
  incident_operation="$(session_value clamavOperation)"
  if [ "${incident_operation}" = incident-recovery ]; then
    DEPLOYMENT_CLAMAV_OPERATION=incident-recovery
    DEPLOYMENT_CLAMAV_REPAIR=true
    DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256="$(session_value clamavIncidentSnapshotSha256)"
    export DEPLOYMENT_CLAMAV_OPERATION DEPLOYMENT_CLAMAV_REPAIR DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256
  fi
  DEPLOYMENT_PREVIOUS_BACKEND_IMAGE="$(session_value rollbackReleaseSet.backend)"
  DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE="$(session_value rollbackReleaseSet.frontend)"
  load_previous_application_topology || exit 1
  DEPLOYMENT_PREVIOUS_NGINX_IMAGE="$(session_value rollbackReleaseSet.nginx)"
  DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE="$(session_value rollbackReleaseSet.postgres)"
  DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE="$(session_value rollbackReleaseSet.clamav || [ "$?" -eq 2 ])"
  bootstrap_value="$(session_value bootstrap)"
  [ "${bootstrap_value}" = "true" ] && BOOTSTRAP=1 || BOOTSTRAP=0
  export DEPLOYMENT_ID DEPLOYMENT_RELEASE_ID DEPLOYMENT_TARGET_COMMIT DEPLOYMENT_OWNER DEPLOYMENT_PHASE DEPLOYMENT_TARGET_BACKEND_IMAGE
  export DEPLOYMENT_PREVIOUS_BACKEND_IMAGE DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE DEPLOYMENT_PREVIOUS_NGINX_IMAGE DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE
  if [ -f "${CONFIGURATION_STATE}" ]; then
    CONFIGURATION_ACTIVE=1
    legacy_configuration_only || exit 1
    configuration_traffic_state="$(node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" recovery-state "${REPO_ROOT}" "${DEPLOYMENT_ID}")"
    if [ "${DEPLOYMENT_PHASE}" = "TRAFFIC_OPENED" ] || [ "${configuration_traffic_state}" = "open" ]; then
      configuration_exports="$(node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" exports "${REPO_ROOT}")"
      eval "${configuration_exports}"
      SESSION_PREPARED=1
      PUBLIC_TRAFFIC_OPEN=1
      recover_failure 1
    fi
  fi
  if [ -d "${REPO_ROOT}/.deploy-state/$(clamav_unit_name)" ] || docker cp "$(compose ps -aq backend):/app/recovery-coordination/$(clamav_unit_name)/unit.json" "${REPO_ROOT}/.deploy-state/clamav-resume-unit.json" 2>/dev/null; then
    DEPLOYMENT_CLAMAV_REPAIR=true
    LEGACY_RELEASE_GRAPH=1
    export DEPLOYMENT_CLAMAV_REPAIR
  fi
  SESSION_PREPARED=1
  [ "${DEPLOYMENT_PHASE}" = "PREFLIGHT" ] || DB_LEASE_ACQUIRED=1
  if [ "${ERP_EDGE_TRANSITION}" = POSSIBLY_OPEN ]; then
    PUBLIC_TRAFFIC_OPEN=1
    recover_failure 1
  fi
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    # Establish the durable boundary before any ordinary resume path can
    # recreate/start the known-degraded release or acquire a new public state.
    case "${DEPLOYMENT_PHASE}" in
      PREFLIGHT|LEASE_ACQUIRED|MAINTENANCE_REQUESTED|TRAFFIC_BLOCKED|SERVICES_DRAINED|LOCAL_CHECKPOINT_VERIFIED|REMOTE_CHECKPOINT_VERIFIED)
        recover_failure 1
        ;;
    esac
  fi
  switch_to_previous_images || exit 1
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    retained_postgres="$(compose ps -q postgres)" || retained_postgres=
    if [ -z "${retained_postgres}" ] || [ "$(docker inspect --format '{{.Image}} {{.State.Running}}' "${retained_postgres}")" != "${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE} true" ]; then
      echo 'Interrupted ClamAV incident recovery requires the running retained PostgreSQL container and its recorded image. The recovery journal is retained.' >&2
      cleanup_locks
      trap - EXIT INT TERM
      exit 1
    fi
  else
    compose up -d --no-deps postgres
  fi
  try_acquire_advisory || { echo "Interrupted deployment recovery cannot acquire its PostgreSQL advisory lease." >&2; exit 1; }
  control maintenance-on
  MAINTENANCE_ACTIVE=1
  drain_release_for_rollback || {
    echo 'Interrupted deployment drain could not be proven; maintenance and the recovery journal are retained.' >&2
    cleanup_locks
    trap - EXIT INT TERM
    exit 1
  }
  case "${DEPLOYMENT_PHASE}" in
    PREFLIGHT|LEASE_ACQUIRED|MAINTENANCE_REQUESTED|TRAFFIC_BLOCKED|SERVICES_DRAINED|LOCAL_CHECKPOINT_VERIFIED|REMOTE_CHECKPOINT_VERIFIED)
      if [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ]; then
        dispatch_volume_transition attest || { echo 'Interrupted dispatch transition remains in maintenance.' >&2; exit 1; }
      fi
      if start_release_services 300 \
        && DEPLOYMENT_GATE_MODE=PREVIOUS_UNCHANGED run_backend node dist/scripts/deployment-gates.js \
        && verify_cheque_rollback_runtime; then
        configuration_boundary unchanged || exit 1
        control maintenance-off
        MAINTENANCE_ACTIVE=0
        if [ "${DEPLOYMENT_PHASE}" = "PREFLIGHT" ]; then control cancel-preflight; else DEPLOYMENT_PHASE=ABORTED control finish; fi
        DEPLOYMENT_RESULT=ABORTED run_backend node dist/scripts/deployment-notify.js || true
        cleanup_locks
        trap - EXIT INT TERM
        cleanup_configuration_snapshot
        echo "Interrupted pre-mutation deployment was aborted only after the previous release passed every unchanged-release gate." >&2
        exit 1
      fi
      echo "The interrupted deployment remains fail-closed because the previous release did not pass all gates." >&2
      cleanup_locks
      trap - EXIT INT TERM
      exit 1
      ;;
    TRAFFIC_OPENED)
      PUBLIC_TRAFFIC_OPEN=1
      recover_failure 1
      ;;
    ROLLBACK_STARTED|RECOVERY_REQUIRED)
      ROLLBACK_ALREADY_ATTEMPTED=1
      recover_failure 1
      ;;
    *)
      MUTATION_STARTED=1
      recover_failure 1
      ;;
  esac
fi

if [ "${PREBUILT_RELEASE}" -eq 1 ]; then
  # Original-session recovery above precedes any newly supplied content plan.
  # No selected runtime, source fetch, storage cleanup or build has begun.
  prebuilt_exports="$(verify_prebuilt_release)" || exit 1
  eval "${prebuilt_exports}"
  qualified_application_topology="${DEPLOYMENT_APPLICATION_TOPOLOGY}"
  # Resolve the currently running graph before using the candidate topology.
  select_application_topology legacy-inquiry || exit 1
  preserved_clamav_guard health || exit 1
fi

if [ -f "${CONFIGURATION_STATE}" ]; then
  echo "Unfinished configuration state exists without a deployment session; inspect and recover it before a new release." >&2
  exit 1
fi

# Refuse missing/reused operations credentials before fetching or building.
# Interrupted releases above retain their existing recovery path.
node "${OPERATIONS_ROOT}/deploy/scripts/backup-retention-host.mjs" --inspect "${ENV_FILE}"

# Keep the authenticated detach receipt usable before another ordinary release replaces Nginx.
if [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${ERP_EDGE_ADOPTION}" -eq 0 ] \
  && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] && [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 0 ] \
  && [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 0 ] \
  && { [ -e "${REPO_ROOT}/.deploy-state/erp-blue-green/protected-detach.json" ] \
    || [ -L "${REPO_ROOT}/.deploy-state/erp-blue-green/protected-detach.json" ]; }; then
  node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-epochs.mjs" "${REPO_ROOT}" "$(realpath -- "${ENV_FILE}")" "${SESSION_HOST_PATH}" || exit 1
fi

if [ "${DEPLOYMENT_MODE}" = "release" ] && [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${PREBUILT_RELEASE}" -eq 0 ] \
  && [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 0 ]; then
if [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 1 ]; then
  node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" offline-source-import "${OFFLINE_CLAMAV_MANIFEST}" "${OFFLINE_CLAMAV_MANIFEST_SHA256}" "${REPO_ROOT}" "${OPERATIONS_ROOT}"
else
if [ "${COMPOSE_FILE}" = docker-compose.rehearsal.yml ]; then
  echo 'Using the plan-pinned clean QA checkout; no remote source change.'
else
  echo "Fetching ${DEPLOY_REMOTE}/${DEPLOY_BRANCH} and requiring a fast-forward update..."
  git fetch --prune "${DEPLOY_REMOTE}"
  git checkout "${DEPLOY_BRANCH}"
  git pull --ff-only "${DEPLOY_REMOTE}" "${DEPLOY_BRANCH}"
  if [ -n "$(git ls-tree HEAD -- apps/sabalan-inquiry)" ]; then git submodule update --init --recursive; fi
fi
fi
fi

DEPLOYMENT_TARGET_COMMIT="$(git rev-parse HEAD)"
previous_backend_id="$(compose ps -q backend)" || exit 1
[ -n "${previous_backend_id}" ] || exit 1
DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY="$(observe_running_application_topology "${previous_backend_id}")" || exit 1

running_inquiry="$(docker ps -q --filter label=com.docker.compose.project=sabalanerp --filter label=com.docker.compose.service=inquiry)" || exit 1
DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE=""
if [ "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" = legacy-inquiry ]; then
  printf '%s\n' "${running_inquiry}" | grep -Eq '^[a-f0-9]{12,64}$' || exit 1
  [ "$(docker inspect --format '{{.State.Health.Status}}' "${running_inquiry}")" = healthy ] || exit 1
  DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE="$(docker inspect --format '{{.Image}}' "${running_inquiry}")" || exit 1
  printf '%s\n' "${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" | grep -Eq '^sha256:[a-f0-9]{64}$' || exit 1
else
  [ -z "${running_inquiry}" ] || { echo 'The ERP-only predecessor has an unexpected live Inquiry container.' >&2; exit 1; }
fi

if [ "${DEPLOYMENT_MODE}" = configuration ] || [ "${CAPTURE_ONLY}" -eq 1 ] || [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY="${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}"
else
  target_gitlink="$(git ls-tree "${DEPLOYMENT_TARGET_COMMIT}" -- apps/sabalan-inquiry)" || exit 1
  DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY=erp-only
  [ -z "${target_gitlink}" ] || DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY=legacy-inquiry
fi
if [ "${PREBUILT_RELEASE}" -eq 1 ] && [ "${qualified_application_topology}" != "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" ]; then
  echo 'The qualified images do not match the selected source topology.' >&2
  exit 1
fi
if [ "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" = erp-only ] && [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = legacy-inquiry ]; then
  echo 'The retired application may only be restarted by the original rollback journal.' >&2
  exit 1
fi
if [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = erp-only ] &&
  { [ -n "${ALLOCATION_EVIDENCE_DIR}" ] || [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ] || [ "${FIRST_ROLE_FORWARD}" -eq 1 ] || [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ]; }; then
  echo 'The dedicated legacy activation path cannot change the Inquiry topology.' >&2
  exit 1
fi
export DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY
select_application_topology "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" || exit 1
if [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = erp-only ] && [ "${DEPLOYMENT_MODE}" = release ] \
  && [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 0 ] \
  && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ]; then
  echo "ERP-only deployment requires the protected immutable image selection." >&2
  exit 1
fi

if [ "${DEPLOYMENT_MODE}" = "release" ] && [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${PREBUILT_RELEASE}" -eq 0 ] \
  && [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 0 ]; then
backend_repository="$(env_value DEPLOYMENT_BACKEND_IMAGE_REPOSITORY)"
frontend_repository="$(env_value DEPLOYMENT_FRONTEND_IMAGE_REPOSITORY)"
inquiry_repository="$(env_value DEPLOYMENT_INQUIRY_IMAGE_REPOSITORY)"
[ -n "${backend_repository}" ] && [ -n "${frontend_repository}" ] \
  && { [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = erp-only ] || [ -n "${inquiry_repository}" ]; } || {
  echo "Immutable image repositories are mandatory." >&2
  exit 1
}
fi

DEPLOYMENT_PREVIOUS_BACKEND_IMAGE="$(image_of_service backend)"
DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE="$(image_of_service frontend)"
DEPLOYMENT_PREVIOUS_NGINX_IMAGE="$(image_of_service nginx)"
if [ "$NATIVE_CONTROL" -eq 1 ]; then
  DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE="$NATIVE_ROLLBACK_POSTGRES"
  [ "$DEPLOYMENT_PREVIOUS_BACKEND_IMAGE" = "$edge_backend_image" ] &&
    [ "$DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE" = "$edge_frontend_image" ] &&
    [ "$DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY" = erp-only ] && [ "$DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY" = erp-only ] || exit 1
else
  DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE="$(image_of_service postgres)"
fi
previous_backend_id="$(compose ps -q backend)"
previous_upload_policy="$(docker inspect --format '{{index .Config.Labels "io.sabalan.release.upload-policy"}}' "${previous_backend_id}")"
case "${previous_upload_policy}" in
  no-malware-scan) ;;
  ''|'<no value>')
    LEGACY_RELEASE_GRAPH=1
    DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE="$(image_of_service clamav)"
    if [ "${DEPLOYMENT_CLAMAV_REPAIR}" != true ] && [ -z "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ]; then
      legacy_scanner_id="$(compose ps -q clamav)"
      [ "$(docker inspect --format '{{.State.Health.Status}}' "${legacy_scanner_id}")" = healthy ] || {
        echo 'The previous release cannot be qualified for rollback because its scanner is unhealthy.' >&2; exit 1;
      }
    fi
    if [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ] && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] \
      && { [ "${COMPOSE_FILE}" = docker-compose.prod.yml ] || [ -n "${ALLOCATION_EVIDENCE_DIR}" ] \
        || [ "${DEPLOYMENT_MAINTENANCE_UPLOAD_POLICY:-}" = no-malware-scan ]; } \
      && [ -z "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ]; then
      LEGACY_RELEASE_GRAPH=0
    fi
    ;;
  *) echo 'The previous release has an unknown upload policy.' >&2; exit 1 ;;
esac
export DEPLOYMENT_PREVIOUS_BACKEND_IMAGE DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE DEPLOYMENT_PREVIOUS_NGINX_IMAGE DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE

if [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  [ "${LEGACY_RELEASE_GRAPH}" -eq 0 ] && [ -n "${legacy_scanner_id:-}" ] && [ -z "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ] || {
    echo 'Customer allocation activation requires a scanner-free target and an exact running predecessor scanner.' >&2
    exit 1
  }
  allocation_predecessor="$(node "${ALLOCATION_RELEASE_SCRIPT}" observe-predecessor \
    "$(compose ps -q backend)" "$(compose ps -q frontend)" "$(compose ps -q inquiry)" \
    "${legacy_scanner_id}" "$(compose ps -q postgres)")" || exit 1
elif [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  allocation_predecessor="$(node "${ALLOCATION_RELEASE_SCRIPT}" observe-database \
    "$(compose ps -q backend)" "$(compose ps -q postgres)")" || exit 1
fi
if [ -n "${allocation_predecessor:-}" ]; then
  allocation_network="$(protected_compose_config | node "${ALLOCATION_RELEASE_SCRIPT}" prepare \
    "${allocation_predecessor}" "${ALLOCATION_AUTHORITY_DIR}" "${ALLOCATION_APPROVER_SHA256}")" || exit 1
fi

DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT="$(docker inspect "$(compose ps -q backend)" | node scripts/performance-deployment-environment.mjs capture)"
export DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT

if [ "${DEPLOYMENT_MODE}" = "configuration" ] || [ "${CAPTURE_ONLY}" -eq 1 ]; then
  existing_exports="$(capture_only_services | node "${OPERATIONS_ROOT}/scripts/deployment-existing-release.mjs")"
  eval "${existing_exports}"
fi
if [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  customer_allocation_predecessor="$(select_customer_allocation_predecessor)" || exit 1
  eval "${customer_allocation_predecessor}"
fi
if [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ]; then
  # PostgreSQL keeps 63 application_name bytes; sabalan-lock-deploy- uses 20.
  # Keep the full source commit in APP_COMMIT and the original session binding.
  DEPLOYMENT_RELEASE_ID="$(date -u +%Y%m%dT%H%M%SZ)-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(8).toString("hex"))')-${DEPLOYMENT_MODE}"
else
  DEPLOYMENT_RELEASE_ID="$(date -u +%Y%m%dT%H%M%SZ)-$(printf '%s' "${DEPLOYMENT_TARGET_COMMIT}" | cut -c1-12)-${DEPLOYMENT_MODE}"
fi
DEPLOYMENT_ID="deploy-${DEPLOYMENT_RELEASE_ID}"
APP_COMMIT="${DEPLOYMENT_TARGET_COMMIT}"
export DEPLOYMENT_TARGET_COMMIT DEPLOYMENT_RELEASE_ID DEPLOYMENT_ID DEPLOYMENT_OWNER APP_COMMIT
database_role_pin="$(database_role_pin_path)" || exit 1
if [ "$NATIVE_CONTROL" -eq 1 ]; then
  if [ "$NATIVE_REFRESH" = 1 ]; then
    protected_compose_config | python3 -IB "$SCRIPT_DIR/erp_edge_refresh.py" check "$refresh_pin" "$PREBUILT_RELEASE_SHA256" "$DEPLOYMENT_ID" "$previous_backend_id" || exit 1
  else
    protected_compose_config | native_release pin "$DEPLOYMENT_ID" "$previous_backend_id" || exit 1
  fi
else
  protected_compose_config | node "${OPERATIONS_ROOT}/deploy/scripts/protected-database-role-pin.mjs" pin \
    "${database_role_pin}" "${previous_backend_id}" "$(compose ps -q postgres)" || exit 1
fi
verify_allocation_promotion_allowed || exit 1
verify_cheque_promotion_allowed || exit 1
if [ "${DEPLOYMENT_MODE}" = "configuration" ] && [ "${FIRST_ROLE_FORWARD}" -eq 0 ]; then
  sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}"
fi

checkpoint_timeout="$(env_value DEPLOYMENT_CHECKPOINT_TIMEOUT_SECONDS)"
checkpoint_timeout="${checkpoint_timeout:-3600}"
case "${checkpoint_timeout}" in
  *[!0-9]*|'') echo "DEPLOYMENT_CHECKPOINT_TIMEOUT_SECONDS must be an integer." >&2; exit 1 ;;
esac
[ "${checkpoint_timeout}" -ge 600 ] && [ "${checkpoint_timeout}" -le 14400 ] || {
  echo "DEPLOYMENT_CHECKPOINT_TIMEOUT_SECONDS must be between 600 and 14400 seconds." >&2
  exit 1
}
if [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ]; then
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    shipment_cutover_required="$(env_value SHIPMENT_STATEMENT_CUTOVER_REQUIRED)"
    case "${shipment_cutover_required:-false}" in
      false) ;;
      *) echo 'ClamAV incident recovery requires SHIPMENT_STATEMENT_CUTOVER_REQUIRED=false.' >&2; exit 1 ;;
    esac
    [ "${DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP:-false}" = false ] || {
      echo 'ClamAV incident recovery requires an existing deployment schema.' >&2; exit 1
    }
    [ -f "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE:-}" ] || { echo 'A fresh degraded-instance snapshot is required before incident maintenance.' >&2; exit 1; }
    [ -z "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE:-}" ] || { echo 'Incident evidence must never be presented as a healthy rollback proof.' >&2; exit 1; }
    node "${OPERATIONS_ROOT}/scripts/clamav-incident-recovery.mjs" verify "$(compose ps -q clamav)" "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE}"
    DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256="$(node --input-type=module -e 'import {fileDigest} from "./scripts/clamav-release-readiness.mjs"; console.log(await fileDigest(process.argv[1]));' "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE}")"
    export DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256
  else
  [ -f "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE:-}" ] || { echo "A separately reviewed current rollback rehearsal proof is required before maintenance." >&2; exit 1; }
  mkdir -p "${DEPLOYMENT_REPORT_DIR_HOST}"
  node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" rollback-proof "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE}" "${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}"
  timeout 120 node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" inspect-rollback "$(compose ps -q clamav)" "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE}" >"${DEPLOYMENT_REPORT_DIR_HOST}/clamav-rollback-preflight-${DEPLOYMENT_ID}.json"
  DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_SHA256="$(node --input-type=module -e 'import {fileDigest} from "./scripts/clamav-release-readiness.mjs"; console.log(await fileDigest(process.argv[1]));' "${DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_FILE}")"
  export DEPLOYMENT_CLAMAV_ROLLBACK_PROOF_SHA256
  fi
  node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" scope "${DEPLOYMENT_CLAMAV_BASE_COMMIT:-}"
  [ -f "${DEPLOYMENT_CLAMAV_READY_FILE:-}" ] || { echo "A reviewed, current ClamAV staging receipt is required before maintenance." >&2; exit 1; }
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    # Reserve the full checkpoint and 900-second mutation bounds, plus time
    # for the protected drain, capture and retention outside the checkpoint job.
    incident_runway_seconds=$((checkpoint_timeout + 900 + 600))
    DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256="$(verify_incident_target "${DEPLOYMENT_CLAMAV_READY_FILE}" "${incident_runway_seconds}")"
    export DEPLOYMENT_CLAMAV_INCIDENT_RECEIPT_SHA256
  else
    node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" verify "${DEPLOYMENT_CLAMAV_READY_FILE}" "${DEPLOYMENT_CLAMAV_TARGET_IMAGE}"
  fi
  [ "$(docker image inspect --format '{{.Id}}' "${DEPLOYMENT_CLAMAV_TARGET_IMAGE}")" = "${DEPLOYMENT_CLAMAV_TARGET_IMAGE}" ] || {
    echo "The ClamAV target must be the locally available immutable image id from staging." >&2; exit 1;
  }
fi

if [ "${DEPLOYMENT_MODE}" = "release" ] && [ "${CAPTURE_ONLY}" -eq 0 ]; then
if [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  dispatch_volume_transition stage
  sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}"
  [ "$(select_customer_allocation_predecessor)" = "${customer_allocation_predecessor}" ] || exit 1
  DEPLOYMENT_NGINX_IMAGE="${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}"
  DEPLOYMENT_POSTGRES_IMAGE="${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}"
  DEPLOYMENT_CLAMAV_IMAGE=""
  export DEPLOYMENT_NGINX_IMAGE DEPLOYMENT_POSTGRES_IMAGE DEPLOYMENT_CLAMAV_IMAGE
  compose config --quiet
elif [ "${PREBUILT_RELEASE}" -eq 0 ]; then
backend_image_size="$(docker image inspect --format '{{.Size}}' "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}")"
frontend_image_size="$(docker image inspect --format '{{.Size}}' "${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}")"
inquiry_image_size=0
if [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = legacy-inquiry ]; then
  inquiry_image_size="$(docker image inspect --format '{{.Size}}' "${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}")" || exit 1
fi
docker_required_bytes=$((backend_image_size + frontend_image_size + inquiry_image_size + 1073741824))

# A failed cleanup or capacity proof leaves the current release serving users.
# The helper rechecks recovery/image references and holds the same host lock.
dispatch_volume_transition stage
sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" "${docker_required_bytes}" 0 "${COMPOSE_FILE}"
docker_root="$(docker info --format '{{.DockerRootDir}}')"
docker_available_kb="$(df -Pk "${docker_root}" | awk 'NR==2 {print $4}')"
docker_available_bytes=$((docker_available_kb * 1024))
[ "${docker_available_bytes}" -ge "${docker_required_bytes}" ] || {
  echo "Immutable image build needs ${docker_required_bytes} bytes but only ${docker_available_bytes} are safely available." >&2
  exit 1
}

DEPLOYMENT_BACKEND_IMAGE="${backend_repository}:${DEPLOYMENT_TARGET_COMMIT}"
DEPLOYMENT_FRONTEND_IMAGE="${frontend_repository}:${DEPLOYMENT_TARGET_COMMIT}"
DEPLOYMENT_INQUIRY_IMAGE=""
if [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = legacy-inquiry ]; then
  DEPLOYMENT_INQUIRY_IMAGE="${inquiry_repository}:${DEPLOYMENT_TARGET_COMMIT}"
fi
# Each built browser image owns its compiled Next/RSC/asset identity. It must
# survive later environment changes and never use a cross-tab version cookie.
DEPLOYMENT_BROWSER_BUILD_ID="erp_$(printf '%s' "${DEPLOYMENT_RELEASE_ID}" | tr '[:upper:]' '[:lower:]')"
export DEPLOYMENT_BROWSER_BUILD_ID
if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
  DEPLOYMENT_NGINX_IMAGE="${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}"
else
  DEPLOYMENT_NGINX_IMAGE="nginx:1.27-alpine"
fi
DEPLOYMENT_POSTGRES_IMAGE="${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}"
DEPLOYMENT_CLAMAV_IMAGE="${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}"
export DEPLOYMENT_BACKEND_IMAGE DEPLOYMENT_FRONTEND_IMAGE DEPLOYMENT_INQUIRY_IMAGE DEPLOYMENT_NGINX_IMAGE DEPLOYMENT_POSTGRES_IMAGE DEPLOYMENT_CLAMAV_IMAGE

PERFORMANCE_SOURCE_COMMIT="${DEPLOYMENT_TARGET_COMMIT}"
PERFORMANCE_SOURCE_HASH="$(node --input-type=module -e 'import { performanceSourceHash } from "./scripts/performance-source-identity.mjs"; console.log(await performanceSourceHash());')"
export PERFORMANCE_SOURCE_COMMIT PERFORMANCE_SOURCE_HASH
RECOVERY_POSTGRES_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "${DEPLOYMENT_POSTGRES_IMAGE}")"
case "${RECOVERY_POSTGRES_IMAGE_ID}" in sha256:????????????????????????????????????????????????????????????????) ;; *) exit 1;; esac
RECOVERY_POSTGRES_IMAGE="sabalanerp-recovery-postgres:${RECOVERY_POSTGRES_IMAGE_ID#sha256:}"
docker tag "${RECOVERY_POSTGRES_IMAGE_ID}" "${RECOVERY_POSTGRES_IMAGE}"
[ "$(docker image inspect --format '{{.Id}}' "${RECOVERY_POSTGRES_IMAGE}")" = "${RECOVERY_POSTGRES_IMAGE_ID}" ] || exit 1
export RECOVERY_POSTGRES_IMAGE RECOVERY_POSTGRES_IMAGE_ID
compose config --quiet
echo "Building immutable release ${DEPLOYMENT_RELEASE_ID} before maintenance..."
# Keep compiler heaps from competing with the live release on the production host.
# Unknown builder cache can belong to other projects or pending candidates.
# Only the owned storage preflight may retire artifacts; never globally prune.
target_apps="$(application_services "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}")" || exit 1
for release_service in ${target_apps}; do
  compose build "${release_service}"
done
DEPLOYMENT_BACKEND_IMAGE="$(docker image inspect --format '{{.Id}}' "${DEPLOYMENT_BACKEND_IMAGE}")"
DEPLOYMENT_FRONTEND_IMAGE="$(docker image inspect --format '{{.Id}}' "${DEPLOYMENT_FRONTEND_IMAGE}")"
if [ -n "${DEPLOYMENT_INQUIRY_IMAGE}" ]; then
  DEPLOYMENT_INQUIRY_IMAGE="$(docker image inspect --format '{{.Id}}' "${DEPLOYMENT_INQUIRY_IMAGE}")" || exit 1
fi
DEPLOYMENT_NGINX_IMAGE="$(docker image inspect --format '{{.Id}}' "${DEPLOYMENT_NGINX_IMAGE}")"
export DEPLOYMENT_BACKEND_IMAGE DEPLOYMENT_FRONTEND_IMAGE DEPLOYMENT_INQUIRY_IMAGE DEPLOYMENT_NGINX_IMAGE
set -- "${DEPLOYMENT_BACKEND_IMAGE}" "${DEPLOYMENT_FRONTEND_IMAGE}"
[ -z "${DEPLOYMENT_INQUIRY_IMAGE}" ] || set -- "$@" "${DEPLOYMENT_INQUIRY_IMAGE}"
for release_image do
  [ "$(docker image inspect --format '{{ index .Config.Labels "io.sabalan.performance.source-commit" }}' "${release_image}")" = "${PERFORMANCE_SOURCE_COMMIT}" ] || exit 1
  [ "$(docker image inspect --format '{{ index .Config.Labels "io.sabalan.performance.source-hash" }}' "${release_image}")" = "${PERFORMANCE_SOURCE_HASH}" ] || exit 1
done
# Re-measure actual capacity after every image export has finished.
# Insufficient space aborts while the current release still serves users.
docker_available_kb="$(df -Pk "${docker_root}" | awk 'NR==2 {print $4}')"
docker_available_bytes=$((docker_available_kb * 1024))
[ "${docker_available_bytes}" -ge "${docker_required_bytes}" ] || {
  echo "Post-build capacity needs ${docker_required_bytes} bytes but only ${docker_available_bytes} are safely available; current release remains active." >&2
  exit 1
}
# Recheck the checkpoint and restore reserve on both hosts with the images installed.
sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}" \
  "${DEPLOYMENT_BACKEND_IMAGE}" "${DEPLOYMENT_FRONTEND_IMAGE}" "${DEPLOYMENT_INQUIRY_IMAGE}"
DEPLOYMENT_TARGET_BACKEND_IMAGE="${DEPLOYMENT_BACKEND_IMAGE}"
export DEPLOYMENT_TARGET_BACKEND_IMAGE
PERFORMANCE_RELEASE_COMMIT="${DEPLOYMENT_TARGET_COMMIT}"
PERFORMANCE_RELEASE_SOURCE_HASH="${PERFORMANCE_SOURCE_HASH}"
PERFORMANCE_RELEASE_BACKEND_IMAGE="${DEPLOYMENT_BACKEND_IMAGE}"
PERFORMANCE_RELEASE_FRONTEND_IMAGE="${DEPLOYMENT_FRONTEND_IMAGE}"
PERFORMANCE_RELEASE_INQUIRY_IMAGE="${DEPLOYMENT_INQUIRY_IMAGE}"
export PERFORMANCE_RELEASE_COMMIT PERFORMANCE_RELEASE_SOURCE_HASH PERFORMANCE_RELEASE_BACKEND_IMAGE PERFORMANCE_RELEASE_FRONTEND_IMAGE PERFORMANCE_RELEASE_INQUIRY_IMAGE
else
  # All three immutable images are already imported and verified. Their bytes
  # are allocated before df measures availability; there is no build/import
  # workspace in this lane. The canonical data/checkpoint/restore reserve and
  # its 1 GiB margin remain fully enforced on both hosts by storage-preflight.
  docker_required_bytes=0
  dispatch_volume_transition stage
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    storageops="$(realpath -- "$SABALAN_NATIVE_STORAGE_OPERATOR")"
    [ "$(git -C "$storageops" rev-parse HEAD)" = "$SABALAN_NATIVE_STORAGE_COMMIT" ] &&
      [ -z "$(git -C "$storageops" status --porcelain)" ] || exit 1
    DEPLOYMENT_STORAGE_STAGE=native-backup sh "$storageops/deploy/scripts/storage-preflight.sh" "$ENV_FILE" "$REPO_ROOT" "$storageops" 0 0 "$COMPOSE_FILE"
  else
    sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" "${docker_required_bytes}" 0 "${COMPOSE_FILE}"
  fi
  # No fetch, tag, build or derived browser BUILD_ID can replace qualified bytes.
  prebuilt_exports="$(verify_prebuilt_release)" || exit 1
  eval "${prebuilt_exports}"
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    [ "$DEPLOYMENT_BACKEND_IMAGE" = "$edge_backend_image" ] && [ "$DEPLOYMENT_FRONTEND_IMAGE" = "$edge_frontend_image" ] || exit 1
  fi
  [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" ] || exit 1
  select_application_topology "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" || exit 1
  DEPLOYMENT_NGINX_IMAGE="${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}"
  DEPLOYMENT_POSTGRES_IMAGE="${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}"
  DEPLOYMENT_CLAMAV_IMAGE="${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}"
  export DEPLOYMENT_NGINX_IMAGE DEPLOYMENT_POSTGRES_IMAGE DEPLOYMENT_CLAMAV_IMAGE
  compose config --quiet
fi
elif [ "${CAPTURE_ONLY}" -eq 1 ]; then
  # Existing source checkout/app selections stay fixed. Only the separately
  # prebuilt, content-attested control image executes the canonical backup CLI.
  control_image="$(node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(!/^sha256:[a-f0-9]{64}$/.test(v.controlImage))process.exit(1);process.stdout.write(v.controlImage)' "${CAPTURE_ONLY_PLAN}")"
  DEPLOYMENT_TARGET_BACKEND_IMAGE="$(docker image inspect "${control_image}" | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" plan "${CAPTURE_ONLY_PLAN}" "${OPERATIONS_ROOT}")"
  export DEPLOYMENT_TARGET_BACKEND_IMAGE
  DEPLOYMENT_BACKEND_IMAGE="${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}"
  DEPLOYMENT_FRONTEND_IMAGE="${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}"
  DEPLOYMENT_INQUIRY_IMAGE="${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}"
  DEPLOYMENT_NGINX_IMAGE="${DEPLOYMENT_PREVIOUS_NGINX_IMAGE}"
  DEPLOYMENT_POSTGRES_IMAGE="${DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE}"
  DEPLOYMENT_CLAMAV_IMAGE="${DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE}"
  export DEPLOYMENT_BACKEND_IMAGE DEPLOYMENT_FRONTEND_IMAGE DEPLOYMENT_INQUIRY_IMAGE DEPLOYMENT_NGINX_IMAGE DEPLOYMENT_POSTGRES_IMAGE DEPLOYMENT_CLAMAV_IMAGE
elif [ "${FIRST_ROLE_FORWARD}" -eq 1 ]; then
  [ "${LEGACY_RELEASE_GRAPH}" -eq 0 ] || { echo 'First-role cutover requires the existing scanner-free release.' >&2; exit 1; }
  role_secret_dir="$(realpath -- "${DEPLOYMENT_SECRET_DIR}/first-database-role-cutover")" || exit 1
  role_details="$(node "${OPERATIONS_ROOT}/deploy/scripts/first-role-cutover-forward-host.mjs" \
    "${REPO_ROOT}" "${OPERATIONS_ROOT}" "${FIRST_ROLE_PLAN}" "${FIRST_ROLE_PLAN_SHA256}" "${ENV_FILE}" \
    "${REPO_ROOT}/$(runtime_compose_file)" "${role_secret_dir}" "${database_role_pin%.sha256}-restricted.sha256" \
    "$(compose ps -q backend)" "$(compose ps -q frontend)" "$(compose ps -q inquiry)" \
    "$(compose ps -q nginx)" "$(compose ps -q postgres)")" || exit 1
  read -r DEPLOYMENT_TARGET_BACKEND_IMAGE role_original_release role_original_browser DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX role_original_postgres <<EOF
${role_details}
EOF
  DEPLOYMENT_FIRST_ROLE_ROLLBACK_RELEASE_ID="${role_original_release}"
  DEPLOYMENT_FIRST_ROLE_ROLLBACK_BROWSER_BUILD_ID="${role_original_browser}"
  export DEPLOYMENT_TARGET_BACKEND_IMAGE DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX
  export DEPLOYMENT_FIRST_ROLE_ROLLBACK_RELEASE_ID DEPLOYMENT_FIRST_ROLE_ROLLBACK_BROWSER_BUILD_ID
  DEPLOYMENT_PREBUILT_BACKEND_EXECUTION_IMAGE="${DEPLOYMENT_TARGET_BACKEND_IMAGE}" \
    DEPLOYMENT_PREBUILT_FRONTEND_EXECUTION_IMAGE="${DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE}" \
    DEPLOYMENT_PREBUILT_INQUIRY_EXECUTION_IMAGE="${DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE}" \
    sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}"
else
  [ -n "${DEPLOYMENT_BIOMETRIC_PROVISIONING_FILE:-}" ] && [ -f "${DEPLOYMENT_BIOMETRIC_PROVISIONING_FILE}" ] || {
    echo "Configuration release requires a private biometric workstation provisioning file." >&2
    exit 1
  }
  legacy_configuration_only || exit 1
  docker inspect "$(compose ps -q backend)" | node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" prepare "${REPO_ROOT}" "${ENV_FILE}" "${DEPLOYMENT_BIOMETRIC_PROVISIONING_FILE}" "${DEPLOYMENT_ID}"
  CONFIGURATION_ACTIVE=1
  configuration_exports="$(node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" exports "${REPO_ROOT}")"
  eval "${configuration_exports}"
  DEPLOYMENT_TARGET_BACKEND_IMAGE="${DEPLOYMENT_BACKEND_IMAGE}"
  export DEPLOYMENT_TARGET_BACKEND_IMAGE
  compose config --quiet
  echo "Applying workstation configuration to the existing immutable release ${DEPLOYMENT_TARGET_COMMIT}; no source fetch or image build."
fi
if [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ]; then
  DEPLOYMENT_CLAMAV_IMAGE="${DEPLOYMENT_CLAMAV_TARGET_IMAGE}"
  export DEPLOYMENT_CLAMAV_IMAGE
fi
if [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ] \
  && [ "${LEGACY_RELEASE_GRAPH}" -eq 0 ] && [ -z "${DEPLOYMENT_PRESERVED_CLAMAV_BINDING_HEX:-}" ] \
  && [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 0 ]; then
  target_upload_policy="$(docker image inspect --format '{{index .Config.Labels "io.sabalan.release.upload-policy"}}' "${DEPLOYMENT_TARGET_BACKEND_IMAGE}")"
  [ "${target_upload_policy}" = no-malware-scan ] || {
    echo 'The candidate image does not attest to the scanner-free release graph.' >&2; exit 1;
  }
fi
if [ "${CAPTURE_ONLY}" -eq 1 ]; then
  [ "${DEPLOYMENT_MODE}" = "release" ] || { echo "Capture-only requires the canonical release control image." >&2; exit 1; }
  CAPTURE_ONLY_SNAPSHOT="${REPO_ROOT}/.deploy-state/capture-only-${DEPLOYMENT_ID}.json"
  CAPTURE_ONLY_OUTPUT="${REPO_ROOT}/.deploy-state/capture-only-${DEPLOYMENT_ID}.checkpoint.jsonl"
  capture_only_services | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" snapshot "${CAPTURE_ONLY_SNAPSHOT}" "${ENV_FILE}"
fi
node "${OPERATIONS_ROOT}/deploy/scripts/backup-retention-host.mjs" --inspect "${ENV_FILE}"
verify_database_role_pin || exit 1
[ "$(protected_runtime_role)" = "${protected_backend_role}" ] || exit 1
if [ "${FIRST_ROLE_FORWARD}" -eq 0 ]; then refresh_performance_database_identity; fi

if [ -n "${SEPIDAR_OPENING_EVIDENCE_DIR}${SEPIDAR_OPENING_AUTHORITY_DIR}${SEPIDAR_OPENING_APPROVER_SHA256}${SEPIDAR_OPENING_QUALIFICATION_SHA256}" ]; then
  [ "${DEPLOYMENT_MODE}" = release ] && [ "${BOOTSTRAP}" -eq 0 ] && [ "${CAPTURE_ONLY}" -eq 0 ] \
    && [ "${DEPLOYMENT_CLAMAV_REPAIR}" = false ] && [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 0 ] \
    && [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 0 ] && [ -z "${ALLOCATION_EVIDENCE_DIR}" ] \
    && [ -n "${SEPIDAR_OPENING_EVIDENCE_DIR}" ] \
    && { [ "${SEPIDAR_OPENING_SCOPE}" = approved-57-customers ] || [ -n "${SEPIDAR_OPENING_AUTHORITY_DIR}" ]; } \
    && [ "${SEPIDAR_OPENING_EVIDENCE_DIR}" != "${SEPIDAR_OPENING_AUTHORITY_DIR}" ] || {
      echo 'Sepidar opening requires its own ordinary protected release and private evidence and authority directories.' >&2
      exit 1
    }
  sepidar_opening_network="$(protected_compose_config | node "${SEPIDAR_OPENING_RELEASE_SCRIPT}" preflight \
    "${SEPIDAR_OPENING_EVIDENCE_DIR}" "${SEPIDAR_OPENING_AUTHORITY_DIR}" \
    "${SEPIDAR_OPENING_APPROVER_SHA256}" "${SEPIDAR_OPENING_QUALIFICATION_SHA256}" "${SEPIDAR_OPENING_SCOPE}")" || exit 1
  if [ "${SEPIDAR_OPENING_SCOPE}" = approved-57-customers ]; then
    node "${OPERATIONS_ROOT}/deploy/scripts/sepidar-party-effective-date-release.mjs" preflight \
      "$(realpath -- "${DEPLOYMENT_SECRET_DIR}")/sepidar-party-date-evidence" "${SEPIDAR_OPENING_EVIDENCE_DIR}" || exit 1
  fi
fi

if [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  allocation_request="$(node "${ALLOCATION_RELEASE_SCRIPT}" request "${allocation_predecessor}" "${DEPLOYMENT_TARGET_COMMIT}" \
    "${DEPLOYMENT_BACKEND_IMAGE}" "${DEPLOYMENT_FRONTEND_IMAGE}" "${DEPLOYMENT_INQUIRY_IMAGE}" "${DEPLOYMENT_ID}" "${DEPLOYMENT_RELEASE_ID}")" || exit 1
  node "${ALLOCATION_RELEASE_SCRIPT}" publish-request "${ALLOCATION_EVIDENCE_DIR}" "${allocation_request}" || exit 1
fi

prepare_cheque_admission || exit 1

node "${OPERATIONS_ROOT}/deploy/scripts/dispatch-volume-preflight.mjs" "${ENV_FILE}" "${COMPOSE_FILE}"
run_backend node dist/scripts/validate-production-environment.js
if [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ] \
  && [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 0 ] \
  && [ "${DEPLOYMENT_CLAMAV_OPERATION}" != incident-recovery ] \
  && [ "${DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP:-false}" != true ]; then
  # Plan inspection can succeed without authorizing the generic migration runner.
  # Preserve the producer status separately from its single JSON line under /bin/sh.
  {
    plan_status=0
    run_backend_timed 60 node dist/scripts/deployment-owned-migrations.js --verify-plan || plan_status=$?
    printf '\n%s\n' "$plan_status"
  } | node -e '
    try {
      const raw = require("node:fs").readFileSync(0);
      const [line] = raw.toString("utf8").split("\n", 1);
      const plan = JSON.parse(line);
      const {pending, protectedMigrationPlanVerified} = plan;
      if (!raw.equals(Buffer.from(JSON.stringify(plan) + "\n\n0\n")) ||
          protectedMigrationPlanVerified !== true || !Array.isArray(pending) ||
          pending.some(name => typeof name !== "string" || !/^\d{14}_[a-zA-Z0-9_]+$/.test(name)) ||
          new Set(pending).size !== pending.length) throw Error();
      if (pending.includes("20261228170000_sms_tracking")) {
        console.error("SMS tracking and its pending predecessors require dedicated Maintenance. The ordinary release cannot apply it.");
        process.exit(1);
      }
      // Older accounting plans carry releaseAdmission:false until checkpointing.
      const fields = Object.keys(plan).sort().join(",");
      const sha = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
      if (fields !== "pending,protectedMigrationPlanVerified" &&
          !(fields === "historySha256,pending,protectedMigrationPlanVerified,releaseAdmission,releaseSetSha256" &&
            plan.releaseAdmission === false && sha(plan.historySha256) && sha(plan.releaseSetSha256))) throw Error();
      console.log(line);
    } catch {
      console.error("Migration preflight failed or did not return one verified ordinary release plan.");
      process.exitCode = 1;
    }
  ' || exit 1
fi
if [ "${protected_backend_role}" = RESTRICTED ]; then
  run_backend node -e 'const fs=require("node:fs"),expected=process.env.SYSTEM_RECOVERY_POSTGRES_IMAGE_ID;const actual=JSON.parse(fs.readFileSync("/opt/recovery-postgres-root/identity.json","utf8"));if(!/^sha256:[a-f0-9]{64}$/.test(expected||"")||actual.imageId!==expected)process.exit(1)'
fi
if [ "${ERP_EDGE_FALLBACK:-0}" -eq 1 ]; then
  node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-fallback.mjs" prepare-carriers "${REPO_ROOT}" \
    "$(realpath -- "${ENV_FILE}")" "${SESSION_HOST_PATH}" || exit 1
fi

python3 "${OPERATIONS_ROOT}/deploy/scripts/legacy-backend-signal.py" --preflight \
  "${REPO_ROOT}/${COMPOSE_FILE}" "${ENV_FILE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" \
  "${REPO_ROOT}/.deploy-state/legacy-backend-drain-${DEPLOYMENT_ID}.json"

if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
  node "${OPERATIONS_ROOT}/scripts/clamav-incident-recovery.mjs" verify "$(compose ps -q clamav)" "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE}"
  incident_snapshot_digest="$(node --input-type=module -e 'import {fileDigest} from "./scripts/clamav-release-readiness.mjs"; console.log(await fileDigest(process.argv[1]));' "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_FILE}")"
  [ "${incident_snapshot_digest}" = "${DEPLOYMENT_CLAMAV_INCIDENT_SNAPSHOT_SHA256}" ] || { echo 'Incident snapshot changed during preparation.' >&2; exit 1; }
fi

if [ "${OFFLINE_CLAMAV_INCIDENT}" -eq 1 ]; then
  node "${OPERATIONS_ROOT}/scripts/clamav-release-readiness.mjs" offline-source-verify "${OFFLINE_CLAMAV_MANIFEST}" "${OFFLINE_CLAMAV_MANIFEST_SHA256}" "${REPO_ROOT}" "${OPERATIONS_ROOT}"
fi
if [ "${FIRST_ROLE_FORWARD}" -eq 1 ]; then
  run_backend_timed 60 node dist/scripts/deployment-owned-migrations.js --verify-current
  run_backend_timed 60 node -e '
    const expected = JSON.parse(Buffer.from(process.argv[1], "hex")).migrationSha256;
    import("/app/operations/deploy/scripts/customer-allocation-release.mjs").then(({ migrationCatalogSha256 }) => {
      if (migrationCatalogSha256("/app/prisma/migrations") !== expected) process.exitCode = 1;
    }).catch(() => { process.exitCode = 1; });
  ' "${DEPLOYMENT_FIRST_ROLE_CUTOVER_BINDING_HEX}"
elif [ "${CAPTURE_ONLY}" -eq 1 ]; then
  # The already healthy original PostgreSQL is a capture prerequisite. Compose
  # up could apply this operation's environment and replace its configuration.
  verify_capture_only_configuration
elif [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
  # Prove an existing usable schema and adopted Inquiry ledger while still open.
  compose exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
  run_backend_timed 60 node dist/scripts/deployment-owned-migrations.js --verify-current
  run_backend_timed 60 node -e '
    const path = require("node:path");
    const { verifyInquiryBaseline } = require("./dist/services/inquiryMigrationPlan.js");
    verifyInquiryBaseline(path.join(process.env.INQUIRY_RECOVERY_SOURCE_DIR || "/app/recovery-sources/inquiry", "inquiry.db"))
      .catch(error => { console.error(error.message); process.exitCode = 1; });
  '
else
  verify_database_role_pin || exit 1
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    verify_database_role_pin "$(compose ps -q backend)" || exit 1
  else
    compose up -d --no-deps postgres
  fi
fi
if [ "${PREBUILT_RELEASE}" -eq 1 ]; then
  prebuilt_exports="$(verify_prebuilt_release)" || exit 1
  eval "${prebuilt_exports}"
  [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" ] || exit 1
  select_application_topology "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" || exit 1
fi
if [ "${MAINTENANCE_IMAGE_SELECTION}" -eq 1 ]; then
  # Fsynced content identity survives interruption; journal/leases retain authority.
  maintenance_binding="$(verify_prebuilt_release bind)" || exit 1
  eval "${maintenance_binding}"
fi
if [ "${FIRST_ROLE_FORWARD}" -eq 1 ]; then
  control prepare-first-database-role-cutover
else
  DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION="${DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION:-}" control prepare
fi
SESSION_PREPARED=1
if [ "$configuration_owner_mode" = protected ]; then
  DEPLOYMENT_PHASE=PREFLIGHT configuration_owner prepared || exit 1
fi

if ! try_acquire_advisory; then
  [ "$NATIVE_CONTROL" -eq 0 ] && [ -z "$installation_pin" ] || exit 1
  [ "${FIRST_ROLE_FORWARD}" -eq 0 ] || { echo 'First-role cutover requires the PostgreSQL advisory lease before maintenance.' >&2; exit 1; }
  if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
    echo 'ClamAV incident recovery requires the advisory lease before maintenance.' >&2; exit 1
  fi
  echo "Database connections are saturated; entering journaled maintenance to drain the previous backend automatically." >&2
  if [ "${CAPTURE_ONLY}" -eq 1 ]; then capture_pause_started="$(node -e 'process.stdout.write(process.hrtime.bigint().toString())')"; DEPLOYMENT_CAPTURE_PAUSE_STARTED_NS="${capture_pause_started}"; export DEPLOYMENT_CAPTURE_PAUSE_STARTED_NS; fi
  enter_maintenance
  drain_current_services
  DRAINED_EARLY=1
  try_acquire_advisory || { echo "PostgreSQL advisory lease is still unavailable after the old backend drained." >&2; exit 1; }
fi

run_backend node dist/scripts/deployment-notify.js retry-blocker || retry_code=$?
retry_code="${retry_code:-0}"
[ "${retry_code}" -eq 0 ] || [ "${retry_code}" -eq 4 ] || exit "${retry_code}"

if [ -n "${DEPLOYMENT_PREMUTATION_MAINTENANCE_HANDOFF_SHA256:-}" ]; then
  [ "${DEPLOYMENT_MODE}" = release ] && [ "${DRAINED_EARLY}" -eq 0 ] || exit 1
  verify_public_maintenance || exit 1
  node "${OPERATIONS_ROOT}/deploy/scripts/premutation-maintenance-handoff.mjs" \
    "${DEPLOYMENT_PREMUTATION_MAINTENANCE_HANDOFF_SHA256}" --reconcile-before-lease || exit 1
fi

set +e
control acquire
acquire_code=$?
set -e
if [ "${acquire_code}" -eq 4 ]; then
  [ "$NATIVE_CONTROL" -eq 0 ] || exit 1
  [ -z "${DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION:-}" ] || {
    echo 'The established schema for protected cheque admission could not be proven.' >&2; exit 1;
  }
  [ "${FIRST_ROLE_FORWARD}" -eq 0 ] || { echo 'First-role cutover requires an existing protected database lease.' >&2; exit 1; }
  [ "${CAPTURE_ONLY}" -eq 0 ] || { echo "Capture-only requires an existing canonical DB lease schema; no bootstrap mutation is permitted." >&2; exit 1; }
  [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 0 ] || {
    echo 'Customer allocation rollback requires an existing canonical DB lease schema.' >&2; exit 1;
  }
  [ "${DEPLOYMENT_CLAMAV_OPERATION}" != incident-recovery ] || {
    echo 'ClamAV incident recovery requires an existing canonical DB lease schema.' >&2; exit 1
  }
  [ "$configuration_owner_mode" = legacy ] || exit 1
  BOOTSTRAP=1
  DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP=true
  export DEPLOYMENT_INITIAL_SCHEMA_BOOTSTRAP
  control bootstrap-enable
elif [ "${acquire_code}" -ne 0 ]; then
  exit "${acquire_code}"
fi
DB_LEASE_ACQUIRED=1
DEPLOYMENT_LEASE_TOKEN="$(session_value leaseToken)"
export DEPLOYMENT_LEASE_TOKEN
if [ "$configuration_owner_mode" = protected ]; then
  DEPLOYMENT_PHASE=LEASE_ACQUIRED
  export DEPLOYMENT_PHASE
  configuration_render=runtime verify_database_role_pin || exit 1
  refresh_runtime_hash || exit 1
fi

phase MAINTENANCE_REQUESTED
if [ "${DRAINED_EARLY}" -eq 0 ]; then
  if [ "${CAPTURE_ONLY}" -eq 1 ]; then capture_pause_started="$(node -e 'process.stdout.write(process.hrtime.bigint().toString())')"; DEPLOYMENT_CAPTURE_PAUSE_STARTED_NS="${capture_pause_started}"; export DEPLOYMENT_CAPTURE_PAUSE_STARTED_NS; fi
  enter_maintenance
fi
phase TRAFFIC_BLOCKED
if [ -n "$installation_pin" ]; then
  installation_hold=1
  [ "$DRAINED_EARLY" = 0 ] && [ "$NATIVE_REFRESH" = 1 ] && [ "$NATIVE_CONTROL" = 1 ] || exit 1
  installation_boundary installation-inventory || exit 1
fi
if [ "${DRAINED_EARLY}" -eq 0 ]; then drain_current_services; fi
phase SERVICES_DRAINED
if [ "$NATIVE_REFRESH" = 1 ]; then
  verify_public_maintenance && assert_original_legacy_still_stopped || exit 1
  native_release check-edge-quiet "$DEPLOYMENT_ID" "$ADVISORY_PID" <"$SESSION_HOST_PATH" || exit 1
  edge_checkpoint_script="$SCRIPT_DIR/erp-edge-fallback.mjs"
  edge_checkpoint_name="$(run_original_owned_with_heartbeat node "$SCRIPT_DIR/erp-edge-fallback.mjs" refresh-drained "$REPO_ROOT" "$(compose ps -q nginx)" "$SESSION_HOST_PATH")" || exit 1
  verify_public_maintenance && assert_original_legacy_still_stopped || exit 1
  native_release check-edge-quiet "$DEPLOYMENT_ID" "$ADVISORY_PID" <"$SESSION_HOST_PATH" || exit 1
fi
if [ "${ERP_EDGE_FALLBACK}" -eq 1 ]; then
  edge_checkpoint_script="${OPERATIONS_ROOT}/deploy/scripts/erp-edge-fallback.mjs"
  edge_checkpoint_name="$(run_original_owned_with_heartbeat node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-fallback.mjs" drained "${REPO_ROOT}" "$(compose ps -q nginx)" "$SESSION_HOST_PATH")" || exit 1
  erp_edge_transition begin-detach
  ERP_EDGE_TRANSITION=DETACH_PENDING
fi
if [ "${DEPLOYMENT_MODE}" = release ] && [ "${CAPTURE_ONLY}" -eq 0 ]; then
  verify_public_maintenance || exit 1
  control heartbeat || exit 1
  assert_original_legacy_still_stopped || exit 1
  dispatch_volume_transition attest || exit 1
  control heartbeat || exit 1
  assert_original_legacy_still_stopped || exit 1
fi
preserved_clamav_guard identity || exit 1
capture_clamav_checkpoint
if [ "$NATIVE_CONTROL" -eq 1 ]; then
  native_release check-edge-quiet "$DEPLOYMENT_ID" "$ADVISORY_PID" <"$SESSION_HOST_PATH" || exit 1
else
postgres_available_kb="$(compose exec -T postgres sh -c 'df -Pk "$PGDATA" | awk "NR==2 {print \$4}"')"
postgres_database_bytes="$(compose exec -T postgres sh -c 'psql -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT pg_database_size(current_database())"')"
postgres_required_bytes=$((postgres_database_bytes * 5 / 4 + 536870912))
postgres_available_bytes=$((postgres_available_kb * 1024))
[ "${postgres_available_bytes}" -ge "${postgres_required_bytes}" ] || {
  echo "PostgreSQL staging requires ${postgres_required_bytes} bytes but only ${postgres_available_bytes} are available." >&2
  exit 1
}
fi

assert_qa_remote_checkpoint_mount
run_original_owned_with_heartbeat host_backup_retention BEFORE_CHECKPOINT
bind_host_backup_retention_receipt BEFORE_CHECKPOINT
configuration_boundary record || exit 1
echo "Creating, decrypt-validating, uploading, and reading back the coordinated checkpoint..."

if [ "${CAPTURE_ONLY}" -eq 1 ]; then
  # Retain the original checkpoint owner; exceeding the qualification budget
  # never kills/adopts a live backup. Its actual pause is measured on reopen.
  LEGACY_BACKEND_SIGNAL_PENDING=1
  assert_original_legacy_still_stopped
  (umask 077; set -C; : > "${CAPTURE_ONLY_OUTPUT}")
  run_original_owned_with_heartbeat run_backend node dist/scripts/deployment-checkpoint.js > "${CAPTURE_ONLY_OUTPUT}"
  chmod 400 "${CAPTURE_ONLY_OUTPUT}"
else
  LEGACY_BACKEND_SIGNAL_PENDING=1
  assert_original_legacy_still_stopped
  DEPLOYMENT_INQUIRY_CHECKPOINT_TOPOLOGY="${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" \
    run_backend_timed_with_heartbeat "${checkpoint_timeout}" node dist/scripts/deployment-checkpoint.js
fi
assert_original_legacy_still_stopped
LEGACY_BACKEND_SIGNAL_PENDING=0
assert_qa_remote_checkpoint_mount
if [ "$NATIVE_REFRESH" = 1 ] || [ "$ERP_EDGE_FALLBACK" = 1 ]; then
  node "$edge_checkpoint_script" verify-checkpoint "$REPO_ROOT" "$(compose ps -q nginx)" "$SESSION_HOST_PATH" "$edge_checkpoint_name" || exit 1
fi
phase LOCAL_CHECKPOINT_VERIFIED
phase REMOTE_CHECKPOINT_VERIFIED
run_original_owned_with_heartbeat host_backup_retention AFTER_CHECKPOINT
bind_host_backup_retention_receipt AFTER_CHECKPOINT
run_original_owned_with_heartbeat run_backend node dist/scripts/deployment-retention-local.js apply AFTER_CHECKPOINT
if [ "${CAPTURE_ONLY}" -eq 1 ]; then
  LEGACY_BACKEND_SIGNAL_PENDING=1
  assert_original_legacy_still_stopped
  LEGACY_BACKEND_SIGNAL_PENDING=0
  complete_capture_only || exit 1
  exit 0
fi

if [ "${PREBUILT_RELEASE}" -eq 1 ]; then
  prebuilt_exports="$(verify_prebuilt_release)" || exit 1
  eval "${prebuilt_exports}"
  [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" ] || exit 1
  select_application_topology "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" || exit 1
fi
preserved_clamav_guard identity || exit 1
LEGACY_BACKEND_SIGNAL_PENDING=1
assert_original_legacy_still_stopped
LEGACY_BACKEND_SIGNAL_PENDING=0
assert_qa_remote_checkpoint_mount
verify_database_role_pin || exit 1
verify_allocation_promotion_allowed || exit 1
verify_cheque_promotion_allowed || exit 1
if [ "${FIRST_ROLE_FORWARD}" -eq 1 ]; then
  complete_first_role_forward || exit 1
  FINISHED=1
  cleanup_locks
  trap - EXIT INT TERM
  echo 'The restricted database role was verified on both origins and first-role publication was finalized.'
  exit 0
fi
if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
  # The original was stopped and freshly verified at capture. The target still
  # uses current time and DNS after the independently verified checkpoint.
  incident_capture_time="$(run_backend_timed 45 node scripts/clamav-checkpoint.mjs verify-incident-capture)" || exit 1
  case "${incident_capture_time}" in ''|*[!0-9]*) echo 'Invalid authenticated ClamAV capture time.' >&2; exit 1;; esac
  require_bound_incident_target "${REPO_ROOT}/.deploy-state/$(clamav_unit_name)/target.json" 900 "${incident_capture_time}"
fi
configuration_boundary verify || exit 1
if [ -n "$installation_pin" ]; then
  installation_hold=1
  installation_boundary installation-prepare || exit 1
fi
phase MUTATION_STARTED
MUTATION_STARTED=1
mutation_started_at="$(date +%s)"
if [ "$installation_hold" = 1 ]; then
  installation_boundary installation-stage || exit 1
  remaining_mutation_seconds >/dev/null || exit 1
  installation_boundary installation-initialize || exit 1
  remaining_mutation_seconds >/dev/null || exit 1
  # The legacy release has no enrollment-aware publication or rollback gates.
  echo 'Generation one bound. Dedicated enrollment handoff required under maintenance.' >&2
  exit 1
fi
if [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  verify_public_maintenance || exit 1
  control heartbeat || exit 1
  [ "$(select_customer_allocation_predecessor)" = "${customer_allocation_predecessor}" ] || exit 1
  remaining="$(remaining_mutation_seconds)" || exit 1
  run_backend_timed "${remaining}" node node_modules/prisma/build/index.js migrate status --schema prisma/schema.prisma
  remaining_mutation_seconds >/dev/null
  closed_manifest="$(run_original_owned_with_heartbeat run_customer_allocation_controller close \
    "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" "${CUSTOMER_ALLOCATION_CLOSE_MANIFEST_SHA256}")" || exit 1
  [ "${closed_manifest}" = "${CUSTOMER_ALLOCATION_CLOSE_MANIFEST_SHA256}" ] || {
    echo 'Customer allocation closure receipt did not match the active manifest.' >&2; exit 1;
  }
  remaining_mutation_seconds >/dev/null
  scanner_journal="${REPO_ROOT}/.deploy-state/customer-allocation-rollback-${DEPLOYMENT_ID}.scanner.json"
  node "${OPERATIONS_ROOT}/deploy/scripts/lib/customer-allocation-current-data.mjs" stage-scanner \
    "${scanner_journal}" "${CUSTOMER_ALLOCATION_RETAINED_SCANNER}" "${CUSTOMER_ALLOCATION_SCANNER_IMAGE}"
  DEPLOYMENT_CLAMAV_IMAGE="${CUSTOMER_ALLOCATION_SCANNER_IMAGE}"
  export DEPLOYMENT_CLAMAV_IMAGE
  LEGACY_RELEASE_GRAPH=1
fi
if [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ]; then
  remaining="$(remaining_mutation_seconds)" || exit 1
  run_backend_timed "${remaining}" node scripts/clamav-checkpoint.mjs activate
  DEPLOYMENT_CLAMAV_IMAGE="${DEPLOYMENT_CLAMAV_TARGET_IMAGE}"
  export DEPLOYMENT_CLAMAV_IMAGE
fi
if [ "${CONFIGURATION_ACTIVE}" -eq 1 ]; then
  legacy_configuration_only || exit 1
  node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" persist "${REPO_ROOT}"
fi

if [ "${DEPLOYMENT_CLAMAV_OPERATION}" = incident-recovery ]; then
  echo 'Retaining the verified application schemas and business data.'
  phase MIGRATIONS_APPLIED
else
echo "Applying migrations with a two-connection deployment identity..."
remaining="$(remaining_mutation_seconds)" || exit 1
if [ "${BOOTSTRAP}" -eq 1 ]; then
  # Install only the frozen historical prefix, then establish the owned DB
  # lease before either bridge migration. Never adopt unknown native receipts.
  run_backend_timed "${remaining}" sh scripts/with-backend-control-ownership.sh node dist/scripts/deployment-control.js bootstrap-migrate-baseline
  run_backend sh scripts/with-backend-control-ownership.sh node dist/scripts/deployment-control.js bootstrap-adopt >/dev/null
  BOOTSTRAP=0
  remaining="$(remaining_mutation_seconds)" || exit 1
fi
if [ "${CONFIGURATION_ACTIVE}" -eq 1 ]; then
  # Configuration uses the already-serving immutable image, which may predate
  # the bridge CLI. It must have no pending schema work; do not migrate it.
  run_backend_timed "${remaining}" node node_modules/prisma/build/index.js migrate status --schema prisma/schema.prisma
else
  # Reviewed bridge DDL and native Prisma history commit together. Unknown
  # pending strategies fail closed; there is no native/partial fallback.
  run_backend_timed "${remaining}" sh scripts/with-backend-control-ownership.sh node dist/scripts/deployment-owned-migrations.js
fi
phase MIGRATIONS_APPLIED
# Only a legacy target adopts SQLite while protected by this checkpoint.
# The retirement checkpoint archives existing bytes before ERP mutation.
if [ "${DEPLOYMENT_MODE}" = release ] && [ "${DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY}" = legacy-inquiry ]; then
  remaining="$(remaining_mutation_seconds)" || exit 1
  run_backend_timed "${remaining}" sh scripts/with-backend-control-ownership.sh node dist/scripts/deployment-inquiry.js
fi

shipment_cutover_required="$(env_value SHIPMENT_STATEMENT_CUTOVER_REQUIRED)"
shipment_cutover_required="${shipment_cutover_required:-false}"
case "${shipment_cutover_required}" in
  true|false) ;;
  *) echo "SHIPMENT_STATEMENT_CUTOVER_REQUIRED must be true or false." >&2; exit 1 ;;
esac
if [ "${shipment_cutover_required}" = "true" ]; then
  target_gate="$(env_value CUSTOMER_SHIPMENT_STATEMENTS_ENABLED)"
  [ "${target_gate}" = "true" ] || {
    echo "A required shipment-statement cutover needs CUSTOMER_SHIPMENT_STATEMENTS_ENABLED=true for the target release." >&2
    exit 1
  }
  cutover_input_host_dir="${DEPLOYMENT_REPORT_DIR_HOST%/}/shipment-statement-cutover/pending"
  cutover_input_container_dir="/app/deployment-reports/shipment-statement-cutover/pending"
  cutover_output_host_dir="${DEPLOYMENT_REPORT_DIR_HOST%/}/shipment-statement-cutover/${DEPLOYMENT_ID}"
  cutover_output_container_dir="/app/deployment-reports/shipment-statement-cutover/${DEPLOYMENT_ID}"
  cutover_evidence_input="${cutover_input_container_dir}/evidence.json"
  cutover_reviews_host="${cutover_input_host_dir}/legacy-pricing-reviews.json"
  cutover_reviews="${cutover_input_container_dir}/legacy-pricing-reviews.json"
  cutover_evidence="${cutover_output_container_dir}/evidence.json"
  cutover_artifacts="${cutover_output_container_dir}/artifacts"
  cutover_cohort_host="${cutover_output_host_dir}/artifacts/live-cohort.json"
  cutover_cohort="${cutover_artifacts}/live-cohort.json"
  cutover_cohort_approval_host="${cutover_output_host_dir}/artifacts/live-cohort-approval.json"
  cutover_manifest="${cutover_output_container_dir}/manifest.json"
  cutover_receipt="${cutover_output_container_dir}/receipt.json"
  [ -f "${cutover_input_host_dir}/evidence.json" ] || {
    echo "Required cutover evidence is missing under ${cutover_input_host_dir}." >&2
    exit 1
  }
  [ ! -e "${cutover_output_host_dir}" ] || {
    echo "A shipment-statement cutover output already exists for deployment ${DEPLOYMENT_ID}; refusing reuse." >&2
    exit 1
  }
  mkdir -p "${cutover_output_host_dir}"
  echo "Running the required Customer Shipment Statement cutover inside the owned maintenance boundary..."
  remaining="$(remaining_mutation_seconds)" || exit 1
  if [ -f "${cutover_reviews_host}" ]; then
    run_backend_timed_with_heartbeat "${remaining}" env \
      CUSTOMER_SHIPMENT_STATEMENTS_ENABLED=false \
      SHIPMENT_STATEMENT_RELEASE_ID="${DEPLOYMENT_RELEASE_ID}" \
      node dist-cutover/scripts/shipment-statement-cutover.js legacy \
        --evidence "${cutover_evidence_input}" --reviews "${cutover_reviews}" \
        --artifacts "${cutover_artifacts}" --out "${cutover_evidence}"
  else
    run_backend_timed_with_heartbeat "${remaining}" env \
      CUSTOMER_SHIPMENT_STATEMENTS_ENABLED=false \
      SHIPMENT_STATEMENT_RELEASE_ID="${DEPLOYMENT_RELEASE_ID}" \
      node dist-cutover/scripts/shipment-statement-cutover.js legacy \
        --evidence "${cutover_evidence_input}" --artifacts "${cutover_artifacts}" --out "${cutover_evidence}"
  fi
  remaining="$(remaining_mutation_seconds)" || exit 1
  run_backend_timed_with_heartbeat "${remaining}" env \
    CUSTOMER_SHIPMENT_STATEMENTS_ENABLED=false \
    SHIPMENT_STATEMENT_RELEASE_ID="${DEPLOYMENT_RELEASE_ID}" \
    node dist-cutover/scripts/shipment-statement-cutover.js cohort --out "${cutover_cohort}"
  echo "The exact drained cohort is ready at ${cutover_cohort_host}. Review it and create ${cutover_cohort_approval_host}."
  remaining="$(remaining_mutation_seconds)" || exit 1
  wait_for_cutover_approval "${cutover_cohort_approval_host}" "${remaining}"
  remaining="$(remaining_mutation_seconds)" || exit 1
  run_backend_timed_with_heartbeat "${remaining}" env \
    CUSTOMER_SHIPMENT_STATEMENTS_ENABLED=false \
    SHIPMENT_STATEMENT_RELEASE_ID="${DEPLOYMENT_RELEASE_ID}" \
    node dist-cutover/scripts/shipment-statement-cutover.js manifest \
      --evidence "${cutover_evidence}" --artifacts "${cutover_artifacts}" --out "${cutover_manifest}"
  remaining="$(remaining_mutation_seconds)" || exit 1
  run_backend_timed_with_heartbeat "${remaining}" env \
    CUSTOMER_SHIPMENT_STATEMENTS_ENABLED=false \
    SHIPMENT_STATEMENT_RELEASE_ID="${DEPLOYMENT_RELEASE_ID}" \
    node dist-cutover/scripts/shipment-statement-cutover.js activate \
      --manifest "${cutover_manifest}" --receipt "${cutover_receipt}"
fi

mkdir -p "${DEPLOYMENT_REPORT_DIR_HOST}"
audit_name="contract-product-graph-${DEPLOYMENT_ID}.json"
remaining="$(remaining_mutation_seconds)" || exit 1
run_backend_timed "${remaining}" node dist/scripts/dry-run-contract-product-graph-migration.js --output="/app/deployment-reports/${audit_name}"
onboarding_audit_name="hr-onboarding-retirement-${DEPLOYMENT_ID}.json"
remaining="$(remaining_mutation_seconds)" || exit 1
run_backend_timed "${remaining}" node dist/scripts/audit-hr-onboarding-task-retirement.js --output=/app/deployment-reports/${onboarding_audit_name}

remaining="$(remaining_mutation_seconds)" || exit 1
run_backend_timed "${remaining}" node dist/scripts/migrate-all-contract-product-graphs.js --apply --deployment-checkpoint

evidence_dry_run_name="contract-financial-evidence-dry-run-${DEPLOYMENT_ID}.json"
remaining="$(remaining_mutation_seconds)" || exit 1
if ! run_backend_timed "${remaining}" node dist/scripts/reconcile-contract-financial-evidence.js --deployment-checkpoint \
  --output="/app/deployment-reports/${evidence_dry_run_name}"; then
  evidence_referral_name="contract-financial-evidence-referrals-${DEPLOYMENT_ID}.json"
  FINANCIAL_EVIDENCE_REFERRAL_REQUIRED=1
  FINANCIAL_EVIDENCE_DRY_RUN_REPORT="${evidence_dry_run_name}"
  FINANCIAL_EVIDENCE_REFERRAL_REPORT="${evidence_referral_name}"
  echo "Unresolved financial evidence blocks deployment; durable referral runs after verified rollback." >&2
  exit 1
fi

evidence_apply_name="contract-financial-evidence-apply-${DEPLOYMENT_ID}.json"
remaining="$(remaining_mutation_seconds)" || exit 1
run_backend_timed "${remaining}" node dist/scripts/reconcile-contract-financial-evidence.js --apply --deployment-checkpoint \
  --output="/app/deployment-reports/${evidence_apply_name}"

if [ -n "${SEPIDAR_OPENING_EVIDENCE_DIR}" ]; then
  remaining_mutation_seconds >/dev/null || exit 1
  verify_public_maintenance || exit 1
  assert_original_legacy_still_stopped || exit 1
  assert_qa_remote_checkpoint_mount || exit 1
  control heartbeat || exit 1
  if [ "${SEPIDAR_OPENING_SCOPE}" = approved-57-customers ]; then
    date_receipt="$(run_original_owned_with_heartbeat run_backend node \
      /app/operations/deploy/scripts/sepidar-party-effective-date-release.mjs apply)" || exit 1
    [ "${date_receipt}" = 6f239f8a48343eead8986a90b616cec093520d9bf43d7f7c125be7a4d1c46cb3 ] || exit 1
    admission="$(run_original_owned_with_heartbeat run_sepidar_opening_controller activate)" || exit 1
    sepidar_opening_receipt="$(printf '%s\n' "${admission}" | node "${SEPIDAR_OPENING_RELEASE_SCRIPT}" \
      publish-accounting-admission "${SEPIDAR_OPENING_EVIDENCE_DIR}")" || exit 1
    unset admission
  else
    sepidar_opening_request="$(run_original_owned_with_heartbeat run_sepidar_opening_controller request)" || exit 1
    printf '%s\n' "${sepidar_opening_request}" | node "${SEPIDAR_OPENING_RELEASE_SCRIPT}" publish-request "${SEPIDAR_OPENING_EVIDENCE_DIR}" || exit 1
    unset sepidar_opening_request
    remaining="$(remaining_mutation_seconds)" || exit 1
    wait_for_cutover_approval "${SEPIDAR_OPENING_EVIDENCE_DIR}/decision.json" "${remaining}" "independently signed Sepidar opening decision" || exit 1
    remaining_mutation_seconds >/dev/null || exit 1
    verify_public_maintenance || exit 1
    assert_original_legacy_still_stopped || exit 1
    assert_qa_remote_checkpoint_mount || exit 1
    control heartbeat || exit 1
    sepidar_opening_receipt="$(run_original_owned_with_heartbeat run_sepidar_opening_controller activate)" || exit 1
  fi
  case "${sepidar_opening_receipt}" in
    ''|*[!a-f0-9]*) echo 'Sepidar opening enrollment receipt is invalid.' >&2; exit 1 ;;
  esac
  [ "${#sepidar_opening_receipt}" -eq 64 ] || exit 1
  remaining_mutation_seconds >/dev/null || exit 1
fi

if [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  remaining="$(remaining_mutation_seconds)" || exit 1
  echo "Waiting for an independent customer allocation decision for ${DEPLOYMENT_ID} under the verified maintenance boundary."
  wait_for_cutover_approval "${ALLOCATION_EVIDENCE_DIR}/decision.json" "${remaining}" "independently signed customer allocation decision" || exit 1
  remaining_mutation_seconds >/dev/null || exit 1
  verify_public_maintenance || exit 1
  assert_original_legacy_still_stopped || exit 1
  assert_qa_remote_checkpoint_mount || exit 1
  control heartbeat || exit 1
  # Stop the exact predecessor scanner without recreating or removing it.
  docker stop --time 60 "${legacy_scanner_id}" >/dev/null || exit 1
  remaining_mutation_seconds >/dev/null || exit 1
  DEPLOYMENT_CUSTOMER_ALLOCATION_MANIFEST_SHA256="$(run_original_owned_with_heartbeat run_customer_allocation_controller activate "${DEPLOYMENT_TARGET_BACKEND_IMAGE}")" || exit 1
  case "${DEPLOYMENT_CUSTOMER_ALLOCATION_MANIFEST_SHA256}" in
    ''|*[!a-f0-9]*) echo 'Customer allocation activation receipt is invalid.' >&2; exit 1 ;;
  esac
  [ "${#DEPLOYMENT_CUSTOMER_ALLOCATION_MANIFEST_SHA256}" -eq 64 ] || exit 1
  allocation_reference="$(customer_allocation_retention_path)" || exit 1
  node "${OPERATIONS_ROOT}/deploy/scripts/lib/customer-allocation-current-data.mjs" retain \
    "${ALLOCATION_EVIDENCE_DIR}" "${DEPLOYMENT_CUSTOMER_ALLOCATION_MANIFEST_SHA256}" "${allocation_reference}" || exit 1
fi
fi

if [ -n "${DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION:-}" ]; then
  remaining_mutation_seconds >/dev/null || exit 1
  verify_public_maintenance || exit 1
  assert_original_legacy_still_stopped || exit 1
  assert_qa_remote_checkpoint_mount || exit 1
  control heartbeat || exit 1
  DEPLOYMENT_CUSTOMER_CHEQUE_MUTATION_DEADLINE_MS="$(( (mutation_started_at + 900) * 1000 ))"
  export DEPLOYMENT_CUSTOMER_CHEQUE_MUTATION_DEADLINE_MS
  run_original_owned_with_heartbeat run_backend sh scripts/with-backend-control-ownership.sh \
    node dist/scripts/deployment-control.js admit-customer-cheques
  unset DEPLOYMENT_CUSTOMER_CHEQUE_MUTATION_DEADLINE_MS
  remaining_mutation_seconds >/dev/null || exit 1
fi

phase RELEASE_STARTED
refresh_performance_database_identity
remaining="$(remaining_mutation_seconds)" || exit 1
start_release_services "${remaining}"

if [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  allocation_runtime_address="$(node "${ALLOCATION_RELEASE_SCRIPT}" verify-started "${allocation_request}" "${allocation_predecessor}" \
    "$(compose ps -q backend)" "$(compose ps -q frontend)" "$(compose ps -q inquiry)" "${legacy_scanner_id}")" || exit 1
fi

remaining="$(remaining_mutation_seconds)" || exit 1
if [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  run_backend_timed "${remaining}" env "DEPLOYMENT_CUSTOMER_ALLOCATION_MANIFEST_SHA256=${DEPLOYMENT_CUSTOMER_ALLOCATION_MANIFEST_SHA256}" \
    "DEPLOYMENT_CUSTOMER_ALLOCATION_RUNTIME_ADDRESS=${allocation_runtime_address}" node dist/scripts/deployment-gates.js
else
  DEPLOYMENT_GATE_MODE=RELEASE run_backend_timed "${remaining}" node dist/scripts/deployment-gates.js
fi
if [ "${DEPLOYMENT_CLAMAV_REPAIR}" = true ] \
  || { [ "${DEPLOYMENT_MODE}" = configuration ] && [ "${LEGACY_RELEASE_GRAPH}" -eq 1 ]; } \
  || [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  remaining="$(remaining_mutation_seconds)" || exit 1
  timeout "${remaining}" docker compose --env-file "${ENV_FILE}" -f "$(runtime_compose_file)" exec -T backend sh -c '
    set -eu
    test "${HR_HIRING_ANTIVIRUS_COMMAND:-}" = "/app/scripts/hr-clamdscan.sh"
    command -v clamdscan >/dev/null
    test_file="/tmp/sabalanerp-antivirus-deployment-gate.txt"
    printf "Sabalan ERP antivirus deployment gate\n" > "${test_file}"
    "${HR_HIRING_ANTIVIRUS_COMMAND}" "${test_file}"
    rm -f "${test_file}"
  '
fi
remaining_mutation_seconds >/dev/null
verify_clamav_repair_runtime
remaining_mutation_seconds >/dev/null
if [ -n "${ALLOCATION_EVIDENCE_DIR}" ]; then
  checked_allocation_runtime_address="$(node "${ALLOCATION_RELEASE_SCRIPT}" verify-started "${allocation_request}" "${allocation_predecessor}" \
    "$(compose ps -q backend)" "$(compose ps -q frontend)" "$(compose ps -q inquiry)" "${legacy_scanner_id}")" || exit 1
  [ "${checked_allocation_runtime_address}" = "${allocation_runtime_address}" ] || exit 1
fi
verify_database_role_pin || exit 1
if [ -n "${DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION:-}" ]; then
  cheque_backend_id="$(compose ps -q backend)" || exit 1
  docker inspect --type container "${cheque_backend_id}" | node "${OPERATIONS_ROOT}/deploy/scripts/customer-cheque-release.mjs" verify-started \
    "${DEPLOYMENT_BACKEND_IMAGE}" "${DEPLOYMENT_TARGET_COMMIT}" "${DEPLOYMENT_RELEASE_ID}" || exit 1
fi
phase GATES_PASSED
if [ "$NATIVE_REFRESH" = 1 ]; then
  verify_public_maintenance && control heartbeat || exit 1
  python3 -IB "$SCRIPT_DIR/erp_edge_refresh.py" record "$refresh_pin" "$DEPLOYMENT_ID" "$ADVISORY_PID" || exit 1
  remaining_mutation_seconds >/dev/null || exit 1
fi
adopt_erp_edge_under_maintenance
if [ "${ERP_EDGE_FALLBACK}" -eq 1 ]; then
  node "${OPERATIONS_ROOT}/deploy/scripts/erp-edge-fallback.mjs" verify-detach "${REPO_ROOT}" "$(compose ps -q nginx)"
  erp_edge_transition ready
fi
if [ -n "${DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION:-}" ]; then
  verify_cheque_admission_readback || exit 1
  remaining_mutation_seconds >/dev/null || exit 1
fi
if [ "${CONFIGURATION_ACTIVE}" -eq 1 ]; then
  legacy_configuration_only || exit 1
  node "${OPERATIONS_ROOT}/scripts/deployment-biometric-configuration.mjs" mark-open "${REPO_ROOT}"
fi
configuration_boundary verify || exit 1
phase TRAFFIC_OPENED
PUBLIC_TRAFFIC_OPEN=1
control maintenance-off
MAINTENANCE_ACTIVE=0
finish_with_notification_result COMPLETED
FINISHED=1
trap 'cleanup_locks' EXIT
if [ "${ERP_EDGE_FALLBACK}" -eq 1 ] || [ "${ERP_EDGE_ADOPTION_STARTED}" -eq 1 ]; then
  erp_edge_transition reconcile >/dev/null || echo 'ERP ingress authority reconciliation is pending. The completed release is serving.' >&2
fi
cleanup_configuration_snapshot
if [ "${CUSTOMER_ALLOCATION_CURRENT_DATA_ROLLBACK}" -eq 1 ]; then
  allocation_reference="$(customer_allocation_retention_path)" && \
  node "${OPERATIONS_ROOT}/deploy/scripts/lib/customer-allocation-current-data.mjs" retire \
    "${allocation_reference}" "${CUSTOMER_ALLOCATION_CLOSE_MANIFEST_SHA256}" || \
    echo 'Closed allocation images remain protected pending reconciliation of their retention receipt.' >&2
fi
if [ "$NATIVE_CONTROL" -eq 0 ]; then
if [ "${DEPLOYMENT_MODE}" = release ] && [ "${DEPLOYMENT_APPLICATION_TOPOLOGY}" = erp-only ] \
  && [ "${COMPOSE_FILE}" = docker-compose.prod.yml ]; then
  DEPLOYMENT_STORAGE_STAGE=retire sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" \
    "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}" || echo "STORAGE_RETIREMENT_UNAVAILABLE" >&2
fi
DEPLOYMENT_STORAGE_STAGE=forecast sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}" || echo 'STORAGE_FORECAST_UNAVAILABLE' >&2
fi
cleanup_locks
trap - EXIT INT TERM
echo "Deployment ${DEPLOYMENT_ID} completed with verified local/remote checkpoints and all mandatory gates passed."
