# Successor to the archived 64cb UI generation

Offline operator specification, no execution authority. No product QA,
manual grant changes, production access, automatic cleanup or startup on
failure. Use the same private WSL host, authorization boundaries and
[protected rehearsal procedure](protected-rehearsal-linux-host.md).
Preserve the two prior recovery points, frozen safety OID 16384 at 452,
restored OID 73877 at 439, the unresolved postlease hold, all archives,
all other local work and all SSHFS transports. A recovered archive
cannot serve as a successful UI witness.

Complete [the two-party transfer](held-ui-generation-transfer.md) with
the receiver from this same commit. The previous supervisor remains
passive and parked. Neither previous process may be terminated. No step
may issue LOCK_UN, reacquire the lock by name or remove a claim.
Use original S, IN=S/vault-review and CLAIM=S/generation-transfer-once.
Use fresh independent authorization for each boundary. New JSON inputs
in IN and all staged Python files directly in S must be root-only 0400,
single link, exact bytes. Copy Windows JSON without transcoding. All
references contain only file (absolute direct child of IN) and sha256.
All hashes are lowercase SHA-256 over exact bytes. Use unique simple
lowercase filenames. Preserve every intent and partial result. Stop
after a failed operation. Operator staging must never overwrite older files.

Recheck both storage hosts, C and D, local six, exclusivity, all protected
references and the current lock owners before each material operation.
These operations use external approvals with independently delivered
pins. A local file alone establishes no authority. The coordinator must
check each certificate against its actual evidence. Never copy secrets,
the DPAPI key or any original production data.

## Common grants

Times are integer Unix milliseconds. Use issuedAt and deadline with
up to 900000 ms validity and fresh random 32-byte lowercase hex nonce.
Use the same reservation from the accepted transfer. All grants include
custody (the hash of CLAIM/custody.json), operatorSha256 of the specific
entry point, releaseAdmission=false and releaseGeneration=false.
Require true for independentReview, referenceAware, exclusiveWindow,
twoRecoveryPoints, holdsPreserved, recoverableOffsite, locksVerified and
noActiveOperation. Confirm a fresh complete offsite authenticated
readback, both database histories and working independent recovery
including the correct Windows DPAPI profile. Keep the durable protected
key and recovery material outside the disk being reclaimed. If actual
offsite recovery is uncertain, stop even when all hashes match.

Linux permit.json and start.json in IN also have the following fields.

| Field | Required value |
|---|---|
| format | held-ui-successor/v1 |
| generation, operation | ui-64cb7491bd874964ab705bfaed0c321c and deploy-20261224T132441Z-2d38b52d72d6e166-release |
| safety452Preserved, restored439Preserved, durableKeyVerified | true |
| deletionAuthorized | false |
| referenceReviewSha256, localSixSha256 | independently verified reference and service report pins |

## Source disposition only

1. After custody acceptance, verify the original vault chain and fresh
   recoverability again. Use the [Linux guard](../../deploy/scripts/held_ui_successor.py)
   in the original default WSL namespaces, cwd S, with action
   REVIEW_SOURCE_ONLY, sourceOnly=true, engineAuthorized=false,
   windows (reclaim script pin), readback (original vault receipt hash),
   readbackVerifiedAt (fresh independent verification time), keyPin and
   archiveSha256. Invoke python3 -IB with the absolute staged script,
   permit and the external permit.json input pin. The output
   CLAIM/permit.json is a new observation. It cannot remove a file.
2. Transfer only this receipt into the protected Windows area with the
   original bytes and independent output pin. Verify the lack of any
   mount or active operation again and keep an exclusive window. Require
   separate explicit source disposition approval, including all common
   fields, format held-ui-windows-reclaim/v1, action
   RECLAIM_ONLY_64CB_SOURCE_ONCE, sourceOnly=true, durableKeyVerified=true,
   engineAuthorized=false, permit (output pin), and the exact rawSha256,
   readback, archiveSha256, vaultId and keyPin from the receipt. Set
   readbackFile to the original protected Windows readback receipt path.
   End this grant no later than the Linux permit deadline.
3. Only this separately authorized [Windows entry](../../deploy/scripts/held-ui-reclaim.ps1)
   accepts -Permit, -PermitPin, -Authorization, -AuthorizationPin and
   -Action reclaim-64cb-after-independent-readback. Windows scripts use
   PowerShell 7.4+ in a clean process with pinned LF neighbors. The source
   is a single fixed path. Require NTFS, one link, protected ACL and
   original file index 4503599627403882. Rehash the whole 11 GiB under
   an exclusive read and delete handle, then retain the immutable intent.
   Only this handle can receive
   [FileDispositionInfo](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle).
   No fallback on identity mismatch or open handle conflict. Leave the
   parent directory and every other file in place. Preserve both
   reclaim-64cb-intent.json and reclaim-64cb-result.json in the vault
   client directory. If no reclaim is necessary, stop and retain the disk.
   This specific path is for an independently approved capacity deficit.

## One allocation and one empty Engine

