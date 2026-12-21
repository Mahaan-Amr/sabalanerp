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

The controller supplies its transaction client, repository, reviewed commits and review file digest. Its owner record pins the deployment, release, lease token, database system identifier, databaseName, databaseOid and canonical checkpoint SHA-256. Use only a disposable `qa_application_native_` or `qa_application_restored_` database with a 32-character lowercase hex suffix. The edge QA database is ineligible. Before each transaction, `controller.revalidate` must check the private host, immutable pair, advisory and host locks, live worker fence and independent checkpoint readback and return the verified metadata. The transaction locks the matching live operation and checks the physical checkpoint against the pinned digest, target commit and synthetic QA database identity. The library never opens its own database connection.

- In `ONLINE_EXPANDING`, `expand()` compares the complete active Prisma history with Git blobs and requires the new migration to sort last. The nullable column and its ledger entry commit together with a one-second lock timeout and five-second statement timeout. After an uncertain response, repeat under the same pins. Only a matching column and finished entry count as applied. Any discrepancy stops the operation. This scope needs no conversion of existing values. Backfill, activation and contraction remain separate.
- In `ONLINE_ROLLBACK_PUBLISHING`, pass `rollback()` the acknowledged candidate receipt with row `id`, non-null new column `value`, shared API projection `dataSha256`, `fileSha256` and `jobId`. Use a synthetic record with a single id column and no concurrent edits. The controller's `observeWrite(id)` reads through the active private API and reports the serving commit, both digests, row and job identifiers and measured effect count. The component verifies one effect, drains the candidate worker via `drain(commit)`, and rechecks the entire stored row and operation before `publishPrivateCode(candidate, predecessor)`. That method must compare and swap the private code identity under the same ownership. The component verifies the predecessor readback, expanded schema and unchanged full row again. On interruption or readback failure keep the boundary closed and reconcile the active epoch through the controller. Never restore an earlier data snapshot for this code rollback.

The focused tests use a transaction adapter and synthetic controller. They cannot establish PostgreSQL lock behavior, host authority, actual API compatibility or delivery evidence.

## Private controller

[runPrivateExpansion](../../deploy/scripts/erp-private-controller.mjs) calls the expansion library for a reviewed expand change, including compatible API changes. It requires the above inputs plus an original private host and five preissued grants named `blue`, `jobs`, `green`, `greenJobs` and `returnJobs`. Each includes the v2 scope, its canonical SHA-256 and the generation. The worker moves from blue to green and back to a fresh blue grant. Each successor requires the exact SHA-256 of its predecessor's terminal record. The controller checks both HTTP processes through each private switch and drains green HTTP only after returning to blue. Start with a fresh worker namespace and no previous worker record. Both HTTP slots and the worker share the same disposable database, gate and admission boundary.

The original host must implement these capabilities under one live lease.

- `revalidate` verifies the pins and current phase as above, including the actual database OID and authorized images, grants, worker fence and shared file store. `transition` performs each guarded phase change and throws on failure. Never write phase fields directly.
- `spawn(grant, argv)` launches the exact [guardian command](../development/private-api-handoff.md) in the verified isolated image. Retain the original child handles and pipes. `verifyActive(grant, child)` must bind the active native claim to the command and database or throw. `verifyQuiescence(grant, child)` must return the exact terminal native bytes as a Buffer only after checking the matching terminal native and journal records, descendant and tagged SQL completion.
- `readEpoch()` reads one durable private selector with fields `version` and `runtimeId`. `compareAndSwap(from, to)` changes only that selector under the lease. Start at blue version 1. A lost acknowledgement (`PRIVATE_ACK_LOST`) requires exact readback at green version 2 or rollback blue version 3. Never replay a switch or a write. Any other error holds the operation.
- `probe(slot)` returns true only after authenticated checks inside that slot's loopback namespace. `acknowledge(slot)` performs the real candidate scenario once and returns the receipt described above. `observeWrite(slot, id)` independently measures the API projection, file and effect count. Bound host operations and throw on uncertainty.

After verified rollback, the controller drains the returned worker and rechecks the acknowledged write, file and effect count through blue HTTP before draining it. On failure retain custody for reconciliation. The original host owns completion and cleanup. The native adapter supplies process transport. The host still owns the lease, selector and authenticated business scenario. Crash restart, public routing and production admission remain unavailable. Focused protocol tests simulate transport and lost acknowledgements. Native cutover, storage durability and delivery remain unqualified.

## PostgreSQL adapter for the private controller

