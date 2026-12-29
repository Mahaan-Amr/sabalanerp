# Isolated UI runtime permissions after 556

This is private Maintenance code for the reviewed empty UI fixture only. It
provides no release, adoption, traffic or shutdown authority. The installed
Blue, original 439 evidence, three seals and 117 logs stay immutable.
The 28 witness and 46 worker grants share one transaction over 60 tables.
The two lists in `deployment-synthetic-acl.ts` are exhaustive. The only overlap
is recognized_browser_profiles. All six tables receiving DELETE and
partner_profiles must remain empty. No data DELETE, login creation,
ownership change, first-role cutover or messaging is part of this operation.
A future API generation needs a new review of the actual worker paths, data,
ACL baseline, freeze and custody, and new private pins in both selectors.
There is no API or production fallback.

## Two distinct source pins

Use clean Git commit `cf716d5dfdf5d8e040cd33af98de490115e0ebcb` for
`prepare-qa-runtime-control.mjs <target> <Blue-image-id> <new-absolute-directory>`
following [the offline layer procedure](frozen-blue-synthetic-lineage.md).
Use the separately published host commit for the operator. Preserve the
private workspaces/offline-runtime-control artifacts. Build only after both
storage gates. Match TypeScript 5.9.2, LF, 12 files, 396783 payload bytes,
payload SHA-256 `50291996a95edd337a089ee431726f5e9158aa3c2be7522ac3bbc64b2e373fb1`,
48 Blue layers plus one raw COPY layer of 409088 bytes. Require observed
image ID, original layer and input hashes. Compressed Engine Size cannot
supply this proof.

## Before the lease

The existing isolated custodian keeps the same locked FD9 throughout,
including after any error. Use the same private mount and Engine namespaces,
original QA plan selector variables, WSL capacity channel and isolated backup
mount. Stop at any identity mismatch. Only the pinned PostgreSQL container
may be running. Preserve all holds, historical copies and original claims.
Use root-only real directories 0700, new single-link files 0400 and private
pipes. Never expose the lease token, URLs, roles snapshot or plan.

The independent reviewer supplies `SABALAN_QA_ACL_BUILD_SHA256` for a new
`qa-runtime-build/v1` file with `format`, `reviewed=true`, `releaseAdmission=false`,
`operator` (maintenancePin from the host sources), `operation` (fresh
deploy-YYYYMMDDTHHMMSSZ-16lowerhex-release), `generation`, `engine`, `freeze`
(actual renewed freeze SHA-256), `plan`, `prefix`, `claim` (original launcher
claim), `input`, `layer`, `payload` (all SHA-256), `target` (layer source
commit), `image` (immutable control ID) and integer `rawBytes`. Check the
original chain and actual mandate independently before supplying this pin.

Under FD9 prepare a private request in sabalan-synthetic-stage-review/v1
format with stage runtime, operation, target, image, operatorSha256,
initialReviewFile, prefixFile, prefixPin, buildFile, rawBytes and file/sha256
pairs for controlInput, layer, physical and claim. Use a fresh Windows
observation for this operation. Omit capacity. Run the host selector
`node deploy/scripts/synthetic-maintenance-target.mjs <request> <request-sha256> runtime-review`.
It saves fresh capacity reports and review in the original reports directory
under `<operation>-capacity/`. Independently read and approve the returned
file and sha256 before the single invocation from /opt/sabalanerp of
`python3 -B deploy/scripts/erp_native_release.py synthetic-runtime <review> <review-sha256>`.
The private parent must retain FD9 and wait for completion without a short
subprocess timeout. Never invoke synthetic-stage, initialize or migration
replay for this adjustment.

## Three private decisions

The host repeats capacity and identity checks, obtains the advisory fence
and lease, closes traffic, enforces both retention checks and creates a new
COMPLETE checkpoint. It requires local restore with role comparison and
full independent QA readback, including sidecars and retired Inquiry.
[ADR-0144](../adr/0144-make-product-qa-and-periodic-drills-independent-of-release.md)
keeps the periodic drill separate. independentRestoreVerified stays false.
The new point cannot replace a retention-qualified pair on this basis.

Read each private stdout waiting record. While the controller heartbeats,
independently review each decision within 15 minutes. Create a fresh directory
`<reports>/<operation>-<mode>/` with exact copies named `plan.json`,
`prefix.json` (prefix-439.json), `prefix-acl.json` and `approval.json`.
Send a single atomic private pipe line `<mode> <approval-file-sha256>\n`
only after independent review. No automatic echoes. Each approval requires

- format synthetic-runtime-approval/v1, mode, operation, generation, engine,
  freeze, target, plan, prefix, binding, delivery, metadata (canonical digest),
  checksum, before (role component digest), advisoryPid (integer) and
  advisoryBirth (decimal string with six fractional digits). Use the original
  build and the first waiting record, preserving those fields across decisions.
- issuedAt and deadline in Unix milliseconds, at most 900000 ms apart.
  Require independentReview, noWriters, fd9Held and twoRecoveryPoints true,
  releaseAdmission and adoption false. Supply these only after proving them.

1. `inspect` uses a read-only database transaction. Compare the full private
   `<operation>-original-roles.json` and `<operation>-expected-roles.json`
   against the checkpoint and both reviewed groups.
2. `apply` adds history, delta and after (inspect.expected). Revalidation
   precedes MUTATION_STARTED. The transaction verifies the fenced owner,
   original ACL catalog, exact empty sets, all logs and new catalog, then
   records the delta receipt atomically. A separate connection reads it back.
3. Choose `seal` or `restore` explicitly. Include the apply fields, plus
   `original-roles.json` copied byte-for-byte from the original preimage and
   `applied.json` containing only the apply result's receipt object.
   Set approval.applied to the SHA-256 of that file. Seal additionally checks
   the frozen Blue plan. Restore requires the exact applied image and receipt,
   crosses ROLLBACK_STARTED and revokes only this delta. Both require fresh
   inspection and an exact role comparison before closing the owned lease.

Each command result is a separate `<operation>-<command>.json` beside the
decision directories. Require journal and session archives, absent active
marker, independent SQL terminal readback and `<operation>-terminal-readback.json`
with SYNTHETIC_RUNTIME_VERIFIED or SYNTHETIC_RUNTIME_RESTORED. Preserve the
fourth operation separately from the three migration seals. Existing external
consumers that insist on exactly three operations need separate review.
Any timeout, partial result or uncertain commit is a stop under custody.
Never replay, create a substitute receipt or clear a hold. The inverse above
is available only inside the live owned operation after successful apply
readback. A later incident needs independent reconciliation.
