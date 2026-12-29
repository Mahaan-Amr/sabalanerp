# Adding a biometric workstation while the backend runs

## Status

Local implementation only. No production admission, workstation acceptance or
change to shared launchers. A release without the live reader cannot serve the
registry. Install compatible readers and bindings across the entire rollback
set in an authorized protected release before enabling registration.

## Reader and operator

Keep the existing nonempty `BIOMETRIC_WORKSTATIONS_JSON` as the authoritative
base. Existing workstation requests never need the directory. For an unknown ID,
the gateway loads `workstations.json` from `BIOMETRIC_WORKSTATION_REGISTRY_DIR`
when configured. A missing entry cannot receive commands. A broken registry
blocks additional identities while existing environment identities keep working.
The same lookup verifies results, including commands issued before an addition.

For isolated tests, use a dedicated absolute directory owned by the service UID
with mode 0700 on Linux. Give the reader a read-only mount of the entire
directory so that atomic file replacement is visible. The private operator
process uses the same UID, base configuration and writable directory. Never use
the uploads directory, a shared drive or a source checkout for this store.

The development CLI requires NODE_ENV=development and no release or API build ID. It accepts one decrypted installer JSON object via a private
stdin pipe. The CMS envelope must be opened by its intended recipient. Confirm
the workstation ID and transport key ID independently. Never put secrets in
arguments, console history, logs or chat. Example invocation in a test harness
which supplies stdin separately for each run:

```sh
node dist/scripts/registerBiometricWorkstation.js check ACCOUNTING-TEST
node dist/scripts/registerBiometricWorkstation.js add ACCOUNTING-TEST
```

Check validates without writing. Add repeats validation under an exclusive
directory lock and publishes a complete private file by rename. It cannot
replace a registered ID or reuse an existing key. This flow accepts the
installer's single active transport key. It does not rotate or revoke keys.
After interruption inspect the current record and lock before retrying.
An error after rename may mean the addition was already published.

## Controller integration required before activation

- Pin the registryModules and registryServices closure from prebuilt-release-plan.mjs
  in the original operations bundle. Keep the independent issuer validator off
  the application host. Never load code from an operator-selected path.
- Use withVerifiedBiometricCompose(request, work) from
  biometric-registry-controller.mjs inside the authenticated Node process.
  Only the protected owner may pass its frozen overlay as the final private
  Compose input after docker-compose.prod.yml and native overrides. Keep the
  same pinned inputs for rendering and recreation, with a separate approval
  for each action. The base Compose file stays inactive.
  erpApiCompose copies the verified whole-directory bind into each API and
  assertServingContext checks the binding in launch and recovery paths.
  The private Linux host directory /var/lib/sabalanerp/biometric-registry maps
  to /run/sabalan-biometric-registry with rprivate propagation. Provision the
  real directory 0700, files 0600, under protected ancestors, with no ACLs,
  submounts or aliases. Use the same UID for operator and readers. Only the
  isolated host operator gets write access. Exclude workers and QA fixtures.
- In carrier verification and switch/rollback preflight and final gates call
  verifyBiometricFleet(registry, registry.parseRegistryBase(baseJson), expectedIds, rows).
  Supply the pinned base from protected configuration, including PC02 and every
  other identity and historical transport key. Supply all full container IDs
  from the release inventory and fresh inspect rows for active, candidate and
  retained APIs. Separately attest reader support from immutable image identity,
  effective UID and mount access. Refuse missing or incompatible rollback slots.
  Preserve the store across slot replacement and retirement. Reject changes
  through deploy.sh legacy configuration mode and deployment-biometric-configuration.mjs
  while enabled. Keep base JSON unchanged. Change the mount setting only through
  protected configuration rollout. No direct environment patch or dual writer.

### Carrier admission contract

The controller implements lease.verifyBiometricAdmission() by authenticating
the independent decision and its bound encrypted backup, full independent
readback, restore readiness, base identity, reader images and target under the
current lease. Return only verified claims, never caller-provided JSON.
The format is sabalan-biometric-carriers/v1 with target production, releaseId,
operationId, recoveryReference, expiresAt (Unix milliseconds), images (immutable
sha256 IDs for backend and all allowed APIs), and lowercase SHA-256 receipt
digests encryptedBackup, independentReadback, restore and independentAdmission.
The adapter owns authenticity and revocation. A digest alone proves neither.

