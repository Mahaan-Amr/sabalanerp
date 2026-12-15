# Independent host rollout for ERP-only recovery

Before the first ERP-only protected deployment, publish the backup owner and the independent drill worker from a reviewed, frozen operations and application revision. The two installations can be on distinct independent hosts. This procedure records installed capability. A completed periodic restore drill remains governed separately. [ADR-0154](../adr/0154-retire-standalone-inquiry-and-prepare-erp-releases-off-host.md) · [ADR-0144](../adr/0144-make-product-qa-and-periodic-drills-independent-of-release.md)

## Backup storage host

Build the production pack from the reviewed checkout with its backend build dependencies installed.

```sh
node scripts/build-qa-backup-host-pack.mjs --production --build --output /absolute/fresh/backup-host-pack
```

The command reports the SHA-256 of `production-backup-host-pack.sha256`. Record that digest through the approved operator handoff. Transfer the pack and its receipts to the independent host using the administrator channel. Keep the existing SSH transfer and operations identities, the host trust pin, and the checkpoint store at `/srv/sabalanerp-recovery/checkpoints`.

1. As root, prepare a staged copy of the current root-owned `/opt/sabalanerp-recovery` software bundle on the same filesystem. Overlay the listed pack outputs and checksum manifest. Verify the checksum manifest against the separately recorded digest and run `sha256sum --check --strict production-backup-host-pack.sha256` from the staged bundle. Preserve the existing bundle entries needed by other installed recovery owners.
2. With no deployment or restore admitted, acquire the backup storage lock at `/run/lock/sabalan-backup-storage.lock` with `flock` and keep it through the software directory switch. Keep the old bundle available for reversal. Release the same lock before running the refresh below, which acquires it itself.
3. From the new bundle, run the root refresh. It verifies the pinned manifest and compiled retention owner under the original lock, then installs the three fixed wrapper executables. It uses the existing accounts and SSH configuration.

```sh
sh /opt/sabalanerp-recovery/deploy/scripts/provision-backup-host.sh --refresh-owners "$PACK_SHA256"
```

From the deployment host, use its existing `sabalan-backup-ops` identity with the pinned known-hosts file, `BatchMode=yes`, `IdentitiesOnly=yes`, and `StrictHostKeyChecking=yes`. Request exactly `compatibility` and `forecast 0`. The first reports `sabalan-backup-retention-capabilities/v1`, the production storage root, the original retention result protocol, checkpoint formats `[1,2]`, and `protectedCatalogRetention: "sabalan-protected-catalog-retention/v1"`. The second reports project `sabalanerp-backup` and mode `forecast`. Protected storage preflight checks the installed retention capability before transfer or maintenance for either application topology. The host checks it again before each `retain` request, including capture-only runs. The isolated QA preflight checks the same capability under `sabalan-qa-backup-ops` against `/srv/sabalanerp-qa-recovery/checkpoints`. If either production probe fails, restore the previous software bundle and corresponding installed wrappers under the backup storage lock before resuming the earlier workflow. Never use `retain` as a compatibility probe.

## Independent drill host

Stage the compatible Linux backend distribution with its runtime dependencies and the reviewed `deploy/scripts` tree together. Confirm `sqlite3` is available to the drill account. Let any active drill finish before updating the configured `SABALANERP_DRILL_APP_ROOT` and systemd launcher. Preserve the isolated connection configuration, database marker, drill-only storage paths and the independently held private key. Use a native view of the independent checkpoint storage.

As the drill account, run the installed launcher against that application root.

```sh
SABALANERP_DRILL_APP_ROOT=/opt/sabalanerp sh /opt/sabalanerp/deploy/scripts/run-recovery-drill.sh --compatibility
```

Record `sabalan-independent-drill-capabilities/v1` with `checkpointFormats: [1,2]`, `retiredInquiryIntegrity: true`, and `protectedCatalogPortability: true`, the installed revision, and the two storage-host responses in the handoff. Verify both the storage owner and drill worker capabilities before using protected catalog checkpoints to replace recovery points. The compatibility command checks the installed worker and SQLite binary without opening a database or selecting a checkpoint. Preserve the previous worker until the new command succeeds. Continue using sealed role-target plans and the independently held key for actual restores. [Independent recovery drill procedure](zero-data-loss-recovery-drills.md)
