# UI seed recovery after migration 452

This controller has one scope. It can return the interrupted synthetic UI database to its verified 439 checkpoint under the original Maintenance fence. All traffic and delivery remain disabled. There is no release admission, reinitialization, migration continuation, automatic retry, routing change, grant reuse or cleanup. Follow [ADR-0039](../adr/0039-require-verified-zero-data-loss-deployments.md), the [protected contract](zero-data-loss-deployment.md) and [isolated host procedure](protected-rehearsal-linux-host.md).

## Separate artifacts

| Purpose | Immutable Git input |
|---|---|
| Installed Blue | `f0957f6366df809c5e1ef52571d3385f98a383c9` |
| Interrupted source | `ff3f768a0d8649584eba98e3a086e6a3eb6f1474` |
| Corrected three stages on a **new** generation | `e72a3a787cd6da728c258d319057d8b2c5b06574` |
| Recovery control only | `5e5adffb0a406775213dad3759c4809faa33f5dc` |
| Recovery host operator SHA-256 | `df940fe17867955a709aacf5fda26277cd2e9f524929edec003d0c6b1d3ca768` |

Use the host handoff commit separately from the clean Linux checkout used for image preparation. Verify the complete operator tree against the handoff commit and use Git blob bytes with LF, private root custody and no writable dependencies. The additional operator digest uses the ordered list in `operator()`, each basename, ASCII colon and lowercase SHA-256 of the file, joined with LF without a trailing LF.

Only the isolated owner can build after both capacity gates and custody checks. Use [the frozen lineage procedure](frozen-blue-synthetic-lineage.md) for each separately approved artifact. In its exact clean checkout run `node deploy/scripts/prepare-synthetic-control.mjs <full-source-SHA> <installed-Blue-backend-image-ID> <new-absolute-private-context>` with TypeScript 5.9.2. Preserve stdout as private control input. The local base tag printed there must resolve to the reviewed Blue image. Build the generated single-COPY recipe offline with no pulls or network. Preserve Blue and the failed control. Pin the resulting immutable image ID, exact control input, layer blob and raw layer length independently. Only the installed diffID and full tar inspection prove the layer. The recovery payload contains 12 files totaling 389746 bytes with row digest `227d4160240f0d7e2fe1d740e7622518a7dff2e392fdf1d02bc5433a56b282d1`. A predicted tar length or Engine compressed size is insufficient.

The later three-stage build has its own ten-file payload. Its controller owner must bind its new image, input, raw layer, payload, capacity, plan, ACL and startup evidence. Never adapt the old 439 reports to another OID. Keep the recovered generation and the safety database in custody separately from the new generation.

## Admission

Run only in the original private Engine namespaces, with cwd `/opt/sabalanerp`, original QA plan file and SHA environment, and the original WSL interop environment for the independent forecast. Require root uid and gid. Start without an inherited FD9. The wrapper uses the already authorized kernel duplication from the exact still-held FD9 of PID 70336. A changed owner, denied duplication, different namespace, restart, non-idle runtime lock, stale physical evidence or a missing original artifact blocks admission. Never reopen the deployment lock or change permissions.

Both review files are new root-owned single-link 0400 JSON under `/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic`. Use absolute paths and SHA-256 of exact file bytes for every reference. All times are integer Unix milliseconds. The operation throughout is `deploy-20261224T132441Z-2d38b52d72d6e166-release`. Keep private records off chat and shell logs.

1. Prepare an inspection request. Use the exact fields below. A reference is an object containing only `file` and `sha256`.

| Field | Required value |
|---|---|
| format | `sabalan-ui-rollback-inspection/v1` |
| operation, target | Interrupted operation and full recovery source above |
| image, controlInput, layer, rawBytes | Reviewed recovery image ID, input reference, layer reference, measured uncompressed integer bytes |
| qaPlanSha256, operatorSha256 | Original QA plan hash and host digest above |
| nonce, issuedAt | Fresh random 32 bytes encoded as lowercase hex and request time before the Windows observation |
| physical | New independent Windows UI physical report reference observed after issuance, under 15 minutes old |
| lease | `expired` or `live` as independently observed against the PostgreSQL clock |
| releaseAdmission | false |

2. Use `python3 -I -B <operator>/deploy/scripts/synthetic-postlease.py inspect <request> <request-sha256>`. This reads the pinned history, checks the isolated Engine, both images and layers, measures capacity and backup compatibility, checks 452 entries including 13 v2 receipts, and verifies both package copies and Inquiry archives. It takes no database lease and writes no review. Preserve the resulting inspection digest. Local restore verification and independent backup readback do not certify an independent restore drill. Keep `independentRestoreVerified=false` and all retained recovery points.

3. A separate authorized reviewer must check the private inspection, pins and recovery authority, issue a new approval file and transmit its digest independently. The operator wrapper trusts the externally authenticated approval digest supplied by the isolated owner. It does not authenticate a human signer or generate approval. Never let the runner approve its own output.

| Field | Required value |
|---|---|
| format | `sabalan-ui-rollback-authorization/v1` |
| operation, nonce, lease | Exact values from the inspection |
| inspection, inspectionDigest | Reference to the original request and the reviewed result digest |
| allowExpired | true only for `expired`, otherwise false |
| action | `ROLLBACK_ONCE_HOLD` |
| releaseAdmission, replay | Both false |
| preserveSafety, preserveMaintenance | Both true |
| issuedAt, deadline | After inspection, approval less than ten minutes old, at most twenty minutes validity, over two minutes remaining at claim |

4. Only on that explicit handoff use `python3 -I -B <operator>/deploy/scripts/synthetic-postlease.py rollback <approval> <independent-approval-sha256>`. The inspection must still be fresh. A lease classification change invalidates the approval. The cutoff is the exact original UTC expiration at 2026-12-24T13:47:25.349Z. A fresh advisory owner and the original FD9 must be proven. The database transition uses a serializable compare-and-swap on the exact interrupted lease and operation. It rotates only to rollback. The original DDL grant is evidence only.

## Custody and failure

The exclusive directory `.deploy-state/seed-rollback-<operation>` is the one-attempt boundary. Preserve it even if empty. An intent, hold, timeout, lost response, changed owner or ambiguous result requires incident review. Never remove a claim or retry the command. No terminal receipt means no claim of verified recovery.

The original session, journal, grant, checkpoint, identity and marker are archived before the control runs. The active journal is extended. A separate restore journal tracks the files and transactional database exchange. The stage must reproduce 439 entries, fixtures and ACLs before promotion. Original 452 remains in the safety database with its original OID and connection limit zero. Keep safety files, private restore workspace, all grants and claims, pending restore journal, Maintenance marker and original lock under custody. The host checks both OIDs, terminal operation, history, packages and restored files before writing `terminal.json`. Even a verified result grants no serving, deletion, unlock or new operation on that generation.

Migration 450 proved a zero-valued sequence. Migration 452 changed its minimum and next value to one. The prior verifier rechecked the historical zero against the new live state before 453. The corrected verifier retains the zero proof, requires both intervening same-owner receipts on the same database, checks the exact successor SQL and proves the new live sequence state. The quantity, duty, pickup and Sepidar checks remain active.
