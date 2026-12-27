# Same-host confinement for the first pair

Use the [first evidence collector](erp-first-evidence.md) with the same private inputs and an explicit flag.

```powershell
node deploy/scripts/erp-first-collect.mjs --confined $archiveRoot $absolutePython $arm $worker $holds $basePin $greenPin $nonce $logHash $toolsSha256 $launcherSha256
```

This command is specific to the reviewed day-completion source pair and operator. It does not adopt an edge, transfer traffic, launch either application or install anything. It needs no additional host, Docker project, persistent database, credentials, recipient or listening port.

## Isolation boundary

1. Recheck the published pair, native ledger, armed owner, held messages, archived images and original private lifecycle. Read only the three selected compiled delivery modules from each backend archive. Verify OCI digests, source labels and identical module bytes. The browser builds and API bindings come from the corresponding pinned archives.
2. Hold the host deployment lock while a transient systemd process runs. Use a dynamic unprivileged UID, zero capabilities, no privilege escalation, read-only host filesystem, inaccessible application and data roots, hidden configuration, a private 12 MiB memory filesystem, process and time limits. Deny network system calls including local socket creation. No real provider gateway or Prisma client enters the child. Never retry with fewer restrictions if the systemd or kernel checks fail.
3. Before any application code runs, require the process restrictions and verify socket creation fails for IPv4, IPv6 and Unix sockets. Check mounts, ownership and absence of production sockets. Before each child executes, apply a Landlock filesystem policy. Only routing processes may write the private journal. Only the Green delivery process may create the synthetic record files. Blue delivery has no filesystem write grant. Verify denied writes to the other paths. Require Linux x86_64 Landlock ABI 3 or newer. Only pinned routing code, reviewed adapters, compiled delivery modules and synthetic inputs enter the private run. The JavaScript VM supplies module bindings. The operating system enforces confinement.
4. Open an exclusively locked, unmounted journal. Execute the released routing code, discard replies and select the new browser and API through a fresh reader. Keep both pinned routes. The real edge never reads this journal.
5. In another process under the same restrictions, use the Green delivery function with a file-backed adapter. Bind the synthetic cancelled contract to the Green publication digest. Check expected query shapes, ownership checks and the exact local gateway call. Persist four exclusive records for the pending notice, claim, simulated receipt and completed attempt. No production business request, provider message or SQL statement is issued.
6. Reopen the journal in a fresh process, require the exact Green predecessor and return to Blue. Reopen the records with the Blue delivery function and advance the synthetic clock one day. Fail on any new submission, unsupported operation, extra record or changed content. The supervising process checks the same four file hashes before return, after return and after Blue readback. The transient files disappear on exit. On SSH loss the host lock can be released before the bounded transient process exits. It can only operate on private memory, has no publication authority and is time limited to 45 seconds. Treat a lost result as inconclusive. Confirm the original unit is gone before repeating the diagnostic. Recheck the armed production observer and keep the compact result privately.

## Interpretation

A successful run proves private routing, content preservation between these processes and one **simulated** submission for this fixture. The receipt is deliberately local. SENT is an adapter state. The file adapter checks the compiled worker's expected queries and simulates worker ownership, transactions and row locks. It cannot certify PostgreSQL concurrency, real fencing, creation and cancellation through the sales API, delivery at the provider, restoration after host failure or a public route. The input and result are diagnostic only. Never copy them into the qualification directory or use them to mint bootstrap or promotion decisions.

[Native release admission](native-erp-operator.md) still requires protected owner invocations, real edge and authenticated socket evidence, independent custody and recovery, business and provider reconciliation. See the [evidence matrix](erp-first-evidence.md). Synthetic writes to production, using a customer's phone number or restoring a checkpoint over accepted writes are prohibited.
