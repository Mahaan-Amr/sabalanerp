# ERP frontend cutover

Online mutations and public switching remain blocked pending separate admission under [ADR-0157](../adr/0157-make-direct-development-and-release-the-default.md). Run the recorder only on the approved isolated QA target. The following production procedure requires separate authorization.

Begin with a completed ERP-only protected release. Keep its exact backend and PostgreSQL running. A frontend-only candidate must descend from that serving source, with changes limited to the approved frontend paths. Keep the candidate Git commit available on the host without changing the serving checkout. Prepare the qualified application bundle through the external builder.

## Native qualification

For native PostgreSQL with an active standalone recovery listener use the
[supervised native operator](native-erp-operator.md). The disabled-listener
condition below applies to the container PostgreSQL qualification path.

The [standalone recovery listener](same-release-runtime.md) covers only the direct four-service fleet. Under the deployment lock, private staging and adoption require an empty runtime peer directory except for its tracked ignore file and an inactive, disabled production socket if installed. If the listener is in use, keep the direct fleet in place. A separately authorized change to recovery coverage is required before proceeding. Never delete the endpoint or pins. A stale ACTIVE claim or a recovery hold requires protected incident review before qualification.

Prepare the QA-only native project described in the protected rehearsal host runbook. Use an ERP-only baseline and the isolated synthetic database `sabalanerp_qa_road_legacy`. Seed the `road-native` QA actor and its synthetic department, customer, project and products. Keep the fixture contract JSON, its SHA-256, the QA actor password and the qualified artifact manifest in root-owned mode-0400 files under `/srv/sabalanerp-qa`. Use the fixture's test phone number and disabled outbound services from the QA target plan.

For frozen Blue `f0957f63`, prepare the synthetic inputs **before the first
protected operation**. Use a fresh generation with only the private PostgreSQL
service running and an empty database. The [prefix initializer](frozen-blue-qa-prefix.md) stops at 439 completed
migrations ending with `20261017100000_attendance_review_and_clock`. The seed
checks the exact ordered ledger under a table lock. The selector must pin the
PostgreSQL and backend image IDs as full `sha256:` references. Use a fresh
32–72 character base64url password. Read the PostgreSQL system identifier
independently. Keep the existing selector environment and take FD9 exclusively
for this step in its own shell.

```sh
exec 9<>"$rehearsal/.deploy-state/deployment.lock"
flock -xn 9 || exit 1
node "$operator/deploy/scripts/erp-edge-qa-initialize.mjs" "$review_file" "$review_sha256"
```

Only a transient, network-disabled, read-only invocation of the pinned backend
image computes the password hash. No worker starts. Any previous actor, customer
or deployment operation blocks insertion. Preserve every interrupted generation.
Hand control back to the Maintenance owner for the real 109 protected migrations,
seven accounting migrations and reader migration under their own authorities.
Keep their operations, receipts, leases and checkpoints. Never seed again after
the first operation or import production data. Require the complete protected
ledger check and direct service readiness before adoption. The unflagged seed
remains for earlier, compatible releases.

For the first native edge adoption, create a root-owned mode-0400 QA intent with format `sabalan-erp-qa-edge-bootstrap/v1`. Record the QA repository path as `repository`, the target's plan pin as `qaPlanSha256`, the exact baseline as `servingCommit`, the three installed identities as `backendImage`, `blueImage` and `edgeImage`, and the QA ingress settings as `edgeAddress`, `nginxAddress` and `ingressSubnet`. The rehearsal uses the Blue image for the edge. Supply the intent and its SHA-256 to `--adopt-erp-edge` with the exact Blue maintenance image plan and the existing QA selector. The protected controller verifies the isolated target, the running services and its usual adoption gates. The intent works only on the QA target.

Keep the qualified artifact manifest from the external builder and stage the candidate on the verified native project.

```sh
node "$operator/deploy/scripts/erp-blue-green-preview.mjs" prepare "$rehearsal" "$env_file" "$manifest" "$manifest_sha256"
```

Run the recorder from the QA checkout in the native QA namespace with the existing QA selector environment and canonical host lock. It invokes the protected routing owner, discards the acknowledgement after the durable promotion, and uses the same protected observation path as a lost-result retry. It writes and cancels a contract through TLS on Green, records the actual worker attempt and loopback provider receipt, rolls back through the protected owner, and reads the same data through Blue. It captures the actual publication bytes and native runtime identities across the operation.

