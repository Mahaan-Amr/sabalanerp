# Synthetic Blue prefix handoff

The isolated Maintenance owner runs this once on a new, empty generation.
This interface has no production mode. Preserve the earlier generations,
including their original role catalogs, incidents and archives. Keep only
one private Engine and project active. Use the existing
[Linux host procedure](protected-rehearsal-linux-host.md) for admission,
storage, provenance, isolation and custody. Neither this review nor the
output admits protected DDL, adoption or public traffic.

## Inputs

Use the published operator, the exact clean application checkout at
`f0957f6366df809c5e1ef52571d3385f98a383c9` and the real v2 QA selector
environment. The only running service is PostgreSQL on the internal
`sabalanerp_app_network` with its private local `sabalanerp_postgres_data`
volume. No host port, application, worker, restored data or production
credential is allowed. Use PostgreSQL's SCRAM host authentication and
the default public schema without a public CREATE grant. Keep all inputs
root-owned, mode 0400 under `/srv/sabalanerp-qa/` and the fresh report
directory private to root. Never pass credential values on the command line.

The environment pins the backend and PostgreSQL images by immutable ID.
Set `POSTGRES_DB=sabalanerp_qa_road_legacy`, `POSTGRES_USER=sabalan_qa_control`
and `BACKEND_DATABASE_USER=sabalan_application_runtime`. Generate independent
32-byte random secrets encoded as unpadded base64url for `POSTGRES_PASSWORD`
and `BACKEND_DATABASE_PASSWORD`. Omit deployment credential overrides.
Compose derives the control connection from the PostgreSQL settings and
the checkpoint runtime identity from the backend role. Use a third fresh
secret for the synthetic actor. All normal delivery disablement applies.

Supply a privately reviewed JSON file with the following fields. Pass its
independent SHA-256 pin under the canonical exclusive FD9 deployment lock.

| Fields | Binding |
| --- | --- |
| `format`, `database` | `sabalan-qa-prefix-review/v1`, `sabalanerp_qa_road_legacy` |
| `envFile`, `qaPlanSha256`, `engineId` | Absolute private environment file, selector pin and verified private Engine ID |
| `postgresId`, `startedAt`, `networkId` | Full container ID, exact Docker State.StartedAt string and full internal network ID |
| `volumeIdentity` | Decimal device and inode of the volume mountpoint joined by a colon in the daemon namespace |
| `backendImage`, `postgresImage` | Installed full sha256 IDs, independently verified against the immutable artifacts |
| `system`, `oid` | Independently observed PostgreSQL system identifier and database OID as decimal strings |
| `fixtureFile`, `fixtureSha256`, `passwordFile`, `passwordSha256` | Private synthetic contract and actor credential file paths and byte pins |
| `operatorSha256` | Hash of the ordered source list below |
| `capacity.local`, `capacity.remote` | Each has `file` and `sha256` for the fresh, successful storage result from this generation |

For the operator pin, use SHA-256 over LF-joined UTF-8 lines without a
trailing LF. Each line is a basename, a colon and the lowercase SHA-256 of
the original Git blob. Order is `erp-edge-qa-initialize.mjs`,
`erp-edge-qa-prefix.cjs`, `erp-edge-qa-seed.mjs`, `erp-edge-qa-runtime.mjs`.
Verify the full operator worktree separately.

Measure both hosts before staging and repeat the capacity gates for this
generation. The running-backend shell collector requires a serving release.
For the empty stage use the existing `storage-preflight.mjs` under FD9
with local project `sabalanerp`, maintenance plan mode, verified local and
independent checkpoint roots, journal, protected images and all measured
ERP volume roots. Pass the remote requirement to the QA-only backup
forecast owner. Preserve the two original result objects separately.
The initializer rechecks the local and remote limits, receipt age (15 minutes)
and QA backup result. The host owner must also measure actual backing-device
space, including the Windows volume where applicable. A virtual free-space
reading alone is insufficient.

## Run and readback

From the same isolated controller namespace, with FD9 held, run only
`node "$operator/deploy/scripts/erp-edge-qa-initialize.mjs" "$review_file" "$review_sha256"`.
The initializer writes an exclusive start record before the original image
runs. Its transient read-only carrier has only the reviewed internal bridge,
a private 256 MiB temporary filesystem and no data mounts. The carrier
checks the 556 SQL blobs, schema and migration lock, stages only the first
439 migrations and invokes the frozen Prisma CLI. It cannot apply any of the
117 protected migrations. No application server starts.

The role policy in `erp-edge-qa-prefix.cjs` is a synthetic allowlist.
The required predecessor sets come from the frozen 2026112012 migrations,
`protectedCurrentReleaseRuntimeAclProof`, the attendance reader check and
the first-split capability limits. The additional application table entries
are scoped to the synthetic witness and require live verification. They
are not a copy of production permissions. The allocation controller is
passwordless NOLOGIN. The separate runtime receives only enumerated table
privileges. The later migrations own their grants and the Sepidar role.
The original image captures the complete role catalog with
`captureProtectedDatabaseRoles` in login mode and verifies a fresh runtime
connection. No login verifier or secret is part of the proof.

The host then invokes the guarded fixture seed itself. Never invoke the seed
as a substitute for the initializer. On failure retain the claim, database
and any partial outputs intact. A new review cannot resume that generation.

Read `prefix-439.json` only with its independent output pin. Require
`sabalan-qa-seeded-prefix/v1`, exactly 439 completed rows, zero deployment
operations and `releaseAdmission=false`. Verify `prefix-started.json` and
`prefix-acl.json` against `startedSha256` and `aclSha256`. Reobserve the same
engine, cluster, OID, QA plan, role attributes, exact grants, synthetic
fixture and C-ordered LF-joined name/checksum digest
`6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60`
before the first real operation. Keep the 439 proof distinct from all
later checkpoints. The Maintenance owner must obtain new leases, markers,
independent restore evidence and stage-specific authorities for 439→548,
548→555 and 555→556. Preserve every operation and original migration receipt.
