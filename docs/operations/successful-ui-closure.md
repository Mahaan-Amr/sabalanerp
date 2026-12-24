# Protected closure of successful UI 9a9b

This [operator](../../deploy/scripts/successful_ui_closure.py) targets only
`ui-9a9bac9b5b2740488a7a0c3dcd03832f` in the pinned QA boot. Publishing it
grants no action. The historical 64cb shutdown, rollback, safety database,
original vault, incident holds and both generation lock custodians remain
untouched. No lock is reopened or duplicated. Do not start API, release
custody, reclaim a source, retry a claim or clear a hold.

## Required state and trust

Apply [protected isolated host controls](protected-rehearsal-linux-host.md).
Obtain separate shutdown authority and a protected writer-free window
after successful qualification, promotion, verified rollback and complete
journal closure. Preserve the authenticated socket evidence. The owner
of the running workload must separately quiesce application services,
workers, writers and the deployment controller. Keep all evidence.
This tool only accepts healthy PostgreSQL as the sole running container.
Any other container must be independently identified and cleanly exited.
It cannot retire FD9. Both deployment lock files must have no holder,
no open descriptor and their original inodes. Never kill a custodian or
release a lock to make these checks pass. Resolve any mismatch separately.

Use the actual V2 startup, predecessor and renewed freeze chain. Keep
original files and independently check the LF operator bytes including
held_ui_transfer.py, the boot routines, both freeze scripts and their
admissions. Provision no invented records. The old transfer library is
loaded solely for its pinned read-only checks and directory sync helper.
No earlier shutdown routine is invoked. Existing receiver 143730 FD4
and passive escrow 142890 FD11 must remain parked with the generation
flock. The actual launcher 144156 birth 2722403 FD5 must still be waiting
on daemon 144310 birth 2741345. Require mnt:[4026532939], net:[4026532866],
Engine 7cadb6b8-bed9-4603-9856-17fed9f6b1dc and exactly loop2 backed by
the 11 GiB successor file with WSL inode 1970324838631720.

Let BASE be /srv/sabalanerp-qa followed by the successor generation.
Use IN = BASE/closure-review, OUT = BASE/closure-once, outside the image.
Keep originals under the 64cb synthetic directory and its vault-review
and generation-transfer-once directories. IN is new, root 0700 on 8:112.
Stage only reviewed root 0400 single-link files, no symlinks. Use exact
LF bytes with independent lowercase SHA-256 pins, integer epoch
milliseconds and unambiguous UTF-8 JSON. Reviews are at most 64 KiB.
OUT must not exist. Keep terminal, supervisor, logs, cwd and all input
and output channels off the disk. Use a durable independent root process
in the sabalanerp-qa distro, mount 4026532848, network 4026531833 and
PID namespace 4026532850. No new namespace may be cloned from the target.
Require x86-64 Linux, Python 3.12 with pidfds, setns with pidfd, syncfs,
mount_setattr and ordinary util-linux umount. No package installation.

### V2 and renewed preclaim freeze

The V2 start authorization is vault-review/start-v2.json. The startup
receipt remains generation-transfer-once/start.json. Use the reviewed
operator held_ui_successor_v2.py at
4c01274898529dc205b9e7e02116ba7bf6fda3ee9cd27cb8a6f031c513e8ac88.
Keep the original boot library. Preserve vault-review/freeze.json at
e82ee8981299f56638d39758dc6c82b97cc83b97100ff9b3c9af09880b8efdec.
The required freeze pin in closure.json is the independent digest of
vault-review/freeze-2.json from the cd4a9c94 procedure. Its previousFreeze
must bind the first review and its operatorSha256 must equal
980dbc419556ab4ee80ec27cf50934f68ba950ca732afec2348dd44c1108e4a8.
Keep held_ui_freeze.py and stage the cd4a9c94 verifier blob only as
held_ui_refreeze_final.py in the prior synthetic root. Preserve any
earlier unexecuted file. Retain the distinct launches and all reviews.
The historic lock owner 155881 birth 2872890 must have exited naturally
before admission. Deployment inode 401362 stays in the image. No signal,
credential or mount change is authorized for those prerequisites.

