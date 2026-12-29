# Native ERP operator

**Activation remains blocked.** This procedure needs separate online admission under
[ADR-0157](../adr/0157-make-direct-development-and-release-the-default.md) and a completed
shared release handoff. A direct native fleet with an archived edge has no active routing head.
Never reuse the archive, a historical approval or a prior operation as the current head.

Use this procedure on an enrolled native ERP edge. The original worker and schema stay in place.
Follow the [protected update procedure](protected-maintenance-next-update.md)
for release authorization and the [handoff](developer-release-handoff.md) to freeze the published commit.
A change outside the reviewed source pair requires its own compatible proof or protected maintenance
plan. Defer it when the live topology is unsupported.

The [same-host first pair check](erp-first-pair.md) can reject incompatible direct builds before staging. It cannot issue either native decision.

## Initial native admission

Use the [synthetic qualification procedure](erp-frontend-cutover.md) to generate
both decisions with their run and artifact files. Same-image adoption retains
the serving backend and frontend. Its witness still requires an independently
qualified, distinct Green browser. An API-only promotion cannot supply bootstrap.

Under the private base `/var/lib/sabalan-blue-green`, prepare the clean published
`operator-<operations>` checkout and reviewed `<operations>` observer tree.
The epoch's `approved-handoff.json` binds `active` to the direct active digest,
`arm` to its ARMED pin, `bootstrap` to `bootstrap.json`, `promote` to
`<candidateCommit>.json` and `policy` to the v1 edge recovery policy containing
`operations`, `observerTreeSha256`, `bootstrap` and `promote` digests or commit.
Use root-owned 0400 review files. Prepare `adopt-<digest>.json` named by the
SHA-256 of its exact bytes. Its fields are `format` (`sabalan-erp-adopt/v1`),
`bootstrap`, `handoff`, `maintenancePlanFile` (absolute path), `maintenancePlan`
and `heldSha256`. Bind the hashes to the current decisions, handoff, same-image
Maintenance selection and exact three-row review respectively.

Only after authorization and all prerequisite checks, the supervised entry point
is `erp_release_operator.py adopt <digest>`. It holds FD9 across Maintenance and
recovery enrollment. Native gates enter the observed Nginx network namespace
and recheck its process identity. Keep both installed native observer files.
The operator requires agreement with the staged observer, the original application
images, the exact generation-one head and unchanged held rows before arming.
Success requires the private completion log and matching `adoption-<digest>/armed.json`.
On interruption preserve all evidence and reconcile the actual session, ingress,
observer and hold state under the protected recovery procedure. Never replay a
consumed review. This command does not promote Green.

## Compatibility and adoption

See the [shared Maintenance and edge handoff](blue-green-shared-handoff.md) before
selecting a baseline or replacing any observer files.

The first paired slot may follow an identical browser and standalone backend commit when only
eligible UI files changed. The operator checks both runtime trees. The existing pinned logistics
pair requires its own exact comparison. Schema changes, shared runtime edits and new backend
semantics outside that comparison go through protected Maintenance. A new operator or socket
implementation must first become part of the reviewed baseline. The release classifier grants
no admission.

For a new epoch, use protected same-image edge adoption with an independently qualified
bootstrap and its matching browser promotion proof. Place the root-owned, mode 0400
`approved-handoff.json` beside those proofs under
`/var/lib/sabalan-blue-green/qualification-<bootstrap-sha256>/`. The operator checks the
handoff before refresh and stores the observer rotation approval in that same directory.
Keep earlier global approvals intact. They can identify an already enrolled legacy edge
during observation. New adoption requires its own directory. A paired API observation supplies
only a promotion proof. Keep its artifacts separate from the bootstrap evidence.

Run the API image with the existing `erp-api` role under its private guardian. Only the original
standalone backend owns job delivery. Require the exact worker claim, immutable image graphs,
supported browser bindings, unchanged three-row SMS review and proof of a single provider
attempt across promotion and return. A missing owner or uncertain delivery blocks progression.

