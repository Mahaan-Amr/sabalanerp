# Frozen Blue synthetic Maintenance handoff

**Private implementation only. No live admission.** The installed application
and final verifier stay at `f0957f6366df809c5e1ef52571d3385f98a383c9`.
Use a separately reviewed, clean copy of this private controller and its
control image. Keep the failed 556-row generation and all older evidence intact.
The 324d79aa native controller provided the reference grant and checkpoint
contract. Its production pins, source data and commands are ineligible.

## Boundary with Blue-Green

Use the [one-shot FD9 launcher](synthetic-fd9-handoff.md) for this operator.
The Blue-Green initializer at `ae800605` owns empty-cluster admission, the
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
The launcher alone calls `erp_native_release.py synthetic-stage <review-file> <sha256>`.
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
| `physical` | Fresh `file` and `sha256` from the Blue-Green physical observer for the same UI or API witness. The controller measures both hosts again and checks the paired Green manifest pinned by the original review. |
| `controlInput` | Root-owned 0400 `file` and `sha256` of the private offline build input described below. |
| `layer` | Original top layer file and SHA-256, bound to the installed diffID |
| `claim` and `capacity` | Launcher claim and independent stage reports with their hashes |
| `operatorSha256` | SHA-256 of LF-joined `filename:sha256` entries in the order below with no trailing LF |

Pin the exact deployed bytes of `erp_native_release.py`, `synthetic_maintenance.py`,
`synthetic-maintenance-target.mjs`, `native_checkpoint.py`,
`erp-edge-qa-runtime.mjs`, `protected-erp-target.mjs`,
`erp-edge-qa-capacity.mjs`, `prepare-synthetic-control.mjs`,
`synthetic-maintenance-capacity.mjs`, `backup-retention-host.mjs` and `synthetic-layer.py` in that order.
The entire operator tree and build still require the protected handoff.

Before provisioning, confirm the QA-only SSHFS mount, original backup owner,
two retained recovery points, hold inventory, required volumes, rollback images,
control image and QA-only keys. The private control commands require a read-only
bind of the original Postgres Unix socket directory and no network. The final
unchanged Blue verifier uses the pinned internal QA bridge with no published ports.

## Original one-layer control build

The following describes provenance at ff3f768a. The existing pinned image
and input are required for this host-only derivative. Do not rebuild them.

Use an authorized offline Linux builder with the exact installed frozen backend
image already present, the clean private commit with LF files, Node, and the
lockfile-verified TypeScript 5.9.2 dependency available to `backend/package.json`.
Check both hosts before any build or heavy transfer. The commit and immutable
Blue image ID must come from the approved handoff. No new base image is fetched.
The source tool refuses any extra backend, dependency, Prisma or package change.

From the private checkout root, reserve a new absolute directory outside the
repository for the context and a different private path for the stdout manifest.
Use a fresh destination and exclusive file creation. The tool only prepares files.

```sh
node deploy/scripts/prepare-synthetic-control.mjs "$PRIVATE_SHA" "$BLUE_IMAGE_ID" "$NEW_CONTEXT"
```

Capture the exact stdout bytes as `controlInput.file`, pin their SHA-256,
and verify them on transfer. The manifest contains the canonical source hash,
recipe hash, ten individual file hashes, byte sum, and `base` tag. Verify
the existing local image ID before assigning the manifest's unique local tag.
Never replace an existing tag. Use a builder sharing that Engine's local image
store, with pulling and networking disabled. Verify the tag still resolves to
the reviewed ID immediately before the single build. Keep the output ID file
outside the context. For an admitted operator the build command is

```sh
docker image build --pull=false --network=none --iidfile "$NEW_IID_FILE" "$NEW_CONTEXT"
```

The generated Dockerfile has one COPY layer over the installed Blue layers.
It contains nine changed CommonJS files under `/app/dist` and the build commit.
The private entrypoint is disabled by default. The operator invokes only the
reviewed control scripts. No dependencies, Prisma generation, frontend build,
image export or duplicate Blue filesystem is needed. The installed control must
have exactly one additional layer above the ordered Blue diff IDs and the
reviewed payload hash. The running command hashes the ten installed files.
Use the resulting immutable ID for `image`. Measure the actual image, build
cache and host free space again. The payload byte sum is not peak build space.
Do not start this image as a serving backend or a cutover worker.

## Initial synthetic Inquiry retirement

The fresh 439 state has no historical Inquiry application or retirement receipt.
Only the first operation can initialize it. The original host owner must have
drained all services, obtained a real lease and marker and verified both
storage gates. The `current` plan checks for conflicting claims, files and
partial uploads before acquiring the lease. A conflict requires inspection.

Inside `SERVICES_DRAINED` the control process creates a private SQLite file
under the generation's recovery volume. It uses the repository baseline schema,
one synthetic admin with an unretained random credential and one synthetic
product tied to the prefix. It verifies the unadopted schema and business data.
No application is started and no Inquiry ledger row is fabricated.

The original packager builds a separate complete legacy-format recovery
package with PostgreSQL, role evidence, the synthetic prefix and SQLite.
The local restore must reproduce the real ledger, privileges and SQLite
business proof. A full encrypted second copy is uploaded and read back at
`inquiry-retirement/<operation>.rollback.encrypted`. Only then does
`archiveInquiryForRetirement` extract the validated SQLite member and
publish the separately encrypted SQLite archive and receipt through the
original publisher. Both rollback copies and the independent archive are
hashed again. The caller retains the original SQLite and local encrypted
package in `synthetic-inquiry/<operation>/` under the recovery volume.
No old Inquiry volume, production identity, private recovery key or manually
authored receipt is an input.

This package protects retirement only. The normal ERP-only Maintenance
checkpoint is still mandatory before the 109 DDL transactions. It must carry
the same generated receipt in the live metadata and encrypted manifest.
All later checkpoints must agree with the first operation. Remote byte
readback does not establish an independent restore drill. Keep that separate
gate and its recovery-owner key on the independent side. The existing
`deployment-recovery-drill` verifies the retired SQLite through
`verifyIndependentInquiryArchive`. Never mark the new point drill-verified
based on the writer's checks.

For planning let C be the greater of 160 MiB and the measured local preflight
remote requirement. The initial storage gate reserves **5 × C + 1 MiB**
for the four existing captures plus the retained retirement package and SQLite
overhead, at least 801 MiB. Add the paired Green artifact, filesystem, build and
physical reserves. On loop-backed storage charge the extra package to the
Engine volume. Otherwise charge the corresponding physical drive as well.
The first command measures actual package sizes and checks remaining capacity
again before the ERP checkpoint. A partial failure preserves all evidence.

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
