# Sabalan ERP

## Direct development

Start with the requested change and its direct dependencies. Resolve routine implementation choices independently. Preserve business behavior, permissions, audit evidence and local work. Surface unresolved conflicts before changing their meaning.

- Use the [domain guide](docs/agents/domain.md) for affected terms and decisions. For GitHub tasks use the [issue tracker](docs/agents/issue-tracker.md) and [triage labels](docs/agents/triage-labels.md).
- Default to direct development and direct release preparation. Do not ask for a QA selection or run product tests, browser checks, integration suites, rehearsals or QA reports unless explicitly requested. Review the diff and run relevant lightweight static checks. Build the actual release once, outside production. [Workflow and exceptions](docs/development/workflow.md).
- For interactive UI, read [the catalog](docs/design-system/catalog.md). Use `frontend/src/components/erp` and `frontend/src/styles/design-system-tokens.css`. Run `npm run design-system:check`. Preserve the baseline and narrow exception process.
- For backend database changes reuse the sole runtime Prisma client from `backend/src/lib/prisma.ts`. Never disconnect it in consumers. Follow [connection ownership](docs/architecture/database-connections.md) and run `npm run architecture:check`. Never widen allowlists to suppress failures.
- For local runtime work use only the existing `sabalanerp-local` project. Verify the target with `npm run docker:local:ps` before each Docker action. Follow [environment boundaries](docs/development/local.md).

## Shared work and production

Before combining devices or preparing a candidate, follow the [developer handoff](docs/operations/developer-release-handoff.md). Preserve uncommitted changes, reconcile intended remote heads and freeze a clean published commit and immutable artifacts. A push is not deployment authorization.

For deployment, migration, backup, restore, cleanup, image or admission changes follow [ADR-0039](docs/adr/0039-require-verified-zero-data-loss-deployments.md), [the protected contract](docs/operations/zero-data-loss-deployment.md) and [the operator procedure](docs/operations/protected-maintenance-next-update.md). Check both hosts before builds, heavy transfers and maintenance. Reclaim only proven eligible objects and remeasure. Protect rollback, active work, holds, supported clients and two verified recovery points. Never bypass leases, fresh checkpoint and independent readback, immutable rollback or fail-closed gates. Never permit public writes during maintenance or blanket pruning. Online mutation and switching remain blocked pending separate admission.
