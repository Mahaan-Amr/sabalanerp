# Qualified ERP artifacts

Freeze one clean, published application and operations commit through the [developer handoff](developer-release-handoff.md). The external builder and the production checkout must contain that commit. Follow the [protected update contract](protected-maintenance-next-update.md) and default to direct preparation. Run product QA only when explicitly requested.

Use an existing, trusted Linux Buildx builder outside production. It must support the OCI exporter and have access to the Docker base images, Debian and npm dependencies. Install Node.js, Python 3, Git, the Docker CLI with Buildx, and OpenSSH on the operator or builder machine. Use the existing trusted SSH host key and a production SSH identity authorized to run the root-owned protected controller. The production checkout must already have the canonical deployment lock from the serving release.

Configure the dedicated external OCI worker with [the ERP BuildKit policy](../../deploy/buildkitd.erp.toml) via its Buildx `--buildkitd-config` at provisioning. It targets short-lived cache older than 48 hours and unshared cache older than seven days under pressure. The final sweep targets 12 GB of cache and 20% free space. These thresholds apply to reclaimable builder cache. Active builds and exported release archives also need room. [Docker BuildKit garbage collection](https://docs.docker.com/build/cache/garbage-collection/)

Build and update log stage durations in milliseconds on standard error. Compare the external build, transfer preflight and each archive transfer with the protected journal's checkpoint, migration and gate timestamps when investigating a slow update.

On a builder with restricted upstream connectivity, set `SABALAN_BUILD_DEBIAN_MIRROR` and `SABALAN_BUILD_DEBIAN_SECURITY_MIRROR` to reachable Debian mirrors approved for that builder. Use credential-free URLs. APT verifies the signed repository metadata with the existing Debian archive keyring.

Record the running PostgreSQL image ID and one immutable repository reference from its native image inspection. The build pins the PostgreSQL recovery payload to that reference and checks both identities against the healthy production PostgreSQL container before it starts. Keep the candidate output directory outside the checkout.

```sh
npm run deploy:build -- /secure/artifacts/candidate refs/heads/qualified-branch existing-builder \
  postgres@sha256:<repository-digest> sha256:<runtime-image-id> sabalan-prod \
  /opt/sabalanerp /opt/sabalanerp/deploy/.env.prod
```

The builder runs the canonical two-host storage preflight before sending either build to the external Engine. It builds from tracked source and emits exactly one backend and one frontend archive, the archive digests and sizes, the observed compiled ERP browser identity, and a private manifest. Record the manifest SHA printed by the command in the candidate handoff.

```sh
npm run deploy:update -- /secure/artifacts/candidate <manifest-sha256> sabalan-prod \
  /opt/sabalanerp /opt/sabalanerp/deploy/.env.prod
```

The update opens one SSH session, validates the checkout and PostgreSQL identity, and holds the production deployment lock while it checks staging, image-store and checkpoint capacity on both hosts. It streams the missing archives only after capacity passes. The host checks archive bytes, expanded layers, compiled identity and installed immutable image IDs before creating the private maintenance plan. The protected controller holds its own canonical lock and rechecks the plan before acquiring the database lease or entering maintenance.

Keep the manifest and both archives for retries. Repeat the same update command and manifest SHA after a failed transfer or a corrected capacity issue. Delivery reuses the already verified archives and images and refuses any changed manifest, source checkout or bytes. If an operation is interrupted after the controller starts, its original session and journal own recovery. The artifact manifest carries content qualification. Release admission and reopening remain with the protected controller.

Historical three-image plans and session bindings keep their original interpretation. Evidence written for an ERP-only Personnel Performance release names that topology explicitly and has no Inquiry image. Legacy evidence retains its original digest and signed identity. Protected rollback before traffic reopens uses the pre-mutation checkpoint, which predates any ERP-only evidence published by users.

## Isolated QA target

After preparing the [protected rehearsal host](protected-rehearsal-linux-host.md), pass the pinned target to both ordinary artifact commands. Use the SSH endpoint that runs the controller in the isolated QA host's mount and PID context. The artifact host entry joins the named QA network namespace when needed.

```sh
npm run deploy:build -- /secure/artifacts/candidate refs/heads/qualified-branch existing-builder \
  postgres@sha256:<repository-digest> sha256:<runtime-image-id> sabalan-qa \
  /opt/sabalanerp /srv/sabalanerp-qa/release.env --qa /srv/sabalanerp-qa/target.json <qa-plan-sha256>

npm run deploy:update -- /secure/artifacts/candidate <manifest-sha256> sabalan-qa \
  /opt/sabalanerp /srv/sabalanerp-qa/release.env --qa /srv/sabalanerp-qa/target.json <qa-plan-sha256>
```

The plan binds the checkout observed by the receiving controller. Keep it pinned to the serving checkout for a frontend-only candidate, or to the candidate checkout for an ordinary maintenance release. To allow a frontend-only candidate to enter protected maintenance when it is ineligible for online publication, add `--qa-fallback "$candidate_qa_plan" "$candidate_qa_plan_sha256"` after the serving `--qa` arguments. The separately pinned candidate plan must match the serving plan's host, environment, Compose graph and backup custody. The receiver preflights storage before transfer and verifies the clean candidate checkout and plan before opening maintenance. Keep both plan pins for an interrupted retry. The target selects the scanner-free rehearsal graph for the qualified images and QA-only physical backup custody. Direct protected edge adoption and rollback take the same plan from the QA rehearsal environment described in the host runbook.

The protected controller records ingress adoption and detachment under the active deployment session before changing ingress. It records the exact publication and observed ingress after the maintenance gates, then reconciles authority against the terminal journal before another release can choose its lane. Interrupted pre-open adoption returns to direct ingress under maintenance. Interrupted pre-open detachment retains the previously published edge for verified rollback. A transition that could have exposed public writes stays on protected recovery.

## Production artifact retention

Canonical storage preflight and the successful protected deployment path reconcile qualified artifacts while holding the deployment lock. The storage report lists retained bundles and their hold reasons. The serving healthy release and its immediately previous successful release are kept, along with any image or archive referenced by a container, active deployment or restore, retained recovery point, browser publication, rollback reference, incident hold, or foreign Docker reference. A terminal journal with the mandatory gates and traffic-open transition, the saved pinned plan, the generated manifest, and native image identity establish eligibility for older bundles.

For an online frontend bundle, the receiver records the manifest, exact frontend image, and predecessor publication before promotion. Storage preflight requires the matching promotion and native retirement publications from the contiguous routing history. Retirement proves the support deadline elapsed, the edge quiesced, and the build left both current and rollback routing. Container, recovery, active deployment, and incident references continue to retain those bytes. The online receipt covers only the frontend archive and image.

Retirement only removes an eligible image's exact qualified tag without forcing or pruning related layers, and the matching verified production archive under `.deploy-state/qualified-erp-<manifest-sha256>/`. The directory retains the manifest, pinned maintenance plan or online publication intent, and per-artifact intent and completion receipts. Retry reconciles interruptions from those receipts. Reconciliation preserves ambiguous artifacts and reports the reason.

A transfer retry reclaims only its private incomplete files before sizing. The transfer reservation includes the exact remaining archive, installation, and metadata bytes even when both candidate images are already installed. Operator and builder artifacts follow the operator's own retention policy.

Legacy ClamAV collection additionally requires proof of a scanner-free serving release and scanner-free rollback predecessor. A verified retained checkpoint or a journal-bound preserved-scanner record establishes the old scanner's origin. The collector records the exact exited Compose container and its canonical local bank volume before removing any resource. It rechecks image aliases, stopped and running container references, bank birth and filesystem identity, recovery and browser holds, and unresolved incident evidence. Orphaned banks, foreign aliases, and scanner assets with incomplete custody evidence remain held and appear in the storage report.
