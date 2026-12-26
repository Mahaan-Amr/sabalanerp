# Passive observation on the serving host

This diagnostic can run without a rehearsal host. It cannot grant admission, install an edge, launch a carrier, switch traffic, send an SMS or start a return. It consumes an already authorized transition. It must never be a prerequisite for an emergency return. If the protected operator needs to return immediately, abandon the observation.

## What can run before adoption

From a reviewed operator checkout, pin the approved standalone worker commit independently. Run the following in PowerShell with the existing trusted SSH host configuration. The example uses the direct release observed during development. A different worker requires its own approved pin.

```powershell
$worker = 'f0957f6366df809c5e1ef52571d3385f98a383c9'
Get-Content -Raw deploy/scripts/erp_passive_observation.py | ssh -o BatchMode=yes sabalan-prod /usr/bin/python3 -IB - $worker
if ($LASTEXITCODE) { throw 'inconclusive' }
```

The installed root controller owns the nonblocking deployment lock during each check. It verifies the native database, completed gates, guardian, delivery status and recovery arm. No additional SQL or database credentials are used. A direct result with zero API carriers is a baseline only. Stop there. A busy controller, changed pin or missing arm yields no usable sample. Do not retry a release command based on a missing sample.

The direct to base change requires protected Maintenance. Before any update use the [protected operator procedure](protected-maintenance-next-update.md), including both storage checks, immutable release and rollback artifacts, leases, fresh encrypted checkpoint, independent readback and retained recovery points. Preserve all holds. The existing native adoption and prepare-api paths require prior pair-specific evidence. They cannot consume this diagnostic. There is currently no authorized same-host bootstrap in this tool. Historical decisions for different releases are invalid.

## First paired API observation after independent admission

Use only a released and armed edge in normal service, outside Maintenance. Observe the first standalone to paired API transition with unchanged worker, database and schema. Use the same command with the actual base worker pin for all three samples. Save each successful JSON output privately on the operator workstation under a fresh filename. Use UTF-8. Never store session responses or the raw controller pin. Keep the same authorized ERP tab open for the entire sequence. Use only a reviewed local copy of [the browser snippet](../../deploy/scripts/erp-passive-inbox.js) in that tab's developer console at https://sabalanerp.com. Do not paste credentials, disable browser security controls or export a HAR.

1. Save the armed edge sample as blue.json before preparing a carrier. Set blueId to its build field. Load the snippet once and call `await observeErpReturn('blue', blueId)`.
2. After an independently authorized promotion and re-arm, save green.json. Set greenId to its build field and call `await observeErpReturn('green', greenId)`. Only the diagnostic socket closes. The application session remains intact.
3. When a normal notification has arrived, call `await observeErpReturn('reconnect', greenId)`. A missing sample is inconclusive. Never create a transaction to generate traffic. The same notification must be visible during the gap and after socket namespace admission. The observer retains only IDs and times in memory, reads up to 100 authorized entries and never marks them read.
4. Only if the protected operator independently returns traffic to Blue, take back.json after re-arm. Retain the current database, files, effect history and supported builds. Never restore an old snapshot to undo an online switch. Call `await observeErpReturn('return', blueId)` and save only the returned summary as inbox.json. Close the tab on abandonment.
5. From the operator repository root, with the exact base and candidate commits available locally, run the following within the same observation window.

```powershell
node deploy/scripts/erp-passive-return.mjs $worker $candidate blue.json green.json back.json inbox.json
```

The comparator requires a sequence within one hour, matching linked publications, image and commit bindings, retained API, stable worker claim, database identity and SMS holds at sample times. The observation window is unrelated to the operator's rollback deadline. A missed window, missing entry, logout, access change, different topology or failed read is inconclusive.

These unsigned observations cover one authorized inbox record and separate socket admissions. They cannot establish that Green authored the record, that the UI rendered it, uninterrupted fencing between samples, preservation of every write, provider-side uniqueness or compatibility of future migrations. In particular a held or ambiguous delivery must never be resent to gather evidence. Keep online migration and switching blocked under the [online contract](online-deployment.md) until their independent prerequisites are met.
