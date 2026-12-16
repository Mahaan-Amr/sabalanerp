# Docker Engine 29.2.1 to 29.10.2 on Ubuntu Noble amd64

**Preparation only. Production installation is blocked.** This is a separate host change under [ADR-0039](../adr/0039-require-verified-zero-data-loss-deployments.md). The package checker never authorizes mutation. A newer version alone cannot establish that the incident is fixed. Keep build and cache queries off production.

## Check the package sets

Use the reviewed operations checkout. Before transfer run the first command on the staging machine. Preserve Docker's signed Noble InRelease, the authenticated stable amd64 Packages index, its verified signing key identity and the six indexed archives in private custody. Verify the signed index chain against the trusted upstream key separately. The checker matches the pinned names, lengths and SHA-256 values of the six archives. It ignores other directory entries. Transfer only those six files, after [both storage checks](release-storage.md), into a dedicated root-owned directory with no untrusted writers. Recheck on the intended host with the second command.

```sh
node deploy/scripts/docker-engine-preflight.mjs packages /private/engine
node deploy/scripts/docker-engine-preflight.mjs host /private/engine
```

The two sets total 89,614,864 bytes before unpacking. Reserve separate space for installation, the previous daemon state, journals, checkpoints, restoration and emergency headroom on their actual filesystems. Keep the two newest verified healthy recovery points, active operations, holds, serving and rollback references intact. Recheck capacity before maintenance.

Host mode checks Ubuntu Noble amd64, the installed 29.2.1 versions of docker-ce, docker-ce-cli and docker-ce-rootless-extras, and containerd.io >= 2.1.5. It simulates a no-download APT transaction limited to those three local 29.10.2 packages. A missing dependency, hold, additional change, unknown output or version drift requires investigation. Never widen the transaction automatically. A successful simulation leaves `mutationAllowed` false. It cannot verify maintainer script behavior, rollback compatibility or the running daemon.

## Reverse package review

After verifying both storage hosts, run the read-only simulation on the original Noble host.

```sh
node deploy/scripts/docker-engine-preflight.mjs roundtrip /private/engine
```

This checks the forward plan, builds a temporary dpkg status projection from the three pinned target control records and the existing host inventory, then simulates restoring all three old packages. APT uses private status and disabled binary caches for that projection. The projection omits maintainer-script effects. A projected reverse plan cannot authorize a downgrade. The `reverse` mode separately checks the six hashes and simulates against actual installed target state. A partial installation cannot pass an exact three-package reverse plan.

## Controller integration status

[The host protocol](../../deploy/scripts/docker_engine_controller.py) has no production entry point. Its Linux primitives hold the existing deployment flock, pin a direct PostgreSQL session and database cluster, renew an already acquired production lease, and observe operation-bound 503 responses from two distinct HTTPS hosts. The independent edge must supply `X-Sabalan-Fence` with the nonsecret operation ID. The observer never installs a fence. The supervisor polls every ten seconds and latches failures. The private journal syncs mutation and reverse intents to disk and retains an unresolved `engine.active` after interruption. Never remove this marker to restart an attempt.

[The native boundary](../../deploy/scripts/native_boundary.py) borrows the caller's original deployment flock and live NativeAdvisory session. One supervisor renews an existing maintenance lease through NativeLease. After read-only gates including observer readiness, it journals the native fence intent and invokes persistent ingress closure. It compares loopback and independent observations concurrently at each fenced check. Both names must serve the same operation and policy generation on HTTP and verified HTTPS, with matching per-name leaf certificates. The independent-fence gate must still establish durability. A separate observer cannot establish or enforce closure by itself.

The [read-only observer](../../deploy/scripts/native_observer.py) requires a separately administered host, dedicated restricted SSH forced command, isolated Python environment with trusted modules and CA roots, and a root-owned public ingress IPv4 pin in `/etc/sabalan-observer/address`. Only the operation ID crosses SSH. The controller needs dedicated `/etc/sabalan-observer/key` and `known_hosts` files, independently verified numeric observer and ingress addresses, and authenticated native recovery enrollment. Leave the backup host's SSH restrictions untouched. Observer readiness must verify provisioning, host independence and coverage of all public routes before fence intent. Multiple ingress addresses or different TLS termination require separate qualification and remain blocked. Transport tests use synthetic peers. No independent live path is qualified here.