The wrapper checks the existing fleet and committed readbacks before work.
Only a separate first-installation controller under closed maintenance could
start with a null reference and an absent file. It would have to stage all
approved carriers and complete initialize inside that scope using the owning
lease. The Compose callback below rejects that case.
lease.currentBiometricReference() must read
the durable committed reference after work. The wrapper checks the whole fleet
and both readbacks again before returning. A missing or corrupt existing file
needs protected restore before this scope. Never reopen traffic on failure.

### Protected Compose callback

Call withVerifiedBiometricCompose directly inside the verified host bootstrap,
outside any other admission scope. Pass repository, sessionPath, deploymentId,
releaseId, targetCommit, phase, command, action and composeAction. Use action
verify. The callback receives only two async functions. Invoke
overlay(image, baseJson) once with the rendered backend image and base
environment to obtain the frozen binding. Await assertOwnership immediately
before invoking Compose and after completion. Keep all rendering in memory.
Do not return or log the merged
configuration. Never launch a detached command. The caller must enforce which
command runs and verify the fully merged graph, including control service
isolation. This helper does not run Compose.

Alignment with composeUnderLease in e5f6e09a requires the following exact
combinations. Each action needs its own signed composeAction, including
config and hash when they render the same image. The selected image must
equal DEPLOYMENT_BACKEND_IMAGE. Old means session.rollbackReleaseSet.backend
and candidate means session.controlImage.

| Phase | command | composeAction | direction and image |
| --- | --- | --- | --- |
| LEASE_ACQUIRED | unchanged | config, hash | unchanged for old, otherwise release for candidate |
| LEASE_ACQUIRED | unchanged | rollback | unchanged, old |
| MAINTENANCE_REQUESTED, TRAFFIC_BLOCKED, SERVICES_DRAINED, LOCAL_CHECKPOINT_VERIFIED, REMOTE_CHECKPOINT_VERIFIED | unchanged | config, rollback | unchanged, old |
| RELEASE_STARTED | verify | config, hash, create | release, candidate |
| ROLLBACK_STARTED | verify | config, rollback | rollback, old |

Unchanged requires no mutation history and at most one protected receipt.
Release requires one receipt and rollback after mutation requires both,
preserving the current generation. GATES_PASSED grants no Compose action.
Config and hash preserve the standalone backend ID and image. Create and
rollback must produce a new, healthy, running standalone backend with the
selected image. Retained API IDs and images stay pinned. Every running
carrier must expose the same directory and member inodes under a read-only
mount before and after the callback.
Recheck the original lease, file lock and journals through completion.

Each configuration_compose invocation in 51dfb73b has a new heartbeat.
After pinning it, generate a fresh 256-bit operationId and upload only
<operationId>-compose.json through the verified checkpoint store. Stage this
non-secret request in private tmpfs and remove the staging file after upload
or failure. Keep the overlay, environment and registry contents out of the
request and logs. The request starts with format sabalan-biometric-review/v1,
kind compose and operationId, followed by the binding fields below.
After verified upload, wait up to eight seconds for <operationId>-compose.signed
with a 30-second lease reserve. Recheck ownership, heartbeat, journal anchor
and selected image while waiting. A missing decision after first acceptance,
changed decision, rejection, expiry or timeout stops the operation.
The signed requestSha256 covers the complete request including LF.
proof.operationId must equal the fresh ID and proof.compose must equal the binding.
The binding fields in serialization order are command, action, composeAction,
direction, deploymentId, releaseId, targetCommit, phase, checkpointReference,
generation, recoveryReference, heartbeat, leaseExpiresAt, journalAnchor, image,
images, containers, databaseOid and systemIdentifier. Images include the
selected immutable image and the exact existing fleet. Carrier and deployment
approvals alone cannot authorize Compose. This branch neither produces a
Compose decision nor grants the independent validator signing authority.

First installation is closed in Compose. The existing session requires an enrolled
pointer, journal and mounted fleet before it can grant ownership. A directory
alone is insufficient. A disabled legacy session must stay legacy. A distinct
approved initial cut with compatible rollback readers and recovery evidence
is required before this callback can run.

### Optional Maintenance installation

