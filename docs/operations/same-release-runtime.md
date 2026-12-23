# Standalone ERP runtime recovery

[ADR-0156](../adr/0156-separate-same-release-recovery-from-deployment.md) requires independent host evidence. Activation requires separate authorization and native qualification. Keep recovery disabled until those are available.

## Host installation and release handoff

The container-only case has exactly four running project containers (Postgres, backend, frontend and nginx), a restricted standalone owner, canonical reports at `/opt/sabalanerp/reports/deploy` and the read-only backend bind of `/opt/sabalanerp/deploy/runtime-peer`. Require root ownership and no group or other write access on all host code, units and parent directories. The scripts need Linux, systemd, Python 3, Docker's local socket and curl. Keep the listener identity stable throughout protected checkpoint and reopen.

Use the separately reviewed host bundle with its original `deploy/scripts` and `deploy/systemd` layout in a root-only directory. Confirm all five source file hashes independently against the qualified bundle before executing it. Confirm the runtime owner script matches the serving backend. Do not change the serving checkout, rebuild or recreate containers for installation. Complete the [protected operator checks](protected-maintenance-next-update.md) first. Run each step as root outside protected operations. Every command takes the existing deployment lock nonblockingly.

1. From the approved bundle root run `/usr/bin/python3 -IB "$PWD/deploy/scripts/same-release-host.py" install`. It stages the controller, runtime owner, native PostgreSQL observer and reference units under `/etc/sabalan-runtime`, installs the two units under `/etc/systemd/system`, reloads systemd and prints the installed hashes. It never replaces conflicting files or starts the listener. Compare those hashes to the approved set. Resolve conflicting units, incomplete writes or drop-ins through separate host change review.
2. If historical buyer SMS holds exist, complete [the independent review](#historical-buyer-sms-holds) first. With native qualification and activation approval, run `/usr/bin/python3 -IB /etc/sabalan-runtime/same-release-host.py activate` once. It checks the healthy release before enabling and starting only the socket. Expect `LISTENING_UNARMED`. Partial activation may leave a listener with no arm. Inspect systemd and run the next read-only check before proceeding. Never delete an existing endpoint or previous pins.
3. Run `/usr/bin/python3 -IB /etc/sabalan-runtime/same-release-host.py check`. Expect `READY_UNARMED` or `ARMED`, a SHA-256 digest and the observed pin. Independently compare the ACTIVE bytes' digest, containers, images, host bundle, release, completed operation and database with the approved release evidence. Recheck after any clean restart or replacement.
4. Only for the reviewed digest and explicit arming authorization, run `/usr/bin/python3 -IB /etc/sabalan-runtime/same-release-host.py arm "$reviewed_digest"`. Repeat `check`, require `ARMED` with that digest and record both outputs. A repeated arm of the same healthy pin is idempotent. No command schedules deployment or reinstalls a prior release.

For enrolled native ERP edges follow the [native release contract](online-deployment.md#native-erp-release-contract). The following exclusion applies to the container-only procedure. Any edge state including retained detach state, extra running service (including a retained scanner), online worker, preview slot or ingress transition blocks this path. Never remove state or stop extra services to obtain admission. A historical `inquiry-stopped` file may remain only as a root-owned empty regular file predating completion of a verified retirement. Each observation checks the retirement receipt against the original completed operation, verified rollback checkpoint, current release archive evidence and retired ingress 410 gate. The pin retains the receipt hash and marker identity. A restart request still blocks admission.

Inspect `systemctl status sabalan-runtime.socket` and `journalctl -u 'sabalan-runtime@*.service'` on refusal. A critical log identifies the failing check in the installed script without exposing subprocess output. Escalate alerts to the incident operator. If authorized to suspend automatic recovery, use `flock -n /opt/sabalanerp/.deploy-state/deployment.lock systemctl disable --now sabalan-runtime.socket` outside protected operations, after independently verifying normal service and no pending recovery. Preserve pins and the bundle. This disables listening without revoking historical evidence. Re-enabling a previously armed listener requires independent review of existing authority. Do not run `recover` manually.

## Native PostgreSQL and independent ingress

This second profile is for separately authorized qualification only. Preserve the existing deployment and admission blocks. The controller cannot install PostgreSQL, change host ingress, create boot admission, replace an existing bundle or enable deployment. A changed bundle or topology needs an independently reviewed handoff and a new healthy arm. Preserve earlier evidence.

Use exactly the production, native PostgreSQL and host ingress Compose files in that order under `/opt/sabalanerp`. Require only backend, frontend and private nginx running in the project on `sabalanerp_app_network`, no published ports and canonical project binds under `deploy/` apart from the two dedicated socket directories. The backend must use the restricted runtime role, verified numeric client group and read-only socket bind. Require an independently enrolled SCRAM service with the operator and peerRole identical. Never expose a peer-only fixture to the fleet.

After installing the host bundle and before activation, an authorized root operator must independently verify and exclusively provision `/etc/sabalan-runtime/native-recovery.json` under the deployment lock. Require root:root, mode 0600, one regular link, durable file and directory sync and the same canonical JSON encoding as the hold receipt below. Include only the following fields. Digest values are lowercase SHA-256 hex of the exact reviewed bytes.

| Field | Reviewed value or input |
| --- | --- |
| format | `sabalan-native-recovery/v1` |
| postgresPinSha256 | `/etc/sabalan-postgres/pin.json` |
| nginxBinarySha256 | `/usr/sbin/nginx` |
| nginxUnitSha256 | `/usr/lib/systemd/system/nginx.service` |
| nginxConfigSha256 | stdout from `/usr/sbin/nginx -T` including the policy include. Keep this output private. |
| policySha256 | `/etc/sabalan-ingress/policy.inc`, identical to the approved LF bytes of `deploy/host-ingress/normal.inc` |

Partial enrollment blocks both profiles. No automatic fallback occurs on observer failure. The controller checks the enrolled binary against the enabled systemd master, its exclusive IPv4 listeners on ports 80 and 443, upstream Unix listener ownership and the root-owned admission file. It probes verified HTTPS through loopback and directly through the private socket for both names. During the hold both paths must serve 503 on the root and readiness routes while health probes distinguish ERP from retired Inquiry. The PostgreSQL observer runs the same pinned release and delivery query read-only. Each observation verifies the live processes. Their transient PIDs are excluded from the durable identity.

After a host reboot missing `/run/sabalan-policy/admitted` blocks recovery. Keep access closed pending separate protected reconciliation. Never create admission to pass this check. Local probes and on-disk configuration checks cannot certify external routing, absence of old workers or drainage of existing connections. Require independent qualification and the [host ingress safeguards](../../deploy/host-ingress/README.md).

## Rotating ERP edge recovery

For subsequent releases retain the original adoption receipt, qualifications, mounted tree and previous
arms. The protected operator installs a separately reviewed observer and transport verifier. Preserve the
installed worker owner matching the worker image. The API guardian belongs to the API image.

Use a root-owned 0400 `/etc/sabalan-runtime/erp-edge.json` with format `sabalan-erp-edge-recovery/v2`.
Keep the original `operations`, `observerTreeSha256`, `bootstrap` and `promote`. Add the reviewed
`observer` commit and `observerSha256` tree digest matching the approved observer receipt.
If the edge mount changed, add `mounted` and `mountedSha256` for its exact replacement.
Set `qualifications` to an object mapping each subsequent supported or staged commit to its promotion
SHA-256. Keep its private decision under `.deploy-state/erp-blue-green/qualifications/<commit>.json`
with the original `.run`, `.artifact` and `.sha256` siblings. Preserve retired evidence outside the
active map. Verify both trees, the recorded publication, the observed fleet and the exact recovery arm
before staging.

Run protected preview mode `prepare-api` under the inherited deployment lock for a paired candidate.
It checks the unchanged worker, resolved images and browser predecessor, stages the private browser
and starts its API without changing routing. The rehearsal recorder and the production publisher check
the same qualified binding. A later UI-only release of a paired application needs its own API carrier
and identical backend and operations trees. Keep the current and preceding builds plus every supported
producer. If all three slots remain protected, defer the next switch. Use `retire-slot` only after
the original support deadline and edge drain. Require a clean API guardian exit and SQL quiet before
removing a paired carrier. Keep all data volumes, images, grants, receipts and recovery dependencies.

Recheck and arm the exact pin after each fleet, policy or head change. If a response is lost, read the
durable head before retrying. Use `observe` for an already published candidate and `observe-rollback`
with the original predecessor for a return. A deliberate reversal of a confirmed return uses `restore`
with the current hash and the same original promotion proof. Reconcile it with `observe-restore` and
the pre-reversal hash. Verify the fresh login, every supported pinned login, asset bytes and API
readiness. Traffic reversal preserves current writes and delivery history.

During an interrupted worker restart all APIs must prove native and database quiescence. Keep ingress
closed until the armed successor worker is healthy, each API has its own read-only grant naming the
exact successor hash, image and container, and a fresh observation proves the full healthy fleet.
Resume only the recorded pending successor under the original hold. Never issue grants by hand.

## Historical buyer SMS holds

Only physical-exit buyer SMS intents already in `UNKNOWN` before the serving deployment started can qualify. Each needs a session, a positive attempt count and one matching pre-deployment `BUYER_EXIT_SMS_UNKNOWN` alert for the same session and SMS intent. Manual outage exits, invoice confirmations, sent timestamps, provider message IDs, missing evidence, in-flight sends and other uncertain delivery checks still block. Leave the alerts and intents intact for operator reconciliation. Never resend or edit them to enable recovery.

Before activating the listener, run `/usr/bin/python3 -IB /etc/sabalan-runtime/same-release-host.py review-holds`. This read-only command requires two matching healthy observations and an eligible nonempty set. It reports release and database identity, backend image ID and `heldBuyerSms` with the count and SHA-256 of the full intent and alert rows in intent ID order. Keep the output private. It grants no authority.

Independently verify the exact set against the incident record, the release against protected evidence and the serving image against the reviewed build. Confirm both `dispatchBuyerSmsWorker` and `physicalGateExit.deliverBuyerSms` accept only PENDING or RETRY for sending and no other path requeues these UNKNOWN rows. If separately authorized to preserve those holds through recovery, under the deployment lock have the root operator exclusively create and durably sync `/opt/sabalanerp/.deploy-state/buyer-sms-hold-<operation>.json` and its directory. Use a single-link regular file owned by root, mode 0600. Keep every observed field and add exactly `"format":"sabalan-buyer-sms-hold/v1"`, `"unknownExcludedFromWorkerAndDirectSend":true` and `"preserveForReconciliation":true`. Encode with Python `json.dumps(value, sort_keys=True, separators=(',', ':'))` plus one LF. Never automatically convert observations to approvals or overwrite an existing receipt.

Every admission observation checks the receipt and SQL again. Verify the count, set digest and receipt digest in the arm pin. A changed set, including complete disappearance with a stale receipt, blocks recovery. Preserve evidence and escalate for independent review. The host logs a held count for reconciliation without message contents.

## Interrupted owner

An unarmed or mismatched claim blocks backend startup. The runtime cannot create a recovery 503 marker on its own. Treat loss of backend service as an incident even if the frontend still responds. Establish and verify the independent protected maintenance boundary, preserve the original ACTIVE bytes, history, host pins, logs and delivery records, reconcile uncertain external effects and escalate to the protected recovery operator. Never arm a dead owner, synthesize receipts, replay deliveries automatically, delete locks or manually remove markers.

For an armed claim, only the authenticated host under the deployment lock may set the hold. It checks the guardian's exclusive FD9 and records the exact pending successor before authorizing publication. If the owner exits, the next locked guardian can retry against the original pin and hold with fresh isolation and quiet-database checks. Preserve all pending files and interruption receipts.

If a healthy successor is running behind the hold after the host verifier stopped, the authorized root operator can run `/usr/bin/python3 -IB /etc/sabalan-runtime/same-release-host.py resume` after reconciling external effects. It requires the exact recorded successor, original arm and hold, live guardian FD9, 503 probes, current release and healthy fleet. It rechecks before removing the hold. Verify public service and record evidence afterward. Any refusal leaves the incident with the protected operator. This procedure grants no deployment, rollback, restore or online switching authority.
