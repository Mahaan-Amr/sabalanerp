# Offline ERP migration review

Run this alongside [fleet review](erp-fleet-review.md) before considering a
private expansion. Supply the actual serving API, worker, candidate and all
retained API commits as full lowercase Git IDs. The browser inventory and
backend behavior still require the independent fleet review.

```sh
node deploy/scripts/erp-migration-review.mjs . "$inventory"
node deploy/scripts/erp-migration-review.mjs . "$inventory" "$review" "$review_sha256"
```

The inventory JSON uses the fleet fields `api`, `worker`, `candidate` and
`retainedApis`. Use the second form with a pinned [data review](erp-data-qualification.md)
for expansion. An empty retained list is valid only when independently established.
Every additional producer must share the API baseline and lineage. A split or
unproven baseline requires reconciliation through protected maintenance.

* `no-migration` means the Prisma trees match. Do not start an expansion.
* `private-expansion-only` identifies one reviewed nullable addition and the
  expected ledger on either side. Use the private controller only under separate
  authorization. Require its own worker handoff review, isolated target, leases,
  checkpoint, independent readback and observed runtime evidence.
* `protected-maintenance`, errors and missing output block the private path.

The CLI only reads local Git objects and review bytes. A successful process
exit can carry a refusal. Neither a digest nor a report authorizes mutation,
activation or switching. Keep every existing admission gate and the native
edge's frozen ledger pin. An expansion needs separate qualification of both
the expanded serving state and the retained release on that same database.

## Private execution boundary

**Stop after offline review.** This checkout has no executable owner that holds
the private operation and calls both [createPrivateLeaseHost](../../deploy/scripts/erp-private-lease.mjs)
and [runNativePrivateExpansion](../../deploy/scripts/erp-private-transport.mjs).
The [lease example](erp-private-lease.md) describes an in-process interface.
Neither the planner's JSON nor a saved checkpoint, grant or publication digest
can establish live custody. Do not start providers or processes, advance a
phase or issue DDL from those inputs.

The original operator must supply the following together for one isolated run.

* **Continuous ownership.** Hold the protected repository lock on inherited FD9
  and the original dedicated TLS `pg.Client` session holding the advisory lock.
  Bind `advisory.pid` and `advisory.birth` at acquisition. Monitor ownership and
  renew the lease independently. Supply the live `owner` record with its owner
  string, deployment and release IDs, lease token, database name, OID, system
  identifier and checkpoint digest. Keep the session and private PostgreSQL
  connection settings in the owner process.
* **Fresh evidence.** Supply the same repository, serving and candidate commits,
  review file and digest throughout. The owner's `readCheckpoint` must verify
  independent recovery evidence afresh for the requested pins and phase.
  Pass the lease's `revalidate` and `transition` methods together with the
  owner's authenticated `probe` to the native transport. The lease starts at
  `ONLINE_EXPANDING` and latches failure on loss of custody.
* **Supported readers.** Provide the protected QA target and
  `publication: {envFile, publicationSha256}` for its mounted journal.
  Supply `retained` explicitly with one `{buildId, container, grant}` per
  noncurrent build. Include builds until retirement is published. Even `[]`
  requires [independent verification](../../deploy/scripts/erp-private-publication.mjs)
  against a complete, stable head with no pending publication. The current
  API must match Blue. The standalone worker must be represented. Stop if
  distinct readers cannot be addressed unambiguously or any carrier changes.
* **Runtime custody.** Supply preauthorized containers and matching read-only
  v2 grants for `blue`, `jobs`, `green`, `greenJobs` and `returnJobs`, plus
  each retained reader. Bind the private network, coordination directory and
  a separate selector directory initialized at Blue for these exact runtime
  IDs and review and checkpoint digests. Retain two distinct, initially empty
  Maps for `custody` and `business.providerCustody`. Provide private credentials,
  the synthetic contract fixture and pinned contract storage. The existing
  [business observation](../../deploy/scripts/erp-private-business.mjs) only
  supports the reviewed sales-contract marker expansion. A different nullable
  addition requires its own compatible observation before execution.

Only the native transport binds the controller host to its physical inventory.
Calling the PostgreSQL adapter alone cannot supply that binding. Preserve the
original handles and journal on failure. Never retry by creating a replacement
session, selector or grant. A successful private return ends at
`ONLINE_ROLLBACK_PUBLISHING` with `productionAdmission:false`. The original
operator still owns reconciliation, heartbeat, terminal state and lock release.

## Controller integration

Call `reviewMigrationFleet(repository, inventory, reviewFile, reviewSha256)`
on trusted frozen inputs. The private controller recomputes its review from
the transport's observed grants and rechecks the inventory during execution.
The offline report alone cannot discover active processes or prove isolation.
The ledger digests use UTF-8 name:checksum lines in C name order separated by
LF without a final newline. The controller checks active rows inside the
owned transaction. It rejects duplicate, incomplete or divergent history,
including a rolled-back attempt for the proposed migration. Historical
rolled-back attempts do not count as active rows. Preserve all receipts and
verify protected history and grants separately.

After interruption, reconcile both ledger and physical column under the
original operation. The private runner locks the target and rejects inherited,
nonpersistent, row-secured, rule-bearing or user-triggered tables. A complete
expanded state skips DDL. Keep the expanded ledger, files, effects and current
writes on code rollback. Stop on uncertainty. Follow the
[protected procedure](protected-maintenance-next-update.md) for production.

## Day-completion epoch

For the direct 557-entry baseline, the native checkpoint and the serving catalog check also compare the live attendance_day_completions structure with the reviewed migration. The PostgreSQL 15 check covers all eleven column definitions in order, nullability, default expression, six constraints, foreign-key action and three exact ready and valid index definitions. A different canonical rendering is inconclusive until reviewed. Do not copy new expected definitions from the live database to clear a mismatch. Review the pinned SQL and the independently observed catalog together.

The check runs in the existing read-only transaction. It neither exercises online DDL nor proves a write through a new API. The day-completion and day-green pair has no pending migration. Await separate expansion qualification for any subsequent schema change.