The private export initializeBiometricMaintenance(request) in
biometric-registry-controller.mjs is a separate, single-purpose operation.
It accepts repository, sessionPath, deploymentId, releaseId, targetCommit,
phase MUTATION_STARTED and command and action both initialize. No installer
payload, credential, policy path, callback or enrollment flag supplies authority.
The host uses the pinned operations bundle, FD 9, active database lease and
advisory holder. Neither legacy nor Compose calls this export.

The install function in protected-configuration.mjs at 9be5059c calls
withVerifiedBiometricInstallation(request, work). Only its live, single-use
installation-initialize scope can enter initializeBiometricMaintenance.
Do not bypass legacy checks or rewrite the first row.

| command | phase | Required binding |
| --- | --- | --- |
| installation-preflight | PREFLIGHT | Host lock, no session or registry, approvalSha256 and maintenanceSha256 |
| installation-prepare | REMOTE_CHECKPOINT_VERIFIED | Same pins, session, heartbeat and null installation |
| installation-stage | MUTATION_STARTED | Same pins, session, fresh heartbeat and preparation event hash |
| installation-initialize | MUTATION_STARTED | Same pins, session, fresh heartbeat, preparation hash and staged directory |

The host verifies the exact launcher arguments against the request in the
same Node process. Session-bound calls also verify the live database lease,
advisory holder and journal. The approval digest selects independent admission.
The maintenance digest identifies the launcher-verified plan. Neither grants
permission. A fresh installation-gate decision is required for every command.
Only the independent issuer with the existing pinned Ed25519 trust anchor
can authorize that exact request. It must authenticate both pins independently.

Use the verified checkpoint mount root for these non-secret reviews so the
biometric-registry subdirectory remains pristine. The same operation ID
binds the gate and any installation-completion request. Use the existing
signed envelope and exact request checksum, including LF. The proof format
is sabalan-biometric-installation-gate/v1. Require production, operationId,
validFrom and expiresAt in milliseconds, independentAdmission equal to
approvalSha256, recoveryHandoff digest and binding equal to the full challenge.
The challenge includes command, phase, both pins, reviewExpiresAt and
installationRequestSha256 over compact JSON of sorted [field, value] pairs
of the exact public request. Session-bound challenges also carry deploymentId,
releaseId, targetCommit, heartbeat, installation, databaseOid and systemIdentifier.
Preflight has a 60-second review ceiling without a database lease. The other
calls use the current lease expiry. Keep the 30-second execution reserve.

Session-bound gate proofs include legacyCheckpoint, rollbackInventory and
independentReadback. Completion requires an independent readback for the
actual completed object, the same admission and recovery handoff, and an
expiry within the gate. The host checks the completed registry journal and
pointer before accepting the exact shared append. The existing issuer-side
registry validator cannot certify staging or recovery readiness. It grants
no decision for either new review kind.

The host deliberately refuses assertRecoveryReady and stageApprovedCarriers.
No approved executable currently recovers every interrupted installation
under maintenance, preserves the legacy checkpoint and generation one, and
hands off to enrollment-aware rollback and traffic gates. No approved
whole-fleet stager currently verifies the previous inventory, stages compatible
standalone and retained readers and preserves rollback carriers before a
pointer exists. A signed digest or an inspection alone cannot provide these
capabilities. Keep installation blocked, including direct initialization.

1. Establish an unenrolled legacy cut with no registry or pointer, prove
   absence of enrollment history independently, close traffic, drain services
   and verify both full checkpoints. Protect the original environment, all
   identities including PC02, the missing registry state, previous carriers
   and rollback inventory. Require independent restore and reader compatibility
   before staging any change.
2. Under the same leases append exactly one biometric-installation-prepared
   event after the REMOTE_CHECKPOINT_VERIFIED transition and before
   MUTATION_STARTED. Its details contain format sabalan-biometric-installation/v1,
   releaseId, targetCommit and lowercase SHA-256 references legacyCheckpoint,
   rollbackInventory and independentReadback. The journal event alone grants
   no permission.
3. Keep public maintenance verified throughout. Under the dedicated admission
   stage the empty private directory and compatible read-only carriers,
   including retained and rollback APIs. Leave the dedicated local and remote
   biometric storage and journal directories empty. Obtain a fresh heartbeat
   at MUTATION_STARTED and invoke the export in the owning Node process.