```sh
exec 9<>"$rehearsal/.deploy-state/deployment.lock"
flock -xn 9 || exit 1
node "$operator/deploy/scripts/erp-edge-native-qualification.mjs" record-ui \
  "$rehearsal" "$env_file" "$manifest" "$manifest_sha256" "$production_repository" \
  "$private_output_directory" "$fixture_json" "$fixture_sha256" "$probe_password_file"
```

Use the reviewed operator tree mounted read-only at `/opt/sabalan-edge` for
both commands. Leave the Blue checkout unchanged. Preserve both UI decisions
with all sidecars. Keep the first generation offline before preparing the
second. Repeat the protected sequence with a new Engine, cluster, selector,
credentials and bootstrap checkpoint. Both witnesses start on publication 1.
Use the same immutable Green manifest. Expose the first output directory
read-only under the private QA root and supply its separately recorded decision
pins. Acquire the new generation's FD9 for the following commands.

```sh
set -eu
exec 9<>"$rehearsal/.deploy-state/deployment.lock"
flock -xn 9
node "$operator/deploy/scripts/erp-blue-green-preview.mjs" prepare-api \
  "$rehearsal" "$env_file" "$manifest" "$manifest_sha256"
node "$operator/deploy/scripts/erp-edge-native-qualification.mjs" record-api \
  "$rehearsal" "$env_file" "$manifest" "$manifest_sha256" "$production_repository" \
  "$api_output" "$fixture_json" "$fixture_sha256" "$probe_password_file" \
  "$ui_output/bootstrap.json" "$ui_bootstrap_sha256" "$ui_promote_sha256"
```

The API recorder validates both UI decisions before promotion and records only
its own promotion. It reopens all three decisions and their sidecars before
reporting success. To verify the pair later without any runtime action, use the
separately recorded API decision digest.

```sh
node "$operator/deploy/scripts/erp-edge-native-qualification.mjs" verify-pair \
  "$production_repository" "$api_output/$candidate_commit.json" "$api_promote_sha256" \
  "$ui_output/bootstrap.json" "$ui_bootstrap_sha256" "$ui_promote_sha256"
```

The recorder reserves the synthetic contract's notes for the run UUID and the SHA-256 of the reconciled Green publication. The create response must be HTTP 201. The same marker must survive in PostgreSQL and on both API readbacks. Blue must return the cancelled contract, its unchanged nonempty canonical product graph and the single completed notice attempt. The loopback receipt must match the attempt's local-format mobile and provider ID. After a worker polling interval the recorder checks the database, provider receipts, original runtime identities and durable Blue head again. Re-record older evidence missing these observations on the isolated target. Keep the original files intact.

The output directory must be new. A successful native run emits a v2 promotion qualification and, only for a UI run with a recorded protected bootstrap at generation one, a v2 bootstrap qualification. The recorder also discards the rollback acknowledgement and independently confirms the exact Blue head through the protected owner. Older runs without this observation require fresh qualification. Keep each decision with its original `.sha256`, `.artifact` and `.run` files. Transfer the files through the protected deployment handoff as root-owned mode-0400 files. The operator uses the separately handed-off decision pin. The local test witness and routing-store tests remain separate regression tests.

## Initial ingress adoption

Adoption runs inside an ordinary protected maintenance release, after the ERP-only predecessor is already established. It requires the complete protected image plan for the exact Blue baseline and the generated `bootstrap.json` qualification. Pick a private subnet that does not overlap another host network. The Compose overlay gives the edge a private address and gives Nginx the only address permitted to access it. It keeps existing ACME, ERP upload limits, TLS, retired Inquiry responses and the dynamic maintenance marker.

```sh
sh deploy/scripts/deploy.sh --adopt-erp-edge "$bootstrap_qualification" "$bootstrap_sha256" \
  --maintenance-images "$env_file" "$protected_blue_plan" "$protected_blue_plan_sha256"
```

The normal controller proves public maintenance, the live lease, independently verified checkpoint and final protected gates before adopting the ingress. It checks the public maintenance responses again, publishes the first durable routing record and reads it back through the edge before opening maintenance. Failed adoption restores direct ingress under maintenance and enters normal protected rollback. Match the first durable publication to the immutable running frontend and its original backend before enrolling a candidate.