## Inputs

1. Check both hosts and the transfer budget before build, transfer and maintenance. Include all checkpoint
   readbacks, retained browser assets, worker, candidate and rollback images. Keep the two newest healthy
   independently verified recovery points. Leave unknown provider balances unknown. Run the existing
   `qualified-erp-artifacts.mjs build-native` and `send-native` flows with the exact published ref.
   Keep the serving checkout pinned. It needs the candidate Git objects.
2. Use a clean operator checkout at `/var/lib/sabalan-blue-green/operator-<commit>` and the separate
   reviewed stage at `/var/lib/sabalan-blue-green/<commit>`. Include the edge compose files,
   observer, transport, preview, qualification, refresh and routing modules and their dependencies
   with original paths. Verify code and tree hashes independently before execution. Preserve the
   adoption tree and the installed runtime owner matching the worker image.
3. Install the exact qualified promotion file `<commit>.json` with its `.run`, `.artifact` and
   `.sha256` siblings under `/opt/sabalanerp/.deploy-state/erp-blue-green/qualifications`.
   Confirm all supported browser and API pairings, current-write return and the single delivery owner
   from the isolated qualification. Require the previous incident approval of the three held SMS
   records, the identical set digest and unchanged sending exclusions. Review the exact runtime
   observer, paired API and worker before authorizing successor pins.
4. Attest the original immutable maintenance images against the new operations checkout under FD9.
   Create `refresh-<sha256>.json` under `/var/lib/sabalan-blue-green` with format
   `sabalan-erp-edge-refresh-review/v1`. Include only `format`, `operations` (the published commit),
   `treeSha256` (stage), `arm` (reviewed predecessor pin), `head` (current publication hash),
   `qualification`, `manifest` and `maintenancePlan` (SHA-256 of each file).
5. In the same directory create `release-<digest>.json` with only `format` set to
   `sabalan-erp-release/v2`, `automaticReturn` set to `protected-observe-3x10s/v1`,
   `refresh` set to the refresh file SHA-256, `maintenancePlanFile`
   set to the absolute path and `heldSha256` set to the independently reviewed three-row digest.
   This approval authorizes transferring that exact incident decision to the successor operation
   with the same worker image, database and native identity. Use root-owned, single-link mode 0400
   files, strict directories, exclusive writes and durable file and directory sync. Hash exact bytes.

### Separate controller for a frozen first pair

When the reviewed controller has a different commit from the published application,
use refresh review v2 only for a generation-one same-runtime pair. Keep every v1
field. Set `format` to `sabalan-erp-edge-refresh-review/v2` and add `candidate`
with the exact application commit. Keep `operations` bound to the reviewed
controller checkout, stage, maintenance plan and observer. Place the clean application
checkout at `operator-<candidate>` alongside `operator-<operations>`. Both Git
databases and the serving checkout must resolve the qualified candidate tree.

Keep the UI decisions in their original epoch. Use the independent API promotion
and sidecars under `qualifications/<candidate>.json`. The operator verifies the
UI and API evidence together before refresh and when recording its checkpoint.
The mounted edge and observer retain their controller identity. Routing, API
ownership and return use the qualified application identity. Continue using
the protected release v2 request and automatic return procedure below.

## Commands

As root invoke `/usr/bin/python3 -IB /var/lib/sabalan-blue-green/operator-<commit>/deploy/scripts/erp_release_operator.py release <digest>`.
This starts the server-owned unit `sabalan-erp-<digest>.service`. Launch success confirms only
startup. Follow its journal for the private log filename under `/var/lib/sabalan-blue-green`.
Require the final `COMPLETE` record in that log and independently check the public service. The
operator owns FD9 through protected same-image maintenance, fresh verified checkpoint, observer
installation, private paired preparation and publication. Expect a maintenance interval during
the edge refresh. Afterward verify the final ARMED identity, exact head, worker and held count.

