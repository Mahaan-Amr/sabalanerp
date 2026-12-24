# Frozen Blue synthetic Maintenance handoff

**Private implementation only. No live admission.** The installed application
and final verifier stay at `f0957f6366df809c5e1ef52571d3385f98a383c9`.
Use a separately reviewed, clean copy of this private controller and its
control image. Keep the failed 556-row generation and all older evidence intact.
The 324d79aa native controller provided the reference grant and checkpoint
contract. Its production pins, source data and commands are ineligible.

## Boundary with Blue-Green

The Blue-Green initializer at `d86f70f5` owns empty-cluster admission, the
first 439 SQL migrations, role provisioning, the one-time seed and its readback.
Its `erp-edge-qa-initialize.mjs` returns the SHA-256 of `prefix-439.json`.
Keep the reviewed prefix input, `prefix-started.json`, `prefix-acl.json` and
`prefix-439.json` in private custody. The only running service must be the
initial Postgres container on the internal bridge. Preserve the same system
identifier, database OID, volume, container, socket, boot and namespace.
The control role is `sabalan_qa_control` and the database is
`sabalanerp_qa_road_legacy`.

An outer protected operator must hold the original deployment lock (FD9)
continuously through the handoff. Maintenance takes responsibility for the
three stage invocations, their advisory owners, runtime locks, grants, leases,
checkpoints and readbacks. Blue-Green must wait for the final successful exit
and explicit release of control. No endpoint, routing change, publication or
application start belongs to these operations.

## Inputs for a future authorized invocation

Keep `/opt/sabalanerp` on clean frozen Blue. Run the separate private controller
from that working directory under the same QA selector and inherited FD9.
Its entry point is `erp_native_release.py synthetic-stage <review-file> <sha256>`.
The plan file and pin use `DEPLOYMENT_QA_REHEARSAL_PLAN_FILE` and
`DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256`. Keep the stage review outside the
checkout under `/srv/sabalanerp-qa/` as a root-owned, single-link 0400 file.
Each stage needs an independently reviewed file and new operation ID.

| Review field | Required value |
| --- | --- |
| `format` | `sabalan-synthetic-stage-review/v1` |
| `stage` | `current`, `accounting`, then `reader` |
| `operation` | `deploy-YYYYMMDDTHHMMSSZ-<16 lowercase hex>-release` |
| `target` and `image` | The same private control build commit and immutable backend image ID for all three stages. Both must differ from Blue. |
| `prefixFile` and `prefixPin` | Absolute path and SHA-256 of the completed prefix report |
| `initialReviewFile` | Original initializer review, hashed against `reviewSha256` inside the report |
| `capacity.local` and `capacity.remote` | Each contains `file` and `sha256` for fresh, sufficient storage preflights. The remote proof must pass the QA backup verifier. |
| `operatorSha256` | SHA-256 of LF-joined `filename:sha256` entries in the order below with no trailing LF |

Pin the exact deployed bytes of `erp_native_release.py`, `synthetic_maintenance.py`,
`synthetic-maintenance-target.mjs`, `native_checkpoint.py`,
`erp-edge-qa-runtime.mjs` and `protected-erp-target.mjs` in that order.
The entire operator tree and build still require the protected handoff.

Before provisioning, confirm the QA-only remote SSHFS mount, original backup
owner, two retained recovery points, hold inventory, genuine ERP-only Inquiry
retirement receipt and independent archive, required volumes, rollback images,
control image and QA-only keys. The initializer report alone cannot establish
these prerequisites. A missing Inquiry archive stops the read-only plan before
lease acquisition. Never import production material or construct a replacement
receipt. The private control commands require a read-only bind of the original
Postgres Unix socket directory and no network. The final unchanged Blue
verifier uses the pinned internal QA bridge with no published ports.

## Stage contracts

| Stage | Live SQL history | Execution |
| --- | --- | --- |
| `current` | 439 to 548 | Compile the full protected set. Run `applyProtectedCurrentRelease` in its original order, 109 separate transactions and 34 cumulative hash boundaries. |
| `accounting` | 548 to 555 | Recheck `inspectAccountingSource` and the checkpoint row digest. Run `applyNativeAccountingRelease` in one transaction. |
| `reader` | 555 to 556 | Bind the latest accounting receipt to the fresh checkpoint. Run `applyReaderDiagnostics`, read back and require the frozen Blue `deployment-owned-migrations.js --verify-plan` result with an empty pending list. |

Each stage has its own real Maintenance operation. The controller checks the
QA selector, prefix custody, capacity, host and database locks, marker and
live ownership. It uses the original checkpoint package and retention tools.
At 439 there is no protected receipt. The package carries an encrypted seed
observation, real dump and role ACLs. The restored database must reproduce
the ledger digest, seed identities and runtime privileges. Later packages
carry the original protected catalog source. Both copies and metadata must
match the live operation before the mutation boundary. Independent retention
drill eligibility remains separate.

The original bridge functions execute the SQL and insert each receipt in its
DDL transaction. The synthetic grant checks the same PostgreSQL advisory lock
session and birth, immutable image, mounted file, operation, lease, database
identity and checkpoint. Delivery isolation comes from the independently
observed Postgres-only generation. No historical worker is invented.

A successful step archives its journal and session and closes only its own
isolated operation as `SYNTHETIC_MIGRATIONS_VERIFIED` with
`releaseAdmission=false`. No production release lifecycle or success state
is claimed. Failed steps stop without retry, traffic opening, history edits
or automatic database replacement. Preserve all files, leases and markers.
If a command loses contact, inspect the real container and lock owners under
the protected recovery procedure before any next action. The caller retains
FD9 and must not proceed on a nonzero exit. Never re-run a partial stage or
delete operations to satisfy a guard. Automatic rollback and live admission
have not been exercised for this private controller.

## Local provenance review

`python -B deploy/scripts/frozen_blue_sources.py` reads only local pinned Git
objects. It checks all 556 SQL blobs, the 439-file prefix, protected application
order and cumulative source hashes. Its output grants no authority and contains
no evidence of execution.
