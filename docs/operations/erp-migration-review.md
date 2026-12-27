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

## Controller integration

Call `reviewMigrationFleet(repository, inventory, reviewFile, reviewSha256)`
on trusted frozen inputs. The private pair runner independently recomputes
its review. It does not discover other active processes or prove fleet isolation.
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