4. On success bind generation 1, recoveryReference and journalAnchor to an
   independently verified installation completion in the shared controller.
   Preserve the legacy cut and the new protected reference separately.
   Provide explicit resume, rollback and enrollment-aware gates before
   reopening traffic. Never continue the original legacy release implicitly.
   The shared launcher intentionally stops under maintenance for this handoff.

The host requires two independent decisions for one fresh operationId and
heartbeat. Both use generation 0, null recoveryReference and journalAnchor,
and installation equal to the preparation event hash. The first kind is
installation. Its proof binds installation, encryptedBackup to legacyCheckpoint,
independentReadback to the legacy receipt, and initialMemberSha256 to the
independently restored base serialized by snapshot(base, {}). The host checks
this measurement against the unchanged base on all carriers. It writes no
workstation identities to the new registry.

After encrypted backup and both readbacks, kind initial additionally carries
the exact preparation record. Its proof binds installation, preparation,
initialMemberSha256 and encryptedBackup equal to preparation.reference.
Only after verifying the second decision, the three-event journal prefix,
the sealed preparation, both member copies and the still empty directory
may the owner publish an empty object. The completed journal, live mounts
and sealed reference precede the atomic generation 1 pointer. Retain all
evidence. Any partial result requires closed maintenance and protected
recovery. Never clear a directory, retry initialize or infer a legacy state
from an absent pointer after interruption.

The independent validator uses policy.installation containing cut,
legacyCheckpoint, rollbackInventory, independentReadback and heartbeat.
source.installation contains cut, maintenance closed, registry empty,
priorEnrollment absent and rollbackInventory. restore.legacy contains the
three checkpoint, inventory and readback references. source.initialMemberSha256
and restore.initialMemberSha256 must agree. These measurements require
independent custody of the actual prior state and authenticated recovery.
For installation the policy registryJournalSha256 is null, the registry
journal is absent and restore.members is empty. For initial the policy also
pins installationRequestSha256, the registry journal ends at prepared and
restore.members contains exactly the new encrypted member. Both decisions
require explicit external policy and independent approval.

### Interrupted installation at the first generation

Before any retry, generic legacy fallback, rollback, or traffic reopening,
keep maintenance closed and renew the heartbeat under the original deployment
and both leases. In the authenticated process call the controller export
inspectBiometricInstallation with exactly repository, sessionPath, deploymentId,
releaseId, targetCommit, phase MUTATION_STARTED, command inspect-installation
and action verify. Keep the installation cut and original session intact.
This operation only appends a fresh review request to custody. It never invokes
initialize, reconcile, audit, registry publication or pointer replacement.

| status | Verified observation | Required handling |
| --- | --- | --- |
| sealed-absent | Sealed preparation and both snapshots exist, with no live member or pointer | Hold. Absence cannot distinguish a lost member from an interrupted publication. |
| published-pending | The empty member is visible and matches the snapshot, with no completed row or pointer | Protect the published member. Require separately admitted journal reconciliation. |
| pointer-pending | Completed journal and matching member, with no pointer | Protect the completed generation. Require separately admitted pointer recovery. |
| committed | The matching member, completed journal and generation 1 pointer agree | Preserve the generation and verify shared completion evidence before continuing the protected gates. |

The frozen result includes status, installation (cut hash), heartbeat,
operationId (original installation), reviewOperationId, journalAnchor,
generation and recoveryReference of the actual pointer (0 and null if
absent), preparedReference and expiresAt. Use only under that live heartbeat.
No status authorizes rollback, retry, a write or opening traffic. Reject any
exception or expired observation. A missing seal, changed fleet, incomplete
write, unexpected journal history, pending writer lock or conflicting
evidence requires a protected hold. Earlier interruptions without a sealed
preparation cannot be classified here.

The new review kind interruption binds the exact cut, live heartbeat and
journal tail. Its interruption object contains status, preparation and
history. Each history entry (installation and initial) carries requestSha256
over the original request bytes and decisionSha256 over compact JSON of
the decoded signed decision. Retain the original request and signed files
under independent custody as private 0600 files. The host verifies historical
signatures for provenance, then requires a fresh decision. The independent
owner must authenticate both archived decisions separately, pin the same
interruption object in policy and independent source measurements, and
check the original snapshot against restored legacy configuration. Use
source.installation.registry empty for sealed-absent and published-empty
for a visible empty member. The interruption proof binds installation,
interruption, initialMemberSha256 and encryptedBackup equal to the prepared
reference. A missing pointer never substitutes for the encrypted member.

