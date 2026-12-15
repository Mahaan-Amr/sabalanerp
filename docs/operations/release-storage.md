# Storage for protected updates

[ADR-0039](../adr/0039-require-verified-zero-data-loss-deployments.md) owns release admission. This policy applies to both production and independent backup storage. The production host has 64 GiB. Never assume an upgrade or use the backup host for general builds.

## Before allocating space

Use the [qualified artifact path](qualified-erp-artifacts.md) with the existing controller. Under the appropriate ownership locks, measure each actual filesystem before builds, heavy transfers and maintenance. Calculate peak simultaneous use for staging, compressed and expanded layers, installation, checkpoints, restore work and reserves. Account for the final standalone Inquiry archive during transition. Use actual image sizes after the external build. Avoid ad hoc build-history queries on production.

Recheck references and exact identities immediately before reclaiming eligible Sabalan objects. Audit removals and measure again. Preserve active operations, foreign workloads, unknown ownership, browser support, incident holds, recovery dependencies and in-use files. Never blanket-prune containers, volumes or images. If required space is still missing, stop before allocation and report measured shortfall, protected items and actual reclaimed space. A forecast shortage after success is a warning for the next update.

## What stays

- The serving release and the immediately preceding healthy immutable release for ordinary code rollback. Additional objects remain while any supported browser, operation, recovery point, legacy transition or incident depends on them.
- The two newest complete local checkpoints and the two newest healthy, independently verified recovery points. Verify the replacement fully before retiring the oldest. Validate checksums, sidecars and independent readback. Preserve restore verification obligations and every required base, WAL segment, file version, deletion record, coordination snapshot, SQLite component, encryption dependency and retrievable immutable image. A recorded digest alone cannot restore an image.
- Separate remote custody and decryption authority. Production has only narrowly scoped transfer, capacity and cleanup authority. Keep independent restore capability and audit evidence. A failed or overdue periodic drill does not block ordinary admission under [ADR-0144](../adr/0144-make-product-qa-and-periodic-drills-independent-of-release.md).

Keep interrupted sessions and verified retry artifacts until their owners release them. Manage build cache on the external builder using its [BuildKit policy](../../deploy/buildkitd.erp.toml). Follow the [protected controller contract](zero-data-loss-deployment.md) for rollback and post-operation retention.
