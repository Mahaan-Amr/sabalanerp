# Standalone ERP runtime recovery

[ADR-0156](../adr/0156-separate-same-release-recovery-from-deployment.md) requires independent host evidence. Activation requires separate authorization and native qualification. Keep recovery disabled until those are available.

## Release handoff

The supported case is a healthy four-container ERP-only release with the restricted standalone backend, canonical reports directory at `/opt/sabalanerp/reports/deploy`, and the matching root-owned host scripts and systemd socket/service units. Verify that the socket listener is active and the read-only backend bind points at the reviewed directory containing the mode-0600 root socket. Verify those scripts against the qualified release before each use. Keep the listener identity stable throughout protected checkpoint and reopen.

After the [protected operator checks](protected-maintenance-next-update.md) and release of the deployment lock, the authorized root operator runs `python3 -IB /opt/sabalanerp/deploy/scripts/same-release-host.py arm`. Record the result with the release evidence. Re-arm only following fresh independent checks after a clean restart or replacement. The pin covers the ACTIVE bytes, exact containers and images, release, completed operation and database. A fresh healthy observation with the same pin is idempotent.

Any edge state, including retained detach state, any extra service, online worker, preview slot or ingress transition blocks this path. The standalone observer cannot independently bind the current publication, supported browser fleet, worker ownership and ingress journal to the armed release. Keep these installations unarmed. Never remove state or stop extra services to obtain admission.

## Interrupted owner

An unarmed or mismatched claim blocks backend startup. The runtime cannot create a recovery 503 marker on its own. Treat loss of backend service as an incident even if the frontend still responds. Establish and verify the independent protected maintenance boundary, preserve the original ACTIVE bytes, history, host pins, logs and delivery records, reconcile uncertain external effects and escalate to the protected recovery operator. Never arm a dead owner, synthesize receipts, replay deliveries automatically, delete locks or manually remove markers.

For an armed claim, only the authenticated host under the deployment lock may set the hold. It checks the guardian's exclusive FD9 and records the exact pending successor before authorizing publication. If the owner exits, the next locked guardian can retry against the original pin and hold with fresh isolation and quiet-database checks. Preserve all pending files and interruption receipts.

If a healthy successor is running behind the hold after the host verifier stopped, the authorized root operator can run `python3 -IB /opt/sabalanerp/deploy/scripts/same-release-host.py resume` after reconciling external effects. It requires the exact recorded successor, original arm and hold, live guardian FD9, 503 probes, current release and healthy fleet. It rechecks before removing the hold. Verify public service and record evidence afterward. Any refusal leaves the incident with the protected operator. This procedure grants no deployment, rollback, restore or online switching authority.