## Private operation interface

Call runProtectedBiometricOperation(controller, registry, recovery, action, request) from
biometric-registry-operations.mjs. For check/add only, request contains
workstationId and transportKeyId independently confirmed by the operator and
input (one private Buffer, at most 8192 bytes). Use a bounded anonymous pipe
and discard input after use. Never log the request, inspect data, base, errors
from dependencies, plaintext or key identifiers. Keep envelope handling outside
this module. Other actions take no request data.

The controller implements withProtectedLease(action, workstationId, callback).
Authenticate and authorize the actor and action, journal denials, bind the active
immutable release and hold the canonical host/database and recovery exclusion
through callback completion. Reuse an existing owning lease during maintenance.
Refuse unresolved publication except for authorized reconcile under recovery
ownership. No public registration route. Pin recovery to the compiled backend
biometricRegistryRecovery.js and its dependencies. Use a fresh operationId per
action even within one deployment. The bridge combines these lease members
with the concrete storage and journal methods supplied by the adapter.

| Member | Required behavior |
| --- | --- |
| actor, operationId, releaseId | Non-secret audit identifiers, ASCII alphanumeric first, then alphanumeric or . _ : - up to 128 characters total. References follow the same format. |
| baseJson, recoveryReference | Pinned nonempty environment JSON and latest committed immutable registry reference independent of slot age. Null reference only for first installation. |
| inspectFleet() | Return fresh {expectedIds, rows} from the complete protected inventory and inspection described above. |
| assertOwnership() | Return true only after live ownership, deadline, authorization, release, inventory and recovery generation checks. Fence competing writers until callback exits. |
| assertFirstInstallation() | Return true only in authorized maintenance with proof no registry history exists locally or independently. Missing files alone never qualify. |
| saveEncrypted(phase, bytes) | Store a private authenticated encrypted checkpoint member locally and independently, bound to operation, release, phase and generation. Return a unique opaque immutable reference. No plaintext staging. |
| openLocal(ref), openIndependent(ref) | Read complete separate stored objects, authenticate manifest, binding, checksum and ciphertext, decrypt and return fresh plaintext Buffers. Never substitute cached input or local data for independent readback. |
| audit(event) | Durably append only supplied fields. Return true after persistence. Atomically commit the current reference with completed initialize/add. Preserve prepared and reconcile records across crashes. |

The module compares full readbacks byte for byte. The encrypted member is compact
UTF-8 JSON with schema sabalan-biometric-registry/v1, base and entries. Include
it in recovery manifests, capacity, retention and incident holds. Retain two
verified recovery points and all live, prepared and rollback dependencies.
The adapter uses deploymentHostJournal, recoveryCrypto and
deploymentCheckpointStorage. The shared controller still owns admission, the
lease lifetime, custody, capacity on both hosts and protected manifest updates.

### Controller handoff

The owner passed by withProtectedLease supplies actor, operationId, releaseId,
baseJson, inspectFleet(), assertFirstInstallation(), assertOwnership(),
reports, deploymentId, leaseToken, store, checkpointStorage, verifiedStorage(),
pinPreparation(record), verifyPreparation(record, evidence) and assertRecovery().
biometricOwner supplies biometricCustody and sealBiometricPreparation.
Authorize the exact
action and workstation under the live release, fence concurrent recovery and
enforce the phase, deadline, advisory ownership and independent storage identity
on each assertOwnership(). Pass the inherited exclusive deployment.lock file
description as FD 9 to the protected Linux host process. The adapter checks
/proc/self/fdinfo/9 and the named inode using the same contract as InheritedHost.
It never acquires or unlocks a second lease.

verifiedStorage() must attest the roots, independent mount and latest journal
anchor. checkpointStorage is the pinned deploymentCheckpointStorage module.
biometricCustody() uses its readSecret and readConfiguredFile ports for the
existing rollback and remote recovery recipients and returns these inputs.

- store is the existing PrismaDeploymentStore backed by the sole runtime
  client, or its bound findActive port. Supply deploymentId, deploymentReleaseId
  and leaseToken from the owning controller. The adapter verifies the active
  production row and more than 30 seconds remaining. The shared owner renews it.
  A routing-only session without an active deployment row cannot use this port.
