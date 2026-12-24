# Frozen Blue synthetic Maintenance lineage

**Blocked before provisioning.** Keep the failed generation and all operations intact.
The 556 matching SQL checksums with empty logs cannot establish protected provenance.
The reader's first failure also requires a reviewed runtime privilege baseline.

## Offline source review

Run `python -B deploy/scripts/frozen_blue_sources.py` from this private worktree
with both pinned commits already in the local Git object store. The inventory reads
immutable blobs with lazy fetching disabled. It has no database, deployment or
authorization interface. Its hashes describe source only. Never supply its output
as an operation, checkpoint, grant or migration receipt.

The application is `f0957f6366df809c5e1ef52571d3385f98a383c9`.
Controller `324d79aa4ced77f375260e4392da07d6e3e1810f` is a reference for the
555-to-556 transition only. Its production pins, identities, holds and command
line must never be reused. The only intended database is the private synthetic
`sabalanerp_qa_road_legacy` on a separately proven new generation.

## Required changes before a run

1. Add an isolated, Maintenance-owned empty-generation initializer. The frozen
   bootstrap accepts 425 files and its single bridge. Its adoption operation would
   also violate the seed's empty-operation guard. Review and freeze a dedicated
   prefix through `20261017100000_attendance_review_and_clock` including the
   13 successors of the bridge. Apply the actual first 439 migrations on a new,
   identity-bound empty target under exclusive ownership. Require exactly 439
   distinct completed, non-rolled-back rows and the C-ordered LF-joined
   `name:checksum` digest
   `6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60`.
   Coordinate the separate Blue-Green seed change
   `erp-edge-qa-seed.mjs --before-protected-migrations` before the first
   deployment operation. That interface was observed in the sibling working
   tree and is absent from frozen Blue. Require its reviewed immutable version,
   fixture binding, empty-state checks and lock. Never clear a table to retry.
2. Provide a reviewed synthetic role provisioning policy before taking the
   first protected catalog snapshot. Verify the restricted runtime's exact
   predecessor ACLs, including those checked by the customer-card migration.
   Require SELECT and UPDATE for `sabalan_application_runtime` on
   `public.attendance_terminals` before reader admission. The reader SQL only
   adds columns. A manual privilege patch on an existing generation is excluded.
3. Add a dedicated Maintenance source dispatcher. Validate the entire 556-file
   tree, then derive exact immutable stage inputs internally. Reject unknown
   files, holes, changed bytes, unexpected history or mismatched generation.
   The generic current planner rejects pending accounting and reader files.
   The accounting planner removes only its own seven files. A direct invocation
   selects the reader path too early. Keep the existing planner checks intact.

| Live predecessor | Source scope | Required execution and readback |
| --- | --- | --- |
| 439 seeded | 548 | `planProtectedCurrentRelease` and `applyProtectedCurrentRelease` in manifest order, one transaction per migration, 34 cumulative hash boundaries. Verify all 109 receipts and the latest catalog. |
| 548 verified | 555 | `inspectAccountingSource`, real accounting checkpoint and `applyNativeAccountingRelease`. Commit all seven together, reject partial groups and verify the completed 555 state. |
| 555 verified | 556 | Fresh checkpoint bound to the latest accounting receipt and database. Use `applyReaderDiagnostics` and its fresh transaction readback. Require the exact installed Blue image's `deployment-owned-migrations.js --verify-plan` with no pending files. |

Ordering by timestamp fails twice in the 109. Customer allocation intents follow
attachment scan retirement and buyer confirmation follows hiring invitation SMS.
Use the protected compiler's order. Each migration's original transaction must
write its own Prisma log with actual owner, proof and catalog data. Never adopt
an unreceipted protected row, replay a partial group or synthesize an applied set.

## Authority is missing

The Maintenance owner must implement and admit isolated target binding in the
host controller, checkpoint capture, role recovery and backend authority together.
`nativeAccountingAuthority.ts` requires the production database name and an
actual host-mounted, operation-specific grant. `directMaintenanceCatalog.ts`
also pins that name. Changing environment variables cannot establish either
authority. Do not add a name alias, alternate grant issuer or bypass flag.
Keep production checks unchanged and exclude production sources, credentials,
evidence and delivery. A reviewed private control artifact is needed for writing.
The frozen verifier must remain unchanged.

Require both storage gates, isolated host and generation proof, fenced ingress,
disabled delivery, FD9 ownership, marker, live operation lease and fresh verified
checkpoint at each protected stage. Bind each native grant to the actual build,
target, system identifier, database OID, local socket role, advisory lock session
and birth, operation and checkpoint. Require independent restore and readback,
immutable rollback and retained recovery points. Preserve all operations on
failure and stop before publication or witness creation. No source inventory
can satisfy those live gates.