[runPrivatePostgresExpansion](../../deploy/scripts/erp-private-postgres.mjs) accepts the same private host, grants, repository, review and owner inputs as `runPrivateExpansion`. Replace `db` with `postgres` containing numeric `port`, `user`, `password` and the trusted private CA certificate string `ca`. Supply these directly from the isolated controller, keep credentials out of evidence and install the locked backend dependencies. The endpoint must present a certificate for 127.0.0.1. Use a dedicated test role with access to the disposable database, physical identity view, operation lock, migration ledger and reviewed table only.

The adapter opens a dedicated TLS connection for each transaction. It checks session identity, primary status, database name, OID and cluster identifier before the existing operation and checkpoint checks. It closes the connection on every outcome. The 12-second budget limits issuance of new statements and commit, with separate server statement and lock timeouts. A missing commit acknowledgement holds the operation for reconciliation under the original pins. Never replay the full scenario to resolve an uncertain transaction. The new migration must have one applied step and no failure log. The rollback result includes the stored row digest and the canonical SHA-256 of the five acknowledged receipt fields.

Default driver tests use a simulated SQL transport. For the opt-in PostgreSQL test, run from the existing local Compose checkout with backend dependencies installed. Supply any local password override through the environment.

```powershell
docker compose -f docker-compose.local.yml ps
$env:SABALAN_LOCAL_EXPANSION='1'
try {
  node --test --test-name-pattern='local PostgreSQL' tests/deployment-storage/erp-data-qualification.test.mjs
} finally {
  Remove-Item Env:SABALAN_LOCAL_EXPANSION
}
```

The test checks the healthy local service on 127.0.0.1 port 55432 and matches the cluster identifier before creating a random disposable database. It exercises real lock contention, transactional DDL and ledger failure, resume, candidate row preservation across a simulated code switch and checksum mismatch refusal. Cleanup checks the cluster, database name, owner and OID before dropping only that database.

The local test uses plaintext through an injected client, a minimal schema, synthetic checkpoint and simulated application, file and worker observations. It reports the actual server version. It cannot qualify a different PostgreSQL version, TLS, host authority, actual application rollback or production admission. The adapter supplies no production entry point.

## Native ERP version pairing

Use the following read-only comparison for a release with a separate browser head and standalone worker.

```sh
node deploy/scripts/erp-blue-green-candidate.mjs . "$serving_browser" "$candidate" "$standalone_backend"
```

All three arguments after the repository must be exact Git commit IDs. The ordinary two-commit check remains restricted to frontend changes. The versioned check recognizes the reviewed logistics browser trees, API predecessor and read-side blobs. It reserves separate qualification of the native API guardian and operations tooling. Bind both returned tree IDs to the independently reviewed frozen candidate, including the actual startup, authorization, socket, effect and worker changes. A successful comparison alone cannot establish compatibility or authorize a switch.

The prior browser asks for the latest 100 authorized loadings and filters locally. The new browser requests 40 per page with server search and counts. On predecessor API return, the new client searches only the authorized window returned by that API. Status filters already applied by the old API restrict the displayed counts. Driver plates absent from the previous response cannot be searched. Keep the new API paired with supported new tabs where possible. Both directions preserve the same loading, allocation, file, ledger and delivery semantics. Reverse traffic only after drain and ownership checks. Keep current data, files, effect history and unresolved deliveries.

Unreviewed source, schema or file changes require protected maintenance or deferral. No online contraction is admitted. Remove obsolete storage only through a later protected release once all rollback, browser and recovery dependencies have retired.

## Resumable private backfill

For the optional reviewed copy of a plain Int or String primary key named `id` to a new nullable TEXT column, select `erp-data-review/v3`, `stage` of `expand`, `worker` of `exclusive-after-publication` and `backfill` of `id-to-text-if-null` in the pinned review. Retain the remaining v1 fields. The host must implement `verifyDualWrites(binding)` and return true only after verifying both writer versions under the given deployment, release, checkpoint, review, database and commit identities. Verify the table is fully visible to the role, with no inheritance, rewriting triggers or side effects.

Each batch checks ownership, checkpoint and migration ledger again during `ONLINE_EXPANDING`. Up to 200 rows are locked and filled atomically. Non-null values mark committed progress, including intervening application writes. Resume by reopening the same reviewed expansion under the original operation and calling `backfill()` until an empty batch confirms completion. Reconcile uncertain commits before continuing. Hold on any ownership change, unverified writer, timeout or controller batch limit. Never retry a publication to recover a backfill. This adapter remains restricted to the private qualification databases. The current logistics update has no migration or backfill.