- journalRoot, localRoot, remoteRoot and memoryRoot are dedicated, disjoint,
  canonical 0700 directories outside all API mounts. Local paths are root-owned.
  The SSHFS registry directory and files use the mounted backup account UID.
  The last three
  require distinct devices. Attest an independent remote mount, private
  operation-lifetime tmpfs with no plaintext swap, and owner-controlled parent
  directories before use. Tear down the private tmpfs on exit including crashes.
  Pass localKey and remotePublicKey through the approved private provider only.
  No credential is read from requests or journal entries.
- journalAnchor is the latest trusted hash from the protected custody record.
  Only first installation with no history accepts null. Preserve the dedicated
  biometric-registry.jsonl with the release cut. A missing chain, broken prefix
  or torn record requires controlled recovery. Never truncate it on retry.

Before rename, sealBiometricPreparation calls pinPreparation with generation,
journalAnchor, operationId, previous and reference. Only a durable independent
pin may return true. A separate 0400 biometric-registry.prepared.json records
that preparation. verifyPreparation must match the independent pin to the
terminal journal evidence before generation advances.
Preserve both objects and all holds. The encrypted object name is its ciphertext
SHA-256 plus .sabrec. Its authenticated payload starts with one JSON binding
line for the operation, deployment, release, actor, action, previous reference
and phase, followed by the registry member. Both stores are read and decrypted
separately. Remote decryption here uses the local rollback recipient against
fresh remote bytes. It does not certify independent restore capability.

On success seal the returned journalAnchor and recoveryReference alongside
the protected journal and immutable encrypted members. A checkpoint also returns
reference for its fresh member. Keep both references in the release manifest.
The completed journal entry itself commits the current reference. After a
crash use a fresh authorized reconcile operation with the sealed prefix. It
compares both readbacks with the live registry under the same exclusion,
records resolved or unpublished and never replays input. A divergent registry,
unknown lock or unreadable copy blocks recovery. If completion was already
durable, use verify. Reopen only after all ordinary release gates succeed.

1. Reserve initialize for a separately admitted first installation. The existing
   deployment and Compose owners cannot bootstrap it. Protect the initial
   state before rename.
2. Run checkpoint inside the fresh protected cut before mutation. Attach its
   returned reference to the release manifest. Run verify on each side of
   switching or rollback against the latest committed registry. Never rewind
   this reference when selecting an older application image.
3. After separate admission, check validates without publication. Add rechecks
   under lease, protects current and proposed states, then compares under the
   directory lock and atomically renames. No reader restart or rebuild is needed.
   Both actions require the committed state to match the live registry.
4. Restore only under protected recovery with ingress closed and compatible
   containers staged. Recover the exact protected base first. Restore can fill
   an absent file or an intact subset. Conflicts, corrupt files and newer
   identities require controlled reconciliation. Verify again before reopening.
5. On interruption freeze further writes. Compare the live state with the
   journaled current and prepared readbacks under recovery ownership. Resolve
   publication and any stale lock explicitly before retry. Never infer failure
   from a missing response or promote a proposed snapshot automatically.

Signed health from the intended and existing workstations and authorized workflow
acceptance remain separate. No enrollment or business document is part of this flow.

## Protected configuration cut

The shared consumer calls withVerifiedDeploymentOwner(request, work) from
biometric-registry-controller.mjs for each protected record, verify or unchanged
operation. The owner checks the original FD 9, root session, active journal,
lease heartbeat, native PostgreSQL identity, production lease and advisory
holder before granting one live authority. Its read-only host observation uses
the existing native_postgres.py verifier, native socket and pgpass. It opens no
application pool. Keep the approved compiled backend/dist/services modules
and dependencies in the same immutable operations bundle as the scripts.

The same process must await withBiometricDeploymentAuthority(runtime, work)
inside the owner callback. Serialized objects and subprocesses cannot inherit
the live authority. The context includes repository, sessionPath, deploymentId,
releaseId, targetCommit, phase and action. The request also carries command.
The shared caller appends the receipt only after withDeploymentRegistry returns.
The outer owner verifies the append, the journal evidence returned by work and
the final independent readbacks before releasing the scope.

### Independent trust and storage

