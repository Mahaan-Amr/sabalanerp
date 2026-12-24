# Failed UI 9a9b application drain before PostgreSQL custody

This is a manual review boundary for the isolated failed witness only.
It authorizes no stop. It ends with the original PostgreSQL container
healthy and all five application containers retained and exited. Leave
the daemon, project network, mounts, SSHFS clients, namespace anchors,
generation supervisor, passive custodians and deployment FD9 owner alive.
Never stop a process group, the WSL session, a relay or a lock holder as
a substitute for stopping a service. The standalone backend naturally
releases its own runtime control FD on clean exit. Do not manipulate it.

## Admission for every individual stop

1. Require a trusted UTC observation strictly **after 2026-12-25T18:49:20.785Z**.
   Compare the actual retired-build deadlines in all publications. An
   extension, clock disagreement, active support promise or unknown reader
   stops this procedure. Preserve every hold, including historical messages.
   Require no blocking hold, two independently verified recovery points,
   current reference-aware storage checks on both hosts and the unchanged
   six local services. Verify the local target with the repository's
   `npm run docker:local:ps` before each Docker action. Use only the private
   Engine for the following inventory and controls.
2. Require the exact generation, boot, QA plan, freeze, selector, isolated
   socket, namespace and Engine in [the pinned closure](../../deploy/scripts/failed_ui_closure.py).
   Verify the original generation OFD and deployment lock owners by PID,
   birth, namespace, inode, fdinfo and custody receipts. Verify the independent
   observer will survive the target. Pin every full container ID, project
   and service labels, image ID, start time, restart policy and count,
   AutoRemove false, PID birth, executable, arguments, parentage, namespaces,
   cgroup, mounts and current health. Include all retained containers. Reject
   extra or missing consumers, workers or containers, restart activity,
   paused state, OOM, errors, pending health transitions or an unverified
   signal handler. Reconcile exited containers with prior step receipts.
3. Independently re-read the originals, failed intent and return, index,
   manifests, registry and **exactly** the three publication files against
   `PUBLICATIONS`, `RETURN`, `INDEX` and `LIVE_RECORDS` in f74adfb3.
   Require generation 1 Blue, 2 Green, 3 Blue, valid predecessor links,
   automatic rollback and healthy Blue before ingress closure. Reject
   prepared files, transitions, detachment, manual intervention or new
   history. Compare the live private UI, API and socket directories twice
   using the full byte and route rules in `live_history` (lines 365 onward).
   For every ID require one intent and completion, their original SHA-256
   link, instance and timestamp order, known outcome and exact per-generation
   slot, image and manifest. UI uses the publication registry identity.
   API and socket use the pinned API identities and binding for that browser.
   Recompute each original count and sorted ID, intent and completion digest
   chain. No unknown, unmatched, appended or changed entry is admissible.
   Repeat after each stop without creating a new probe, socket or request.
4. Fence all test initiators and delivery externally under existing isolation.
   Confirm no connected clients, sockets, upgraded streams, queued requests,
   inflight writes, active worker callbacks, SMS sends, due work, recovery
   request, foreground child job, lease, pending deployment, restore,
   backup intent, advisory activity or prepared transaction. Read actual
   activity, open descriptors, journals and receipts together. Idle pooled
   backend sessions must be attributed and disappear at backend exit.
   A quiet interval alone cannot prove absence. If a scheduled job can race
   the next step and cannot be accounted for, hold for a reviewed fence.
   Never change data, disable a guard or clear an inbox to obtain zero.
5. Present a fresh independent decision for one target and one signal only.
   Bind the original failure, expiry observation, generation and Engine,
   current inventory and evidence hashes, previous step result, exact target
   identity, reviewer, unique nonce, issue time and deadline within 15 minutes.
   Require no release, retry, deletion, PG or lock authority. Recheck all
   preconditions immediately before signaling. Save a private exclusive
   intent and fsync it and its directory. Record raw UTC and monotonic times.
   Keep files under separate root-only custody, outside existing pinned
   review and once directories. Never reuse a grant or intent.

Do not run the closure operator to preflight this stage. Its final records
require workers already stopped, a closed FD9 and other post-drain facts.
Keep pre-stop observations distinct from those later certificates.

## Order and signal mechanics

For containers use one supervised private Engine stop by **full ID** with
the specified signal and `--timeout=-1`. Verify the deployed Engine and
client support this exact non-escalating mode and the intended stop signal.
Do not use a finite daemon stop timeout, direct child kill, raw TERM to a
restartable container, Compose down, restart policy changes or a legacy
Maintenance signal plan. Keep an independent durable observer. A supervisory
deadline stops further actions, never sends another signal. Preserve any
outstanding stop and monitor it without reissuing. Refuse on ambiguity.

1. **Nginx, SIGQUIT.** Require the original master and workers, no active
   streams and loopback-only ingress. Wait for graceful worker exits and
   master exit zero. Verify no remaining published listener or borrower.
