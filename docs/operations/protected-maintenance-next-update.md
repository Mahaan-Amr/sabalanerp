# Next protected production update

> For an authorized routine update use the [frozen candidate](developer-release-handoff.md), [external ERP artifacts](qualified-erp-artifacts.md) and [two-host storage policy](release-storage.md). Product QA runs only on explicit request. Select legacy, transition and incident procedures only when the serving topology or recorded operation requires them. All applicable controller gates remain mandatory.

## Choose the route from the serving topology

For native PostgreSQL and ERP-only host Nginx ingress, apply the [native release contract](online-deployment.md#native-erp-release-contract) first. Verify the actual publication, private upstreams and installed recovery observer. Preserve retired Inquiry ingress and archives. Keep the retired database, Inquiry and scanner containers stopped. Never replay initial edge adoption on an enrolled edge or use a legacy Compose command to reconstruct it.

## Protected maintenance

For browser reconnect, authorization, missed hints and the historical UNKNOWN
hold, follow [realtime recovery](socket-recovery.md).

The first resumed protected release completed on `10f3862e76f859a71b50d29583ac2df770c651c2`. Its [release evidence](../../reports/qa/production-protected-release-20261115.md) and the [controller contract](zero-data-loss-deployment.md) are the reference for the next update.

1. Freeze and review the exact candidate commit, migration catalog, immutable application images, and retained release inventory. Follow the owner's [product QA choice](developer-release-handoff.md) and honor separately governed feature activation gates. Missing, failed, or overdue periodic restore or rehearsal evidence does not block ordinary deployment under [ADR-0144](../adr/0144-make-product-qa-and-periodic-drills-independent-of-release.md). Before the first ERP-only release, complete the [independent backup and drill host rollout](phase-one-independent-backup-rollout.md) and record both installed capabilities.
2. Refresh production source, lease, container/image and migration-ledger identities. Check both storage hosts before the build and before transfer. Use the actual serving topology to include the final Inquiry archive in the transition budget. Measure local and independent capacity again before maintenance.
3. For an ERP-only candidate, build the published commit off-host. Run the single update command with the candidate directory and manifest SHA. It verifies both hosts, delivers the immutable bytes and invokes the protected runner. Supply the production environment file by absolute path. [Build and update commands](qualified-erp-artifacts.md)
4. Let the controller own the single host/database lease, public 503 boundary, old-service drain, fresh local and independent encrypted checkpoint, complete remote readback, migrations, health gates, and immutable rollback. A failed gate stops promotion; an unproven recovery remains in maintenance. Do not use force, partial promotion, manual traffic reopening, mutable image rollback, or a substitute backup location.
5. After the controller finishes, independently check the actual running source and immutable image IDs, both HTTPS origins, 19 release gates or the complete rollback gates, migration ledger, terminal operation and zero active leases, checkpoint object/sidecar SHA on both hosts, and business-file/database smoke proofs. Keep the root-only audit and a redacted repository report.
6. If separately authorized and qualified for this exact standalone topology, follow [same-release arming](same-release-runtime.md) after those independent checks and after the controller releases its lock. Record armed or unarmed status. For an enrolled native edge, use only its qualified observer and exact publication binding under the native release contract. The container-only procedure excludes edges.

When a terminal pre-checkpoint incident still owns public maintenance, qualify the replacement rollback baseline privately before attempting a new release. Preserve the old marker and original journal, prove the immutable replacement images and exact baseline source, and run every `PREVIOUS_UNCHANGED` gate against the pinned container incarnations. The ordinary release can accept a root-owned mode-0400 `reports/deploy/premutation-handoff-<sha256>.json` plan via `DEPLOYMENT_PREMUTATION_MAINTENANCE_HANDOFF_SHA256`. The plan pins the old operation, marker and journal hashes, exact previous gate report and commit, new target commit, and rollback images and container incarnations. Once the new operation owns the host flock, database lease and advisory lock, the controller verifies both origins still return 503 and transfers the marker atomically. The new operation still captures and verifies a fresh checkpoint before mutation and runs the normal promotion and rollback gates.

For an already qualified exact image set, use `sh deploy/scripts/deploy.sh --maintenance-images /opt/sabalanerp/deploy/.env.prod /root/private/maintenance-images.json <plan-sha256>`. Historical three-image releases retain their original controller procedure. Prepare the root-owned, single-link mode-0400 content plan with `node deploy/scripts/maintenance-image-selection.mjs attest <private-request> <request-sha256> /opt/sabalanerp /opt/sabalanerp docker-compose.prod.yml production` under the actual inherited deployment FD9 lock; set `DEPLOYMENT_PREBUILT_ENV_FILE` to the absolute environment file. The historical request format is `sabalan-maintenance-image-observation-request/v1`; its `images` has exactly `backend`, `frontend`, and `inquiry`, each containing an immutable installed `image` and absolute `archiveFile`. Use the actual exported OCI archives; reserve space before export/import through the canonical storage preflight and protect the selected references. The producer reads the full archive graph, every uncompressed layer hash, embedded-secret policy and compiled browser identity directly, without creating a container or running image code. Keep build logs, image qualification and reader evidence separately. The resulting `sabalan-maintenance-image-selection/v1` plan is content selection only: it supplies no release acceptance, restore proof, allocation approval, or activation authority.

The plan pins the clean application commit/tree, Inquiry gitlink, measured native build-source hash, all three installed execution identities and archive graphs, compiled ERP/Inquiry identities, the actual backend upload policy and corresponding rendered source graph, and the complete ordinary operations source map with its clean Git commit/tree. Both source identities must be reviewed, frozen and published before qualification. This path accepts either a scanner-retaining source and backend or a scanner-free source and backend; a mismatch refuses. The ordinary operations checkout must render the same scanner-retention graph as the application source; use the backported predecessor operations checkout for a scanner-retaining predecessor. Incompatible scanner-free operations refuse before runtime changes. It uses an ordinary Git operations checkout; the historical generated online host pack is not accepted. It preserves compiled browser IDs while creating a distinct deployment session. It revalidates before release preparation and mutation and fsyncs a root-only `maintenance-images-<deployment-id>.json` record containing the original plan bytes in the existing reports directory. The original deployment session and its first chained journal entry bind the plan SHA and selected immutable content. Preparation verifies that record and copies it durably into recovery coordination, so the normal complete checkpoint includes it. Every control invocation verifies both records against the session and journal. Interrupted recovery authenticates these original records, source and operations identities, and installed selected graphs before any Compose action or newly supplied CLI plan. Missing or changed binding refuses recovery; the existing journal retains authority over its immutable rollback set. Active-lease content verification uses the existing owned-child heartbeat path. All steps above still apply, including both storage hosts, retention, FD9 and database/advisory leases, public 503, drains, environment/drill gates, fresh independently verified checkpoint, migrations, fifteen-minute mutation deadline, health and fail-closed rollback. Allocation activation still requires its separate private evidence, independent signed decision for the actual selected images and session, runtime qualification and retained current-data rollback evidence. The old `--prebuilt-release` entry and all original online bootstrap descriptors remain blocked.

## Customer cheque receipt admission

An ordinary protected release on the established restricted database role enables single-cheque receipt, single-source allocation and lifecycle operations for users with the existing accounting permissions. The same applies to the ordinary `--maintenance-images` path. The controller derives the admission from the selected and retained source commits, immutable application images, migration catalog and protected operation identity. Both backends must support cheque admission before intake opens. While cheque scopes are closed, a qualified older backend may still deploy with receipt closed, and a capable backend can establish the rollback baseline for the next release. A failed capability check stops the release.

The prepared journal binds the admission scopes and digest. After the migrations, the protected controller records the decision under the active database and advisory leases and binds it to the fresh independently verified checkpoint. After the normal release gates pass, the controller verifies the exact running backend and reads back the recorded decision before opening traffic. Check the terminal operation, release identity and cheque scopes during release readback. The existing `20261206100000_customer_cheque_runtime_admission` migration supplies the runtime checks.

Prefix the ordinary deployment arguments with `--customer-cheque-lifecycle-only` to close intake through a protected release while preserving an established lifecycle. The next ordinary release opens intake again unless the closure option is selected. Configuration, ClamAV repair, and grouped allocation activation or current-data rollback carry forward any established cheque scopes. Grouped allocation keeps its independent approval and readback. First database role cutover retains its dedicated procedure.

Automatic rollback before publication verifies the exact journaled previous backend image, embedded commit, release ID and restricted database role when lifecycle continuity is required. A selected successor must support protected cheque admission to preserve existing lifecycle operations. If a deployment may have published, including when its final state is `RECOVERY_REQUIRED`, keep its data and maintain the public boundary pending controlled recovery.

## Sepidar customer opening enrollment

An ordinary protected release can enroll the Accounting-approved customer opening package after migrations and before starting the candidate. Keep both the private evidence and authority directories on the operator host with mode 0700 and single-link files readable only by the operator. Supply their canonical absolute paths through `DEPLOYMENT_SEPIDAR_OPENING_EVIDENCE_DIR` and `DEPLOYMENT_SEPIDAR_OPENING_AUTHORITY_DIR`. Supply the independently verified SHA-256 pins of the approver's PEM bytes and qualification file through `DEPLOYMENT_SEPIDAR_OPENING_APPROVER_SHA256` and `DEPLOYMENT_SEPIDAR_OPENING_QUALIFICATION_SHA256`. Use a fresh evidence directory for each attempt. Ordinary releases without these settings skip enrollment.

- In the evidence directory, stage `source.json` from the reviewed original package and `preparation.json` from the candidate's read-only `prepare-sepidar-customer-opening` command against the designated book, open period, posting rule and approved clearing account. Preparation must contain the entire approved cohort with zero exclusions. Review all rows and the expected clearing balance before approval.
- Stage `accounting-approval.json` with format `sepidar-opening-accounting-review-v1`, decision `APPROVED`, the recorded `reviewReference`, the exact `preparationSha256`, `bookId`, `counterAccountId`, `basisAt`, `customerCount` and signed-decimal string `clearingNetRials`. Stage `qualification.json` from the independent qualification of the exact candidate and retained backend image, including `buildCommit`, `migrationSha256`, `candidateImage` and `retainedImage`. The retained-image qualification must cover current-data readback of the enrolled accounting workflow.
- In the separate authority directory, provision `approver.json` with the independent `keyId` and Ed25519 `publicKeyPem` and `database.json` with the restricted `controllerUrl`. Database authority must provision the dedicated `sabalan_sepidar_opening_controller` login in production. The migration creates the role with login disabled. Use the verified Compose database and a role without elevated privileges, memberships or table-write grants.
- During verified maintenance the controller writes `request.json` with the exact deployment, checkpoint and commands. The independent signer verifies the request, adds `issuedAt` and `expiresAt` UTC timestamps, signs the canonical payload and publishes `decision.json` as an envelope containing `payload` and base64 `signature`. The usual mutation deadline, heartbeat, release gates and verified rollback apply. Enrollment confers no authority to post until that exact release completes, and never creates vouchers during maintenance.
- After the release completes, run `node deploy/scripts/post-sepidar-customer-opening.mjs` with `--evidence`, `--approver`, `--approver-sha256`, `--qualification-sha256` and a fresh private `--receipt` path. Supply the approved accountant's active Sabalan session token privately through standard input. The default run checks all target snapshots and existing receipts without posting. With `--apply`, it submits exact signed commands through the normal authenticated customer endpoint, reads back each review and voucher reference, and reconciles both clearing-account columns in the fiscal-year trial balance. If a response is lost, repeat from the approved evidence with a fresh receipt path. A committed row is read back before any remaining row is submitted.

### The approved 57-customer opening

Use `DEPLOYMENT_SEPIDAR_OPENING_SCOPE=approved-57-customers` for the opening reviewed in `SUP-20261128-A98D35`. Stage the original `source.json`, `preparation.json`, `accounting-approval.json`, and captured `accountant-reply.json` together in the private evidence directory. Stage the five date-review inputs in the deployment secret directory under `sepidar-party-date-evidence`. Supply the qualified candidate and retained image evidence. Under the protected release lease, the controller checks the exact approved files and corrects the 56 reviewed party dates before creating the admission. It uses a short-lived dedicated database login, retires it, and writes `accounting-admission.json` in the evidence directory.

After the release completes, hold the canonical exclusive deployment lock on FD9 and run `node deploy/scripts/post-sepidar-customer-opening-host.mjs <absolute-repo-root> <private-evidence-directory> <qualification-sha256> <private-receipt-directory> preview`. Use a root-owned receipt directory with mode 0700, separate from the evidence directory. Repeat with `apply` after preview passes. The host verifies the terminal release, production database admission and restricted application role before launching the candidate's native worker. Confirm the receipt reports 57 verified openings and a clearing balance of 96,567,577,686 rials debit. The ledger records the approved ticket and accountant separately from the native system executor. The other opening scopes continue to use their independent signing procedure.

## Sepidar opening cheque enrollment

Use the existing Sepidar evidence and authority directory settings with `DEPLOYMENT_SEPIDAR_OPENING_SCOPE=cheques` for a separately reviewed cheque package. Store the bound cheque evidence as `source.json` and use `prepare-sepidar-opening-cheque-batch` to generate `preparation.json`. The Accounting review file uses format `sepidar-opening-cheque-accounting-review-v1` and contains `decision` set to `APPROVED`, the recorded `reviewReference`, and the SHA-256 of the exact `preparation.json` bytes in `preparationSha256`. The independently pinned image qualification covers the atomic cheque voucher and history readback on the candidate and retained images.

The candidate reproduces the preparation from the private source bytes before publishing a signing request and again before registering the signed decision. The cheque decision uses format `sepidar-opening-cheque-batch-approval-v1`. It binds the source, preparation, Accounting review, plan, actor, and release checkpoint to the existing protected lease. Enrollment only records permission for that batch. The record cannot be used until the exact release completes. The customer opening posting command is specific to customer balances.

Before enrollment, use the candidate with the reviewed source and preparation files and the same command below with `--validate-destinations`. This read-only check verifies the target book and period, account codes, custody, customer profiles, banks, historical recipients and reviewed supplier bindings without requiring an admission record.

After the exact release completes, use its running backend as the execution environment. Provide the same private source and preparation files to `node /app/dist/scripts/apply-sepidar-opening-cheque-batch.js --source <source.json> --preparation <preparation.json>` to check admission without writing. Once the approved balances and destination bindings have been reconciled, add `--apply --receipt <fresh-private-receipt.json>`. The command uses the running release identity and application database role. It rechecks admission in the posting transaction, then commits the original custody voucher, dated event vouchers, supplier settlements and cheque history together. If the receipt is empty or a response is lost, reconcile the saved result by rerunning within the same admitted release with a fresh receipt path. Do not reuse the customer opening command for this bundle.

## First release without a malware scanner

The protected runner recognizes the five-service graph from the immutable backend image's `io.sabalan.release.upload-policy=no-malware-scan` label. During the first update from a legacy release it still records the old scanner image in the rollback set and requires the retained scanner to be healthy. The candidate uses the production Compose graph. If the attempt aborts or rolls back, the controller selects the legacy overlay only for the retained release and starts its existing scanner without recreating it.

After the first release completes and the checks above pass, the operator can stop the retired scanner's exact container under the deployment lock. Inspect its ID, Compose project and service labels, and recorded rollback image before stopping it. Preserve the stopped container, immutable image, bank volume and any recovery dependencies while a retained release, verified recovery point or incident hold references them. Clean up eligible artifacts through the reference-aware storage procedure. A later deployment from the five-service graph has no scanner health gate or scanner entry in its rollback set.

The old `b58c53c0` backend had no native proof of completion for external effects. The owner accepted possible unknown or duplicate legacy SMS outcomes for the first update; that did not relax any database, checkpoint, or reopening gate. A future release must use its own current runtime evidence.


### Native ERP preflight for the measured 558 to 560 transition

After forecasting both hosts, the protected operator can run
`erp_sms_plan.py plan <maintenance-sha256> <fleet-sha256>` with
`/usr/bin/python3 -IB` from the serving repository under the existing
deployment lock on FD 9. Use the reviewed operator's absolute script path.
The two inputs identify the private Maintenance selection and fleet comparison.
This is specific to the witnessed Paper receipt database exchange.
The candidate reads its original restore certificate from a single read-only
bind, alongside the native PostgreSQL socket. Keep the deployment and
application roles distinct. No credential belongs on the command line.

Require the original 558 ledger, the ordered measurement and SMS migrations,
the exact 560 target digest and an unchanged armed fleet, including all
three held buyer messages. An error stops preparation. Do not retry an
apply operation on the basis of a plan result. The plan does not acquire
the mutation lease, issue a grant, prove the return path or admit a release.
The ordinary migration dispatcher must continue to reject this transition.

### Native SMS checkpoint sequence

The private `_prepare_sms_release` runs only under the original lock after
the required preflights. It reopens both reviews against the live fleet,
captures the retained images and invokes the original control prepare.
Read back the generated session, its sole deployment-prepared entry and
both copies of the saved plan before acquiring the database lease. Keep
partial files for reconciliation. Never invoke this function as a standalone
preflight. It creates durable state and does not authorize service drain.

Keep `_acquire_sms_release` open under FD9 through terminal handling.
On failure after mutation begins and before the publication attempt, the
original owner checks closed ingress, advisory identity, SQL quiet, the
retained checkpoint, journal and saved selection. Exit 75 indicates an
unproven rollback observation and exit 76 indicates a closed hold. Both
require reconciliation. The reader can compare a subsequent single direct
ROLLBACK_STARTED append under the same lease before restoration. The current
launcher issues no restore or rollback transition. Its internal one-use
recovery callback is disconnected pending restart and custody reconciliation.
It accepts only a direct transition from the original MUTATION_STARTED
session before any staging attempt and with no uncertain SQL command.
It binds the entire pre-stage journal, registry absence and independent
directories. At FILES_PROMOTED only the authenticated named restore child
may join the original project. The holder must confirm the pair before the
owner publishes the exclusive ready file. Finalization requires installed
identity readback and a sealed archive. Its completion record does not grant
a restart or admit traffic. Compare the three held buyer messages and their
alerts against the prior release before exchange and through finalization.
Recheck the original six container lifetimes, publication and transport
receipt on both sides of restore. Keep the five unresolved socket intents
unchanged and ineligible for retirement. For MUTATION_STARTED
the owner also compares both stopped claims and the entire original fleet
with the pre-drain snapshot, including the retired database container.
This witness cannot cover replaced readers or authorize database changes.
For the original readers, bind the exchange reader while the journal and
acknowledgement are absent. It compares FILES_PROMOTED and the archived
catalog source across a read-only observation from postgres. The second
observation requires DATABASE_PROMOTED with the same database pair, original
advisory session and switched names and connection limits. These readers
do not acknowledge an exchange or change the native identity pin.

The private pre-stage continuation binds a one-shot launch after finalize.
Where AFTER was acknowledged, the backup owner must compare the original
installation bytes under the existing locks. RESTORED carries the new
database OID separately. HELD confirms retention only. Neither message
authorizes publication, receipt reuse or a second attempt. The launch
sequence observes the original Worker, its new ACTIVE digest, the API grant
for the original container and both retained browsers under closed ingress.
The private readiness check compares the embedded Worker commit, retained
release identity and the two original rollback reports. The one-use terminal
observer follows the exact deactivation append and terminal rename, checks
the promoted 558 database under the same advisory holder and preserves
notification failures for reconciliation. It issues no deactivation,
notification or finish command. The supervisor can consume the private
publisher once after independent AFTER retention and before a staging
attempt. It requires the original session, heartbeat, six healthy
lifetimes, two native claims, restored database and both reports. A
confirmed deactivation followed by failure before finish dispatch requires
one guarded reclosure and RECOVERY_REQUIRED. Never replay a notification
or finish on a lost response. Status 77 means confirmed rollback, 75
means ownership could not be established and 76 requires reconciliation.
None of these statuses means release success. Do not invoke the
continuation from the shell or use it after a staging attempt. A later
failure requires recovery for the actual replacement inventory. After public
writes, an older checkpoint cannot substitute for a current-data return.

The SMS holder inherits a private Unix socket from the original owner.
It checks the two journal digests in order, matching kernel credentials
and the actual journal bytes. The first digest binds the staged database and
the safety name to the original advisory session. The session observes both
OIDs, names, owners and connection limits in the lock query. It must see the
original pair first and can never accept the original names after exchange.
Before an exchange, archive the original pin and enrollment exclusively and
seal the intent last. Keep partial archives for reconciliation. The second
digest requires the promoted pair. Before finalization can remove the safety
database, the owner must read back the installed pair. The holder compares
both new files with its own originals and checks the same promoted journal
again before returning to a fixed OID on its original session. Ordinary
holders always require their fixed OID.

For the initial 558 rollback, the native identity installer requires the
successful exit of the exact rollback command and the promoted database
journal. Before and between renames it compares the transferred lease,
original Paper receipt, ledger and checkpoint, checks both public origins
and rechecks the stopped fleet. Both staged files must be durable before
the first rename. Preserve all artifacts on interruption. Never restart a
partial installation or restore an old pin over a promoted database.
The backup host package includes the independent biometric readers and
isolated Worker custody module. Packaging grants no signing authority.

The observed enrolled host uses canonical compact JSON with
a final LF for both files. Preserve both originals and their hashes. Derived
bytes alone cannot authorize replacement, finalization or public traffic.
The native owner checks for unresolved recovery and notification failures
before prepare and again under the original advisory holder. A pending
notification requires the existing retry procedure before a fresh attempt.
The acquisition path cannot replace an expired lease or bootstrap a schema.
It compares the database lease with the host session, expiry, journal and
live advisory lock. Only invoke its one-shot traffic block after preflight
and recovery readiness. It checks the shared marker and both origins while
the original Worker is running. It never stops a reader.

Before creating the session, `_stop_inventory` captures the six original
container lifetimes, both networks, the native Worker and API guardians,
the SMS hold and the immutable images available on this Engine. The owner
reopens that inventory immediately after the traffic block, before another
heartbeat or stop. A changed identity or missing image requires reconciliation.
Image availability alone does not demonstrate restart or rollback readiness.

For the combined first installation, supply the independently authorized
installation digest before prepare. The original owner runs the protected
preflight before durable session creation, then inventory and the drain
check after the traffic block. Neither check issues a reader stop. The
blocked session and its continuation must remain inside that same owner.
The independent reader executor must close the exact API and Worker first.

The continuation renews the lease, verifies the installation owner's
closure append and binds both frontend IDs to that append in an exclusive
`frontend-drain-<deploymentId>.json` intent. Only the returned one-shot
stop and checkpoint operation can signal those two IDs. It checks every
exit before advancing. Preserve a partial intent or lost response under
maintenance for recovery. Never repeat the signal or replace a missing ID.

At SERVICES_DRAINED the owner reopens the inventory, both intents, the
terminal claims and frontend lifetimes under the original journal prefix.
A new generic status request still rejects an interrupted installation.
The normal post-checkpoint installation and independent recovery gates
remain mandatory. This private path has no standalone release command.

Before draining, `_pin_sms_roles` binds the standing Worker identity to
the original allocation and cheque queries. Pass its exact qualification
to control prepare as `DEPLOYMENT_CUSTOMER_CHEQUE_QUALIFICATION`. Keep the
returned recheck in the original process for `_capture_drained_checkpoint`.
It compares the saved qualification, rollback identities, scopes and role
pins before mutation. This does not replace the MIGRATIONS_APPLIED cheque
admission and publication readback in deploy.sh.

The native owner returns a one-use `drain_readers` function after inventory
and drain checks. It renews the lease and compares the original six live
carriers, image IDs, maintenance marker, advisory holder and incident hold
again before dispatch through the pinned configuration bootstrap. The
protected controller requires separate signed execution and closure decisions.
Only a verified closure can return the frontend stop and checkpoint function.
A lost reply consumes the attempt. Use interruption recovery under maintenance.
The ordinary shell drain remains unavailable. Production entry still requires
qualified installation recovery and independent admission.

The private `_capture_drained_checkpoint` path requires the original
SERVICES_DRAINED session and FD9. It checks the backup child and captured
edge, then runs the controller's local and remote checkpoint transitions.
Each transition must replace the active session, append its journal entry
and renew the same lease. The owner compares both results with the live
database and the original checkpoint metadata. It then runs independent
and local AFTER_CHECKPOINT retention, verifies both archives and checks
configuration again. The checkpoint owner returns the REMOTE_CHECKPOINT_VERIFIED
session and a one-use preparation function. The drain owner binds the original
mutation deadline and returns the session, window and begin_installation
function. Only the original owner may invoke it after the installation gates
pass. It returns the MUTATION_STARTED session and a one-use migrate_and_retain
function bound to the same checkpoint and both original mutation deadlines.
That function holds the comparison inputs locally, waits for independent
admission, supervises the transaction and serves independent retention.
It does not stage readers or advance the migration phase.
Keep the stopped readers and their original IDs for SMS readback. The
financial owner receives the verified created fleet only after the
generation-one inspection and migration transition. No replacement can
borrow the original container IDs. Preparation returns the drain observation,
expected grant bytes for comparison, a single-use comparison and a one-use
runner. During compare_before the workstation calls _compare_before_sms
with the admitted operation, target, verified checkpoint digest, original
plan digest, control image, Worker ID, previous image and hold digest.
After both storage forecasts and before the release owner acquires FD9,
use the private _run_reviewed_release in scripts/erp_sms_workstation_owner.py
with the reviewed installation approval checksum. It enters _workstation_owner
and binds the systemd unit to all eight reviewed inputs. Only the original
privileged service process owns the deployment lock through publication.
It measures both hosts again and checks the retention prerequisites before
session creation. Neither a unit name nor a successful forecast substitutes
for independent installation approval and live recovery readiness. The
workstation calls _pre_drain_scope with the published commit IDs,
operation and authenticated manifest, registry and review digests. A separate
administrative SSH process acquires FD9 without waiting and rereads the
qualified manifest, live armed fleet, database identity and protected hold
copy around verification of the original images. It returns only the static
comparison fields. Keep the workstation context open. Its dedicated SSH
observer binds the private sms-stage.sock before the separate protected
systemd launch. The launcher calls the yielded coordinate function once.
The observer checks the unit digest, PID and process birth, FD9 lock, operation
and target. It receives BEFORE, AFTER and TERMINAL once each respective
data socket is listening. Never probe sms-source.sock for readiness.
Keep the original stage observer connected after independent installation.
The TERMINAL frame carries the original absolute mutation deadline. Bound
every SSH peer by the smaller of its transport limit and the remaining
owner window. Clock drift or timeout requires reconciliation.
Only after a verified COMPLETED journal, database and ingress readback
may the same owner serve TERMINAL. The independent host rechecks the
original archive under both locks and compares the existing installation
before retaining the checkpoint receipt. Each observation must agree
with the same deployment, target, database and original checksum.
DONE requires both independent storage acknowledgements. A failure at
this point requires reconciliation with possible public writes. The workstation also checks observer
EOF and successful SSH exit. Any interruption requires reconciliation.
The workstation checks the published main commit before
the drain. Its compare and issue_for_maintenance closures share one attempt.
Use only one while the original owner serves compare_before. Neither takes
a caller-selected checkpoint. Under both storage locks, the independent
host reads the exact operation's sidecar twice and checks the target,
canonical metadata, archive identity and size. Its checksum selects the
subsequent full encrypted archive comparison. Both reads share the original
deadline. No hold bytes, lease token or message contents enter the pre-drain
response. The workstation reads all 560
migration blobs directly from the selected application commit and compares
the 558 baseline and both additions with the pinned controller. Only the
original FD9 owner rechecks the live lease. The workstation removes the
lease digest and holder observations before sending the archive request.
Neither the lease token nor the expected grant leaves the owner. Under
both storage locks the backup host compares the encrypted archive, stopped
Worker observation and predecessor hold for exactly three messages. Only
after successful backup exit can the workstation return the original drain
digest. Comparison alone creates no grant and leaves the runner closed.
Only the independent workstation performing the authorized combined
Maintenance release may call issue_for_maintenance. This path requires the
reviewed application and artifact manifest, unchanged application trees,
published controller and a clean checkout. It sends its own grant and digest
on the same authenticated channel after successful backup exit. The primary
checks the exact bytes under FD9, stores them exclusively with mode 0400,
syncs the file and directory and rereads all three inputs. Keep any partial
file for reconciliation. The zero-argument runner consumes only those
received pins after clean channel closure within the original 180 seconds.
No CLI, schema change or automatic retry is authorized by opening a channel.
The runner checks the closed fleet,
maintenance and lease on both sides of the supervised command and keeps the
child result separate from the installation record. Its third result,
serve_custody, serves one root-only local socket under the original lock,
active session, advisory holder, attempt file and deadlines. The private
SSH peer verifies the systemd parent, process lifetime and FD9 on each
read. Each fresh challenge reads the original checkpoint, source identity
and committed catalog while the original readers are still stopped.
A failed read closes the handoff. CLOSE and EOF are transport events only.
On the independent host, _hold_initial_source holds both storage locks,
checks the empty initial store, compares the full encrypted archive and
sidecar and repeats the live source comparison across the borrowed scope.
The private workstation relay in scripts/erp_sms_source_relay.py requires
the reviewed checkout at the exact operator commit. It uses separate
host-key-checked SSH sessions to sabalan-prod and sabalan-backup. The
primary peer lives in the pinned operator checkout. The backup reader
requires the reviewed Python dependencies under the independent root's
/root/sabalan-recovery-private/sms-owner-<operator-commit> directory.
Run the relay only while the matching stage owns its source socket. Both
ends must exit successfully. The comparison entry point cannot write. Only the trusted workstation's
private _retain_live_sms_source entry may request first installation.
It needs the admitted deployment ID, target commit and verified remote
checkpoint checksum before either connection opens. The backup process
checks its direct administrative sshd parent and both original pipe ends.
It compares that fixed scope with the live readback and rechecks the empty
store under both storage locks. Its temporary writer exists only inside
the verified archive observation. Before reporting storage it syncs the
receipt and directory, reads back the bytes and checks the live source
again. The workstation must match this response to the original installation
bytes and witness both SSH exits. In retention mode the relay first
closes the backup connection and requires a successful exit without extra
output. Only then may it pass the stored digest through the still-open
primary SSH session. The source owner checks the original pipe identities,
installation bytes and live catalog again before binding the result.
A comparison-only session cannot bind the migration transition. No source response, challenge, digest or socket close alone proves
retention. A missing reply requires reconciliation. Never repeat the DDL
or reset an occupied custody directory.

Invoke the fourth result, bind_finish, only after independent retention
and enrollment. Its one-use function renews the lease, verifies the
generation-one cut and runs the exact transition command compared with
the source heartbeat. It checks the resulting session and heartbeat
before handing the financial owner the same Worker and API census.
The original gateways, stopped frontends, marker and terminal claims
must remain unchanged. No reader starts during this handoff.

After the financial child succeeds, `financial_admission()` returns the
one-use `begin_release` function. The original owner must keep Maintenance
closed and both original mutation deadlines in force. Before crossing from
MIGRATIONS_APPLIED to RELEASE_STARTED, the native lease reader compares the
committed cheque decision with the exact deployment, release, target,
checkpoint and qualification in the same read-only observation. After the
transition it repeats that comparison and checks the new session, journal
append and first heartbeat. The function returns the RELEASE_STARTED session,
a recheck of the stopped fleet, the existing GATES_PASSED admission reader,
a one-use binding for the new Worker and a reader for the four performance
environment values. The owner reserves a new private report for the candidate
database identity after migration. An existing report or uncertain completion
stops this run. The infrastructure measurement uses the candidate Git tree,
the pinned native overlays and the read-only registry mount observed on the
enrolled Worker. It is a Compose config measurement only. The release render
must consume these values under the same owner and the live Worker must
match all four. While the enrolled pair remains stopped, the owner retains
the original inspected digest of the fleet, completion row and registry
reference across both migrations and release admission. It compares both
configuration file identities and accepts only consecutive lease renewals
after the first release heartbeat. The private candidate renderer also checks
the two original staged IDs, mounts and registry base against this digest.
Before releasing the stopped fleet, the Python owner calls the pinned
configuration bootstrap with a private pipe containing only the enrolled
Worker ID, fleet and enrollment digests and four performance digests. The
read-only release-worker-render command checks the two public maintenance
responses, generation-one registry, archived decisions, checkpoint member,
lease, lock and original session. It returns only the Compose configuration
hash. The post-launch observer requires that hash on the actual candidate
container alongside the existing image, environment and claim checks.
These comparisons alone cannot authorize Worker replacement.

The private replacement routine is separate from the render command.
The original systemd owner invokes it through the pinned bootstrap and
an inherited, anonymous sequenced-packet socket. Never invoke it manually.
Before removal the renderer reconstructs the previous Worker request
from the encrypted definition, the original image, live volumes and the
generation-one registry binding. It compares that request to the enrolled
container. It pins the identity and digest of both encrypted copies through
replacement. Successful rendering grants no execution authority.

The installed executors must match the independent recovery handoff.
Missing executors still prevent staging. The owner checks the database,
maintenance boundary and durable records before acknowledging each step.
Only the acknowledged removal permits an observation with no Worker.
The retained API, closed claims, retired PostgreSQL, original ingress
and stopped frontend containers remain bound to the initial inventory.

Before removal and at each recorded step, the owner reconstructs the
original reader identities from the signed installation request and
the staged fleet digest. It compares the result with the original live
enrollment and checks the record sequence against its release heartbeat.
This preserves evidence while the Worker is absent. It does not supply
a live census or permit an interrupted replacement to resume.

After staging, the owner can start the recorded Worker ID once within
the original admission window. It checks the process lifetime, health
and active claim before handing back the private API grant publisher.
An ambiguous start, restart or expired window requires a hold. Never
repeat the start or open traffic on the strength of Worker health alone.

The same owner publishes the retained API grant once, verifies the
stopped API identity and mounts, then starts only the recorded ID.
It requires a single healthy process lifetime and rechecks both claims
under the lease with maintenance still in effect. The stopped API
observer cannot be reused after startup. Do not retry an uncertain start.

The paired claim check initially requires both browser containers to
remain stopped. The owner starts frontend and then frontend-green, using
the IDs, images and prior lifetimes from the drain record and transport
hold. Each healthy lifetime becomes part of the paired census before
the next start. Preserve the incident hold, maintenance marker, original
ingress and retired PostgreSQL throughout. No traffic change is implied.

After browser restart the owner rechecks all six lifetimes, retained
routing history, the original incident hold and database roles. The
mandatory deployment-gates.js command uses the selected control image
and the original nginx namespace. Its temporary container must exit
before rechecking the six services. Both private reports must match,
include all mandatory results and identify the same independently
verified checkpoint. The report alone cannot authorize a phase change,
a new browser mapping or public traffic.

Before transition, compare the report in PostgreSQL with both private
copies under the same advisory holder, active lease and runtime claims.
Pin the existing Sepidar receipt separately. Run the cheque runtime
verifier against the observed Worker. Only then may the original owner
enter GATES_PASSED. Verify the session replacement, chained transition
and heartbeat in order. Read the cheque decision back under the renewed
lease and preserve the original report, checkpoint and browser lifetimes.
Any ambiguous command leaves the maintenance boundary closed.

On the first enrollment only, verify-enrollment requires the original
four registry events and the signed installation history at GATES_PASSED.
The independent observer must record the two running readers with the
staged fleet schema, including state.health, state.pid and restartCount.
Compare both read-only mounts and the original base with the enrolled
snapshot. Require a fresh encrypted checkpoint and independent restored
member comparison under the same lease. Preserve the generation-one
pointer and deployment journal. An interrupted or repeated checkpoint
requires recovery review. Do not retry the command or infer permission
to open traffic from its result.

After the first encrypted comparison the owner binds two one-use journal
readers to the same GATES_PASSED session. They observe the TRAFFIC_OPENED
transition and its first heartbeat in order. Both still require the maintenance
marker, public 503 responses, the original advisory holder, report, independent
retention receipt and six container lifetimes. Neither reader issues a
transition or removes the marker. Never infer public availability from the
phase name or replay an ambiguous transition. The private finish scope consumes
both commands once under the original holder. The transition and heartbeat leave
the maintenance marker in place. The private publisher then requires the
same control image, source pins, original roles, retention and current
lease before deactivation. It verifies the journal append, absence of the
marker, public HTTPS and both native ingress paths before notification.
If deactivation is proven and finish has not been attempted, a failed
publication attempts one guarded reclosure and requires recovery.
Verify both public 503 responses, the marker, the original journal append
and the live lease before finishing RECOVERY_REQUIRED. Check the terminal
database row and journal rename before notifying administrators once.
Never retry an ambiguous command or roll back over possible public writes.
A lost finish response needs terminal reconciliation. There is no public
entry point for this continuation.

After the traffic heartbeat, retain the original advisory process through
finish. The private finish observer holds the active journal descriptor
across deactivation, notification and rename. Pass the notification outcome
before finish. A notification failure is a distinct terminal result and
cannot produce a successful SMS return observation. For COMPLETED, compare
the installation bytes to the independent STORED digest and recheck the
560 ledger, activation, original checkpoint, Sepidar receipt and committed
report against the same operation. This observation issues no receipt and
provides no authority to open ingress, restart a Worker or switch routes.

Under the original heartbeat the owner records intent,
acknowledged removal of the never-started enrolled Worker and the actual
Engine creation ID in three exclusive files. A partial record or lost reply
stops the attempt. Never infer a replacement ID from a name or retry the
creation. Preserve the staged API and the original volumes. The pre-start
binding checks all three records, the archived Worker reference, the new
image, the shared marker, the closed claims and both public origins before
handing the same ID to the one-use post-launch observer.

Before handoff, the owner checks the
original Edge publication and all five unresolved socket intents. The
observer requires a full candidate ID from creation, the archived terminal
claim, a healthy new Worker with its own guardian and namespace, the same
unstarted API and the original non-reader lifetimes. Only that Worker may
add local application sessions to the checkpoint lease observation. All
earlier phases still require full quiet. This observer cannot renew the
lease, authorize API rebind or recover an interrupted replacement.
The returned live guard and one-use publisher bind the actual staged
API ID to the new Worker claim. The publisher checks the read-only mount
and the exact existing grant or creates the missing file without replacement.
It checks the private file and stopped API again before returning the API ID
and a single-use observer for the same API after startup.
It checks the actual mounted grant, terminal archive, guardian and complete
project membership. Both distinct reader namespaces must have local runtime
sessions and other application connections still fail the lease check.
This observation requires restart disabled and cannot authorize traffic.
The private staging callback verifies the previous recovery member, volumes
and Compose labels before exposing a temporary Engine request. It cannot
submit the request or start a service.
This phase change does not launch a candidate, grant permission to route
traffic or replace the later financial check. Never retry an ambiguous exit.

On the native host the retained Compose PostgreSQL container is stopped.
The complete project inventory therefore contains the six ERP services
plus that specific exited container. Compare its original ID, immutable
rollback image and stopped lifetime. Do not start it or remove it. Any
other extra container or missing retained database fails the comparison.

If replacement stops partway through, the returned observe_interruption
function consumes the normal finish path. During MUTATION_STARTED it
checks the same lease, closed claims and unchanged non-readers while a
separate privileged peer enumerates all container names and project IDs
twice. Prepare the SSH peer with _observe_interrupted_readers before
the observation window. The owner sends only the original service IDs,
images, API slot, previous commit, Worker claim digest and comparison
pins. The peer reads the exact closed journal prefix itself. Before and
after this observation the early inspection owner compares the signed
stage inventory and the measured readers under the same lease. The
private pipe carries only two digests and the inspection must still
report an interruption hold. The peer checks the same reader facts.
The private interruption path also handles both readers created before
the independent staging receipt. It requires the exact sequence of private
reader-stage files, signed stage decision ID, recovery reference and the two
Engine IDs in API then Worker order. Each recheck pins file identities.
A lost creation response or absent ID record keeps the deployment closed.
No interruption observation grants restart, recovery or promotion authority. Partial replacement inspection compares the original
Worker and API renders from protected storage. It checks the original names
and IDs across the entire Engine twice. A renamed predecessor or a foreign
occupant stops reconciliation. This observation reserves no Docker name.

The private recovery code requires the original render comparison and a
durable recovery intent before releasing staged names. Each removal is
limited to the next recorded never-started container ID. It uses neither
force nor volume removal. The owner checks the socket, lock, lease, journal
and full reader inventory across each acknowledgement. An unexpected gap,
a changed predecessor or a lost reply stops the attempt. This code has no
public entry point and cannot be invoked by the interruption inspection.

The generation-one controller accepts completion only after comparing the
one appended journal entry, original rollback checkpoint and committed
registry pointer inside the same live ownership scope. A later inspection
must find the same completion hash and registry reference. This comparison
does not authorize replacement or publication.

On a failed financial dry run the owner tries to pin the report while the
original lease and checkpoint are still live. Roll back even if pinning fails.
Only after verified rollback may the owner use read_after_rollback to compare
the original report and rollback gates. A missing reader or failed comparison
holds the referral. Check the returned identities against the restored database
before recording a referral. Never retry by filename.

### SMS transaction ownership

Only the protected native owner can use the private boundary in
`deploy/scripts/erp_sms_boundary.py`. It requires the original pre-drain
fleet pin, the running advisory holder and an active MUTATION_STARTED
session. The boundary reads the live checkpoint from PostgreSQL, verifies
both encrypted archives and the coordination metadata, and reconciles the
Paper receipt with the witnessed restore. It checks the original stopped
Worker and the three held messages before preparing the expected inputs.

The transaction boundary creates the original Worker observation once in
`sms-drain-<deploymentId>.json` under the private host directory. Keep the
same in-memory owner while obtaining independent admission within the
180-second observation window. Only the independent issuer supplies the
grant. An existing grant, drain or attempt at preparation time requires
reconciliation. Never replace the observation or extend its timestamp.

The owner must obtain independent admission and retain the same deployment
lock throughout the operation. Never use the comparison bytes returned by
the boundary as proof of approval. The supervisor must own the complete
child lifetime and the deadline. The migration child verifies the lease
inside its transaction. Do not start a parallel SQL observer during that
interval. The reader accepts one successful child and checks the committed
catalog under the same lease. Preserve the installation record independently
before advancing. An ambiguous child exit requires inspection under the
existing incident hold. Never re-run DDL on an absent receipt.

The private entry point is `_supervised_sms_boundary` in
`erp_sms_supervisor.py`. It binds a single named container and persists
`sms-attempt-<deploymentId>.json` before launch. Preserve even a partial
attempt file for recovery. After proving the client exited and the Engine
no longer lists either the container ID or name, compare the original
transaction result with the catalog and installation bytes again. The supervisor returns the installation
bytes and the original transaction result together to the private owner.
Keep them separate through independent readback. Never reconstruct the
transaction result from the installation record or from a catalog query.

Only after independent retention may the owner bind the one-use observer in
erp_sms_finish.py with the original deadlines. It compares the transition
command against the source heartbeat. For first enrollment, keep the
original stopped readers through the SMS transaction and independent
retention. The private advance_release callback stages and enrolls through
the protected installation owner before leaving MUTATION_STARTED. It renews
the same lease before each command, checks the original readers up to staging
and pins both created IDs before initialization. Failure consumes the attempt.
The independent recovery and staging gates remain required. The private
two-reader stager operates on the original exited API and then the original
exited Worker. Before each replacement it seals the original ID, the inventory,
the recovery member reference and the independent decision in an exclusive
reader-stage file. It requires the actual Engine creation response and a fresh
census before moving on. Keep all attempt files on interruption. Never infer
an ID from a name, retry an ambiguous operation or use those files as recovery
approval. Both readers remain unstarted. Renew the same lease after the
completion append.
The transition observer invokes the pinned inspection bootstrap, comparing
the created fleet, completion hash and generation-one reference against
the independently verified observation. A committed pointer alone cannot
satisfy this comparison. The observer rechecks the same identities and
sealed pointer after the owner transitions and renews. It does not run the
transition, authorize a reader start or establish SMS custody.

Before first installation, the independent backup owner checks the empty
root-only custody directory under its existing storage locks with
`check_initial_sms_custody()`. An empty directory proves neither admission
nor receipt retention. Never use the archive upload account to issue
receipts. Production still requires the dedicated Maintenance owner,
independent admission and authenticated retention, verified recovery
and the protected Worker handoff. The supervisor has no CLI.
