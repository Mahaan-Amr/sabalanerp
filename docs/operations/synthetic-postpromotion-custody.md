# Independent custody review of the held UI rollback

The single rollback of `deploy-20261224T132441Z-2d38b52d72d6e166-release` reached database promotion and host journal phase `ROLLED_BACK`. In `f7c81dbc`, `live_files` line 120 required every component outside the main dump and coordination directory to be a business file. The required `database/protected-role-acls.json` component failed this path check. The original controller stopped before writing a terminal receipt. Preserve its hold, claim, intent, session, journal, grants, marker, safety database and restored workspace. Never retry that controller. See [the original recovery contract](synthetic-postlease-recovery.md).

This independent observer emits only time-bounded statements about custody. It cannot issue a terminal receipt, authorize shutdown, grant release, lift Maintenance, modify a lease or make this generation eligible for reuse. Keep the original incident open. An independent restore drill remains unverified.

## Frozen inputs

| Field | SHA-256 |
|---|---|
| operatorSha256 | `eaf91a5a735e7b3ac686e5b536c99bf0e0223ca532367b709c4815e003b554b7` |
| evidenceSha256 | `cf2c84da835733ee22dc01f357c2876359a731c3782ba3be2f280f3431a967ab` |
| Original hold | `0b07bf850c722f88d1c4adc6a2c4235f533e7b88d4792f95c5e6f6075d1a57e5` |
| Extended journal | `b9e5327ac7d0d34fbcf25cbee89fbab9a9835308a9586879665bc8d2b6044111` |
| Restore journal | `e76c699f68c9e2b9394bf7be8ade27646c54aa505a3210226a8e37d4fd0ca45e` |
| Full ACL snapshot | `be1b3088b82e000a256e6a667187196beedac4df7374b106d7974e2f76395298` |

Verify the separate private operator checkout against its Git handoff, including all dependencies. Keep LF blob bytes, root ownership and no group or world write access. `operator()` additionally hashes the ordered lines of basename, ASCII colon and lowercase SHA-256 in `files`, joined with LF without a final newline. The evidence digest covers 32 pinned paths, four component sizes and hashes and the package digest. It does not depend on freshly generated observations.

Only the original isolated owner may invoke the observer in the same private Engine namespaces, with cwd `/opt/sabalanerp`, original QA plan environment, root uid and gid, Python isolated mode and bytecode disabled. Start without an inherited FD9. The original parent must still hold the exact FD9. The wrapper duplicates that descriptor under the existing kernel authorization and closes its own copy. No alternate lock, namespace, permission or identity is accepted.

Wait for the rollback authority deadline to pass on both clocks. OID 73877 must contain the restored 439 with no active key. Safety OID 16384 must retain its original 452 entries, zero connection limit and its expired rollback lease in `ROLLBACK_STARTED`. Only the original isolated PostgreSQL control role can inspect that fenced database through the existing local socket. The observer uses fixed read-only transactions via the existing PostgreSQL container. No new container, service, network or lock is required. The observer rereads the existing independent backup mount. No build, storage change or new forecast occurs.

## External review protocol

All new inputs and externally saved observations reside directly in `/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic/custody-observations`. Use an independent private directory and fresh root-owned 0400 single-link files named with lowercase letters, digits and hyphens followed by `.json`. Never write into the original reports or claim. The observer writes only to stdout and prints a fixed diagnostic location on failure. Capture stdout privately, without recoding, as sorted compact UTF-8 JSON followed by exactly one LF. Hash the entire file including LF. All SHA-256 values are lowercase hex. A reference is exactly `{"file":"<absolute-path>","sha256":"<exact-file-digest>"}`.

Each observation requires a new request with exactly these fields.

| Field | Value |
|---|---|
| format | `sabalan-ui-custody-request/v1` |
| operation | Exact operation above |
| nonce | Fresh unrelated 32 random bytes as 64 lowercase hex characters |
| issuedAt, deadline | Unix milliseconds, integer, validity at most 300000 ms |
| operatorSha256, evidenceSha256 | Frozen inputs above |
| releaseAdmission, shutdownAuthorized | Both false |

Run `python3 -I -B <operator>/deploy/scripts/synthetic-custody.py observe <request-file> <request-sha256>` twice with distinct requests at least ten seconds apart. Each output contains exactly `format, operation, nonce, observedAt, stateSha256, evidenceSha256, requestSha256, operatorSha256, releaseAdmission`. The format is `sabalan-ui-custody-observation/v1`. Time comes from the database clock. Record the SHA-256 values independently as `firstSha256` and `secondSha256`.

The independent reviewer must verify both observations, their original requests, timing, pins and equal state digest. The digest includes the database write counters and statistics reset times, history, both operation records with token digests, the safety ACL projection, volume identity and PostgreSQL container identity. The restored ACL projection must independently equal the full original checkpoint ACL hash. The dump, ACLs, seed binding and Inquiry retirement receipt must all match the retained payload and the pinned checkpoint. All seven live business stores and their safety copies must contain zero files. A mismatch or competing session blocks the observation.

The reviewer supplies a distinct decision file and conveys its digest independently to the isolated owner. The CLI trusts this externally authenticated digest. It has no signer credentials. The decision has the same fields as a request with a new nonce, later issuance and `format=sabalan-ui-custody-decision/v1`. Include exactly these additional fields.

| Field | Value |
|---|---|
| action | `RECONCILE_HELD_CUSTODY_ONLY` |
| stateSha256 | Equal digest from both observations |
| first, second | Each has exactly `request` and `observation` containing independent file references |

Use `python3 -I -B <operator>/deploy/scripts/synthetic-custody.py reconcile <decision-file> <independently-received-sha256>` while both requests remain fresh. The third live observation must agree with the first two, within 300 seconds of the first and 120 seconds of the second. Preserve the verdict separately. Its exact fields are `format, operation, observedAt, firstSha256, secondSha256, decisionSha256, stateSha256, evidenceSha256, operatorSha256, quiescent, holdPreserved, terminalPresent, releaseAdmission, shutdownAuthorized`. Require format `sabalan-ui-custody-verdict/v1`, true for `quiescent` and `holdPreserved` and false for the final three booleans. Hash this exact stdout separately for any downstream review.

A shutdown owner must independently verify freshness, current custody, the original hold, all operator and evidence pins and a separate explicit shutdown authorization. An expired observation, changed state or interrupted custody invalidates reliance on the verdict. Never use a custody observation for service startup, release admission or cleanup.
