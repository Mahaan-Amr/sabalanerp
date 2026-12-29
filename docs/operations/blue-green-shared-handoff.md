# Shared Maintenance and ERP edge handoff

This is a source comparison for the release owner. It confers no authority to deploy,
change a host, replay a controller invocation or switch public traffic.

## Shared release baseline

The frozen application is `f0957f6366df809c5e1ef52571d3385f98a383c9` on origin/main,
tree `b6ee333a26c34226d0e6026adea0c89cb992363a`. Its parent `9d4fc865` combines
`b1ad5204` and `30813b47`. The final three backend changes supply the attendance
migration, authority and catalog checks. The independent edge branch includes the
frozen commit. It must not replace the exact application checkout. The shared release
owner controls main. Host custody follows the latest explicit handoff.

The final private controller comparison uses committed source `324d79aa`. Its direct guard
pins the frozen commit, tree, parent, migration trees and exact reader SQL. Its
predecessor check requires 555 completed entries and only
`20261223080000_attendance_reader_diagnostics` pending against the candidate. Keep
that boundary intact. Only the direct Maintenance owner can issue the dedicated
reader grant after the fresh checkpoint and independent readback. The edge must
never invoke this command, inherit the grant or replay a prior approval.

## Evidence after direct Maintenance

The 24 December receipt records completion at 10:39:16 UTC, 19 successful RELEASE
gates and 556 completed migrations. The delivery cutoff agreed across durable
configuration, the worker and PostgreSQL at 10:47:57 UTC. Locked observation found
the direct backend, frontend and Nginx ARMED with the installed SQL observer pair
matching the final controller, three held messages and no live edge. The personnel
owner reported ten minutes without errors or restarts. Four upgrades and 48 protected
reads cannot establish authenticated catch-up in the same session.

For adoption, the installed observer pair must match the raw Git blobs at
`735457ed`. The staged and installed readers must agree on all 8,450 bytes of
the native SQL statement. Its SHA-256 is
`24a94e6c869291d1e2c0ee82b2ea7722136c83dfebddb7acaa9789b971a098b8`.
The original historical predicates stay inside that read-only statement.
The edge rejects any cross-commit rollback row. Leave adjudication of such
history with the original protected controller. Check both direct file hashes
before borrowing the ARMED authority. Keep the two installed files intact during
adoption and subsequent policy rotation.

The first native-backup plan after handoff was short by 2,170,650,216 bytes on
production. The separate backup forecast was sufficient. Repeat both checks before
acting. The isolated host verified the receipt-bound application archives, all 61
uncompressed layer digests and the source and build labels. This covers Blue only.
Keep the older isolated project offline. The synthetic witness needs a distinct
compatible Green browser, a fresh isolated Engine, disabled delivery and the QA
SSHFS endpoint in all three mount namespaces. Never import production data into
this synthetic database. Independent recovery verification at Maintenance remains
a separate requirement.

### Frozen Blue synthetic admission boundary

The independent run with operator `7c030b17` verified the QA target, the Blue
Maintenance plan, both storage preflights and two retained QA archive pairs.
The installed Blue control image then stopped in `deployment-owned-migrations.js
--verify-plan` with `DIRECT_READER_TABLE_UNPROVEN`. No deployment operation,
edge publication or cutover witness was issued. Keep that generation intact.

The 556 completed migrations matched the expected SQL ledger. The synthetic
runtime role lacked SELECT and UPDATE on `public.attendance_terminals`. All 556
Prisma log fields were empty. The frozen verifier also requires the 109 protected
release receipts, seven accounting receipts and one reader receipt, including
the release sets, owners and catalog evidence. A plain Prisma installation
cannot establish this history. A manual grant alone cannot repair it.

Before spending another generation, establish a supported, fully synthetic
protected migration lineage with the Maintenance owner. Account for the seed
guard requiring empty deployment operations. Preserve every operation, never
backfill receipts and never import a production database, grant or approval.
The edge operator cannot issue the direct reader grant. Require the exact
installed control image to pass its plan check before proceeding.

For Green source `e18dd4579e0454de7827dcf6c210cc04d2129a76`, verify the external
artifact separately. Run the recorder and its preview from the same pinned
operator tree as the mounted edge scripts. Keep the application checkout at
Blue. First use `prepare` on publication generation 1 and reserve a fresh
output directory for bootstrap and promotion. After rollback, that Green
browser ID remains supported with its original API binding. Use a separate
fresh synthetic generation and output directory for `prepare-api` with the
same artifact. Its proof covers promotion only. Never rewrite the first
registry or run the two projects concurrently.

* Require the completed operation, target and actual application image identities,
  the full gate report, observer rearming, archived journals and original independent
  recovery proof. A failed or returned operation cannot establish this baseline.
* The edge requires 556 distinct completed, non-rolled-back entries. The expected
  digest is SHA-256 of the UTF-8 migration names and lowercase SQL checksums joined
  as `name:checksum` lines sorted by name in C order, with LF separators and no final
  LF. The pin in `erp_native_checkpoint.py` comes from the frozen Git blobs. A later
  migration requires fresh compatibility review.
* Verify the reader receipt against the completed issuing operation and current
  database identity. Require all three diagnostic columns and runtime permissions.
  Preserve the cumulative catalog verification from the direct controller. The
  read-only edge checks do not replace its full logical catalog gates.
* Require the original dispatch activation row, the same effective instant on the
  standalone worker and every API carrier, and the reviewed production template.
  The edge only observes activation. A missing row, future cutoff or changed
  configuration blocks publication. Keep the three held SMS excluded.
* Confirm personnel monitoring cycles, authenticated socket recovery, attendance
  reader health and delivery ownership after the shared release. Verify dispatch
  activation evidence on any return through the direct procedure.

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
2. The owner reported build space released for the shared update. Remeasure both
   hosts and the transfer budget for the separate edge operation. Preserve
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
