# Online deployment implementation and admission

[Same-host passive observation](erp-passive-observation.md) can establish a direct baseline and correlate an already admitted return. It has no release authority.

## Native ERP release contract

The [protected operator](protected-maintenance-next-update.md) owns release admission under [ADR-0039](../adr/0039-require-verified-zero-data-loss-deployments.md) and [ADR-0144](../adr/0144-make-product-qa-and-periodic-drills-independent-of-release.md). These conditions define the compatible scope. They grant no switching authority. Keep online mutation and publication blocked until the protected controller and evidence for the exact transition satisfy all applicable controls. The historical workflow below stays retired.

1. Reconcile the [published candidate](developer-release-handoff.md) with the running backend, default and pinned browser builds, API and socket targets, worker, mounted operations sources, native database and migration ledger. Each can have a different identity. Preserve immutable predecessor images, business files, support deadlines and recovery dependencies. A retired Inquiry gitlink may be absent from an ERP-only candidate. Record its absence and preserve the original pin wherever required for recovery.
2. Before builds, transfers and maintenance, apply [two-host storage and retention](release-storage.md) including staging, supported builds, rollback and complete checkpoint readback. Require the authoritative host lock, database lease and advisory ownership, durable journal, and a fresh locally validated encrypted checkpoint with complete independent readback before release mutation. Keep the two newest healthy verified recovery points and all holds. A disconnected client cannot release ownership or establish success.
3. Admit only proven compatible browser, API, socket, storage and business behavior for every supported pairing through return. Include pagination defaults, authorization, write meanings, file formats and external effects. Restrict schema work to qualified additive expansion with resumable, idempotent backfill. Defer contraction until browser support and rollback both end. Require evidence that old code can read new writes and files. A clean schema diff alone is insufficient.
4. Qualify privately without startup writes, jobs or deliveries. Prove coherent default and pinned routes, retained assets, bounded drain, one fenced delivery owner through interruption and return, and preservation of committed work and uncertain deliveries. Read the protected durable head after a lost acknowledgment before considering another action. Never retry a publication blindly. Online return changes compatible routing while retaining current data, files and delivery history.
5. For incompatible or unproven pairings use protected maintenance only if the controller supports the observed native topology and exact predecessor. Prove public 503 isolation, drain, checkpoint, migration, business and health gates and immutable rollback before reopening. Keep maintenance closed on uncertain rollback. Defer unsupported transitions. Never restore an earlier snapshot over later accepted writes.
6. Verify external default and retained builds, readiness, socket routing, single worker, ledger and business files. Inspect and arm the qualified same-release observer for the exact observed publication after promotion or return. A process restart preserves the release. A traffic reversal requires its own protected decision. Preserve private receipts and report missing evidence explicitly.

## Retired implementation