The built-in site factory refuses every invocation before opening a journal or renewing a lease. There is no mutation CLI. The protected site adapter remains unavailable on the current topology. Before wiring a production entry point, provision an independently durable edge, independently surviving database and host-side lease acquisition. Require the same protected deployment owner throughout. Wire the named operations to verified live checks and private evidence, including restart inhibition, writer closure, complete checkpoint, cold-state preservation, package transactions and full unchanged-release gates. A digest only records the evidence. It cannot establish the check by itself. Each adapter must use bounded calls, supervise any in-flight child to completion, and reject lost ownership. Reopening must atomically recheck ownership, fence, deadline and terminal eligibility before permitting traffic. All release and recovery entry points must respect unresolved Engine operations. Until these integrations and actual rollback compatibility are proven, keep installation blocked.

## Why the current controller must stop here

[Docker supports live restore for patch upgrades only](https://docs.docker.com/engine/daemon/live-restore/). The 29.2 to 29.10 transition crosses that boundary. Plan for a daemon outage. The current [controller](../../deploy/scripts/deploy.sh) holds advisory lock 741936425 through Compose exec in PostgreSQL, runs lease heartbeats through backend control containers and depends on containerized ingress for public 503 responses. A host flock alone cannot preserve these guarantees. A stopped database loses its advisory session. The capture-only branch restarts applications and reopens writes after capture, invalidating that checkpoint for later mutation. Configuration mode and ordinary release mode have no protected daemon replacement step.

The [legacy signal check](../../deploy/scripts/legacy-backend-signal.py) pins 29.2.1 for `KNOWN_LEGACY_SHELL`. Obtain the controller's actual preflight classification for all releases needed for service and recovery. Confirm `NATIVE_WRAPPER_NOT_REQUIRED` or separately qualify the legacy signal contract for the new daemon. Preserve the existing version gate and unresolved signal holds.

## Required protected operation before any installation

These are requirements for a dedicated controller implementation. Do not execute individual steps manually.

1. Obtain owner authorization for the outage and verify vendor incident coverage. Pin the running server and client, Engine ID, package states, daemon configuration and systemd overrides, storage driver and roots, networks, mounts, container IDs, immutable image IDs, restart policies, worker ownership and release journal. Account for every affected workload, including foreign projects. Resolve any shared-host conflict before admission.
2. Establish independent, durable 503 fencing on both origins, including across restart or interrupted package configuration. Prove a single uninterrupted host and database owner with advisory session, lease renewal and recovery journal independent of the affected Engine. If PostgreSQL or these controls cannot survive the outage, stop before mutation. Prevent automatic worker startup. Drain all writers under the [protected procedure](protected-maintenance-next-update.md), resolve legacy signals and verify native closure under the runtime control lock with `backend-runtime-owner.py --assert-closed`.
3. Inside that same operation capture a fresh complete encrypted checkpoint. Require local decrypt and readiness proofs plus independent full readback, manifest, archive and sidecar checks. Protect an independently recoverable, compatible copy of daemon configuration and cold runtime metadata for rollback. Recheck lock ownership, fencing, package hashes, APT plan and capacity immediately before journaled mutation.
4. Only the dedicated controller may replace the three packages as one reviewed transaction. Control socket activation and service restarts, including package hooks. Verify the exact target packages and running server, original identities and mounts, native ownership, database and migration ledger, files, service health and the complete unchanged-release gates while fenced. Reopen only through the controller after all checks pass. Verify both public origins, terminal journal and zero leases.
5. On post-mutation failure allow one journaled rollback under the same boundary. Require a proven reverse transaction for all three 29.2.1 packages, compatible daemon state and configuration, and the original immutable release with complete recovery gates. Old packages alone cannot reverse storage metadata changes. If ownership, checkpoint, compatibility or recovery is uncertain, keep writes fenced, retain all evidence and enter [controlled recovery](zero-data-loss-deployment.md). Never retry blindly or restore over later acknowledged writes.
