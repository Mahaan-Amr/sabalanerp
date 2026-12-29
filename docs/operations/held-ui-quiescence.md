# Held UI custody and shutdown boundary

[The offline controller](../../deploy/scripts/held_ui_quiescence.py) is
specific to the interrupted UI generation and the recorded WSL boot.
It is a proposal for separately authorized execution. No shutdown or
owner retirement is authorized by this document. Do not use it to start
a service, clear a hold, retry recovery, delete anything or release a
generation. Keep both database histories and all original evidence.

Use the independent observer at `9c70623f0970c8882bd3a8ed92de3c8cd0610e39`.
The original postlease attempt stays held with no terminal receipt.
The restored OID is 73877 with 439 entries and the safety OID is 16384
with 452 entries and connection limit zero. Keep the expired safety row
as evidence. The active database alone has a completed rollback.
The observer's independent third sample must agree with the first two.
Its verdict grants no permission to shut down or release custody.

## Preparation outside the disk

Use `S=/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic`.
The controller must be a reviewed root-owned LF copy at
`$S/held_ui_quiescence_v2.py` on the QA root filesystem. Preserve the
original operator and both refused grants. Keep evidence,
scripts, process working directories and the controlling terminal off
loop2. Use a durable operator session. Losing the supervisor can lose
the inherited kernel locks. Preserve the SSHFS transports, the original
read-only anchor and all existing supervisor sessions. Do not launch
another Engine while custody is held.

Before any Docker action verify all six healthy local services using the
repository command. The coordinator must recheck both storage hosts,
all references, held images and archives, the offline window, active
sessions, incident owner and recovery authority. Validate the entire
operator and all original reconciliation pins independently. Observe
the exact two namespaces, mount IDs and PID births against this version.
If a new bind is needed for review, stage outside the image. An extra
loop mount or changed identity requires a new reviewed plan.

## Separate authority for the first irreversible boundary

Use root-only single-link 0400 JSON files under S with independently
authenticated lowercase SHA-256 over exact bytes. Put both requests,
observations, decision and verdict directly under `$S/custody-observations`.
Observations and the verdict are canonical sorted compact JSON with one
final LF. No rewriting is permitted. The controller checks both request
deadlines and the decision deadline again just before intent. Complete
other preparation before starting the short observation window.

Only the separate coordinator can issue this shutdown grant.

| Field | Required value |
|---|---|
| `format`, `action` | `sabalan-held-ui-offline-authorization/v1`, `QUIESCE_TRANSFER_DETACH_ONCE_HOLD` |
| `operation`, `generation` | `deploy-20261224T132441Z-2d38b52d72d6e166-release`, `ui-64cb7491bd874964ab705bfaed0c321c` |
| `operatorSha256`, `capacitySha256`, `localSixSha256` | Shutdown script and independently checked storage and local service evidence pins |
| `capacityFile` | Absolute private path under S for the pinned `held-ui-capacity/v1` report, including actual physical proof under 15 minutes old |
| `first`, `second`, `decision`, `verdict` | Each has only `file` and `sha256`. Use the original separate decision and its exact original references |
| `isolation` | Independent propagation grant reference with only absolute `file` under `$S/custody-observations` and exact `sha256` |
| `nonce`, `issuedAt`, `deadline` | New random 32 bytes as lowercase hex. Unix milliseconds after the verdict, at most 20 minutes validity, over ten minutes left at entry |
| `preserveSafety`, `preserveMaintenance`, `preserveEvidence`, `transferBothLocks`, `independentReconciliation`, `exclusiveWindow`, `localSixVerified`, `capacityVerified` | Boolean true |
| `releaseAdmission`, `delete`, `replay`, `releaseGeneration` | Boolean false |

The supervisor requires root, WSL distribution `sabalanerp-qa`, cwd S,
original Engine mount and network namespaces 4026532942 and 4026532866,
unoccupied FD9 and Python isolated mode. The authorized command form is
`/usr/bin/python3 -IB "$S/held_ui_quiescence_v2.py" supervise "$grant" "$pin"`.
This cannot run in the default namespace. It duplicates only the original
deployment FD9 of PID 70336 and generation FD3 of PID 58675 via pidfds.
It checks the locked descriptions against both named inodes. No new
flock or explicit unlock occurs.

The exclusive `$S/offline-custody-once` directory is the claim. Preserve
even an empty claim. After intent the supervisor parks on failure. Never
rerun it. The only Docker stop targets the exact recorded PostgreSQL
container by full ID with its existing SIGINT and infinite Engine grace.
An outer timeout stops observation and requires incident review. There
is no escalation. Require clean exit, shutdown log, absent postmaster
file and an unchanged marker, histories, restore payload and both data
directories. Use SIGTERM only on the verified private dockerd pidfd and
wait for the identified daemon, containerd and supervisor to exit.
No signal goes to containerd, the shim or any other Docker project.

## Restricted propagation grant