The sole issued renewal is freeze-2.json with exact SHA-256
bb26cec71bc816990c01078b900262de3c55d1c9d0bc77ffe98139b87dc7e11f.
Its previousFreeze points directly to the original freeze.json. Neither
unexecuted draft is accepted. The final verifier checks separate fresh
synthetic business login files against their respective private reviews.
Preserve those private files in their original custody. Do not copy
credentials into the shutdown or API evidence.

### Protected checkpoint transport

Only the original freeze.json precedes freeze-2.json. Do not insert
an intermediate review. Preserve the successor synthetic/bootstrap-target.json
on the private QA root with its original pin. Use the actual remoteDevice
and remoteMountId from the final renewal. Keep read-only SSHFS mounts
1266 (0:177), 1388 and 1454 (0:200) parked. The sole active checkpoint
view at /srv/sabalanerp-qa/remote must be a different dedicated writable
QA-only SSHFS mount, nosuid,nodev,noexec, default_permissions,allow_other.
The pinned QA source must differ from production. The separate stat
probe retains its read-only container bind. Preserve the original
transport evidence, SSH host identity and independent SFTP readback.
Neither closure nor API needs to write to the checkpoint transport.

Verify transport processes are outside the successor mount namespace
before admission. An occupant can prevent an exclusive post-exit scan.
Do not terminate it, change permissions, move or disconnect a mount.
Escalate a conflict before shutdown. The keeper binds four exact private
mountinfo lines in ready.json checkpointViews and checks continuity
through detach. All four IDs stay outside the unmount order. The API
operator rechecks that evidence against stopped.json and mountGraph.json
after normal keeper exit. These checks cover the historic UI namespace.
They do not change the separate API anchor requirements.

## Inputs from the independent coordinator

Each stage has a distinct IN/<stage>.json with format
`successful-ui-closure/v1`, action equal to stage, generation, engineId,
startup and daemon (exact original file pins), custody, operatorSha256,
fresh random nonce (64 hex), previous, issuedAt, deadline within 15
minutes, localSix, capacity, recoveryPoints and closure (file pins).
Require independentReview, exclusiveWindow, holdsPreserved,
referenceAware and twoRecoveryPoints true. Set releaseAdmission,
releaseGeneration and replay false. Grants come from the independent
reviewer via a separate trusted channel. The tool neither creates grants
nor authenticates that channel. Before any Docker action confirm all
six local services with the repository command and recheck both storage
hosts, workload ownership, leases, incident references and holds.

* Supply <stage>-localSix.json, <stage>-capacity.json and
  <stage>-recoveryPoints.json. Use formats successor-localSix/v1,
  successor-capacity/v1 and successor-recoveryPoints/v1. Require
  sixHealthy and unchanged, bothHosts and sufficient and referenceAware,
  twoVerified and offsite and holdsPreserved respectively.
* Use one original closure.json, format successor-closure/v1, for all
  stages. Require engineId, freeze (renewed file pin), manifestSha256,
  bootstrapSha256, promoteSha256, uiPlanSha256, deploymentLockInode,
  runtimeLockInode, ledgerSha256 and operationsSha256. Require
  bootstrapVerified, promotionVerified, rollbackVerified, journalClosed,
  noActiveOperation, noActiveLease, noUnresolvedClaim, noOutstandingHold,
  fd9Closed, writersFenced, rollbackHealthy and holdsPreserved true.
  Include independent evidence for every conclusion, including complete
  terminal operations, protected rollback and both closed locks. The
  live read-only transaction requires 556 completed migrations, terminal
  COMPLETED or ROLLED_BACK for ordinary operations, no active keys, no competing
  sessions, advisory locks, prepared transactions or replication slots.
  Digest C-sorted migration_name:checksum and id:phase respectively as
  LF-joined UTF-8 lines without final LF. Compare to the approved ledger
  and immutable journal history, never simply bless current output.
