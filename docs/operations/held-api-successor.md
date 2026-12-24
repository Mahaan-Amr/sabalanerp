# Inherited custody for one empty API Engine

Review-only implementation based on `022404115bf38428692f5d3b6085eec5438f2bbd`. No inputs, observations, permits or release authority ship with this change. Follow [later custody](held-ui-successor.md#later-custody), [the API procedure](isolated-api-generation.md), [sequential custody](frozen-blue-qa-prefix.md#sequential-custody) and [the protected host procedure](protected-rehearsal-linux-host.md).

Use this entry point only for a successful, independently stopped and preserved **successor** UI. The archived 64cb generation, its historical hold and its escrow remain intact. A recovery verdict, daemon exit, offline estimate or an expired lease cannot release a UI mandate. Retain the six local instances, original mounts, both recovery points, independent recovery material, all holds and every earlier claim. No automatic reclamation, rollback, unmount, lock release, process termination or retry is provided.

## V2 successor and renewed freeze

This revision is specific to ui-9a9bac9b5b2740488a7a0c3dcd03832f.
Keep generation-transfer-once/start.json and vault-review/start-v2.json.
The uiOperatorSha256 mandate field must match held_ui_successor_v2.py
at 4c01274898529dc205b9e7e02116ba7bf6fda3ee9cd27cb8a6f031c513e8ac88.
Retain held_ui_successor.py as its original boot library.
Keep vault-review/freeze.json at
e82ee8981299f56638d39758dc6c82b97cc83b97100ff9b3c9af09880b8efdec and
the original held_ui_freeze.py. Bind freeze to the separately supplied
exact pin of vault-review/freeze-2.json. Require previousFreeze to match
the first review. Bind freezeOperatorSha256 to held_ui_refreeze_final.py at
980dbc419556ab4ee80ec27cf50934f68ba950ca732afec2348dd44c1108e4a8.
Use the renewal contract from cd4a9c94. Preserve both grants, original
and renewed launch evidence and operator files.

The archived UI requires the original closure-review and closure-once
trees on the QA root outside its detached image. Preserve the exact
successful_ui_closure.py at
7a68d1188defde1a795fdf7939e8a4af747544aecd4623777cb056eb8a1d28a6.
Its four authorizations and corresponding receipts must match in order.
Require no hold, normal keeper exit, the original successful launcher
exit and the complete unmount history. Bind exact copies of closure.json,
postgresStop.json, mountGraph.json, detachment.json and the final
detach-recoveryPoints.json (as recoveryPoints.json) in the API review
directory. The independent shutdown review must cross-check the actual
raw image digest and all receipt pins before archive and readback.
The earlier V1-only API operator cannot admit this generation.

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

## Trust and files

Use the reviewed Git blobs with LF bytes. Verify the entire checkout and toolchain independently. The operator checks these pins.

| Purpose | SHA-256 |
|---|---|
| Linux entry `held_api_successor.py` | `39d92892c1b62042bd07e5dce77de4a633563044c481a5e06f18a1d926ca8363` |
| Offline verifier `held-api-evidence.mjs` | `79e319252572811089119e82c3c1203c5b9e81c6c515ce062c41ae202ac1d1d0` |
| Windows observer `held-api-physical.ps1` | `e222ab43b9d9dbb73fa19b6e9c53555326f1f019bc00889d144b281b0c8697ef` |
| Existing API allocator | `4275859e7b392460f10b56c76a72faa4245594117f1d11958b4b15bef7ab443b` |
| Existing API operator | `af5aee61963bf7a105faeb5636a31a03e2dd0e5d602bab521ad76a03d326abba` |
| Existing UI supervisor | `9b3b791fa5e539b4d7a1fa567512a4ca3cc1e6163e212aa0a88da41d8b3b2ec8` |
| Original accepted custody | `1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881` |

Set BASE to `/srv/sabalanerp-qa/api-admission` and IN to `BASE/review`. Stage only the new Python entry and exact copies of `erp_edge_qa_api.py` and `erp_edge_qa_ui.py` directly under BASE. All new directories are root 0700 on the QA root filesystem, files root 0400 single link without symlinks. Keep the existing UI paths unchanged. Use absolute paths and unmodified bytes. All pins are lowercase SHA-256 over exact bytes. Private JSON inputs have a 64 KiB limit except the original runs (32 MiB) and explicitly named raw evidence (16 MiB). Never include secrets in reports.

Each named certificate below is a separate private file in IN. Each has `releaseAdmission=false`. Times are integer Unix milliseconds. The coordinator must authenticate and independently convey the UI mandate release, start grant and confirmation pins. The tool has no signing credentials. Private files alone cannot establish reviewer identity. Authenticate the referenced observations and original report producers before supplying pins.

Four grants (ui-release, reserve, start and confirm) each require a distinct random 32-byte lowercase hex `nonce`, `issuedAt` and `deadline` valid for at most 900000 ms and the exact `custody` pin above. Require true for `independentReview, referenceAware, exclusiveWindow, twoRecoveryPoints, holdsPreserved, recoverableOffsite, locksVerified, noActiveOperation` and false for `releaseGeneration, deletionAuthorized, seedAuthorized`. Only start and confirm have `engineAuthorized=true`. Keep all grants and observations fresh throughout admission. Stop if the time window cannot cover provisioning of the empty Engine.

## Independent UI inputs in order

1. Before shutdown, verify both recorded decisions against the same approved destination repository, including the authenticated socket witness and protected closure. Retain the original eight files outside the loop under `/srv/sabalanerp-qa/retained-ui/<successor-generation>` following the API procedure. Keep the independent UI start, freeze, allocation, daemon, mount and exit records. Pin the real supervisor and daemon PID births and mount graph before stopping. The original passive receiver and previous holder stay parked.
2. After actual protected stop and detachment, collect `ui-stop.json`, format `held-api-ui-stop/v1`. Include `generation, observedAt, rawBytes, rawSha256, independentReview=true`. Include original pins `startup, engineExit, daemon` and actual `engineId, mount, source, sourceInode, generationFd, device, launcherPid, launcherBirth, daemonPid, daemonBirth`. Preserve birth values with their original JSON types. Include `bootstrapSha256, promoteSha256, uiPlanSha256, manifestSha256`. Require true for `postgresClean, engineStopped, cleanShutdown, unmounted, detached, noActiveOperation, noUnresolvedClaim, noOutstandingHold, journalClosed, fd9Closed, holdsPreserved` for this successor. Keep the distinct raw evidence files `mountGraph.json, postgresStop.json, detachment.json, closure.json, recoveryPoints.json` and bind each with its basename followed by `Sha256` in the certificate. The child exit must separately have exitCode zero and cleanShutdownProven false. This is only evidence that the launcher exited.
3. Independently archive and recover the complete successor including its external records. Supply `ui-archive.json` and `ui-readback.json`, formats `held-api-ui-archive/v1` and `held-api-ui-readback/v1`. Both carry `generation, observedAt, rawBytes, rawSha256, shutdown, archiveSha256, externalRecordsSha256` with shutdown pinning ui-stop. Require true for `independentReview, holdsPreserved, completeGeneration, externalRecordsPreserved, durableKeyVerified`. Readback also pins ui-archive as `archiveRecord` and requires `readbackSha256` equal to the full 11 GiB raw hash and true for `authenticatedReadback, restoreVerified, independentRecovery, offsite`. Preserve verified raw stream hashes and key custody outside the backing disk. Archive and shutdown can predate the admission window. Authenticated readback must be fresh.
4. The independent UI mandate owner supplies `ui-release.json`, format `held-api-ui-release/v1` and action `RELEASE_SUCCESSFUL_UI_MANDATE_ONLY`. Require `uiMandateReleased=true`, `generation, uiReservation, startup, freeze, engineExit, uiOperatorSha256, freezeOperatorSha256, shutdown, archiveRecord, readback, externalRecordsSha256, bootstrapSha256, promoteSha256, uiPlanSha256, manifestSha256`. Bind the real successor launcher and freeze code and their original records. Keep the receiver's escrow in force.
5. The preservation owner now supplies the original `sabalan-qa-ui-preserved/v1` as `preserved.json` alongside the eight retained files. Bind `shutdownSha256` to ui-stop. Here `custodyReleased` refers only to the successful UI mandate. No generation lock is released. Use the same exact proof bytes for the Windows allocator and Linux admission.

## API evidence and allocation

Choose a fresh unrelated random 32-byte lowercase hex API reservation. Run the new verifier in a clean trusted offline checkout with private retained copies using `node deploy/scripts/held-api-evidence.mjs <absolute-decisions-directory> <qualified-Green-directory> <bootstrap-pin> <promote-pin> <original-destination-repository> <reservation>`. It reuses the native evidence verifier for both runs and verifies the actual frontend and backend tar bytes against release.json. Keep stdout as `ui-evidence.json`. The installed QA plan for the recorder can differ from the prefix plan. Its Engine ID must match the independent freeze.

Before allocating, check both hosts, physical drives, preservation, local six, absence of an active isolated Engine and all protected references independently. Never count future deletion as free. A separate owner supplies `reserve.json` with format `held-api-reservation/v1`, action `ALLOCATE_ONE_EMPTY_API`, `reservation, allocatorSha256, uiRelease, preservationSha256, evidence`. These last two pins identify preserved.json and ui-evidence.json. Use the unchanged original Windows API allocator exactly once per approval with the real manifest and preservation bytes as documented in [the API procedure](isolated-api-generation.md). Keep its output as `allocation.json` and independently pin it. The original allocator does not consume reserve.json. The allocation owner must verify that authorization before invocation.

In a fresh PowerShell 7 process use `held-api-physical.ps1 -Allocation <allocation-file> -AllocationSha256 <pin> -PreservationSha256 <pin> -Reservation <reservation>`. Preserve stdout as `physical.json`. It independently checks NTFS health, private ACLs, exact allocated and logical bytes, a single link, no compression or sparse file and both drive reserves. Linux subsequently verifies the real inode and every byte of the new empty disk.

Remeasure both hosts after physical observation. The independent capacity owner supplies `capacity.json` with format `held-api-capacity/v1`, `observedAt, reservation, physical, allocation, localSixSha256, referenceReviewSha256` and true for `independentReview, localSixPreserved, twoRecoveryPoints, holdsPreserved, noConcurrentEngine, offsiteVerified`. Include raw `localSix.json` and `referenceReview.json`. Each of `production` and `qa` contains a distinct `pin` for the corresponding private `production.json` or `qa.json`, `observedAt` and `releaseAdmission=false`. Include matching `ok=true, sufficient=true, requiredBytes, availableBytes` in the gate and source report. Use authenticated, secret-free original reports. Keep raw inputs under 16 MiB.

Include positive integer `engineRequired, remoteRequired, remoteAvailable, cRequired, dRequired, controlLayerBytes, baselineBytes`. Apply the full original API peak, the larger actual layer and any larger measured requirement. The minimum baseline is 6926356480 bytes. The base Engine and remote floors are 7494920192 and 840226304 bytes respectively plus the excess over the original 316928-byte layer allowance. Keep all five checkpoint allowances. Require both drive floors of at least 4 GiB after allocation. Use actual independently reviewed offline control inputs. No future Engine identity, application approval or seed authority can be inferred from these measurements.

## Two-step foreground startup

Configure the original read-only SSHFS anchor clone, private unshared mount namespace, QA network namespace and private cgroup2 view as in the original API procedure. No other process may share the new mount namespace. Pin its real identity before exec. The inherited entry requires the original boot, receiver PID 143730 FD4 and passive PID 142890 FD11 with their original births, commands, namespaces, parked states and the same generation FLOCK. Never open the lock by name, signal the holders or use the standalone API starter while escrow exists.

The independent API owner supplies `start.json` with format `held-api-start/v1` and action `START_ONE_EMPTY_API`. Include `emptyOnly=true, operatorSha256, uiRelease, priorGeneration, reservation, reserve, preservationSha256, evidence, allocation, allocatorSha256, physical, capacity, localSixSha256, referenceReviewSha256, anchorPlanSha256, anchorReadySha256, newGeneration, newInode, newMountNamespace`. Use the actual observed API disk suffix for `api-<32 hex>` and the real Linux inode. Use `greenManifest, blue, controlCommit, controlPayload` from the pinned transfer source and `images` with exactly backend and frontend config digests from the verified Green archive graphs. The original anchor plan pin is enforced by the entry point.

As root, cwd BASE, invoke `python3 -IB /srv/sabalanerp-qa/api-admission/held_api_successor.py <start-pin> <ui-release-pin>` in a durable foreground session. Do not precreate confirm.json. Authenticate the waiting process against its live state and its `held-api-waiting/v1` stdout. Only then supply `confirm.json` with format `held-api-confirm/v1`, action `CONFIRM_THIS_EMPTY_API_SUPERVISOR`, `operatorSha256, start, identity`. Identity is the exact waiting object excluding `format, observedAt, releaseAdmission, engineAuthorized`. Issue it after the waiting timestamp with a deadline no later than start. Supply only its independently delivered 64-character hash and LF to stdin.

The new operator checks both owners again, duplicates only receiver FD4 through the supported kernel API and verifies the same underlying lock. It exclusively creates BASE/start-once and syncs intent before attaching anything. It retains all original API disk, namespace, mount, capacity and supervisor checks. Preserve every partial claim or failure. Never retry a consumed attempt or infer clean shutdown from exit. Separately verify fresh daemon birth, device, empty Engine, isolation and real image IDs after startup. All provisioning, freeze, initialization, execution and qualification steps still require their own admission. Keep the original API recorder and pair verification gates. There is no production or routing permission.

The successor stop and vault certificate formats above are proposed handoff inputs for the corresponding owners. No such observations are known in this checkout. If real record paths, schema, boot, custody, allocation, capacity or operator bytes differ, stop for a reviewed integration update. Never backfill evidence or adapt a previous generation's approval.

Keep the original 9a9b synthetic/reports/synthetic-handoff/complete.json,
the referenced current, accounting and reader seal files and the runtime
terminal-readback.json under their original names outside the detached disk.
Preserve private modes and include them in the independent inventory.
API admission reopens these pinned records and compares syntheticLineage
in the chained postgresStop.json against both file digests and the ordered
ledger history verified before shutdown. No synthetic status can authorize
a release or substitute for the ordinary promotion and rollback evidence.

For the adopted UI keep closure-review/postgres.json. The two edgeBinds
descriptors and their complete mount row digests must match the initial
inventory, ready, stopped and mountGraph evidence. Only 7:2 edges belong
to the explicit unmount order. Preserve the underlying sources throughout.