## Compatible update and rollback

Enroll the generated `<candidate-commit>.json` and its three companions in `.deploy-state/erp-blue-green/qualifications/` on the protected host. Then use the usual update command.

```sh
npm run deploy:update -- "$bundle" "$manifest_sha256" "$ssh_host" "$repository" "$env_file"
```

The receiver decides the lane from the immutable Git comparison, enrolled evidence and the actual durable head. It checks both hosts before sending data and transfers only the qualified frontend archive for the compatible lane. It preserves the original backend and worker and stages each candidate without a host port. Before publishing, the owner rereads the live Docker state, capacity, database advisory owner, recovery bytes, readiness and public ingress. An exact completed promotion can be retried without transferring archives again. The retry verifies the durable head against the running edge and public browser identity.

For code rollback, use the current frontend's qualification and the observed publication SHA-256. The native owner appends a publication selecting the previous serving build, reads back both route paths and keeps each promised browser build available on the same backend.

```sh
sh deploy/scripts/deploy.sh --erp-frontend rollback "$env_file" \
  "$green_qualification" "$green_qualification_sha256" "$current_publication_sha256"
```

An interrupted prepared intent keeps its original evidence and leaves the previous durable head readable. Use the protected owner to inspect that intent before proceeding. After a durable rename, reread the actual head and use the exact qualification to reconcile a lost command result. Never replay an operation based solely on a client error.

If the rollback response is lost, supply the same Green qualification and the original **pre-rollback** publication digest. This observation acquires the normal locks and checks the durable successor, restored Blue producer, backend readiness, edge and public browser without publishing. A prepared intent, moved head or unavailable carrier leaves the result unconfirmed. Preserve the evidence and escalate any refusal.

```sh
sh deploy/scripts/deploy.sh --erp-frontend observe-rollback "$env_file" \
  "$green_qualification" "$green_qualification_sha256" "$current_publication_sha256"
```

Unqualified changes and compatible updates without an eligible slot or enough capacity use the ordinary protected image-selection path. Once the common edge has been adopted, a fallback waits for any retired-build support promises to end and verifies the edge journals after the backend drain. Direct ingress can resume after the full protected release passes its own gates. A protected rollback restores the retained common ingress and reads its original durable head before reopening.

## Re-enrollment after protected fallback

Start qualification again from the exact backend and Blue frontend of the completed protected fallback. On the rehearsal host, `prepare` verifies that the original fallback journal reached terminal success, the corresponding Nginx instance serves directly, and the previous edge journals have no unresolved operations. Under the deployment lock it removes the proven private carriers and archives the entire old routing directory in `.deploy-state/erp-edge-history/<terminal-journal-sha256>` before staging the next candidate. If the protected host has retained the detached epoch, the same verification and archive run when the operator starts qualified adoption.

Use the existing adoption command with the new `bootstrap.json` and the protected image plan for the new baseline. Adoption publishes a new generation 1 under the ordinary maintenance gates. Enroll the new candidate's qualification only after that adoption completes. The next eligible frontend can then publish online. If another ordinary protected release runs first, it archives the detached epoch under the deployment lock before it can replace the Nginx instance recorded in the fallback receipt. Interrupted-session recovery takes precedence over this step. Storage preflight keeps the previous epoch's browser image dependencies for 24 hours after authenticated fallback completion and continues to apply ordinary checkpoint, rollback, incident and container-reference holds. Neither re-enrollment nor private carrier retirement removes image tags or recovery points.

### Same-image fallback on the isolated ERP-only QA host

Check candidate eligibility **before draining**. A rollback to Blue preserves the
Green promotion. [Combined epoch history](../../deploy/scripts/erp-edge-epochs.mjs)
rejects a second promotion of the same frontend build ID even after support
expires. A new generation 1 resets the publication sequence only. For the
same frozen Green, use a separately authorized independent UI environment
with its own Engine, storage, synthetic database, plan and credentials. Keep
the previous environment and evidence under custody. Reusing the existing
history requires a genuinely new eligible candidate. Retagging cannot change
the build identity. Check the synthetic runtime's business permissions
separately. Fallback grants no authority to alter roles or fixture data.