This is the historical implementation record for [Issue #405](https://github.com/Mahaan-Amr/sabalanerp/issues/405). [ADR-0131](../adr/0131-compatible-online-deployment-and-independent-recovery.md) records the retirement of that implementation. The [active storage policy](release-storage.md) governs retention. For current production updates, follow the [protected maintenance procedure](protected-maintenance-next-update.md).

## Permanent original server owner

Production admission must not depend on keeping the workstation or its SSH session running after an update. The original launcher and all of its native controller/application handles must belong to the permanent server owner from their first spawn. Starting a replacement owner later, reconstructing runtime capabilities from reports, closing serving controllers, or treating an SSH disconnect as native closure is prohibited.

The reviewed host pack explicitly includes `deploy/scripts/online-owner-service.py`, `deploy/systemd/sabalan-online-owner.service`, the shared canonical gate module `deploy/scripts/online-production-gates.mjs`, the read-only terminal observer `deploy/scripts/online-client-terminal-observation.py`, and `deploy/scripts/online-owner-install-guard.mjs`; its complete source/output checksums also belong to the full operations manifest. Packaging only captures these bytes. It does not install a unit, start a service, connect to the database, create release authority or grant production admission.

Initial installation holds the existing production FD9 while the read-only guard verifies the complete prebuilt/operations bytes, clean source tree, six serving health checks, complete container incarnations, absent maintenance and active deployment lease, actual database identity and migration ledger. The same baseline must be observed after the unit reaches its inert pre-deploy readiness. Temporary guard SQL uses one bounded client and disconnects before success; cancellation during disconnect remains a failure. Docker observations select the canonical local Unix socket explicitly. Only the bound original client can then begin the protected deploy through its normal leases and checkpoint gates.

The fixed server layout is `/usr/local/lib/sabalan-online-owner/online-owner-service.py` (root0755 within a root0700 directory), `/etc/systemd/system/sabalan-online-owner.service` (root0644) and `/etc/sabalan/online/original-owner.json` (root0600). The configuration remains private; credentials must not appear in the unit or command line. The root-only control socket is mode0600 under `/run/sabalan-online-owner` mode0700. Installation must verify the exact current host-pack receipt and unit/helper bytes, use the reviewed creation-only installer, and refuse an unknown existing owner, source mismatch, alias or replacement. A saved configuration or service status is content evidence, never original runtime ownership.

Client detach is permitted only through the explicit reviewed protocol after the actual deployment terminal state, required gates and original finite producers' closure. Initial protected bootstrap retains its verified encrypted logical checkpoint; a following online cycle additionally requires its accepted terminal WAL certificate. It must preserve the same server process, launcher/controller parents, application Popen handles, native pipes and locks, and original SQL ownership. The client must receive and verify the bounded detach acknowledgment before closing its transport. An unexpected disconnect or unresolved command holds the same originals; it never admits a release or authorizes an automatic restart/adoption. Do not use an ordinary `systemctl stop`, restart, force kill or unit replacement to release a living owner. Native stop requires its separate original-children-closed proof.

This candidate retains the same immutable host owner for compatible application and business-schema updates. Replacement of the service, launcher, host controller or its Prisma SDK/protocol is not yet supported or qualified. `QUIESCENT_SERVICE_EXIT` verifies closure already obtained; it does not supply a maintenance drain or fresh-owner enrollment for current and unexpired browser builds. Ordinary restart and expired-build retirement are not upgrade recipes. Controlled host-protocol rotation is separate future work; it is not needed to install the original owner for the first time or update compatible applications through that same owner. Do not advertise host-controller replacement or host-failure recovery as a qualified capability of this release.

This service/transport integration still requires its complete native service and client-detach qualification before production activation. Packaging tests, installed immutable images and source-only plans do not establish that qualification; actual status remains in the integration ledger.

## Original following-update workflow

After actual local and independent qualification, `START_FOLLOWING_CLIENT` reconnects to the same original service using its immutable original binding. `RUN_FOLLOWING_PROMOTION` drives the fixed server commands through `scripts/lib/original-following-update-workflow.mjs`. It takes only the next deployment/release/source identity and pinned prebuilt plan. The master continues consuming the genuine qualification and WAL callbacks while this workflow runs. Its progress events cannot grant admission.

The workflow creates the checkpoint, qualifies the candidate, runs owned expansion and registration, and uses returned runtime IDs to provision and prepare the candidate. It obtains the complete publication plan and predecessor from the original controller instead of rebuilding them from reports. An unchanged qualified Inquiry build reuses its actual original live actor, scope and browser identity. Historical Inquiry image provenance stays historical; reuse requires exact current/historical helper Git bytes, unchanged Inquiry gitlink and all existing archive, compiled-image and native-closure proofs.

An unchanged qualified ERP frontend likewise reuses the same controller-held carrier token, daemon ID, birth and immutable browser identity. The original component source and full image graph must match; the factory reobserves health, alias, ordered image layers and compiled UI bytes before creating the new backend carriers. It neither clears the frontend creation guard nor relabels the old frontend as a new release. Publication keeps its UI slot and support deadlines and binds that current browser build to the selected qualified backend, including current-data rollback. All 18 gates and fresh original qualification remain mandatory. This host-only implementation still requires the complete native following-update and rollback qualification; source tests do not establish production acceptance.

`RUN_FOLLOWING_CURRENT_DATA_ROLLBACK` exercises promotion followed by a current-data-preserving code rollback. It drains the candidate jobs original, prepares exactly one fresh jobs scope for the original retained release, and provisions only that backend carrier. Existing HTTP/UI/Inquiry owners and browser bindings remain intact. All 18 release gates still run; their signed context distinguishes the serving targets from the current qualified control runner and its actual immutable migration catalog. The actual current database and ledger are checked, never replaced with an old database. The old jobs replacement starts only after the rollback publication commits.

Both workflows require genuine final WAL coverage and terminal readback. `FINISH_CLIENT FOLLOWING` remains a separate final master command that waits for finite callbacks and independent guardians, then verifies real detach acknowledgment and SSH closure. Rollback reports bind the attempted release separately from the actual serving release and signed terminal epoch. Successful client closure is not a claim that a rejected candidate was admitted.

Qualification, migration or native outcomes without sufficient proof remain HELD under the same original owner. There is no typed recoverable prepublication rejection protocol in this release; do not turn an exception into a successful abort, resume an uncertain worker, clear a lease, or promise uninterrupted background processing after an unproven failure. Such failure tests must preserve data and custody and refuse publication or false completion. The proposed additional rejection-recovery protocol is future work, not an alternative admission path.

## Current foundation

- Connected canonical backend capture/restore, native dual-backend work, actual restored Inquiry native forms, paired UI/API routing publication and Contract expiry handoff are now tracked in the [integration ledger](../../reports/qa/update-restore-integration-20261019.md). Their distinct source/database scopes and failed authoring runs remain explicit. They do not yet constitute one complete frozen-release update/restore proof or enable production online admission.

- All three current production application images now exist as independently imported config/rootfs identities on the backup host, with no tags or application startup. Inquiry passed native closure and unchanged foreign comparison; earlier backend/frontend ambient failures remain preserved. Accepted private ciphertexts remain retained after exact redundant-plaintext retirement. Fresh bounded old-test payload retirement supplied space without removing the shared diagnostic image or production recovery objects. See [Inquiry/current image-set evidence](../../reports/qa/actual-inquiry-private-image-import-20261019.md) and [exact test-payload retirement](../../reports/qa/obsolete-local-test-payload-retirement-20261019.md). Full coherent application restoration remains pending.

- The exact current frontend config/rootfs also passed actual tagless backup-daemon import and native closure; its independent cipher remains retained after exact scratch retirement. The foreign comparison remains false after an unrelated replacement. Its earlier capacity refusal remains historical; later scoped cleanup supplied space for the Inquiry import described above. See [frontend evidence](../../reports/qa/actual-frontend-private-image-import-20261019.md).

- The actual backup daemon now also contains the exact current production backend config/rootfs image, imported without tags or container startup after fresh filesystem allocation/inode admission. Its redundant plaintext alone was retired; independent ciphertext remains retained. Native closure and exact daemon identity passed, while the overall foreign comparison remains false after an unrelated container appeared. Frontend/Inquiry native imports subsequently passed their scoped checks; full coherent application restoration remains pending. See [backend import evidence](../../reports/qa/actual-backend-private-image-import-20261019.md).

- Explicitly closed production-base diagnostics now had only their exact stopped container and four derived copies retired, recovering an observed net 1,530,531,840 bytes. Original backup bytes, imported PostgreSQL image and proof history remain retained. The separate foreign comparison is false and remains recorded. See [scoped retirement evidence](../../reports/qa/closed-base-derived-retirement-20261018.md).

- Those current production image exports now also passed actual dual-recipient encryption and complete local decryption, with native closure and all six source services preserved. A disposable-key native fixture additionally verified independent RSA readback and corruption/retry refusal. Actual restricted transfer and independent fresh-inode custody/RSA decryption have subsequently passed scoped component checks; the custody host comparison remains false. See [independent custody evidence](../../reports/qa/independent-production-application-image-custody-20261018.md) and [image cipher evidence](../../reports/qa/production-application-image-encryption-20261018.md).

- The current production backend/frontend/Inquiry immutable image bytes now have native-owned private exports with verified archive graphs and full local gzip round trips. Six healthy serving identities were preserved. Independent custody, actual expanded diff-ID verification and tagless native imports subsequently passed their scoped component checks; full application restoration remains pending. The earlier measurement observed unchanged foreign services and retains its prior custody limitation. See [expanded graph evidence](../../reports/qa/independent-production-application-image-measurement-20261018.md) and [actual image export evidence](../../reports/qa/production-application-image-export-20261018.md).

- A private HR domain journal now persists planned/in-flight file work and exact immutable version receipts with cleanup rows; reopened actors cannot resume it by lease expiry. Real PostgreSQL recovery-race, JSON-null, current-client/pre-column cleanup and administrator-retry regressions passed, alongside native stage/restore/removal and actual authorized HTTP cases. Private actual upload/initial-erasure route composition subsequently passed; both legacy cleanup services refuse raw work in that bound runtime. Complete writer/reference coverage, physical erasure and ordinary runtime activation remain pending. See [route composition evidence](../../reports/qa/hr-file-runtime-profile-20261019.md), [domain journal evidence](../../reports/qa/hr-erasure-file-journal-20261019.md) and [underlying storage evidence](../../reports/qa/hr-versioned-file-transaction-20261018.md).

- Private two-key file relocation now preserves both claims through destination publication, source deletion history and a durable pair receipt. Actual interrupted-owner, capacity contention and stale-restore refusal passed alongside core/stream/upload/legacy regressions. Private HR route composition subsequently passed; complete runtime/reference coverage and physical erasure remain pending. See [move evidence](../../reports/qa/versioned-file-move-20261018.md).

- A private admitted file publisher now retains independent content before live publication/ACK, ordered replacement/deletion history and unresolved interruption holds. Its explicit Dispatch adapter, actual lost-Node refusal, cross-process capacity reservations and ten Linux tests passed, with frozen reviews and file/PDF regressions. Ordinary runtime construction is unchanged. The 10,000-head metadata cut still took 33 seconds when warm; a precomputed index, full writer/legacy/privacy coverage and native controller integration remain required. See [per-write file evidence](../../reports/qa/versioned-file-publication-20261018.md).

- A hash-pinned sealed-file reader now materializes independent immutable objects outside the write pause. An actual reader process stopped mid-copy while a later exclusive cut changed live files; it then restored the original bytes. Corruption/selection refusal and the complete 10,000-generation/interruption regression passed, with both frozen reviews. Capture still copies live files under EX10; per-write versions and a bounded coherent cut remain required. See [sealed materialization evidence](../../reports/qa/sealed-file-generation-20261018.md).

- The owned global census now validates registered Inquiry v2 incarnations separately from backend PostgreSQL ownership. It requires actual private lock state, a QUIESCENT work claim and pinned SQLite identity, rechecks all claims/identities, refuses orphan work and requires zero PostgreSQL sessions for Inquiry's audit namespace. Component capture also rejects a substituted Inquiry source. Actual serving and retired Next runtime checks, nine negative cases, backend v2 component regression and diagnostic image packaging passed; host/image admission and coherent Inquiry snapshot proof remain pending. See [Inquiry census evidence](../../reports/qa/online-inquiry-fleet-census-20261018.md).

- Inquiry's thirteen action bodies and sole Prisma query/transaction owner now
  compose native SQLite completion ownership without PostgreSQL credentials.
  Actual early-return, lost-Node committed values, interactive/batch/rollback
  Prisma behavior, legacy-fence/logging faults, eight Linux guards and a full
  Linux Next build passed. Ordinary startup still refuses online configuration;
  actual native Next action overlap and strict coherent Inquiry census remain
  pending. See [Inquiry completion evidence](../../reports/qa/online-inquiry-completion-20261018.md).

- Private v2 coherent capture now includes a bounded registered-backend census
  binding actual read-only grants, native locks/claims and QUIESCENT work journals
  to fresh visible SQL observations. Composed PostgreSQL/file/SQLite capture and
  exact local restoration passed, alongside the legacy 427-migration/541-relation
  regression. Host/image registration, Inquiry and independent production recovery
  remain separate required proofs. See
  [registered backend capture](../../reports/qa/online-registered-backend-capture-20261017.md).

- Native-owned v2 capture scheduling now queues new HTTP work while prior SQL
  finishes, retains CLOSING after capture-owner death and reopens only after the
  same guardian proves actual native/SQL closure. Exact queued-write, killed
  launcher, bounded-history and legacy native regressions passed. An OPEN/EX10
  release race was corrected. This does not prove fleet closure or continuous
  recovery, and production startup remains disabled. See
  [durable capture scheduling](../../reports/qa/online-durable-capture-admission-20261017.md).

- A native-owned private component worker now composes real PostgreSQL SHARE locks/exported snapshots, independent file versions and SQLite backup. Actual 427-migration/541-relation overlap, lost client acknowledgement, queued later writes, isolated logical/file/SQLite restoration and simultaneous worker/client death passed locally. The guardian retains FD10 through native and tagged SQL completion. This does not yet fence the production fleet, establish continuous independently restored application coverage or admit online switching. See [coherent component evidence](../../reports/qa/coherent-component-capture-20261017.md).

- Private independent file generations now retain copied content objects, contiguous immutable capture history and deletion lineage under the actual exclusive Linux gate. Native old/new restores, in-place live changes, same-size corruption and interrupted-process refusal passed in the existing local project. This component is not integrated coherent application capture, privacy finalization or production admission. See [file generation evidence](../../reports/qa/file-generations-20261017.md).

- Shared PDF/Accounting/Dispatch/performance artifact writers and eight multipart configurations now publish complete files atomically and own actual upload/error cleanup and async callback completion. Actual Linux stream/process death, retained readers, collision/alias guards, real HTTP abort/rejection/early-response cases and Chromium PDF persistence passed. This is local file publication, not immutable generations, coherent capture or independent application recovery. See [file publication evidence](../../reports/qa/durable-file-publication-20261017.md).

- The ordinary backend now has a native guardian around its actual startup and sole Prisma pool. It retains FD9 through native descendants and cluster-wide tagged SQL, preserves exact post-disconnect commits, and durably refuses replacement/control/checkpoint/rollback on uncertain owner death. Actual existing-project PostgreSQL acceptance, protected migration/Inquiry regressions and configuration failure/reopening checks passed. This is implemented for the single ordinary owner, not deployed or distributed online slot/worker fencing. See [native ownership evidence](../../reports/qa/native-runtime-ownership-20261017.md).

- Actual immutable Next images now passed real-browser overlap through a durable switch, retained native RSC, proxy restart, exact old asset retrieval, new-slot failure and code rollback without changing data. The original form stayed intact; uncertain transport stayed HELD, and actual held-root restart refused before listeners. Compiled ERP API producer identity, anonymous public/private session behavior and native worker legacy-cache retirement/form preservation also passed. This remains local acceptance, not production slot/control fencing, Inquiry actions, a literal elapsed-24-hour run or whole-platform/API compatibility. See [immutable browser overlap evidence](../../reports/qa/immutable-browser-overlap-20261017.md).

- An actual independently decrypted local-cluster base plus eight streamed WAL segments now completed native backup verification, point-in-time replay of a post-base exact decimal transaction and graceful shutdown on the backup server. OCI index/config translation, inherited recovery hooks, implicit writable image volumes, native closure and restored WAL permissions were exercised and corrected; fourteen foreign services were unchanged. This is a physical component, not a coherent production application point. See [independent base/WAL replay](../../reports/qa/independent-base-wal-replay-20261017.md).
- Slot-free native WAL streaming now passed both ordinary and lost-client completion locally, including exact temporary authentication restoration. PostgreSQL validated the actual streamed records and rejected damaged CRCs. A closed component was encrypted for a retained local test key and the real independent RSA authority; backup-host authenticated decryption, ciphertext equality and corruption rejection passed without changing thirteen foreign containers. This is a bounded local-cluster component, not continuous production capture or coherent base/file/SQLite recovery. See [streamed WAL evidence](../../reports/qa/postgres-streamed-wal-20261017.md).
- Private PostgreSQL prerequisites now verify exact WAL segment bytes/names and capture a bounded physical base under native descendant ownership. Actual PostgreSQL rejected damaged WAL and verified a physical base from the existing independent DR cluster. Independent RSA decryption, corruption rejection, native physical boot and three unchanged business fingerprints also passed. These helpers publish no healthy application point or online admission. Continuous encrypted capture and file/SQLite/privacy coherence remain required. See [WAL evidence](../../reports/qa/postgres-wal-coverage-20261015.md) and [private base/replay evidence](../../reports/qa/postgres-private-base-20261015.md).
- Release/configuration preflight measures protected source sizes, runs reference-aware local cleanup and requires restricted remote cleanup/capacity verification before builds or maintenance. Missing configuration/evidence or insufficient space aborts while the current release still serves users.
- Cleanup removes only project-owned images and explicitly terminal stopped containers without protected references. Unknown state is retained. Checkpoints, current/rollback images and remaining containers protect their referenced images. The 24-hour image cooling-off period is not the browser compatibility contract.
- Checkpoint retention keeps two complete restore-verified independently read-back points. Replacement bytes are checked before deleting an old archive. Active and incident-held points are protected, including local holds on remote copies. Unreadable local evidence blocks remote pruning. Durable intent/completion records support inspection of interrupted deletion; incomplete cleanup fails closed.
- Managed background schedulers prevent new jobs during shutdown and await running job promises. Passive candidates expose private probes, reject business HTTP/Socket.IO, and skip recovery finalization, cutover and deliveries. There is no flag to promote this role into a serving runtime.
- A private kernel admission primitive now retains a frozen shared gate inode through actual HTTP completion, including async durable completion, response callbacks and client disconnects. Independent processes and a competing exclusive boundary passed native Linux acceptance inside the existing local backend. Constant-space durable busy epochs now bind actual native incarnations and the exact acquired gate; uncertain publication retains the gate and restart cannot settle orphaned work. Exact PostgreSQL orphan completion and full worker/control/Inquiry integration are still required; no production role/admission was enabled. See [kernel/HTTP evidence](../../reports/qa/kernel-write-admission-20261017.md) and [runtime journal evidence](../../reports/qa/runtime-boundary-journal-20261017.md).
- Cooperating notification workers now commit per-device Web Push intents before provider contact, refresh authorization and preserve uncertain outcomes without automatic resend. Immediate delivery and daily digests share these identities. Existing unmodified workers must retire before adoption; this ledger does not itself fence them. See [device delivery evidence](../../reports/qa/notification-device-intents-20261015.md).
- A private database observer now binds pooled application namespaces and reports exact runtime sessions/prepared-work under verified database identity and effective statistics privileges. Actual PostgreSQL acceptance preserved a commit after its client lost acknowledgement and left an unrelated transaction untouched. This observation does not prove native retirement or grant production admission. See [database boundary evidence](../../reports/qa/runtime-database-boundary-20261017.md).
- Native runtime admission also passed across two passive containers in distinct PID namespaces sharing one frozen Linux gate: one runtime's completion did not release another's work, drain timeout retained ACTIVE state, and an exclusive boundary blocked new admission. Both helpers exited naturally after completion; canonical local services retained their exact identities and start times. This remains private diagnostic acceptance, with no production promotion authority. See [cross-container evidence](../../reports/qa/runtime-cross-container-20261017.md).
- Composed HTTP/background admission now passed real Express/Prisma transactions across two diagnostic containers: early responses and lost HTTP connections retained unfinished work, timeout did not release ownership, and exact commits survived without duplicates. Helpers exited naturally and their isolated database was removed only after zero remaining tagged SQL sessions. This is not production integration or financial-domain proof. See [request/database completion evidence](../../reports/qa/runtime-request-database-20261017.md).
- Realtime session/resource checks now participate in recovery and retirement drain. Read-only session admission, per-emission authorization, clock-bound authority deadlines and an optimistic MVCC fence prevent stale connection authority; concurrent changes conservatively suppress events. Native Socket.IO/actual PostgreSQL acceptance and Linux maintenance-marker failures are recorded in [realtime evidence](../../reports/qa/realtime-retirement-20261015.md). Durable REST catch-up and performance proof remain mandatory before adoption.
- Notification browser surfaces now recover through authoritative REST reads after reconnect/focus and visible polling, retain loaded depth and preference edits, and bind each read/mutation to fresh account/session identity. Real PostgreSQL/HTTP/Socket.IO enforcement and controlled compiled-browser acceptance are distinct proofs. This covers the notification surfaces, not platform-wide drafts or retained browser activation; performance and complete release acceptance remain required. See [catch-up evidence](../../reports/qa/notification-catchup-20261017.md).
- Common private API, internal hiring and native Accounting document reads now use account/session denial constraints. Session loss hides private background content while retaining the React tree and permits same-owner reauthentication before cookie/session creation; no business operation is replayed automatically. Late request/login outcomes cannot replace current ownership, and transient network errors do not force reauthentication. Actual PostgreSQL/auth-cookie tests and compiled-browser unsaved-form/zoom/viewport acceptance passed. This is not persistent draft handoff or the complete 24-hour contract. See [session continuation evidence](../../reports/qa/session-continuation-20261017.md).
- The ordinary contract editor now archives original-version draft bytes before a user-requested revision refresh, waits for strict browser storage commit/read-back/owner verification, retains the original recovery revision and exposes authorized exact downloads through bounded pages in a focused sheet. Owner-scoped navigation/autosave preserves unowned legacy bytes. Actual browser quota denial, prior-reader compatibility, 275-copy pagination and compiled editor/zoom/download acceptance passed. This covers revision refresh in that workflow; retained release expiry, other workflows and in-flight uploads still require complete handoff acceptance. See [draft handoff evidence](../../reports/qa/contract-draft-handoff-20261017.md).
- Express 4 business and recovery-control handler promises are observed independently of response completion. Client disconnects and early responses do not release unfinished async work. Explicit response-event idempotency/audit/export/metric writes also participate in the drain. Download receipt and audit share one transaction reserved before streaming; rejected callbacks are contained. Callback middleware without a completion signal blocks retirement rather than being guessed complete. Actual Linux Express tests verify disconnect/transaction completion and survival after real expired Prisma authorization transactions, including recovery and readiness paths. Detached backup work starts after its initiating response leaves the HTTP drain; its separate recovery owner remains required. This is not distributed runtime fencing or proof of all domain paths.
- Recovery's mutation drain allows pure reads to continue. GET handlers with future response-event writes reserve that work when registering the callback; their reservation blocks snapshot preparation until completion or proven cancellation. New reservations are rejected while recovery admission is closed. An already-admitted mutation can finish its outcome/audit work. Runtime retirement separately awaits all requests and jobs under a common four-minute drain budget; a timeout is failure, not permission to kill and declare success.
- `docker-compose.online-acceptance.yml` adds an opt-in diagnostic candidate inside `sabalanerp-local`, with compiled worktree output read-only and an isolated database in the existing PostgreSQL service. It is not immutable release acceptance.
- Private migration primitives now couple narrowly generated nullable-column expansions and resumable non-null-source mirrors to the owned deployment lease, immutable release/step identity and native Prisma history in bounded transactions. Actual concurrent PostgreSQL writers, lock/lease/ledger failures, NULL intent and schema/trigger drift are covered. Existing application triggers, nullable-source mirrors and unproven SQL remain rejected. The new registry preserves identities and a minimum 24-hour retirement window; it does not itself keep browser runtimes alive. No online mutation/promotion entry point is exposed. See [migration primitive evidence](../../reports/qa/online-migration-primitives-20261015.md).
- The protected runner now uses a byte-exact transactional bridge for the two reviewed pending migrations. It checks all pending strategies before any DDL and validates existing owned receipts/catalog even on zero-pending retries. Bootstrap installs the frozen historical prefix, adopts its database lease, then uses the same receipt-producing bridge; unknown native history is never adopted. A native descendant guardian retains ownership through fresh SQL completion and leaves durable refusal on uncertainty. Actual intermediate-CLI failure, separate SQL completion, replacement-marker refusal, bootstrap, read-only configuration status, HR operations and logical restore passed locally. This code has not been deployed and grants no online admission. See [protected command evidence](../../reports/qa/protected-deployment-cli-20261017.md).
- ERP builds now finalize immutable browser/Next identity and reject conflicting runtime overrides. A private selector preserves per-request legacy/build/action/asset identity without shared version cookies or automatic expiry refresh. A real existing-project Next runtime and browser verified versioned assets, RSC headers and override rejection; retained-build traffic switching, native action overlap and durable draft handoff remain unimplemented admission requirements. See [browser identity evidence](../../reports/qa/browser-build-identity-20261015.md).
- A private HTTP transport primitive preserves the selected build and raw native-action bytes, bounds memory/deadlines, rejects API/path/generation ambiguities and does not retry actions across slots. Real HTTP fixtures cover disconnected clients and ambiguous outcomes. Durable immutable transport intents are now required before upstream contact, and completion is fsynced before release; replacement instances observe unresolved work. The existing pre-provisioned journal root and its ancestry are synced before admission, and missing/replaced roots fail closed. Fenced instance identity and independent application/control-task drain are still required before production integration. It has no production entry point. See [transport evidence](../../reports/qa/browser-transport-primitives-20261015.md).
- A private durable routing store now preserves contiguous immutable publication generations under the exact retained native exclusive lock and repeated release-owner checks. Real Linux multi-release/restart, rollback/re-retirement support promises, asynchronous caller mutation, actual 8,192-entry capacity and interrupted publication tests passed. Previous complete traffic remains readable when a new publication is refused. This is storage acceptance, not an online listener, actual retained-image browser overlap or production promotion. See [routing storage evidence](../../reports/qa/browser-routing-storage-20261017.md).
- Inquiry's existing production SQLite shape now has bounded protected-owner baseline adoption and immutable history. Ordinary image startup verifies an existing database read-only instead of pushing schema or resetting administrators. Current-code restoration transforms only a verified private legacy stage, binds exact original/target bytes and business values, and verifies those identities before finalization. Old-image rollback retains its original schema. A genuine encrypted legacy point completed full independent restoration, native read-only Inquiry startup and unchanged foreign-service checks. See [Inquiry migration evidence](../../reports/qa/inquiry-owned-migration-20261015.md). Compatible overlapping Inquiry migrations/actions and online activation remain pending.

These foundations do not enable online production DDL, backfills or switching. The existing protected runner remains governed by [zero-data-loss-deployment.md](zero-data-loss-deployment.md); its existing maintenance deadline is not evidence of the new ten-minute workflow budget.

## Independent destination provisioning

Stage a reviewed root-owned, non-writable operations bundle at `/opt/sabalanerp-recovery` on the backup host. Supply two distinct Ed25519 **public** key files to `deploy/scripts/provision-backup-host.sh` as root. Keep private keys/passwords out of the bundle and Git. Provisioning validates sshd before reloading and does not stop or clean unrelated services.

`sabalan-backup` is chrooted SFTP with writable `/checkpoints`. `sabalan-backup-ops` accepts only `preflight <required-bytes>`; a root wrapper uses fixed trusted paths, project, audit and lock. Neither account belongs to Docker/sudo groups. Narrow sudoers authority grants only the validating wrapper; production cannot access the independent recovery private key.

Configure the host, accounts, operations key and pinned known-hosts file from `deploy/.env.prod.template`. Mount SFTP using the separate transfer key; preflight verifies the exact source `sabalan-backup@<host>:/checkpoints`. Independently test authentication, forbidden commands, jail escape prevention, decryption-key separation and full restore before deployment. Having provisioning code in Git does not mean it has run on a server.

On 2026-10-14 the restricted accounts and trusted operations bundle were provisioned on the existing backup host. Real key authentication, SFTP upload/read-back equality and cleanup of the diagnostic file, denied `/root` access, three forbidden operations commands and successful capacity preflights were observed. Existing Fintech workload was preserved. Production now has restricted transport/operations credentials and a separately verified enabled systemd mount at `/mnt/sabalanerp-independent-recovery`. Two encrypted checkpoints and a retrievable immutable image archive were transferred directly between hosts with full read-back hashes. Independent recovery and application-key custody were provisioned outside the transfer jail. **Both** checkpoints completed full isolated PostgreSQL/SQLite/file/application/business-data restoration on the backup host. After matching both proofs and mount-visible fingerprints, the active runner's destination environment was atomically adopted under its deployment lock. See [independent recovery evidence](../../reports/qa/independent-recovery-20261014.md). Full online production admission remains incomplete. The production application was not updated.

The native online ownership slice now binds private serving/jobs/capture
incarnations to actual immutable scope mounts, guardian ancestry, per-runtime
FD9, global shared FD11 and exclusive worker FD12. Capture additionally proves
the exact issued FD10. A durable global worker fence prevents replacement after
client and guardian death even if the kernel lock closes. Two actual Prisma
pools overlapped with one worker, lost-client decimal commits survived, and
legacy protected commands refused registered fleets. Main startup, release
admission and public online switching are still disabled. See
[native online ownership evidence](../../reports/qa/online-native-ownership-20261017.md).

## Admission work still required

Private HR runtime composition now exercises actual upload and initial Job
Application/Personnel erasure routes with one native completion owner and
explicitly enrolled publications. Real administrator HTTP/session, committed
upload audit failure, validation cleanup, late graph rollback and legacy
cleanup/recovery refusal passed. No ordinary startup selector was added; full
shared-file reference/privacy coverage and production admission remain pending.
See [HR route composition evidence](../../reports/qa/hr-file-runtime-profile-20261019.md).

Private versioned Personnel erasure now stages explicitly enrolled roots,
commits access preparation separately from graph deletion, resolves original
parent outcomes before compensation and refuses to overwrite later access
changes. Actual PostgreSQL/file/session tests passed. Qualification also fixed
the graph's unsupported assumption that every model has an id column, preserving
complete primary/foreign-key tuples and existing immutable guards. Full domain
strata, public composition and online admission remain pending. See
[Personnel erasure evidence](../../reports/qa/hr-versioned-personnel-erasure-20261019.md).

Private HR parents now declare their versioned file protocol before any child
plan exists. The legacy expiry worker and actual administrator cleanup route
refuse declared or unknown protocol parents even with no cleanup children.
Actual empty-file Job Application deletion, HTTP authorization, native recovery,
legacy and pre-column regressions passed. This does not activate Personnel or
production routes. See [empty-plan ownership evidence](../../reports/qa/hr-empty-file-protocol-ownership-20261019.md).

Private legacy-file baseline adoption now has seven native acceptance cases,
including actual interrupted-owner death. It does not activate ordinary writers
or certify privacy/controller coverage. See [baseline evidence](../../reports/qa/versioned-file-legacy-20261018.md).
Earlier 434-migration financial and concurrent migration tests also passed.
Two private restored-copy attempts now passed the financial scenario using the
actual immutable production image and its original client, preserving original
configured-ledger rows and retained history. Both attempts failed their separate
ambient fleet comparison, so whole-component acceptance and production admission
remain closed. See [actual-image evidence](../../reports/qa/actual-image-customer-overlap-20261019.md)
and [earlier financial evidence](../../reports/qa/current-accounting-and-migration-20261018.md).
An exact old production schema model regenerated for a local diagnostic now
demonstrably fails to read a real new credit-funded allocation. Retirement and a
reader-compatible rollback predecessor are therefore required before enabling
that representation. This is not an actual production-image overlap test. See
[old-reader diagnostic](../../reports/qa/production-old-reader-credit-overlap-20261018.md).

The new coherent **diagnostic** capture also completed independent RSA decryption,
file/SQLite verification and a native 427-migration PostgreSQL restoration on the
backup host. PostgreSQL shut down normally; fifteen persistent foreign service
identities were preserved. A concurrent foreign QA replacement failed the broader
ambient identity check, so the attempt remains explicitly unaccepted as a whole.
Exact failed/terminal diagnostic ownership was closed with reviewed native proofs;
no healthy production recovery point or online authority was published. See
[independent component observations](../../reports/qa/independent-coherent-component-20261017.md).

1. Prove continuous coherent recovery: PostgreSQL base/WAL coverage, immutable file versions/deletion lineage, consistent Inquiry SQLite/coordination, retrievable compatible image bytes, privacy/erasure, encryption and independent restoration. Verify coverage throughout release.
2. Add distributed serving/control/worker fencing and complete domain/control-task drain acceptance. The single-runtime HTTP promise adapter does not cover detached unregistered work, independent recovery control tasks or non-cooperating older runtimes. Unresolved callback work must be determined before retirement. Preserve external-provider ambiguous outcomes and prevent duplicate ownership effects.
3. Admit versioned expand/backfill/activation/contract manifests with old/new semantic compatibility, bounded lock waits, concurrent-write correctness and recoverable partial DDL/ledger state. Preserve financial/quantity evidence and release attestations.
4. Add persistent proxy routing to immutable slots and journaled handoff/rollback retaining current data. Preserve 24-hour browser assets, RSC and Inquiry actions, scoped drafts, session revocation, private caches and realtime catch-up with real browser tests.
5. Extend Inquiry's controlled baseline with proven compatible versioned changes and overlapping native actions. Independent legacy-restore acceptance passed. Keep unchanged Inquiry running for ERP-only updates. The ordinary-startup mutation removal is implemented, not yet deployed to production.
6. Exercise overlap, retries, disconnects, uploads/PDFs, lock timeouts, crashes, lease loss and independent restore in the existing local Compose project. Compare committed business identities/amounts rather than readiness alone. Rehearse ten-minute affected-workflow failure/recovery budgets.

Require architecture checks, affected builds/tests, domain/browser acceptance, applicable design-system checks and independent Standards/Spec reviews on one frozen candidate. A PASS field, signature or manual partial promotion cannot replace these proofs. Keep Issue #405 open until the full program is demonstrated.

- Private HTTP admission now shares its actually acquired completion reference with nested versioned-file work and reserved future callbacks. Six native HTTP/file cases, 31 existing admission regressions, actual two-container SQL and native host/capture/census tests passed. Early responses/disconnects retain unfinished writes; fresh HTTP waits outside capture. The obsolete first SQL fixture remains unaccepted, with original state/data preserved and actual owner closure separately verified. No serving role or recovery point is enabled. See [borrowed completion evidence](../../reports/qa/http-borrowed-completion-20261018.md).

- An independent Python reader now materializes the Node per-write file cuts without reading mutable heads, pending work or live paths. Six native tests passed, including a real stopped reader while later admitted writes/deletion and EX sealing completed. Review regressions reject live-source destinations and verify actual producer-admitted histories beyond 512 MiB using bounded concurrent streaming. Restore timing is outside the write pause and is not application RTO certification. Full protected writer/privacy coverage, coherent controller integration and independent new-chain restore remain required. See [versioned-file reader evidence](../../reports/qa/versioned-file-reader-20261018.md).

- Private per-write file publication now accepts streams without whole-file buffering and retains real admission through actual input destruction, including suppressed close events and post-EOF failures. Eleven native cases and independent Python restoration passed; companion Buffer, HTTP, upload and Chromium PDF evidence is scoped to its exact source identity. This does not activate protected upload/privacy paths or public online serving. See [stream publication evidence](../../reports/qa/versioned-file-stream-20261018.md).

- Explicit private multipart composition now preserves immutable upload receipts and publishes deletion lineage during rejected-request cleanup. Native HTTP acceptance proves root confinement, stale cleanup refusal and completion of already-admitted uploads after fresh capture admission closes. Ordinary routes remain unchanged pending complete controller/privacy coverage. See [versioned multipart evidence](../../reports/qa/versioned-upload-20261018.md).

- Privacy erasure completion now requires resolved evidence for every required copy location. Unknown/missing copies and elapsed backup retention cannot certify deletion; actual PostgreSQL regressions cover withdrawn completion and post-restore erasure replay. This closes false-completion paths, not independent physical cleanup or complete retained-version inventory. See [copy evidence acceptance](../../reports/qa/performance-erasure-copy-20261018.md).

- The existing recovery background-write entry point now composes a one-shot private native jobs owner with actual completion, without replacing ordinary protected-control admission. Native two-pool/one-worker, exact lost-acknowledgement writes, v2 capture/census and interrupted-capture acceptance passed. Real scheduler/provider/control integration and public release admission remain required. See [scoped background evidence](../../reports/qa/scoped-recovery-background-20261018.md).

- Private physical-base capture now holds ownership through successful-client
  PostgreSQL closure, retains ambiguous failed handshakes and post-reap audit
  failures, and bounds native extraction/verification storage. Exact Linux fault
  regressions and real read-only PostgreSQL overlap passed. This admits only a
  confined component attempt, not a healthy point or release. See
  [closure and capacity evidence](../../reports/qa/physical-base-closure-budget-20261018.md).

- The current production PostgreSQL physical component now passed native backup
  verification, dual-recipient encryption/local round-trip, full off-host cipher
  readback, backup-host durability and independent RSA decryption. All six source
  services and sixteen backup-host foreign services retained their identities
  during the respective accepted operations. Exact-image native boot, continuous
  WAL and coherent full application recovery remain pending. See
  [production physical component](../../reports/qa/production-physical-base-20261018.md).

- The exact production PostgreSQL image was independently materialized from its
  protected multi-image archive and imported without tags. The original
  materialization attempt remains unaccepted after a foreign-service comparison
  failure; separate reviewed file-only closure and component verification do
  not manufacture its missing native completion receipt. The import persisted
  actual native completion before observing foreign workloads. No database
  boot or healthy application point is implied. See
  [exact-image evidence](../../reports/qa/production-base-image-materialization-20261018.md).

- The actual production physical database component now also passed native
  backup verification and exact-image PostgreSQL 15.16 restoration on the
  independent backup host. Its full 425-migration identity, restored counts
  and normal native shutdown were verified. Broader ambient foreign-service
  comparison remains false, and continuous WAL/coherent application restoration
  remain pending. No healthy point or online authority was published. See
  [native production component evidence](../../reports/qa/production-base-native-restore-20261018.md).

- The three current production application images have now each been independently
  authenticated, translated from their OCI identities and imported by exact
  config/rootfs identity on the backup host without starting application containers.
  Backend and frontend native component imports passed but their broader ambient
  comparisons remained false after unrelated foreign workload changes; Inquiry
  also passed the broader comparison. These do not establish a healthy application
  recovery point. See [backend](../../reports/qa/actual-backend-private-image-import-20261019.md),
  [frontend](../../reports/qa/actual-frontend-private-image-import-20261019.md) and
  [Inquiry](../../reports/qa/actual-inquiry-private-image-import-20261019.md).

- Private file owners now provide branded root-confined ports, generation-bound
  publication and destination-bound relocation. Native acceptance covers concurrent
  root incarnation replacement, stale compensation and refusal to resurrect bytes
  after a later PUT/DELETE. Dispatch runtime accepts an explicit storage port;
  ordinary startup remains unchanged. Full orphan/repair integration, all protected
  writers and privacy accounting are still required. See
  [root scopes](../../reports/qa/versioned-file-root-scopes-20261019.md),
  [conditional publication](../../reports/qa/versioned-file-conditional-publication-20261019.md)
  and [destination generation](../../reports/qa/versioned-file-destination-generation-20261019.md).

- Explicit Dispatch orphan composition now binds reconciliation and cleanup to
  audited file generations. Durable settled-state reads refuse unresolved native
  publication, malformed evidence and deletion history before business-file
  mutation. Ten native orphan cases, nine root/read cases and 36 domain cases
  passed, with both frozen reviews. Ordinary activation, raw artifact repair,
  joined database/native-file acceptance and full protected writer coverage remain pending.
  See [orphan lifecycle evidence](../../reports/qa/versioned-dispatch-orphan-storage-20261019.md).

- Real PostgreSQL audit JSON now round-trips the exact quarantine receipt through
  cleanup's existing key lock/reader; legacy and malformed receipts remain null.
  Acceptance uses a schema-only isolated database in the existing local server,
  preserves immutable triggers, and retires that database after client closure
  and identity checks. File staging stops at the port, so this is not joined
  native-file or full application acceptance. The initial failed harness left
  six explicitly documented canonical-local QA audit rows intact. See
  [audit JSON evidence](../../reports/qa/dispatch-orphan-audit-json-20261019.md).

- Joined native acceptance now exercises the actual reconciliation/quarantine/
  audit-generation/cleanup path with real PostgreSQL and Linux file versions,
  preserving the original immutable bytes after live removal. The private pool,
  admitted work, actual SQL census and exact isolated database retirement passed,
  with source bytes bound directly to compilation and both frozen reviews. This
  is normal-path component acceptance; crash recovery, raw repair and production
  admission remain pending. An earlier failed diagnostic database remains held.
  See [joined native evidence](../../reports/qa/dispatch-orphan-joined-native-20261019.md).

- A deny-only financial predecessor now rejects new source-share semantics
  inside application transactions and at database write/TRUNCATE boundaries.
  Private PostgreSQL acceptance covers bounded lock refusal, late-DDL atomic
  rollback, legacy bank/refund/reversal commands and full reads with the
  regenerated production-425 Prisma model. No OPEN state or activation path is
  provided. Populated expansion, actual old-image overlap, fleet retirement,
  compatible rollback custody and a separately evidenced activation remain
  required; generic migration admission is unchanged. See
  [closed financial evidence](../../reports/qa/customer-semantic-barrier-20261019.md).

- A private populated financial rehearsal now installs the frozen 425 historical
  prefix plus two infrastructure migrations, commits real legacy financial
  commands, and executes all eight financial/barrier files and history records
  atomically. A final-history failure preserves the complete legacy snapshots;
  successful installation preserves both readers and an additional retried
  legacy receipt. This is rebuilt historical source/model acceptance, with a
  private-database-only compiler and no production executor or activation
  authority. The genuine protected expansion owner, actual image/fleet overlap,
  full financial strata and recovery/browser gates remain pending. See
  [populated rehearsal evidence](../../reports/qa/closed-customer-expansion-20261019.md).

A private versioned Job Application command now persists every file plan before
staging, locks the original parent before graph writes, and fences failed graph
transactions before exact-version compensation. Actual native cases cover normal
erasure, concurrent domain changes, late SQL failure, fresh retry and two competing
requests. Public route/Personnel composition, unknown-native recovery and physical
erasure remain pending. See
[private command evidence](../../reports/qa/hr-versioned-job-application-erasure-20261019.md).

HR multipart consumers now retain each upload before submitting its reference
to SQL, preserve committed/uncertain files through later errors, and await only
their original unreferenced upload's cleanup. Real-router native acceptance
reproduced and repaired post-commit deletion, partial-batch deletion and rejected
upload leakage. Versioned mode, complete metadata/reference census and initial
erasure integration remain pending. See
[upload reference safety](../../reports/qa/hr-upload-reference-safety-20261019.md).

The private actual-image rehearsal additionally distinguishes successful native
migrations from retained historical attempts: the measured source has 425
successful rows and one rolled-back row. Its separate compiler requires that
exact complete retained-row hash and the exact successful prefix, preserving
all history through 427/428 to 435/436 (successful/total). This is no production
history adoption, and does not widen bootstrap, bridge or online admission.
See [actual-image qualification](../../reports/qa/actual-image-customer-overlap-20261019.md).