For the optional signed-file transport only, pin the authorized issuer's Ed25519 public key as binary
DER SubjectPublicKeyInfo at /etc/sabalan-runtime/biometric-admission.der.
The file must be root-owned 0400 and single-link, under a root-owned directory
without group or public write access. Verify the issuer fingerprint out of band.
Keep its private key exclusively under independent authority. Removing or
replacing the public pin invalidates in-flight checks. No application key,
rollback credential, workstation export or unsigned local approval can replace
this pin. Absence of the key, issuer or a valid fresh response closes the gate.

The host resolves reports, secrets and the production backup host from the
pinned production environment. Use the existing local-rollback-key and
remote-recovery-public.pem files. Provision the following isolated directories.

| Directory | Purpose |
| --- | --- |
| biometric-registry under the protected reports directory | Dedicated chained journal |
| /var/lib/sabalanerp/biometric-checkpoints | Encrypted members, review requests and evidence |
| /run/sabalan-biometric-recovery | Private tmpfs scratch |
| /mnt/sabalanerp-independent-recovery/biometric-registry | Independent objects on the verified sabalan-backup SSHFS mount |

The owner uploads a fresh 256-bit operation ID and non-secret review data using
FilesystemRemoteCheckpointStore. The independent issuer reads
<operationId>-carrier.json and, except for unchanged, <operationId>-deployment.json.
It must independently verify the inventory, journal anchor, encrypted backup,
readback, restore readiness and admission for the exact request. It must never
sign an unverified echo. Publish the corresponding .signed file atomically on
the independent mount. Each response has an eight-second wait bound within
the remaining lease. The owner also saves <operationId>-evidence.json locally
and independently and compares the stored bytes. Retain all three with the cut.

Each .signed file contains canonical base64 payload and signature fields.
The Ed25519 signed message is the UTF-8 domain sabalan-biometric-independent/v1
followed by LF and the decoded payload bytes. The UTF-8 JSON payload contains
format sabalan-biometric-independent/v1, kind carrier, deployment, compose,
installation, initial or interruption, approved
true, requestSha256 over the exact request bytes including the final LF, and
proof. The proof follows the carrier contract above with the exact ordered
image list, operation ID and expiry no later than the lease. A deployment proof
also carries the independently verified deployment object. Decisions are
reread and must stay identical throughout the operation.

Work receives {lease, registry}. Pass the owned lease through withBiometricCarriers
and runBiometricOperation. Return the exact lease.evidence() after completion.
currentBiometricReference() checks the journal and the live pointer. The fresh
checkpoint encrypts the original verified member bytes so its decrypted content
matches the initial reference even if equivalent JSON keys changed order.

| Command | Phase | Registry action and deployment receipt |
| --- | --- | --- |
| record | SERVICES_DRAINED | checkpoint and append the first receipt |
| record | ROLLBACK_STARTED | verify the latest generation and append a second receipt with the original checkpoint reference |
| verify | REMOTE_CHECKPOINT_VERIFIED, GATES_PASSED or ROLLBACK_STARTED | verify using the first checkpoint reference and leave the deployment journal unchanged |
| unchanged | LEASE_ACQUIRED through REMOTE_CHECKPOINT_VERIFIED before mutation | verify only, with zero or one existing receipt. No new cut or deployment proof |

For record and verify call lease.verifyBiometricAdmission(binding). Its deployment claim must
exactly match deploymentId, releaseId, targetCommit, phase, checkpointReference,
generation and recoveryReference. The owner submits the fresh reference
for independent review. The separate proof reader takes no
arguments. The shared controller owns the protected-configuration-verified
journal append and the bindConfigurationCheckpoint gates. Never emit a receipt
from a request or an unverified carrier claim.

Only a changed committed registry reference advances generation. The private
operator atomically replaces protected-configuration.current.json in the reports
directory with exactly generation and recoveryReference, root-owned 0400.
A crash after terminal journal sync but before pointer rename requires a
recovery-authorized private verify with the surviving sealed preparation.
The deployment cut never repairs the pointer. Rollback reuses the original
checkpointReference and independently verifies the current generation.

## Independent request validation and authority limits