The original two refusals produced no claim. The first grant lacked
`capacityFile`. The original operator correctly refused shared mounts
on the second review. Use fresh requests, independent reconciliation,
capacity, local service evidence and grants. Obtain explicit independent
approval for propagation before signing the shutdown grant. Include the
following exact fields in a separate private 0400 single-link JSON file.

| Field | Required value |
|---|---|
| `format` | `sabalan-held-ui-propagation/v1` |
| `action` | `PRIVATE_GUEST_THEN_ENGINE_AFTER_CLEAN_STOP_ONCE` |
| `operation`, `generation`, `operatorSha256`, `nonce`, `issuedAt`, `deadline` | Identical to the new shutdown grant |
| `verdictSha256` | New shutdown grant's `verdict.sha256` |
| `roots` | [1335, 1185] |
| `before` | [`2916931b9f39900a0706aefa1b85f9598842eb1d23b7cb3faeaff8676058193f`, `e601268cc77524cc884b9e913988520682032190258b9892df9c5f219eac7895`] |
| `after` | [`b6279f9aedf796202b3b94b7180ccf525fd63d55f633b1617bfcbef390280484`, `942aa50f6044a366c0488ac4eb82f802b4808fae288a2495207267bc456e2c00`] |
| `recursive`, `releaseAdmission`, `releaseGeneration`, `replay` | Boolean false |

Before stopping, verify the exact two group 240 roots and two group 274
overlays (1180 and 1336) in Engine namespace 4026532942. PostgreSQL
namespace 4026532951 has the sole downstream mount 1371 with master 240.
Reject unexpected peers, slaves, overlay and loop views. Check all visible
process mount namespaces and reject unresolved namespace references.
The scope is the isolated WSL PID namespace. The coordinator must
independently exclude external namespace owners and concurrent changes.

Keep the original propagation while PostgreSQL is running. After clean
shutdown require both overlays, all downstream mounts and the PostgreSQL
namespace gone. Leave any unexpected survivors held. With both locks
verified, record intent separately for each root, first guest 1335 then
Engine 1185. Use [mount_setattr](https://man7.org/linux/man-pages/man2/mount_setattr.2.html)
with an O_PATH descriptor, AT_EMPTY_PATH and only MS_PRIVATE.
No recursive flag or alternate command is authorized. Recheck descriptor
mount ID, device, inode, unchanged parent mounts, hidden 1376 and exact
mount table before and after each step. Only the matching shared:240
tag may disappear. Preserve both isolation receipts and their hashes in
`transfer-ready.json`. Any failure after claim leaves the supervisor
parked. Never repeat or undo an isolation step manually.

## Second boundary for the existing idle lock owner

The sleeping Python owner retains both FD3 and FD9. It has no authenticated
handoff input. Its exit is forbidden until the new supervisor proves both
locks, the Engine is stopped and the coordinator checks the new
`transfer-ready.json` and `postgres.json` independently. Verify the
replacement process, private output, exact script, retained host locks,
original sleeping process and absence of other work. The original owner
must still be idle and have the default SIGTERM disposition.

Require another private 0400 file and independent pin with
`format=sabalan-held-ui-lock-handoff/v1`, the same `operation`,
`action=RETIRE_IDLE_OWNER_70336_ONCE`, `authorization` equal to the first
grant hash and `readySha256` equal to the exact transfer-ready hash.
Use boolean false for `releaseAdmission`, `releaseGeneration` and `replay`.
Use integer millisecond `issuedAt` after readiness and a `deadline` within
five minutes and no later than the first grant deadline. Only when
explicitly authorized, the holder-side command form is
`/usr/bin/python3 -IB "$S/held_ui_quiescence_v2.py" retire-holder "$handoff" "$pin"`
in the original owner's own namespaces 4026532848 and 4026531833 with
cwd S. It addresses only the idle owner using a birth-checked pidfd and
SIGTERM. There is no process injection, lock reopening or fallback.
If retiring that process is not authorized, keep custody and stop here.

The supervisor rechecks the transferred locks and records the external
offline fence. A live descriptor on the ext4 image prevents unmount.
Only after both owners have handed off does the supervisor close the
last deployment descriptor. The original lock file and inode stay in
the image. The external generation lock remains continuously held.
The supervisor syncs that filesystem and normally unmounts only its
pinned private views, children first. It rejects foreign namespaces
referencing the device and unknown mounts. It keeps all SSHFS views
and the older hidden Docker bind 1376. No recursive, forced or lazy
unmount, namespace teardown or directory cleanup is allowed.

Before detaching, require no mounted views, open filesystem references
or block holders. Check the original backing inode, path, exact 11 GiB
length, offset, limit, unique loop mapping and device major/minor 7:2.
Clear only the open verified loop2 descriptor. Require disappearance
of its backing and zero device size or removal, then recheck every
namespace and hash the full offline source. An autoclear pending state
is a failure. The supervisor retains the generation lock even after
`detached.json`. This receipt is input for independent review only.
Neither it nor the [vault readback](isolated-ui-vault.md) releases
custody. A subsequent transfer requires separate owner action.
