# Private expansion lease

Only the original private QA holder may call
[runPrivateQualificationOwner](../../deploy/scripts/erp-private-owner.mjs).
It binds the [lease](../../deploy/scripts/erp-private-lease.mjs) to the
[native transport](../development/private-api-handoff.md) and
[sales witness](erp-private-business.md). There is no CLI or production caller.

```js
const held = await runPrivateQualificationOwner({
  ...inputs, session, advisory, ownership, readCheckpoint, probe, grantsSha256,
})
```

Use the identical repository, private PostgreSQL configuration, owner and review
pins as the native transport. Include the operation's exact owner string in
owner.owner. Keep the original root deployment lock on inherited FD9. Supply the
dedicated, already connected pg.Client that took the exclusive session advisory
lock in that disposable database, with its original advisory.pid and
advisory.birth (backend_start::text in UTC) recorded at acquisition. Require
verified TLS for 127.0.0.1 with the private CA, UTC, pg_catalog search path,
bounded statement and query timeouts and autocommit. Never use a pool, reconnect,
reacquire, lend this session or substitute a new adapter after failure. The
holder must monitor continuous ownership independently. A snapshot of pg_locks
cannot detect unlock and reacquisition between checks on the same connection.

Pass the original holder monitor's AbortSignal as ownership. Abort it on any
interruption to lock custody, session identity or the independent heartbeat.
The operation's UTC heartbeatAt must be within the last 30 seconds. Supply an
authenticated, bounded loopback probe. Verify isolation, image provenance and
the initial private blue selector before calling. Pin grantsSha256 independently
at issuance as SHA-256 of checkpointCanonicalBytes(grants) without a trailing LF.
It covers all five generations and scope digests. Retain the original empty
custody and business.providerCustody maps separately.

readCheckpoint must freshly verify independent checkpoint authority for the
supplied pins and phase and return the canonical checkpoint. The adapter checks
its digest and source against the original pins and checks the live operation
under a row lock. Keep heartbeats running separately. Checks require more than
30 seconds of lease remaining. Contention, mismatches and uncertain outcomes
latch failure. Preserve custody and inspect the operation under the original
authority before any recovery. A lost response can follow a committed change.
The final private phase is ONLINE_ROLLBACK_PUBLISHING. The holder retains all
heartbeat, recovery, terminal and release responsibilities.

The private owner reconciles only the current in-process attempt. It compares
the acknowledged green write, single synthetic delivery and PDF with the blue
API after the returned worker drains. It then drains blue HTTP, closes the
provider listeners and rereads all five native records and the final worker
record against the original handoffs. It checks the current database, migration
ledger, column and full row again under the operation lock, confirms selector
version 3 on blue, and revalidates the original lease and independent checkpoint.
Blue API evidence describes the last read before shutdown. No API stays live.

A matching result returns HELD with reason ERP_PRIVATE_ROLLBACK_RECONCILED,
productionAdmission false and the private observations in evidence. A lost
publication acknowledgement rejects even when the selector advanced. On a
rejection or HELD result keep both locks, heartbeat, maps and selector evidence.
Do not rerun or substitute another session. The in-process duplicate-session
guard cannot prove continuity across restarts. No public switch, recovery,
completion or release is authorized. The synthetic owner test exercises these
boundaries without running Docker or PostgreSQL.

Run the focused test with SABALAN_LOCAL_EXPANSION=1 and
`node --test tests/deployment-storage/erp-private-lease.test.mjs` after verifying
the local Compose target. It uses a disposable database, real SQL and a real
advisory session. FD9 and TLS are simulated. This does not qualify a native
Linux run, independent backup verification or a production release.
