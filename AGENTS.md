## Agent skills

### Issue tracker

Specs, implementation tickets, and PRDs are tracked as GitHub Issues using the `gh` CLI for `Mahaan-Amr/sabalanerp`. See `docs/agents/issue-tracker.md`.

### Triage labels

The repository uses the standard five-role triage vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repository using root `CONTEXT.md` and `docs/adr/`. See `docs/agents/domain.md`.

### Local Docker environment

Use the existing Docker Compose project named `sabalanerp-local` for all local runtime, migration, integration, and visual QA work. Its source configuration is `docker-compose.local.yml`, and the normal commands are the root `docker:local:*` and `docker:verify` scripts.

Do not create or start a second Compose project, disposable PostgreSQL container, parallel test stack, or ad-hoc replacement service when `sabalanerp-local` is available. Run migrations and tests against the existing local services with isolated test data or transactions where needed, without creating another Docker stack. Before any Docker action, verify the target with `docker compose -f docker-compose.local.yml ps` or `npm run docker:local:ps`.

For issue #432 only, the owner authorized one isolated Linux rehearsal host with a private six-service Compose project and PostgreSQL service. On that distinct native Docker Engine, use the protected controller's exact `sabalanerp` project identity so its existing identity gates run unchanged; the Engine socket, data root, host checkout, volumes, and loopback-only ingress must remain isolated from production and `sabalanerp-local`. Follow `docs/operations/protected-rehearsal-linux-host.md` before provisioning or running it. Keep all six `sabalanerp-local` instances, their data, and the #436 C:/D: checkpoints intact. This exception grants no production release admission or change to the protected deployment gates.

### Database connection ownership

The long-running backend owns exactly one application `PrismaClient`, exported by `backend/src/lib/prisma.ts`. Routes, middleware, services, utilities, and background workers must reuse that client or accept it through dependency injection; they must never construct their own client or disconnect the shared client.

Additional clients are permitted only in standalone scripts or when System Recovery deliberately connects to an alternate database. Every permitted temporary client must close in `finally`. Production and local Compose configuration must keep explicit `connection_limit` and `pool_timeout` values. Run `npm run architecture:check` before completing any backend database change; never weaken its allowlist merely to silence a violation.

Integration and concurrency tests may own isolated clients only for their temporary test database or transaction harness. Those clients must never be imported by runtime code, and the harness remains responsible for disconnecting clients and deleting its isolated data.

### Production deployment safety

Production deployment and rollback must follow `docs/operations/zero-data-loss-deployment.md` and ADR-0039. ADR-0154 and `docs/operations/qualified-erp-artifacts.md` define a limited online frontend lane after protected ERP edge adoption, with an exact qualified candidate and the same reference-aware retention requirements. Backend, shared-input, migration, and other unqualified changes use protected maintenance. Never add a force, bypass, partial-promotion, mutable-image rollback, unverified-backup, or public-write path inside the maintenance boundary. A change to deployment, migration, backup, restore, retention, storage cleanup, image identity, or release health gates must preserve the documented lease, checkpoint, remote verification, fail-closed rollback, and recovery-point retention invariants. For release admission, apply [ADR-0144](docs/adr/0144-make-product-qa-and-periodic-drills-independent-of-release.md).

Before every production update, run reference-aware storage preflight on both production and the independent backup host, before image builds, heavy transfers or maintenance. Remove only proven eligible Sabalan artifacts; preserve running services, foreign projects, supported browser builds, rollback/recovery dependencies, active operations and incident holds. Measure capacity again after cleanup. Never blanket-prune images, containers or volumes to make capacity pass. Keep the newest two complete healthy independently verified recovery points, verifying replacements before pruning. Use the [protected maintenance procedure](docs/operations/protected-maintenance-next-update.md) for the initial ERP-only deployment, ingress adoption, and updates outside the qualified frontend lane. [ADR-0131](docs/adr/0131-compatible-online-deployment-and-independent-recovery.md) records the retired online-deployment design and the retention rules that still apply.

### Shared development and release handoff

Before combining work from another device or developer, and before preparing a production candidate, follow `docs/operations/developer-release-handoff.md`. Preserve each checkout's uncommitted work, reconcile all intended branches against the current remote, and freeze one clean, published commit with its immutable application image identities and the legacy Inquiry gitlink when handing off a predecessor that includes it. For production releases, use the handoff guide to ask once for the QA choice if the owner has not specified it. Hand the exact commit and available results to the protected release operator. The operator uses `docs/operations/protected-maintenance-next-update.md`; the developer handoff never substitutes for its deployment gates.

### Sabalan Design System

Every interactive frontend change must use the platform-owned Sabalan Design System. Read `docs/design-system/catalog.md` before changing UI and use `frontend/src/components/erp` plus `frontend/src/styles/design-system-tokens.css`; Guard and Contract Product Selection are references, not sources of domain-specific shared concepts.

Do not add raw semantic palette classes, legacy glass styles, native form controls in feature code, clickable non-interactive elements, or local replacements for canonical buttons, fields, cards, dialogs, sheets, switches, and segmented controls. Preserve business rules, permissions, calculations, persisted meaning, recovery, and audit history while simplifying UX and removing guidance that does not prevent a likely mistake.

Before completing an interactive change run `npm run design-system:check`, the relevant behavioral tests, and the acceptance commands listed in `docs/design-system/catalog.md`. A genuine unmet interface need requires the narrow exception process in `docs/design-system/README.md`; never regenerate the baseline only to silence a violation.