1. Follow the [isolated host procedure](protected-rehearsal-linux-host.md)
   and [protected update procedure](protected-maintenance-next-update.md).
   Resolve interrupted operations first. Require a stable head, no prepared
   publication and expired support for every retired build. Preserve the six
   local services, recovery points and holds. Renew reference-aware capacity
   proofs on both hosts for each operation. Keep ingress and delivery
   isolated and verify a single worker owner.
2. Use ordinary `--maintenance-images` with the exact serving Blue commit,
   backend and frontend. Attest and verify a fresh image selection against
   the mounted operator, immutable archives and pinned QA target. Verify
   the restricted roles, migration plan and sole [recovery owner](system-recovery.md).
   Serialize the controller's own FD9 acquisition under continuous generation
   custody. Restore custody of the deployment lock after all children exit.
   The [controller](../../deploy/scripts/deploy.sh) preserves the validated
   ERP-only baseline for the repeated owner selector. The attached markers
   alone authorize no transition.
3. Require a new lease, advisory lock, traffic closure, drain, complete local
   and remote checkpoint with independent readback and verified immutable
   rollback graph. [Fallback](../../deploy/scripts/erp-edge-fallback.mjs)
   checks carrier ownership and drained UI, API and socket journals. On
   rollback require the original edge, publication head, login and bound
   readiness before reopening. On success require direct ingress, passed
   gates, traffic reopening, terminal success and reconciled
   `protected-detach.json`. A failed foreground receipt during drain must
   survive. Before separately authorizing one replacement supervisor, check
   the inbox, children, requests, holds, leases and other consumers for
   competing work. Use the same verified key pair and selector and verify
   foreground ownership again.
4. For a real isolated bootstrap, obtain a separate `--adopt-erp-edge`
   approval, new selection, operation and checkpoint. The private
   `sabalan-erp-qa-edge-bootstrap/v1` intent binds the observed synthetic
   target, canonical repository, QA plan, serving commit and image IDs.
   Require the Blue image for the edge and verify ingress addresses and
   subnet availability. [Adoption verification](../../deploy/scripts/erp-edge-adoption.mjs)
   authenticates the detached epoch under lock before publishing. Require
   the original terminal journal hash, direct Nginx identity, predecessor
   and support checks, no active session or restore marker and proven
   carrier identities. Preserve the atomic history archive and retention
   references. Never move the routing directory by hand.
5. Require a fresh `qa-bootstrap-observation.json`, generation 1 with a
   null predecessor and an unchanged head through `prepare`. Run the
   [UI recorder](../../deploy/scripts/erp-edge-native-qualification.mjs)
   under inherited canonical FD9 only with separately reviewed admission,
   private manifest, password and fixture inputs and a fresh output path.
   Keep API evidence independent with its own database identity, plan,
   credentials, bootstrap operation and checkpoint. Neither the QA intent
   nor a previous observation authorizes production.

## Slot rotation

The edge uses a third private frontend slot when the qualified candidate needs it. The current build and its rollback predecessor retain their runtimes through candidate startup. Other retired builds keep their original support deadlines. If all three slots still have protected owners, the next frontend-only update waits. The same qualification and update commands apply when a slot is available.

The protected owner can free a dormant slot after its browser deadline. The live edge fences the exact retired build and checks its UI, API and socket journals. The owner appends a retirement to routing history before stopping the matching container. Interrupted cleanup uses the same durable publication and original carrier identity. Uninstrumented tabs continue to identify the original build and receive manual-save guidance after it retires. Image cleanup remains with the canonical storage preflight, which still checks running and foreign containers, rollback and recovery references, and incident holds.

To free the next eligible slot separately, including before staging on the rehearsal host, use the serving frontend's qualification and the observed publication SHA-256. The command refuses while the selected build has live or uncertain work.

```sh
sh deploy/scripts/deploy.sh --erp-frontend retire-slot "$env_file" \
  "$serving_qualification" "$serving_qualification_sha256" "$current_publication_sha256"
```

If private staging is interrupted, retry the same preview or submit the next qualified candidate. Before creating a carrier, the controller seals its original manifest and assigns an ownership label. A retry can reuse the same healthy carrier or remove an abandoned, still-unpublished carrier after proving its original identity and checking routing history, pending intents, and recovery holds. Protected fallback uses the same checks before replacing the serving graph. An unowned carrier requires cause-specific operator inspection. The controller preserves images and all published browser carriers under their existing retention rules.
