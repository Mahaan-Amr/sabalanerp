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

## Preflight evidence

The controller runs [storage preflight](../../deploy/scripts/storage-preflight.sh) under the deployment lock. The backup operations account takes the independent host lock. A successful SSH exit alone cannot admit a transfer. The controller checks the backup project, mode, requested bytes, available bytes and shortfall against the backup filesystem result. A missing or inconsistent receipt stops admission. Install the matching reviewed backup host pack before release.

Read the private JSON reports and each host's storage cleanup audit. Compare the before and after filesystem measurements, peak allocations and reserves. The signed change in free space on the cleanup filesystem can be negative during concurrent writes. Protected image sizes are logical bytes. Shared layers make them unsuitable for predicting reclaimed space. Qualified release holds identify additional retention reasons. On insufficient capacity, keep all holds intact and resolve the measured deficit before rerunning preflight. The post-release forecast is read-only and warns about the next update separately.

## Daily capacity warning

The optional production timer forecasts the next ERP release once a day, with up to an hour of jitter. It takes the existing exclusive deployment lock without waiting and requests only `forecast` from the independent backup host. It cannot admit a release. The protected controller still rechecks eligibility, performs approved cleanup and measures both hosts again.

Install under operator change control after verifying the reviewed commit and bundle checksums. Use its full 40-character lowercase Git ID as `pin`. Stage a fresh root-owned directory at `/opt/sabalanerp-storage-$pin`, preserving the relative paths of `deploy/scripts/*.mjs` (including both backup retention host and SSH owner), `deploy/scripts/storage-preflight.sh`, `scripts/*.mjs` and `backend/scripts/*.mjs`. Use mode 0700 directories and single-link 0600 files. Keep the existing checkout at `/opt/sabalanerp` unchanged. The production environment, compose file and existing deployment lock must remain root-owned without group or other write access. Verify the restricted backup preflight tools already support forecast and use the matching reviewed backup host pack. Never grant the timer new SSH privileges.

Include `deploy/scripts/storage-native.py`, `native_postgres.py`, `native_postgres_transport.py`, `backend-runtime-owner.py` and `same-release-host.py` together in the pinned scripts directory. The native forecast needs Python 3.11+, the system PostgreSQL and ingress identity checks, and root-owned production, native PostgreSQL and host ingress Compose files in the serving checkout. Under the deployment lock it verifies the enrolled ingress, live socket mounts, database identity and serving fleet before measuring host PGDATA and WAL. Any partial enrollment fails closed. Native storage permits the watch and the narrowly scoped management path below. The native backup stage only measures capacity. General maintenance and transfer remain blocked.

Both storage services keep `ProtectSystem=strict`. The native ingress check runs `nginx -T`, which opens the existing `/run/nginx.pid` for writing during configuration validation. Both units allow that exact file only under `/run`. Only the manager also allows writes to `/opt/sabalanerp/.deploy-state`. If the PID file is missing, verify host nginx health before retrying. Keep the rest of `/run` read-only.

From the verified bundle as root, install the launcher and units under root-owned directories with no group or other write access. Stop and disable any previous timer instance before enabling another pin. Let an active probe finish.

```sh
install -o root -g root -m 0700 deploy/scripts/storage-watch.sh /usr/local/lib/sabalanerp-storage-watch.sh
install -o root -g root -m 0644 deploy/systemd/sabalanerp-storage-watch@.service deploy/systemd/sabalanerp-storage-watch@.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now "sabalanerp-storage-watch@$pin.timer"
journalctl -u "sabalanerp-storage-watch@$pin.service"
```

Monitor the service for failure and stale results. A successful forecast emits `STORAGE_FORECAST_OK`. Exit 2 with `STORAGE_NEXT_RELEASE_CAPACITY` means at least one filesystem is short. The journal summarizes required, available and missing bytes, local cleanup candidates and qualified retention holds. Candidate counts grant no deletion authority or capacity credit. Inspect private preflight evidence before remediation. A failed or invalid probe means capacity is unknown. `STORAGE_WATCH_BUSY` skips the run when the controller owns the lock. Retry after the operation if a fresh reading is needed. The timer supplies a systemd failure signal and journal record only. Route these through the host's alerting service.

Production forecasts report the root filesystem space available to ordinary writers and the gaps to a 20 GiB floor and a 25 GiB target. The scheduled check exits 2 below 20 GiB even if a small release would fit. A release shortage takes precedence over the floor alert. These are operating targets only. They neither change release admission nor authorize deletions. Investigate held artifacts and verify independent archives before changing retention. Never remove containerd snapshots based solely on a missing image association.

## Native retention evidence

Include the matching `native_host_packages.py` in the pinned scripts directory for the manager's read-only inventory. Its forecast under inherited deployment lock FD 9 requires matching healthy observations of the registered native ARMED pin before and after the reference scan. The observations include serving images, live mounts, ingress, the completed database release, idle operations and recovery state. The manager adds all three serving images to the protected references and streams both copies of the newest two complete checkpoints and any additional active or incident-held pairs through SHA-256 verification. Budget for independent host read traffic. Missing or divergent evidence blocks this inventory. The ordinary daily watch does not perform this extra readback.

A forecast grants no deletion authority. For native management include [the checkpoint transport reader](../../scripts/lib/independent-checkpoint-transport.mjs) in the same pinned bundle at its repository path. Before enabling the timer under operator change control, confirm the management account can read the original SSHFS mount at `/mnt/sabalanerp-independent-recovery`, inspect the local recovery volume under `/var/lib/docker/volumes` and query the completed deployment using the native read-only PostgreSQL connection. Use the reviewed management launcher only.

