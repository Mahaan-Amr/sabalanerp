# Offline ERP schema comparison

Call `inspectSchemaCompatibility(repository, servingCommit, candidateCommit)` synchronously from
`deploy/scripts/erp-schema-compatibility.mjs`. Supply the local repository and two full lowercase
Git commit IDs, using the serving API revision for the first ID. The inspector disables replacement
objects and lazy fetching. Missing objects, invalid IDs and Git errors stop inspection. Treat these
as blockers. It never connects to a database or executes migration text.

The report echoes both IDs and always sets `productionAdmission` to false. Only `unchanged`
omits the route. Every other classification sets `route` to `protected-maintenance` and includes
a reason. No result admits a switch.

| classification | Meaning |
| --- | --- |
| unchanged | The two supported backend/prisma trees have identical files. Review API, worker and operator changes independently. |
| nullable-addition | One appended migration adds a quoted TEXT, BOOLEAN or INTEGER column without a default. One matching optional Prisma field is the only schema edit. The report includes the migration path and table, column and type. |
| history-changed | A prior migration or lock file changed, or a new migration does not follow the serving timestamps. |
| incompatible | The migration contains a breaking DDL signal such as a column drop or required addition. Comments can also trigger a signal. |
| uncertain | Unsupported layout, lineage, formatting, multiple additions, mismatched inputs or another unrecognized change needs manual review. |

Comparison covers endpoint snapshots under `backend/prisma`. It cannot establish intermediate
history, SQL semantics, actual database state or migration ledger agreement. Even harmless
formatting differences can require review. The inspector assumes a valid serving schema.

## Independent evidence

All entries in `requiredEvidence` are outstanding. Bind evidence to this exact pair. Demonstrate
that serving and candidate readers can read rows from both writers, including old rows with nulls.
Show that each writer preserves the other version's values on updates. Bound DDL lock waits and
execution time. After acknowledging a candidate write, return to serving code with the current
database and read back that write. Never restore over acknowledged rows. A failed or unproven
return blocks release. Follow [phase one](blue-green-phase-one.md) and the
[protected procedure](protected-maintenance-next-update.md) independently of this report.

Run the dedicated offline fixtures with
`node --test tests/deployment-storage/erp-schema-compatibility.test.mjs`.
