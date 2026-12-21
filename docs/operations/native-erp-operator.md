# Native ERP operator

Use this procedure on the enrolled native ERP edge for the reviewed logistics API and browser
transition. The original worker and schema stay in place. Follow the [protected update procedure](protected-maintenance-next-update.md)
for release authorization and the [handoff](developer-release-handoff.md) to freeze the published commit.
A change outside the reviewed source pair requires its own compatible proof or protected maintenance
plan. Defer it when the live topology is unsupported.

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
   `sabalan-erp-release/v1`, `refresh` set to the refresh file SHA-256, `maintenancePlanFile`
   set to the absolute path and `heldSha256` set to the independently reviewed three-row digest.
   This approval authorizes transferring that exact incident decision to the successor operation
   with the same worker image, database and native identity. Use root-owned, single-link mode 0400
   files, strict directories, exclusive writes and durable file and directory sync. Hash exact bytes.

## Commands

As root invoke `/usr/bin/python3 -IB /var/lib/sabalan-blue-green/operator-<commit>/deploy/scripts/erp_release_operator.py release <digest>`.
This starts the server-owned unit `sabalan-erp-<digest>.service`. Launch success confirms only
startup. Follow its journal for the private log filename under `/var/lib/sabalan-blue-green`.
Require the final `COMPLETE` record in that log and independently check the public service. The
operator owns FD9 through protected same-image maintenance, fresh verified checkpoint, observer
installation, private paired preparation and publication. Expect a maintenance interval during
the edge refresh. Afterward verify the final ARMED identity, exact head, worker and held count.

Use the same script with the following arguments under the same authorization.

* `observe <digest> <current-head>` verifies the active or returned release, including public build
  selection, pinned assets and API readiness, without changing traffic or installing a new arm.
* `return <digest> <promoted-head>` reverses traffic to the qualified predecessor while retaining
  current data, files and delivery history. The same request after a confirmed return only observes it.
* `rearm <digest>` reconciles healthy same-release recovery after an interrupted handoff. This command
  cannot change traffic, finish an active maintenance session or open a hold.

After a disconnect, inspect the unit, private log, session, durable head, fleet and installed authority
before retrying. The operator preserves the predecessor under `operation-<digest>`, the original
observer approval and the separately pinned `approved-rotation.json`. Once the predecessor record
exists, a repeat release never starts maintenance again. A proven successful refresh can continue
to preparation. A proven return stays returned. If the original mount remains, verify the old release
and require a fresh maintenance decision. Any active session, uncertain rollback or conflicting proof
requires protected reconciliation. Never remove receipts or restore a checkpoint over live writes.