The manager requests a fresh backup forecast before local retirement. It requires the exact three running ERP services and stopped Postgres, Inquiry and ClamAV containers. All six container and image identities stay pinned. Every rollback image in the completed deployment record must be installed, and the Postgres image must match the stopped container. Before each qualified tag removal or archive unlink the manager rechecks the lock, mount, ARMED identity, rollback set, both checkpoint inventories and encrypted bytes, and rescans Docker, journals, browser support and incident references. Both copies must carry matching canonical metadata with immutable rollback images. Missing evidence, a changed identity or a new reference stops removal. No scanner, volume, container, backup or general image cleanup is authorized.

Allow for repeated full archive reads over SSHFS within the service timeout. After interruption inspect the durable per-artifact receipts and the next forecast. Keep existing holds and resolve any missing evidence before another pass.

## Scheduled qualified artifact cleanup

The separate management timer runs daily between 03:00 and 04:00 host time. The read-only watch may remain enabled. The manager takes the same nonblocking deployment lock, checks both hosts, and runs local qualified retirement only when production has a forecast shortfall or less than 25 GiB free on root and eligible roles exist. It requires at least two retained checkpoint pairs under the existing verification rules. The backup account receives only forecast requests. Container removal, scanner retirement, volume deletion and backup cleanup are outside this timer. No change to release admission follows from a successful run.

Stage a fresh reviewed bundle as above. Include `deploy/scripts/storage-watch.sh`, `deploy/scripts/storage-manage.sh`, `deploy/scripts/install-storage-management.sh` and both `deploy/systemd/sabalanerp-storage-manage@.*` files. Verify the complete checksum manifest independently before running any bundle code. Disable the previous **management** timer and let its service finish before changing pins. As root, with the verified full commit in `pin`, run

```sh
cd "/opt/sabalanerp-storage-$pin"
sh deploy/scripts/install-storage-management.sh "$pin"
systemctl list-timers "sabalanerp-storage-manage@$pin.timer"
journalctl -u "sabalanerp-storage-manage@$pin.service"
```

The persistent timer can run immediately. For an authorized immediate pass use `systemctl start "sabalanerp-storage-manage@$pin.service"`. To disable future runs use `systemctl disable --now "sabalanerp-storage-manage@$pin.timer"`. Leave any in-progress service to finish. Monitor failed or stale results and repeated busy skips. Compare both forecasts in the journal and inspect per-artifact intent and completion receipts in each bundle. The second forecast runs even after a retirement error. Exit 1 indicates an execution or evidence failure. Exit 2 reports a remaining release shortfall or less than 20 GiB free. Escalate unresolved pressure to the operator. Forecast counts and image sizes cannot guarantee the target.

### Releasing a superseded pre-session retry

A missing journal alone always holds the bundle. Only the retry owner can abandon it. Independently confirm the failed transfer or installation stopped before a deployment session started, the application never served, the retry is cancelled, no hold exists, and a verified published main commit supersedes it. Keep this evidence with the operator record. Confirm both Git commits already exist locally. The manager verifies strict ancestry without fetching or moving the checkout. The owner attests the published main identity.

With the deployment lock held, install a fresh root-owned, single-link mode 0400 `retry-released.json` in the exact private `.deploy-state/qualified-erp-<manifestSha256>` directory. Never overwrite evidence or reuse this bundle for a retry. Replace every placeholder with the verified lowercase full hash. Hash the raw files.

```json
{
  "format": "sabalan-unused-erp-retry/v1",
  "decision": "release-never-started-retry",
  "manifestSha256": "<SHA-256 of release.json>",
  "planSha256": "<SHA-256 of maintenance-images.json>",
  "commit": "<candidate Git ID>",
  "supersedingMain": "<published successor Git ID>"
}
```

Only the management service considers this receipt. It checks other manifests, deployment journals including recovery history, saved plans, publication intent, active operations, serving health and protected references. It keeps unused candidates outside the healthy rollback chain. A missing proof or conflicting reference retains the affected artifacts. Exact native tag and archive verification and durable retirement receipts still apply. The unused retry receipts identify the owner's decision by SHA-256.

## Docker reliability

For the Noble host, follow the [Engine package checks and protected upgrade prerequisites](docker-engine-upgrade.md). Daemon replacement is blocked pending independent fencing and uninterrupted controller ownership.

Production preflight reads only the server version and live restore flag for its Engine status check. An unavailable or malformed response stops the operation. The previous Engine 29.2.1 panic and disabled live restore each produce a warning. A different version alone provides no proof of a fix. Keep all build history, cache inspection and cache management off this host, including during incident diagnosis. Use daemon logs, filesystem measurements and the controlled image inventory.

Schedule daemon work separately with the service owner. The [legacy signal safety checks](legacy-backend-work-closure.md) depend on the exact Engine version. Retire that dependency or qualify the replacement checks before changing versions. Review the incident against the vendor fix and select a pinned package with a compatible rollback path. Record current packages, daemon configuration, storage driver, mounts and serving identities. Verify independent recovery and reserve a maintenance window with the deployment lock and write fence. Validate the live restore configuration and daemon restart behavior on the chosen version before relying on it. Check the original container and image identities, mounts, worker ownership, database and ingress health before reopening. If continuity is uncertain, keep writes fenced and follow the protected recovery procedure. Preflight never changes daemon configuration, upgrades packages or restarts services.