[ADR-0039](../../adr/0039-require-verified-zero-data-loss-deployments.md)
requires a fresh protected checkpoint and full independent readback.
[ADR-0144](../../adr/0144-make-product-qa-and-periodic-drills-independent-of-release.md)
keeps periodic drills separate. Neither specifies a new biometric signing
identity. The Ed25519 pin, request files, response timeout and review input
layout are implementation choices in this branch. Retain the separate
authorization for this feature. A new host or a newly generated key is not
inherently required. An existing independently controlled issuer can serve
only if its mandate explicitly covers these decisions and the approved client
can authenticate them.

The [independent host procedure](../../operations/phase-one-independent-backup-rollout.md)
provides the administrator channel, independent storage and restore custody.
The backup owner's exclusive storage lock and encrypted objects are reusable.
The [forced SSH command](../../../deploy/scripts/backup-preflight-client.sh)
permits only forecast, preflight, compatibility and retention. Its transport
identity gives no authority to approve requests. Recovery decryption custody,
a periodic drill, and the historical Windows online qualification issuer have
different purposes. No reviewed biometric signing authority was identified
in these repository contracts. No change to those roles is part of this work.

### Validation only on the independent host

[validateIndependentBiometricRequest](../../../deploy/scripts/biometric-registry-issuer-validation.mjs)
takes only operationId and kind (carrier, deployment, compose, installation
initial or interruption). It runs under the
existing backup storage owner's exclusive FD 9. It has no CLI, signing function,
approval output, writable state or dependency on the requesting client.
On success it returns nothing. A failure raises BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN.
Never use a successful comparison as an authorization or as a transferable
receipt. The issuer must retain ownership, prevent replay and independently
decide whether any response is allowed.

Transfer-owned input is untrusted. The validator reads the bounded request
from the biometric-registry subdirectory of the independent checkpoints tree,
replays both pinned journals and checks the exact lease, phase, generation,
container and image inventory. It reads every referenced encrypted object in
full and compares its digest, size, recipient configuration and recorded
binding. It cannot authenticate plaintext from the header. Independent
recovery custody must supply the actual authenticated member measurements.
A fresh cut must match its original committed member even during rollback.

The following issuer-side inputs are external dependencies. They are **not**
installed, generated, or inferred from the request by this module. The local
input convention uses root-only 0700 /run/sabalan-biometric-review and its
operationId subdirectory outside the transfer tree. Files are root-owned 0400,
compact UTF-8 JSON with final LF or the exact original JSONL journal bytes.
Prefix each filename with the kind and a dot.

- policy.json is the independent administrator's short-lived scope and digest
  pins. Its format is sabalan-biometric-review-policy/v1. It binds production,
  kind, operationId, validFrom and validUntil in milliseconds, requestSha256,
  sourceSha256, deploymentJournalSha256, registryJournalSha256 and restoreSha256.
  Deployment also binds carrierRequestSha256. Compose requires policy.compose
  with exactly command, action, composeAction, direction, phase, heartbeat,
  image and checkpointReference from the independently approved transition.
  The administrator must authenticate
  the policy and each source through independent custody before staging. File
  permissions alone cannot prove provenance.
- source.json is a separately measured live source observation in
  sabalan-biometric-source-observation/v1. It includes the cut, database identity,
  advisory session and birth, heartbeat, journal anchor, current generation,
  recovery reference and complete measured fleet. For Compose, source.compose
  must independently establish controlImage, previousImage and selectedImage,
  plus controlCommit for a release target. The measured fleet plus the selected
  image determines the exact approved image set. The source must retain live
  lock supervision. A copied client request or a stale database snapshot cannot
  establish ownership.
- deployment.jsonl and registry.jsonl are independently pinned, complete
  journal prefixes for that observation. Carrier and Compose use the pre-operation
  registry anchor. When a protected checkpoint receipt exists, Compose requires
  restore measurements for the initial reference, checkpoint and current reference.
  Deployment includes the matching completed registry operation.
- restore.json is the recovery custodian's authenticated measurement in
  sabalan-biometric-restore-readiness/v1, bound to operationId and requestSha256.
  Its members are indexed by ciphertext SHA-256. Each records size, recipient,
  bindingSha256 over the decrypted binding line excluding LF, and
  registryMemberSha256 over the exact remaining plaintext bytes. No secrets
  belong in this input. This is specific member readiness, not a periodic drill.

The independent live observation, authenticated recovery measurements,
approved policy provenance and final issuer decision remain external. If any
are missing, leave the feature disabled. Do not copy client assertions into
the protected input directory or extend the forced SSH command.
