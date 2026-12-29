# First pair on the serving host

Use this route to decide whether two immutable frontend builds are eligible for private runtime review on a direct ERP host. No extra service, PostgreSQL database or Compose project is involved. The serving worker, public ingress and production publication directory remain untouched. This is the first step of admission. It cannot authorize Maintenance, adoption or a public switch.

## Operator inputs

Use the clean reviewed operator checkout and the trusted SSH alias sabalan-prod. Obtain the expected current commit and ARMED digest from the approved release handoff. Require the exact external build manifest SHA and both archives, the candidate operator checkout on the host and the matching native observer. Run the [two-host capacity plan](release-storage.md) before any build or transfer. Never reuse an earlier capacity decision for allocation.

```powershell
node deploy/scripts/erp-first-pair.mjs $archiveDirectory $manifestSha256 $servingCommit $armSha256 $absolutePython
```

The Python executable is local and must support Python 3.11 or later. The host needs Node and the installed locked native observer. Keep the output private. An error, changed arm, stale decision or missing evidence means stop. A fresh observation may replace a stale diagnostic. Never retry a publication on that basis.

## Scope of the result

- Restrict the candidate to an unchanged backend and Prisma history with a UI-only source diff. Verify archive bytes, the single Linux amd64 frontend graph, source labels, compiled browser identity and asset inventory. Inspect only regular compiler output in a fresh local directory. Do not execute code from the candidate.
- Check the active native arm before and after the observation. Compare the database system and OID with the read-only 556-migration catalog check under FD 9. Use the existing login and static resource reader against the running frontend.
- Exercise the actual browser and API selectors with default and pinned requests, legacy RSC requests and both complete asset inventories. Under the deployment lock create a fresh root-private routing journal in /run. The publication lock belongs exclusively to that journal. Ignore the promotion response and use a new store reader to locate the durable predecessor for return. Require exactly three generations, stable backend bindings and the retained support window. Remove only the two temporary directories created by the invocation. No production journal is opened. Volatile storage cannot prove recovery across host reboot.
- The result is bound to the exact pair, arm and manifest. It proves private route selection and journal return. It does not prove that the candidate server started, that public ingress switched, or that business writes, socket sessions and provider effects survived a return. It is not a native v2 decision. Never copy it into a qualification epoch.

## Remaining boundary

The next stage must run the exact Green image privately under verified recovery ownership. Before changing serving state, require the [protected operator](native-erp-operator.md), independently verified fresh checkpoint, immutable predecessor, separate switch authority and pair-specific runtime evidence. Keep only the existing worker. Fail closed on ambiguous delivery. Do not change the dispatch cutoff or replay reader grants. Never exchange the database after accepting new writes. After a separately authorized transition, use [passive observation](erp-passive-observation.md) for additional evidence.

A different API or a migration falls outside this first pair. A published UI keeps its original API binding throughout its support life. Do not reuse the UI identity for a later paired API switch.

## Supervised first private runtime

On an armed direct native host with no edge state, the supervisor can temporarily enroll one frontend-green under the installed private Green recovery policy. This action never creates an API, worker, publication, backup or migration. The old and candidate UI share the existing backend. No public traffic switches. The observations cannot replace adoption evidence.

Use the protected operator's root-owned base directory, exact clean published operator checkout and separate pinned observer tree as described in [the native procedure](native-erp-operator.md). Include the private Green recovery module and its complete import graph. Keep the approved direct recovery files intact. The policy, state and evidence directories must support atomic renames on one filesystem. Require the current direct arm, verified archive, installed immutable private frontend image, and a fresh review for this exact pair. Preserve the existing application checkout.

Place the exact first pair JSON bytes at `first-input-<pairReceipt>.json` under the base. The digest of a new root-owned single-link mode-0400 `first-<digest>.json` covers these fields.

| Field | Binding |
| --- | --- |
| format | sabalan-first-private/v1 |
| operations, observerTreeSha256 | Published operator commit and reviewed private observer tree digest |
| arm, active, heldSha256 | Direct ARMED pin digest, ACTIVE claim digest and the three-row hold digest |
| pairReceipt | Digest of the matching private routing observation |
| artifact | SHA-256 of the installed private frontend preview.json, distinct from the original full package pin |
| candidate, image | Candidate source commit and frontend OCI index with sha256 prefix |
| expires | Unix time in seconds, up to 30 minutes from execution |

Invoke `erp_release_operator.py private-pair <digest>` through the native supervisor. Verify the systemd unit and private log. The host lock spans the dual-host storage plan, direct admission, admission of the private carrier, separate arming, withdrawal and verification of the original direct arm. The operator validates ownership and storage holds before launch and again at removal. Keep the installed recovery listener enabled. The brief transitions between observer states are exclusive and may prevent recovery until reconciliation if the host stops.

Never rerun the opening action on a lost response. Inspect the live systemd unit first. After it exits, require `first-run-<digest>/complete.json`, matching prior and closed pins, the private preview and armed receipts, the archived owner and the unchanged directly armed runtime. A closed receipt alone proves no successful Green observation. If the matching first-active.json still holds the operation and no supervisor is running, the only recovery action in this path is `erp_release_operator.py private-close <digest>`. It cannot start Green, publish, extend an expired grant or replace a missing direct arm. It preserves incomplete files and requires the precise original carrier custody. Unknown owners, changed public routing, holds, damaged artifacts or unproven health require protected incident review. Do not remove markers or manually change the listener.

After a completed private API observation, run the [same-host evidence collector](erp-first-evidence.md) to correlate the actual artifacts, native catalog, receipts and private journal before a separate admission review.
