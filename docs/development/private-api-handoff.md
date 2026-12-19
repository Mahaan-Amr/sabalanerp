# Private API slot and worker handoff

This is a test-only process protocol for an original controller. It provides no production routing, promotion or recovery authority. Keep the protected entry point unchanged. A source-level check cannot qualify two images, an actual host, provider delivery or uninterrupted cutover.

The controller must independently verify both immutable images, source commits, schema compatibility and isolated storage. Provide a disposable QA dataset within the authorized environment, sandbox providers without outbound credentials, and a private working directory per version. Supply the preissued read-only v2 grants with unique runtime IDs, matching journal generations, normal recovery state and one shared admission directory, database, gate and worker inode. Set `NODE_ENV=test`, `APP_COMMIT` to the image's embedded commit, `SMS_IR_ENVIRONMENT=sandbox`, `HR_HIRING_SMS_ADAPTER=memory` and the grant's role. Use the existing native scope, coordination and bounded database URL settings. No runtime creates its own grant.

The fixed child command inside each image is

```text
/usr/bin/python3 -I -B /app/scripts/online-runtime-owner.py /usr/local/bin/node /app/dist/privateRuntimeEntry.js <http|jobs> <generation> <predecessor>
```

1. Retain the original child handles and pipes. Start blue HTTP and blue jobs, then green HTTP. Use `first` for HTTP and only for jobs with no previous worker record. Check each `SABALAN_PRIVATE_RUNTIME` READY line against the original scope digest, runtime ID, purpose and image. Probe both loopback addresses from their respective network namespaces. No sockets or external realtime delivery are available.
2. Keep both HTTP processes available. Write exactly `DRAIN <scope-sha256>` with one LF to blue jobs and close its stdin. Require DRAINED, clean original guardian exit and matching quiescent work and native records. DRAINED alone cannot establish descendant or tagged SQL completion.
3. Use the SHA-256 of those exact terminal native bytes as the green jobs predecessor. Under the exclusive worker lock the guardian compares the global record, exit status, database OID and shared admission identity before spawning. A finite gap between job owners is intentional. There is no overlap of scheduler owners.
4. Drain a retired HTTP process with the same protocol after private requests have moved. To return to the retained code, keep the current database, repeat the handoff with a fresh jobs grant and the newest terminal digest, and never reuse an old work namespace.

Treat a failed process, missing frame, mismatched digest, timeout or unknown effect as held. Preserve custody and evidence. Never infer provider success from worker exclusivity, remove the worker record, retry an uncertain effect or start another owner to clear a failure.

## Handoff review and private selector

Serving-only `erp-data-review/v1` remains valid for standalone expansion. The private handoff requires a separately pinned `erp-data-review/v2` with `worker` set to `exclusive-after-publication` and the exact compatibility fields in the [qualification plan](../operations/erp-data-qualification.md). Pin the reviewed stage as `expand` for the nullable addition or `api` for route and controller changes alone.

For `api`, supply `apiLedgerSha256` to the original owner. Independently hash each committed serving migration SQL blob with SHA-256, then hash the compact UTF-8 JSON array of `[migrationName, lowercaseHexDigest]` pairs in Git tree order with no trailing newline. Omit the pin for expansion. The controller checks the candidate catalog against this pin and the complete locked ledger against that catalog. Empty, missing, duplicate, extra, rolled-back, unfinished, logged or non-single-step entries fail closed. The existing `ONLINE_EXPANDING` phase only verifies the ledger for this stage. No DDL or ledger write occurs. The sale uses its existing `notes` field as the unique marker. Return to blue must preserve that marker, the full stored row, PDF and one provider receipt. Terminal evidence carries `stage: "api"`, `ledgerSha256` and `applied: false` under `expansion`. Both paths remain HELD with production admission false.

Drain the outgoing owner before each publication. Require both publication acknowledgement and durable readback of the new HTTP epoch before starting its jobs. A lost acknowledgement stops the attempt.

Prepare a new host-only, mode 0700, persistent directory outside all container mounts under a trusted parent. Under the original exclusive lease, initialize it once with `openPrivateSelector(selectorDirectory, {blue, green, checkpointSha256, reviewSha256}, true)` using the two HTTP runtime IDs. Pass its canonical absolute path as `selectorDirectory` to native transport. Each immutable generation selects the HTTP runtime for this private scenario. The sequence is blue, green, blue. Preserve partial records and stop on uncertainty. The selector does not change public routing.

## Native transport

[runNativePrivateExpansion](../../deploy/scripts/erp-private-transport.mjs) accepts the [private PostgreSQL controller inputs](../operations/erp-data-qualification.md) plus a host-local absolute `coordination` bind source, one internal network ID in `network`, an empty caller-retained Map in `custody` and a `containers` object keyed like the five grants. Supply full immutable container IDs for five distinct, preauthorized, running Linux containers on the local Engine. Each must have label `sabalan.private-handoff=test`, test environment, bounded QA database URL, the same writable coordination bind and no published ports. The host must independently verify the isolated images, mounts, file store, network peers, grant protection and provider settings before invocation. The adapter provisions nothing.

The adapter uses the original Docker exec pipes without a TTY, verifies the active command, native and work records against the supplied grants and checks database-backed readiness over loopback. The host still supplies authenticated probes, the business write and independent readback, lease checks and transitions. Keep the custody Map on failure. Never retry a lost command or infer exit from a disconnected Docker client. A successful result includes the two handoff digests. This protocol has focused simulated evidence only. A real paired-image run, interruption qualification and independent delivery evidence remain outstanding.
