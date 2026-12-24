# Shared Maintenance and ERP edge handoff

This is a source comparison for the release owner. It confers no authority to deploy,
change a host, replay a controller invocation or switch public traffic.

## Shared release baseline

The owner selected the local integration commit `9d4fc865c7b1d24c193b5a476c90d675fa128596`
(tree `a04ef90bc1e1844ee3eedd839a5fefca80a3aa9a`). It joins `b1ad5204` and `30813b47`.
The Blue-Green integration branch includes this commit. Keep its extra deployment code
out of the shared application candidate until separately reviewed. The shared release
owner controls main and both hosts through explicit handoff.

The candidate includes the attendance reader proxy and one Prisma migration relative
to the earlier 555-entry catalog. `20261223080000_attendance_reader_diagnostics` adds
three nullable observations to attendance terminals. Reconcile the actual predecessor
by migration name and checksum. The expected terminal ledger has 556 completed entries,
zero pending or unfinished entries and a verified catalog receipt. Apply the change
only through protected Maintenance. Neither an exact directory count nor successful
source integration establishes the live database state.

The earlier `8754990a` candidate and `2e349999` guard cover the former zero-delta scope.
The direct control mode in `9d4fc865` still enforces 555 entries and forbids DDL. It cannot
apply this migration. The separate attendance bridge at `f0957f63` introduces a dedicated
reader command. It is a dependency to reconcile with the release owner before freezing
the actual source and operator, not an approved runtime. Require a reviewed target,
exact migration bytes, original lease, fresh checkpoint and independent readback,
operation-bound grant, verified cumulative receipt and immutable return path. Never
reuse the seven-migration accounting grant. Keep direct control selectors, grant
digests and the read-only grant mount out of serving processes.

## Controller boundaries

| Component | Shared requirement | Remains private to Maintenance |
| --- | --- | --- |
| `erp_native_release.py` | Compare the enrolled PostgreSQL identity with a fresh observation. Accept only the exact short pin or the entire fresh sample. Match the live database name, OID and system identifier inside the rollback image query. Keep the bootstrap-scoped approval paths. | Historical database exchanges, exception lineage, command grants, delivery transfer and operation-specific proofs. An OID mismatch blocks the normal edge path. |
| `deploy.sh` | Explicitly select `RELEASE` for the ordinary release gate invocation. Preserve separate unchanged, rollback and recovery modes. | The private entry point, migration sequence, ingress namespace and controlled restore. |
| `native_postgres.py` and `same-release-host.py` | Keep each approved observation SQL and its exact digest together. Verify the installed observer and its complete authority before any transition. | The earlier rollback reports, recovery enrollment and observer installation receipts. Never transplant a digest to bless a different query. |
| Worker and delivery | Keep one original standalone worker. Require the exact three held SMS and exclusions throughout. API-only carriers cannot take worker ownership. | A different worker or database requires fresh protected transfer evidence. Never recreate a missing receipt or mark uncertain delivery complete. |

## Attendance proxy and paired APIs

The proxy bytes match the shared baseline. The direct application update does not
activate the edge. For the later paired release, preserve the current API selection
for unversioned reader requests through promotion and return. The operator reads
`GET /api/health` through public ingress and verifies the pinned destination before
return. Both status and database must report `OK`. Health checks never send punches.

Only ERP requests without a build selector use the current API for the exact readiness,
health and authenticated reader request shapes in the edge proxy. The token format is
a routing condition. The backend authenticates the terminal. Forward the body once to
the selected API, including empty heartbeats. Keep explicit browser identities on their
published owners across promotion and return. Never retry an uncertain POST on the other
slot. Retain the original journal entry until completion is proven. Compare the mounted
proxy, common edge, socket proxy and retirement channel with the reviewed operator and
stage for the future edge release.

## Socket contract

The shared client owns cookie authentication, expected-user checks, reconnect backoff
and authorized catch-up. Preserve `__sabalan_build` across polling and upgrade. The
edge initiates 1012 only for an eligible expired connection under its original fence.
Unknown work stays held. Follow the shared release's realtime recovery procedure and the
[native operator contract](native-erp-operator.md).

## Outstanding evidence before edge activation

1. Obtain the release owner's explicit handoff and a reconciled terminal result. Verify
   the actual serving commit, images, migration ledger, ARMED observer, no active lease
   or blocking recovery state, ordinary worker cycles and authorized socket catch-up.
   A return to the predecessor requires a new baseline review.
2. Remeasure both hosts and the transfer budget. The private handoff recorded insufficient
   production capacity even before build allocation and no eligible removals. Preserve
   both verified recovery points, independent copies, rollback images and retained clients.
   Preserve the three SMS holds and archived 256 UNKNOWN socket outcomes. The 296 matched
   journal pairs do not settle them. Recheck the underlying evidence for each operation.
3. Freeze the separately reviewed published edge source and immutable artifacts. Require
   the protected locks, public 503 fence, verified drain, fresh encrypted checkpoint,
   independent full readback, exact rollback set and all applicable gates for adoption.
   The archived edge supplies no live authority. For a first pair the v1 refresh requires
   the exact generation-one adoption head, original Blue, single backend, Nginx and
   edge, with Green qualified and still unoccupied. Later v1 heads retain the existing
   Green requirement. A missing retained producer is never evidence of a fresh adoption.
4. Require the exact supported browser/API pairings, original worker and delivery
   exclusions, socket fence and journal evidence, public health readback and return with
   current writes retained. Record the reviewed automatic return decision and separate
   online admission before switching. Never infer admission from the direct release.
