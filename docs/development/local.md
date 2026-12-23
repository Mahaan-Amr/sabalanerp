# Local environment boundaries

Use the root `docker:local:*` scripts and `docker:verify` for requested local runtime work. Verify `docker compose -f docker-compose.local.yml ps` or `npm run docker:local:ps` before every Docker action. Use the existing `sabalanerp-local` services for runtime, migrations, integration and visual work. Use isolated data or transactions. Never create a second Compose stack, disposable PostgreSQL container or replacement service when the local project is available.

The same isolated Linux host is authorized for #432 and the protected native Maintenance transition. For Maintenance use the production-matching topology in the procedure. Consult [its procedure](../operations/protected-rehearsal-linux-host.md) before provisioning or use. Preserve the private project identity `sabalanerp`, separate Engine socket, data root, checkout, volumes and loopback ingress. Preserve all six existing local instances, data and #436 C:/D: checkpoints. The exception grants no production admission or general permission for additional environments.

## Restart after a Docker VM reboot

The standard development backend waits for PostgreSQL, then takes the existing native control lock. A marked local `ACTIVE` claim can resume only after the Linux boot ID changes. The owner checks the original command, sandbox settings, lock identity, cluster and database identities, tagged sessions, prepared transactions, migration and recovery state under an advisory lock. A same-boot crash or conflicting evidence requires investigation. Preserve the coordination volume and claim.

An older unmarked claim requires a host observation bound to its exact digest, current boot, filesystem, device and inode through `LOCAL_NATIVE_BOOT_LEGACY_LOCK_PROOF`. Follow at most two SHA-256 links through closed standalone claims from the same boot, command, lock, cluster and database. A local marker and matching filesystem ID must already exist in that history. Never edit a claim to add a marker.

On success the original bytes remain in `deployment-runtime-history` under their SHA-256 digest. The separate `deployment-runtime-abandoned-*.json` receipt records `ABANDONED_ON_VM_REBOOT`. The next claim references that receipt. Neither graceful shutdown nor completion of external deliveries can be inferred from this event.

## Production interruption

Under [ADR-0156](../adr/0156-separate-same-release-recovery-from-deployment.md), a production standalone restart with unresolved ownership exits with status 75. The native owner emits a critical `RUNTIME_INTERRUPTION_BLOCKED` event on stderr with the claim digest. Route this event to the on-call operator. Preserve the claim, keep ingress closed, and reconcile uncertain deliveries with the external providers before retrying them. Independent verification of delivery holds and the complete serving release is unavailable in this owner. It cannot grant production restart admission or reopen traffic. Follow the [protected procedure](../operations/protected-maintenance-next-update.md).
