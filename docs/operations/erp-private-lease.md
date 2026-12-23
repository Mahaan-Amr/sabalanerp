# Private expansion lease

Only the original private qualification controller may construct
[createPrivateLeaseHost](../../deploy/scripts/erp-private-lease.mjs). Supply its
returned methods alongside the authenticated probe to runNativePrivateExpansion.
There is no CLI or production caller.

```js
const lease = createPrivateLeaseHost({
  repository, owner, advisory, postgres, session, servingCommit, candidateCommit,
  reviewSha256, readCheckpoint,
})
await runNativePrivateExpansion({...inputs, host: {...lease, probe}})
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

readCheckpoint must freshly verify independent checkpoint authority for the
supplied pins and phase and return the canonical checkpoint. The adapter checks
its digest and source against the original pins and checks the live operation
under a row lock. Keep heartbeats running separately. Checks require more than
30 seconds of lease remaining. Contention, mismatches and uncertain outcomes
latch failure. Preserve custody and inspect the operation under the original
authority before any recovery. A lost response can follow a committed change.
The final private phase is ONLINE_ROLLBACK_PUBLISHING. The holder retains all
heartbeat, recovery, terminal and release responsibilities.

Run the focused test with SABALAN_LOCAL_EXPANSION=1 and
`node --test tests/deployment-storage/erp-private-lease.test.mjs` after verifying
the local Compose target. It uses a disposable database, real SQL and a real
advisory session. FD9 and TLS are simulated. This does not qualify a native
Linux run, independent backup verification or a production release.