* All four summaries require generation, observedAt before admission and
  less than 15 minutes old, independentReview true, releaseAdmission
  false and evidence array of distinct {name,sha256} raw files in IN
  up to 32 MiB each. At least two for capacity and recoveryPoints, one
  otherwise. Prepare all work to fit the shared closure freshness window.
* Stage bootstrap.json and e18dd4579e0454de7827dcf6c210cc04d2129a76.json
  and append .run, .artifact and .sha256 to each for the six sidecars.
  Preserve exact originals, including the LF after each digest. The
  recorded destination plan may differ from the provisioning plan.
* postgres.json uses successor-postgres/v1, generation, engineId,
  independentReview true, releaseAdmission false, daemonCommand
  (raw cmdline SHA-256), socket [device,inode], postgresId, startedAt
  (exact Docker State.StartedAt), host pid, birth, mountNamespace
  (numeric PG namespace inode), mountinfoSha256 (raw PG mountinfo),
  containers keyed by full ID with name, image and restarts, and rows.
  Every rows map uses decimal mount IDs as strings and SHA-256 of exact
  individual mountinfo lines excluding LF. Capture the full launcher
  view. Verify PG identity, privileges, isolation and all peers first.

## One keeper, four approvals

After explicit permission only, from IN use the command form
`/usr/bin/python3 -IB "$PWD/successful_ui_closure.py" <keeper-pin>`.
No live agent may run it merely to obtain evidence. Each WAITING line
contains the next stage and exact preceding receipt digest. Verify all
state independently before providing that stage's grant pin plus LF
on the same process's private stdin. Never prequeue or automate replies.

1. keeper has previous null, postgres pin, keeperOnly true and
   shutdownAuthorized and detachAuthorized false. The independent keeper
   joins only the pinned launcher's existing mount and network namespaces
   via pidfd, rechecks identities and exclusively claims OUT. Verify
   ready.json, process identity, namespaces and continued escrow.
2. shutdown binds previous = ready.json digest, same postgres pin,
   keeperVerified and postgresStopAuthorized true, engineStopAuthorized
   false. The tool issues one unbounded graceful stop to that PostgreSQL
   ID and checks exit, process disappearance, shutdown log, pidfile and
   inventory. No signal escalation. Review postgresStop.json.
3. engine binds previous = postgresStop.json digest, same postgres pin,
   keeperVerified, postgresCleanVerified and engineStopAuthorized true,
   mountinfoSha256 over the keeper's complete current mountinfo with LF.
   Only dockerd receives SIGTERM by verified pidfd. The keeper waits
   for dockerd and launcher disappearance plus the original zero exit
   receipt with cleanShutdownProven false. It must now be alone in the
   mount namespace. No shell, observer or transport may occupy it.
4. detach binds previous = stopped.json digest, engineExit and
   postgresStop pins, privateMountsApproved, cleanExitVerified,
   detachAuthorized and noForeignViews true. Pin mountGraph.json in
   mountGraph. Use successor-mountGraph/v1, generation, engineId,
   independentReview true, releaseAdmission false, stopped (previous),
   rows from independent reread matching stopped.json, order (numeric
   child-first exact mount IDs, image root last), and private (only
   shared loop2 IDs mapped to the approved resulting line digests
   after removal of the single shared tag). Review every propagation
   peer. Keep hidden anchor mounts and SSHFS views. No wildcard, lazy,
   forced or recursive unmount. If a target is unsupported, stop.
   After syncfs and normal unmount, the keeper checks holders and views,
   detaches only the verified loop2 descriptor and hashes the entire
   detached source. Wait for normal keeper exit.

A refusal or interruption after entry parks the keeper. Preserve
hold.json if created, all processes, locks, storage and all evidence.
Loss of stdin, a timeout or a missing output is a stop. Never replay.
Before proceeding confirm no remaining namespace reference, loop or
keeper, no hold and no unexplained state. No assertion here supersedes
a failed, unavailable or stale observation.

## Independent stop certificate