The original owner reconciles a lost publication reply immediately and observes a fresh
promotion three more times with ten seconds between checks. Require three `HEALTH_VERIFIED`
records for that invocation. A failed protected observation triggers one guarded traffic return
only after rechecking the lock, recovery state, exact successor, return authority and source.
A successful return still fails the release. Ambiguous authority requires incident review.
Repeating a release on the promoted head must prove health again. Only the original promotion
can trigger automatic return. Read-only observation never switches traffic. This window does
not provide ongoing monitoring.

Promotion and return keep supported tabs and sockets on their original browser/API pair.
Only retirement of a fenced, expired build may initiate a WebSocket close with code 1012 at
a complete message boundary. The client must authenticate again, retain its build identity,
recover missed data and avoid replaying writes. An expired build must follow the refresh or
manual-save response. Never redirect a stale tab to the newest API. Incomplete handshakes,
polling upgrades, unresolved intents and unproven closures block retirement. A timeout does
not establish completion.

Use the same script with the following arguments under the same authorization.

* `observe <digest> <current-head>` verifies the active or returned release, including public build
  selection, pinned assets and API readiness, without changing traffic or installing a new arm.
* `return <digest> <promoted-head>` reverses traffic to the qualified predecessor while retaining
  current data, files and delivery history. The same request after a confirmed return only observes it.
* `retire <digest> <current-head>` runs the protected retirement owner for an expired,
  non-serving, non-rollback slot and enrolls the resulting fleet. Require the exact new head
  before any further action. If interrupted after retirement publication, use the resulting head
  with the same digest to reconcile the carrier receipts. Never remove a slot manually.
* `rearm <digest>` reconciles healthy same-release recovery after an interrupted handoff. This command
  cannot change traffic, finish an active maintenance session or open a hold.

For a later frontend-only change from a paired release, prepare new inputs 1–5 after any necessary
retirement. Use a byte-identical stage, the existing reviewed maintenance plan and the current arm and
head. The operator checks both deploy and backend trees, keeps the mounted observer and worker,
and prepares a new paired API and browser without another edge refresh. Run `observe` after release.
Native maintenance admission currently covers adoption and same-image refresh only. If either tree
changes, defer the incompatible candidate pending a qualified native application maintenance path.

A failed candidate may still be running under its exact guardian. A return checks the destination
through its pinned route before switching and keeps every ownership and checkpoint check. If the
promotion acknowledgement was lost, the exact prepublication arm must still match all fields except
the head. Returned readback excludes only the failed source. Clients pinned to that build can still
see errors. Treat a missing process, uncertain guardian, active recovery hold or changed fleet as an
incident requiring reconciliation.

After a disconnect, inspect the unit, private log, session, durable head, fleet and installed authority
before retrying. The operator preserves the predecessor under `operation-<digest>`, the original
observer approval and the separately pinned `approved-rotation.json`. Once the predecessor record
exists, a repeat release never starts maintenance again. A proven successful refresh can continue
to preparation. A proven return stays returned. If the original mount remains, verify the old release
and require a fresh maintenance decision. Any active session, uncertain rollback or conflicting proof
requires protected reconciliation. Never remove receipts or restore a checkpoint over live writes.

## Generation-one incident on 28 December 2026

The original edge drain ended before capture. The unchanged release reopened under
its original images and all previous-release gates. The paired observer recognizes
only this exact terminal abort against the completed predecessor and its verified
checkpoint. Retain the immutable incident directory, journal, signal result and
previous-release report. A successor still requires its own full checkpoint.

Only a same-image refresh of this exact generation may retain original socket GET
intents under an incident hold. Require the active maintenance marker, host and
database locks, quiet database, stopped application containers, no open TCP
connections in the exact edge namespace and stable journals. Reject pending UI,
API, other methods, bindings or instances. Preserve the raw intents and their
digests through checkpoint and refresh. No completion or delivery is inferred.
These records continue to block retirement and detach. Ordinary fallback, direct
ingress and rollback rules are unchanged.