1. Recheck capacity after disposition. Require at least 15 GiB on C and
   4 GiB on D at allocation and the [separate projected costs](held-ui-generation-transfer.md).
   The coordinator must explicitly release the old active ownership
   mandate while retaining the two passive lock holders. The reservation
   grant uses format held-ui-reservation/v1, action ALLOCATE_ONE_EMPTY_UI,
   priorMandateReleased=true, engineAuthorized=false, deletionAuthorized=false,
   vaultId and disposition (Windows result pin) with all common fields.
   Use [the reservation operator](../../deploy/scripts/held-ui-reserve.ps1)
   with -Authorization, -AuthorizationPin and -Manifest. It exclusively
   claims ui-reservation-intent.json before calling the unchanged original
   allocator once. Preserve ui-reservation-result.json and all claims.
   No helper retries an allocation. No logic edits the old backing file
   during provisioning.
2. Copy the two Windows grants and two results to IN. Also copy both
   Windows intent files to IN named by their exact hash plus .json.
   Independently verify the original read-only anchor and its ready
   receipt at blue-green-f0957f63-qenencyd/mount-f0779377. Prepare a
   fresh private mount namespace cloned from that anchor only, in the
   existing QA network, with its own cgroup2 view. Hold the sole process
   in that namespace awaiting external input, then exec the interpreter
   in place. Do not fork another resident process into the namespace.
   Verify the namespace inode and new backing inode before authorization.
3. The new Linux start grant uses action START_ONE_EMPTY_UI,
   engineAuthorized=true, seedAuthorized=false, priorMandateReleased=true,
   emptyOnly=true, permit (Linux receipt pin), newGeneration (ui- plus
   fresh allocator suffix), newInode (integer), newMountNamespace
   (mnt:[number]), anchorReadySha256 and anchorPlanSha256
   7d8f5137335672b090b113780d5642345e5e81bcc282820e55558d1bd6da0207.
   References windows, disposition, reserve and allocation identify the
   two Windows decisions and their respective result files in order.
   Provide the reviewed held_ui_transfer.py and unmodified erp_edge_qa_ui.py
   alongside the successor. Use root, cwd S and a durable foreground
   session. Invoke python3 -IB with the absolute successor path, start
   and the independent start.json pin. No old start entry is called.
4. The successor checks the original parked owners, obtains the same
   open file description from the receiver with pidfd_getfd and checks
   FLOCK device and inode on all three FDs. CLAIM/start.json records
   the supervisor birth, FD, command, namespace and admission before
   any loop action. It enforces one fresh zero-only disk, guard checks
   at every boundary, and delegates only to the existing pinned launch
   routine. Preserve the private launcher and daemon records. Check the
   new Engine is empty, with a new identity and no other Engine before
   any subsequent separately authorized provisioning.

## Mandatory independent freeze before initialization

Do not use the old QA plan or require a future image ID to start an
empty Engine. Prepare the real control image from e72a3a78 and inspect
all layers, the raw COPY tar, input and parent. The 481e0c99 host has
two deliberately unbound null assertions. Its owner must publish the
real image and input pins in inspectControl after provisioning. Freeze
the final published host and launcher and recheck all LF sources.

Use [held_ui_freeze.py](../../deploy/scripts/held_ui_freeze.py) under
python3 -IB in the new Engine namespaces, before the one-shot handoff,
with the independently supplied SHA of IN/freeze.json as its only
argument. This command only verifies a pre-existing independent freeze.
Require format held-ui-empty-engine-freeze/v1, independentReview=true,
seedAuthorized=false and releaseAdmission=false, issuedAt and deadline
within 15 minutes. Include operatorSha256, startup (CLAIM/start.json pin),
reservation, generation (new), daemon (new daemon.json pin), engineId,
planSha256 (new synthetic/bootstrap-target.json), launchFile and
launchSha256, image, controlInputSha256, layerSha256, scripts (absolute
final host scripts directory), hostSha256, launcherSha256 and windowsSha256.
Use absolute paths accessible at identical locations for handoff.
Require the approved seven-file prefix and the final fourteen-file host
aggregate. Preserve the independent freeze bytes and verification output.
Any change voids the freeze. Only a separate subsequent grant may run
the original protected FD9 handoff with these exact bytes, all its live
checks and required fresh observations. No bootstrap script runs seed.

## Later custody

Preserve the original and receiver sessions throughout. Before any later
UI stop, independently pin new PID births, mount graph, source, lock FD,
completed UI evidence and recovery points. Never reuse 64cb shutdown
identities. The UI child launcher waits for its own daemon. Its exit
record explicitly proves no clean shutdown on its own. The receiver
still owns the same FLOCK after that launcher exits. Only after a new
verified clean stop, full preservation and independent release of the
new UI mandate may a separately admitted API successor duplicate that
description from the receiver. Require a new API reservation, separate
capacity proof, actual API images and all original API admission gates.
The original API starter opens its own lock and remains blocked while
escrow exists. No current grant permits that future handover.