Use the separate preservation operator at cb7a13f4. Independently
validate all events, summaries and underlying pins. For the inventory
use startup.json (original generation-transfer-once/start.json),
engineExit.json (its engine-exit.json), daemon.json, IN/closure.json,
IN/mountGraph.json, OUT/postgresStop.json, OUT/detachment.json and the
exact detach-recoveryPoints.json bytes named recoveryPoints.json.
Include all source grants, decisions, sidecars, both freezes, history
and other recovery records with an unambiguous restore mapping.
Retain OUT intact for the API operator.

A separate reviewer must issue ui-stop.json in held-api-ui-stop/v1
only after successful physical verification. Bind startup, engineExit,
daemon, generation, engineId, source, sourceInode, device, mount,
launcherPid, launcherBirth, daemonPid, daemonBirth and generationFd
using original values and types. Bind rawBytes and rawSha256 from the
independently checked offline disk. Bind mountGraphSha256,
postgresStopSha256, detachmentSha256, closureSha256, recoveryPointsSha256,
bootstrapSha256, promoteSha256, uiPlanSha256 and manifestSha256.
Require observedAt, independentReview, postgresClean, engineStopped,
cleanShutdown, unmounted, detached, noActiveOperation, noUnresolvedClaim,
noOutstandingHold, noActiveLease, journalClosed, fd9Closed and
holdsPreserved true for flags, releaseAdmission false. The technical
detachment record has independentReview false and cannot substitute for
this decision. Preserve both archives and all earlier holds. Separate
offsite recovery and independent mandate release still gate API.

## The four sealed 9a9b operations

Keep all four synthetic IDs in the approved operationsSha256. Only the exact
three migration seals and one runtime permission seal listed in SYNTHETIC
are exceptions to the ordinary phase list. Every row still needs a completion
time and a null active key. The operator reads the original complete.json,
its three referenced seals and the runtime terminal readback under
synthetic/reports. Preserve their original root ownership, single links,
0400 permissions and bytes. Include these files in the independent inventory.

One read-only PostgreSQL snapshot verifies every ID and phase, target,
release, PostgreSQL JSONB text hashes for report and checkpoint, ciphertext
checksum, migration ownership counts 109/7/1 and the original 439 digest.
It recomputes the role controller's ordered history digest from all 556
ledger rows, including raw logs, and the original three seal reports.
Only complete, terminal and history SHA-256 values enter syntheticLineage
in postgresStop.json. The API verifier must consume this updated operator
and chain. Do not edit any operation or generate replacement evidence.

## Adopted 9a9b edge views

The current Maintenance state is ineligible. Require the lock owner 155881
to finish normally and all original FD9 and runtime lock checks to pass
before keeper. A stopped service supervisor cannot authorize shutdown.
Launcher 144156 and daemon 144310 must still satisfy their existing live
checks. If anchor 418646 holds a foreign 7:2 view it must already have
finished before keeper. Even a same-namespace anchor must be independently
retired before authorizing shutdown. The operator neither signals it nor
retires its references. Preserve the generation and passive escrow holders.

Independently inventory both read-only views. Include the same edgeBinds
map in postgres.json and mountGraph.json, keyed by these exact paths.

- /opt/sabalan-edge-5dfbcca6 pins 5dfbcca6f4f889fce8680fad233f4130ef35ca01
- /opt/sabalan-edge-a4a703b8 pins a4a703b86d0309210324fac9aab34619fc1ab039

Each value carries commit, id (integer mount ID), device (mountinfo field 3),
sourceRoot (field 4) and inode (decimal string from the mounted directory).
Require the complete mountinfo row hashes in rows as usual. Check the
original source checkout independently. The operator verifies the two
changed files under deploy/scripts against Git bytes, exact top mount ID,
read-only flags, inode and device and rejects nested or stacked views.
Keep both mounts stable through the stopped receipt. Only the exact ext4
7:2 views sourced from /dev/loop2 may enter the reviewed leaf-first unmount
order. A read-only view on the QA root device 8:112 stays outside that
order. No other external target is admitted. No source directory or
operator checkout is removed. A new path, changed commit, different
layout, device or live anchor requires review before any stop approval.
Preserve postgres.json and the complete original histories for the updated
API and disposition checks. Use this branch's entire operator pin chain.