2. **ERP edge, SIGTERM.** Require docker-init as PID 1 and the sole reviewed
   Node service as its direct child. The service calls beginDrain, closes
   its listener, closes the retirement endpoint and asserts all three
   journals drained. Require zero exit and re-read all three journals.
   See `erp-blue-green-edge-service.mjs` lines 82–87 and
   `common-release-edge.mjs` lines 122–123 at f0957f63.
3. **frontend-green, then frontend, SIGTERM individually.** Require npm
   PID 1 with a single direct next-server child, no shell intermediary,
   inherited stdio for the start script and no NEXT_MANUAL_SIG_HANDLE.
   Verify the actual installed handlers and empty connection sets. Signal
   npm through the Engine stop only. npm forwards TERM to its child. Next
   closes the HTTP server and performs cleanup before process.exit(0).
   A child terminated by signal can instead cause npm to re-signal itself.
   Never treat 143 as clean. Inspect stderr too, since Next can log cleanup
   errors yet exit zero. Do not signal both processes.
4. **Foreground recovery owner before backend.** In its own verified guest
   use the original `system-recovery-owner-qa.mjs verify` with the original
   QA plan, selector, environment, key and source. Require an authenticated
   fresh RUNNING receipt for supervisor 556588 and consumer 556827 with
   matching births, no other consumer, no inbox items, live child work,
   claims or unresolved recovery. Keep the backend healthy. Preserve a
   pinned private snapshot of the receipt and previous FAILED receipts.
   After revalidation send SIGTERM once through a verified pidfd to the
   supervisor alone. Its official handler sends TERM and CONT to the consumer.
   Require the expected signaled child exit, supervisor exit zero, both
   original processes gone and a fresh matching STOPPED foreground.json
   under the original custody directory. The consumer's signal is expected
   only in this protocol. A missing receipt, FAILED, fallback kill, lost
   heartbeat or orphan blocks backend stop. See a4a703b8
   `system-recovery-owner-qa.mjs` lines 111–118 and 170–194.
5. **Standalone backend last, SIGTERM.** Require Python PID 1 with the
   pinned backend-runtime-owner.py, its direct Node dist/index.js child
   and no separate worker. Bind the ACTIVE deployment-runtime-native.json
   hash and runtime lock identity first. Let Python signal and reap its
   own child. Node stops new ticks, drains workers, recovery work, writes
   and HTTP, then stops realtime delivery, closes Socket.IO and disconnects
   the database. Its internal 240-second drain budget does not authorize
   escalation. Python waits for no remaining runtime DB sessions or
   prepared work and checks the original claims and locks. Require the
   matching durable QUIESCENT record with nativeReaped, databaseQuiet and
   stoppedBySignal true, nativeStatus zero and activeClaimSha256 equal to
   the original bytes. Any hold, incomplete shutdown or status 75 blocks
   progress. See f0957f63 `backend/src/index.ts` lines 80–119 and
   `deploy/scripts/backend-runtime-owner.py` lines 1056–1156.

## Offline evidence and final boundary

The f0957f63 and e18dd457 frontend archives share verified npm and Next
layer blobs 4feea04c154301db6f4a496efa397b3db96603b1c009c797cfdde77bea8b3287
and 1ed8d7b7e072ca7770c7ad42013e93100e8656801278df580608b5aeca956a96.
In npm 10.8.2 see @npmcli/run-script/lib/signal-manager.js lines 5–28 and
run-script-pkg.js lines 84–105. In Next 15.5.25 see
dist/server/lib/start-server.js lines 328–367. The archived backend owner
matches Git with SHA-256 1ea3c42382f4d7547caff5383d331766d2e6f7f274650be66423c1b916158891.
Check actual installed identities independently. OCI manifest IDs, image
configuration IDs and compressed blob hashes have different meanings.

After every container stop require the original ID, image, start time and
restart count, a new finish time, no OOM or error, exited state, PID zero,
exit code zero, no descendants or restart, and matching daemon event and
service logs. Preserve intent, result, sanitized evidence and full private
hashes separately. Recheck surviving identities and read back the unchanged
publication and journal chains. Hold immediately on missing facts. Do not
retry, restart, clean up or issue the next signal.

At handoff require only the original healthy PostgreSQL running, every other
container retained and exited zero, unchanged network and storage and no
remaining application sessions or work. Use the read-only conditions from
`inventory` and `idle` in f74adfb3. Reconcile all 556 migration names and checksums, operation
history, four protected seals and checkpoint hashes, and the absence of
advisory locks, prepared transactions and replication slots. Preserve
private SQL output without copying rows into a report. Record the eight
independent observation
groups in [failed UI custody](failed-ui-custody.md) only as their facts
become true. Keep qualified, apiAdmission and releaseAdmission false.
The `drained` and `no_deployment_owner` gates explicitly require later
retirement of 418646 and 155881. They cannot pass in this mandate.
Leave both alive and obtain a distinct custody decision before any further
step. Never mark fd9Closed or all borrowers gone prematurely.
