# Collect first-pair evidence on the serving host

This operator command applies to the direct, unchanged-backend day-completion pair only. It needs no new database, Compose project, public listener, business transaction or delivery. Run it from the reviewed checkout on a trusted workstation. Use the private operator handoff to obtain the arm, worker, retained SMS digest, exact archive manifest hashes, observation nonce, independently recorded hash of the completed run log, reviewed observer archive digest and whole launcher digest. Do not select the newest directory or infer pins from untrusted input. Keep the output private.

```powershell
node deploy/scripts/erp-first-collect.mjs $archiveRoot $absolutePython $arm $worker $holds $basePin $greenPin $nonce $logHash $toolsSha256 $launcherSha256
```

The archive root contains images and green-images, each with release.json, frontend.tar and backend.tar. The complete launcher and current installed observer tree must match the pinned files. This is a point-in-time comparison and cannot establish historical process integrity. The existing operator SSH alias and pinned Git source are required. The collector reads the host under a series of short exclusive locks and checks the same recovery arm around observations. It writes only a transient private journal under /run on the host. A successful exit describes sampled private evidence. It never certifies uninterrupted ownership, activates an edge or authorizes production. Discard a failed or stale collection. Do not feed it to a publication command.

## What must be established

| Requirement | Evidence available on the direct host | Additional proof required |
| --- | --- | --- |
| Published source and images | Compare four remote refs, source ancestry, backend and deployment trees, archive graphs, browser manifests and full asset identities | Recheck custody and supported builds under the release lock immediately before mutation |
| Data compatibility | Match all 557 migration entries to the native catalog, require unchanged schema and backend | This pair runs no online DDL. Other migrations require their own expansion, compatibility, backfill, lock and recovery proof |
| Two APIs and single worker | Verify the ten pinned lifecycle records, paired identities, worker claim, API drain and exit, closed private browser, unchanged direct fleet and retained holds | Continuous fencing during promotion, lost acknowledgement and return, plus delivery reconciliation |
| Durable routing | Use routing modules from the exact published source on the same host. Reopen the private journal after dropping responses, preserve both bindings and reject a stale return | Real protected owner invocations, mounted edge, default and pinned TLS, actual chain and unchanged runtime through promotion, reconciliation and return |
| Business writes and files | Existing [passive observations](erp-passive-observation.md) can compare specific authorized reads | Bind a new committed write to Green and its publication, then check the same row, canonical graph, cancellation, stored file bytes, database identity and notice via Blue. Read-only snapshots cannot establish authorship |
| SMS | Existing holds and no second scheduler are observable | A controlled destination, one independent provider receipt matching the single attempt, reconciliation after a worker poll and no replay. Simulated provider evidence and actual delivery are different claims |
| Socket | A permitted signed-in browser can sample the current release | Verify upgrade, Engine.IO, namespace and authorized read per release, then actual reconnection and gap-free notification catch-up across both changes |
| Recovery | Current recovery arm and prior operation can be checked | Fresh capacity checks, protected lease, local validation and full independent readback for the new operation, immutable predecessor, separate switch authority and verified rearm after each transition |

## Why an independent witness is still necessary

The [native operator](native-erp-operator.md) must adopt an edge before it can promote. Its [qualification verifier](../../deploy/scripts/erp-edge-native-qualification.mjs) checks the pinned bootstrap and promote decisions against their run and artifact files. It binds a synthetic actor, customer and database, private network, provider and publication marker to observed operations. The isolated recorder exercises a committed write and cancellation, and drops replies on both switches. The verifier also checks retained producer identities, provider closure and another worker poll. Ordinary product QA is optional under ADR-0144. Those operation-specific guarantees remain separate.

A passive same-host collector cannot witness a future committed Green request or an actual protected return before the first edge exists. A read-only transaction cannot test a committed effect. A savepoint cannot reverse a provider delivery. A private journal has no public readers. Sending a synthetic cancellation through the live worker could affect a customer. Routing a fraction of traffic first would move the risk ahead of the proof.

An alternative would need a previously qualified protected owner with independently enforceable isolation for durable effects, an authenticated controlled actor, independently reconciled delivery and protected ingress with the same retained routing and interruption semantics. These capabilities are absent on the current direct fleet. Creating an isolated data plane to supply them would violate the no-separate-environment constraint. Reusing an earlier qualification for another pair or accepting the collection as a decision would lower the protection level. Keep both prohibited.

After any admitted change, reverse routing only. Keep the current database, business files and delivery history. Never restore the pre-switch checkpoint over writes accepted after opening.

The [confined collection mode](erp-first-confined.md) additionally checks the compiled worker against synthetic file records under a kernel-enforced socket ban. It cannot issue either native decision.
