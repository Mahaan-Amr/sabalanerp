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

### Independent host with Docker

Reuse the backend from the [qualified ERP artifacts](qualified-erp-artifacts.md). The image includes Linux Node.js, Prisma, PostgreSQL clients, SQLite, the control owner and the compiled drill. The host needs only Node.js 18 or newer for the verifier and the local Docker Engine. Keep the existing drill configuration and previous image available. Do not mount the older Compose bundle's `code/dist` or `code/prisma` over the installed image.

1. Complete [storage preflight](release-storage.md) on both hosts before transfer. Budget the independent filesystem for the staged tar, expanded image layers, import workspace and recovery reserve. Wait for any active drill or restore to finish. Keep the previous worker, checkpoints, holds, isolated database and private keys intact.
2. Use the independent administrator channel to stage `backend.tar`, `release.json` and [the verifier](../../deploy/scripts/independent-drill-image.mjs) in a fresh root-owned mode-0700 directory on the independent Linux host. Keep the files root-owned and private. Obtain `RELEASE_SHA256` from the external builder handoff and `VERIFIER_SHA256` from the frozen operations checkout separately. Never grant the transfer or limited operations account Docker access.
3. In that directory, as administrator, verify the staged bytes. Use the local Engine with the existing backup storage lock for import. Check that the release's qualified backend tag is unused or already resolves to the same image. If the exact image is present, skip the load. Stop on any collision or discrepancy.

```sh
set -eu
umask 077
printf '%s  independent-drill-image.mjs\n' "$VERIFIER_SHA256" | sha256sum --strict --check -
node independent-drill-image.mjs --verify-archive "$RELEASE_SHA256" > verified-backend.json
```

For a missing image, run the following under the same administrator custody. The lock protects the backup host when it also serves as the drill host.

```sh
(
  set -eu
  flock -n 9
  node independent-drill-image.mjs --verify-archive "$RELEASE_SHA256" > import-check.json
  cmp import-check.json verified-backend.json
  /usr/bin/docker --host=unix:///var/run/docker.sock image load --input backend.tar
) 9>>/run/lock/sabalan-backup-storage.lock
```

4. Select `STORE=classic` for the classic overlay2 store or `STORE=containerd` for the containerd snapshotter, as observed in the independent Engine's storage driver status. Verify the installed image using the corresponding immutable identity. The verifier runs the worker without network, keys, checkpoint mounts or database settings. It rejects a mismatched platform, source, topology or capability result.

```sh
case "$STORE" in
  classic) IMAGE_ID=$(node -p "require('./verified-backend.json').archiveGraph.config") ;;
  containerd) IMAGE_ID=$(node -p "require('./verified-backend.json').archiveGraph.index") ;;
  *) exit 1 ;;
esac
COMMIT=$(node -p "require('./verified-backend.json').commit")
SOURCE_HASH=$(node -p "require('./verified-backend.json').sourceHash")
node independent-drill-image.mjs --compatibility "$IMAGE_ID" "$COMMIT" "$SOURCE_HASH" > capability.json
cat capability.json
```

5. Keep the verified image protected in the independent host inventory. Record its ID, source, manifest pin, verifier pin and `capability.json` in the private handoff. On failure keep the prior selection. Remeasure capacity before maintenance. This procedure installs a supervised worker and leaves timers and databases unchanged.

For a separately authorized [supervised restore](zero-data-loss-recovery-drills.md), use the recorded immutable ID with pulls disabled, the isolated PostgreSQL network, private application key configuration and drill-only writable storage. Bind the independent checkpoint store at its original absolute path so the canonical sidecar and ciphertext stay adjacent. The worker needs to replace the sidecar after successful verification. Supply the sealed plan and private key as read-only files, preserve the host DMI and boot identities, and use the exact sidecar path and separately pinned target digest. Invoke `sh /app/scripts/with-backend-control-ownership.sh node /app/dist/scripts/deployment-recovery-drill.js` in `/app`. The legacy Compose rehearsal's copied sidecar and read-only checkpoint mount cannot record a protected role drill.

### Native systemd installation

Stage the compatible Linux backend distribution with its runtime dependencies and the reviewed `deploy/scripts` tree together. Confirm `sqlite3` is available to the drill account. Let any active drill finish before updating the configured `SABALANERP_DRILL_APP_ROOT` and systemd launcher. Preserve the isolated connection configuration, database marker, drill-only storage paths and the independently held private key. Use a native view of the independent checkpoint storage.

As the drill account, run the installed launcher against that application root.

```sh
SABALANERP_DRILL_APP_ROOT=/opt/sabalanerp sh /opt/sabalanerp/deploy/scripts/run-recovery-drill.sh --compatibility
```

### Handoff for either installation

Record `sabalan-independent-drill-capabilities/v1` with `checkpointFormats: [1,2]`, `retiredInquiryIntegrity: true`, and `protectedCatalogPortability: true`, the installed revision, and the two storage-host responses in the handoff. Verify both the storage owner and drill worker capabilities before using protected catalog checkpoints to replace recovery points. The compatibility command checks the installed worker and SQLite binary without opening a database or selecting a checkpoint. Preserve the previous worker until the new command succeeds. Continue using sealed role-target plans and the independently held key for actual restores. [Independent recovery drill procedure](zero-data-loss-recovery-drills.md)
