# Private ERP API and data qualification plan

[ADR-0157](../adr/0157-make-direct-development-and-release-the-default.md) calls for evidence before changing the serving mechanism. This command reads committed Git blobs and a pinned review. It never runs SQL, launches a candidate, changes routing, or grants production admission. The [protected maintenance procedure](protected-maintenance-next-update.md) still governs every production update.

Run from the checkout with two full commit IDs and the SHA-256 of the reviewed JSON bytes.

```sh
node deploy/scripts/erp-data-qualification.mjs . "$serving" "$candidate" "$review" "$review_sha256"
```

Use exactly these fields. Replace the commit placeholders. Choose `api` for added or modified TypeScript routes and controllers. Choose `expand` for one additional nullable Prisma field with a new matching migration, optionally alongside those API changes.

```json
{
  "format": "erp-data-review/v1",
  "servingCommit": "<serving commit>",
  "candidateCommit": "<candidate commit>",
  "stage": "expand",
  "supportedClients": "all",
  "writes": "bidirectional",
  "worker": "serving-only"
}
```

The deliberately narrow expansion grammar accepts a single line such as `ALTER TABLE "Orders" ADD COLUMN "externalId" TEXT;` and a matching `externalId String?` in that model. Boolean and Int map to BOOLEAN and INTEGER. Other schema operations, edits to migration history, startup or shared code changes, and incompatible reviews stay on protected maintenance. A comparison or digest error stops planning. Use the existing frontend classifier for UI-only changes.

The private plan describes required observations. The review digest binds a proposal to source and supplies no independent proof of compatibility. Before any separately authorized private exercise, pin both immutable releases, verify ownership, checkpoint and independent recovery, and bind one shared database and file store. Keep the candidate inert and the serving worker fenced as the only delivery owner. Stop if that isolation cannot be observed.

1. For expansion, verify the migration ledger and both timeout bounds. Reconcile interrupted DDL against the ledger before resuming. Require dual writes before bounded backfill. Commit each cursor with its data and reconcile skipped or concurrent writes before activation.
2. Exercise both API versions with every supported client and permission boundary. Interrupt publication and prove one serving epoch after recovery.
3. Record an acknowledged write, file digest and durable job identity on the candidate. Drain requests and roll back code only. Verify the same data and file through the predecessor and count exactly one external effect for the job. Keep current data, files and expansion intact.
4. Defer contraction until every dependent reader, writer, rollback build and supported client has retired. Use a separate protected maintenance release.

Repeat these observations when the mechanism changes. The planner does not implement a runtime fence, a migration runner, or a switch. Its output cannot substitute for measured evidence.

## Private expansion component

[openPrivateExpansion](../../deploy/scripts/erp-private-expansion.mjs) is a library for the private controller. It has no executable entry point. Production deployment, the edge recorder and the read-only planning command do not invoke it. Host integration and native qualification remain pending.

The controller supplies its transaction client, repository, reviewed commits and review file digest. Its owner record pins the deployment, release, lease token, database system identifier and canonical checkpoint SHA-256. Before each transaction, `controller.revalidate` must check the private host, immutable pair, advisory and host locks, live worker fence and independent checkpoint readback and return the verified metadata. The transaction locks the matching live operation and checks the physical checkpoint against the pinned digest, target commit and synthetic QA database identity. The library never opens its own database connection.

- In `ONLINE_EXPANDING`, `expand()` compares the complete active Prisma history with Git blobs and requires the new migration to sort last. The nullable column and its ledger entry commit together with a one-second lock timeout and five-second statement timeout. After an uncertain response, repeat under the same pins. Only a matching column and finished entry count as applied. Any discrepancy stops the operation. This scope needs no conversion of existing values. Backfill, activation and contraction remain separate.
- In `ONLINE_ROLLBACK_PUBLISHING`, pass `rollback()` the acknowledged candidate receipt with row `id`, non-null new column `value`, shared API projection `dataSha256`, `fileSha256` and `jobId`. Use a synthetic record with a single id column and no concurrent edits. The controller's `observeWrite(id)` reads through the active private API and reports the serving commit, both digests, row and job identifiers and measured effect count. The component verifies one effect, drains the candidate via `drain(commit)`, and rechecks the entire stored row and operation before `publishPrivateCode(candidate, predecessor)`. That method must compare and swap the private code identity under the same ownership. The component verifies the predecessor readback, expanded schema and unchanged full row again. On interruption or readback failure keep the boundary closed and reconcile the active epoch through the controller. Never restore an earlier data snapshot for this code rollback.

The focused tests use a transaction adapter and synthetic controller. They cannot establish PostgreSQL lock behavior, host authority, actual API compatibility or delivery evidence.
