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

## Direct anonymous WebSocket baseline

From a trusted workstation running Node 22, run the following against the approved direct Blue build only.

```powershell
node deploy/scripts/erp-direct-transport.mjs $armSha256 $blueId
```

This probes the production login page and two separate WebSocket transports without cookies. It checks the public build and armed observer before and after the probes, the Engine.IO handshake, distinct connection IDs, explicit rejection of anonymous Socket.IO namespace admission and normal closure. Do not retain identifiers from the transport. This does not prove which internal backend answered, a signed-in reconnect, notification recovery or a switch.

## First paired API observation after independent admission

Use only a released and armed edge in normal service, outside Maintenance. Observe the first standalone to paired API transition with unchanged worker, database and schema. Use the same command with the actual base worker pin for all three samples. Save each successful JSON output privately on the operator workstation under a fresh filename. Use UTF-8. Never store session responses or the raw controller pin. Keep the same authorized ERP tab open for the entire sequence. Use only a reviewed local copy of [the browser snippet](../../deploy/scripts/erp-passive-inbox.js) in that tab's developer console at https://sabalanerp.com. Do not paste credentials, disable browser security controls or export a HAR.

1. Save the armed edge sample as blue.json before preparing a carrier. Set blueId to its build field. Load the snippet once and call `await observeErpReturn('blue', blueId)`.
2. After an independently authorized promotion and re-arm, save green.json. Set greenId to its build field and call `await observeErpReturn('green', greenId)`. Only the diagnostic socket closes. The application session remains intact.
3. When a normal notification has arrived, call `await observeErpReturn('reconnect', greenId)`. A missing sample is inconclusive. Never create a transaction to generate traffic. Every eligible notification visible in the bounded gap sample must remain visible after socket namespace admission and again after return. A full page whose oldest timestamp is newer than the cutoff cannot establish coverage and is rejected. The observer retains only IDs and times in memory, reads up to 100 authorized entries and never marks them read.
4. Only if the protected operator independently returns traffic to Blue, take back.json after re-arm. Retain the current database, files, effect history and supported builds. Never restore an old snapshot to undo an online switch. Call `await observeErpReturn('return', blueId)` and save only the returned summary as inbox.json. Close the tab on abandonment.
5. From the operator repository root, with the exact base and candidate commits available locally, run the following within the same observation window.

```powershell
node deploy/scripts/erp-passive-return.mjs $worker $candidate blue.json green.json back.json inbox.json
```

The comparator requires a sequence within one hour, matching linked publications, image and commit bindings, retained API, stable worker claim, database identity and SMS holds at sample times. The observation window is unrelated to the operator's rollback deadline. A missed window, missing entry, logout, access change, different topology or failed read is inconclusive.

These unsigned observations cover the eligible entries in one bounded authorized inbox sample and four distinct socket admissions with confirmed clean closes. Do not combine old single-entry observations with the updated reader. They cannot establish that Green authored the record, that the UI rendered it, uninterrupted fencing between samples, preservation of every write, provider-side uniqueness or compatibility of future migrations. In particular a held or ambiguous delivery must never be resent to gather evidence. Keep online migration and switching blocked under the [online contract](online-deployment.md) until their independent prerequisites are met.

## One acknowledged cancellation across a code return

This optional, unsigned diagnostic reuses the three armed host observations above. It needs a separately admitted first paired API transition and a normal authorized cancellation of an ordinary sales contract with an existing stored PDF and a cancellation notice. A private frontend return, a direct host, or a retained Blue tab alone cannot supply this observation. Do not generate a contract, cancellation, file, notification or retry for evidence. Never delay a return. Abandon the sample if the scenario does not occur or any check fails.

Use a separate authorized **Green** tab in the same observation window. Keep this tab open through return. Load the reviewed [console snippet](../../deploy/scripts/erp-passive-cancellation.js) once. Use only the build and head strings from the indicated host samples. Keep business identifiers out of command history. Never export the Axios response, cookies, file, debugger state or network logs.

1. After green.json and before the normal action, run the following in that tab. Enter only the already authorized contract ID in the local prompt. The observer reads the current session and contract. The initial state must precede the cancellation by more than the HTTP Date rounding interval.

   ```js
   await observeErpRollback('start', {green:greenId, head:greenHead, contract:prompt('Contract ID')})
   ```

2. At the successful Axios response for that action, use the existing response object in scope at the return of the [success interceptor](../../frontend/src/lib/api.ts). For example, use a conditional debugger breakpoint with the following expression, substituting the actual local response variable if renamed. It returns false to avoid pausing. Remove it immediately afterwards. If the response is unavailable, stop. Do not reconstruct it or replay the action.

   ```js
   response.config.method === 'post' && /^\/sales\/contracts\/[a-zA-Z0-9_-]+\/cancel$/.test(response.config.url) && (void observeErpRollback('accept',response), false)
   ```

3. Once the ordinary workflow shows a sent notice, call `await observeErpRollback('green')` while Green still serves. It reads the contract, existing static PDF and latest cancellation notice. It never calls the PDF generator. It requires the same actor and session, a fresh cancellation matching the previous status, matching notice time, one completed SENT attempt and a provider message ID. Missing content length, files over 32 MiB, ambiguous outcomes and retries are inconclusive.
4. Only after independent code return and back.json, call `await observeErpRollback('return',{blue:blueId,head:returnHead})` where returnHead is back.json's head. Save only this final summary privately as cancellation.json. The tab compares per-run salted fingerprints of the contract projection, PDF name and bytes, and notice and attempt identity. Close the tab on completion or abandonment.
5. Run the separate [rollback comparator](../../deploy/scripts/erp-passive-rollback.mjs) from the operator repository root with the approved exact commits. The inbox diagnostic remains independent.

   ```powershell
   node deploy/scripts/erp-passive-rollback.mjs $worker $candidate blue.json green.json back.json cancellation.json
   ```

The comparator checks publication continuity, worker and holds, reviewed source pair, build and head bindings and the one-hour server timeline. The readback covers the selected contract fields, stored file and single recorded submission at sample times. The API exposes only the latest notice. It cannot establish provider-side uniqueness, actual delivery, continuous ownership, all writes or physical storage identity. Preserve holds and independently reconcile provider evidence. No observation authorizes mutation, switching, restoration or admission.

## Read back records written during a routing window

Use this optional, read-only diagnostic only after the release owner has authorized the transition. A direct sample can establish a baseline. It cannot satisfy the edge comparator. Never delay a return for sampling.

1. Save the normal Blue and Green passive observations. Choose two UTC epoch millisecond values delimiting a closed-open interval entirely after the observed Green head. Allow at least one full second after the observed timestamp. The end must precede the database read.
2. Run the reviewed local deploy/scripts/erp_write_window.py on the native host through Python with -IB under the protected host lock inherited on FD9. Supply the trusted native operator commit, the observed Green arm and the two timestamps. The operator must be a clean, root-owned checkout matching the installed observer. Save the JSON privately.
3. After the protected return, save the normal returned Blue observation. Wait at least a full second and repeat using the returned arm and the exact same interval. Both samples must be within one hour of the start. Treat a timeout, altered arm, empty window, more than 10,000 rows per table or changed result as inconclusive.
4. From the operator repository root compare the five private receipts.

~~~sh
node deploy/scripts/erp-write-window.mjs "$worker" "$candidate" blue.json green.json back.json window-green.json window-back.json
~~~

Use v3 on both reads. The query compares counts and ordered aggregate hashes of whole rows for attendance, notifications, delivery receipts, paper confirmations, cancellation notices and attempts, delivery codes, code recoveries and buyer SMS intents. It emits no row contents. Separate timestamp filters include the latest attempt, recorded send and uncertain SMS outcome on older rows. A row may contribute to several groups. The total counts observations, and cannot establish how many messages reached a provider.

A later commit carrying an earlier timestamp or a legitimate edit may change the result. A match cannot attribute individual requests to Green, prove that all writes survived, or cover files, provider delivery or socket behavior. Correlate with independently authorized application acknowledgments. These unsigned samples confer no admission.

## Match a normal cancellation to the same committed rows

Only observe a separately admitted transition in an authorized tab. Never initiate or repeat a cancellation, send a message or create an account to satisfy this diagnostic. Use the same version of the browser observer and comparator. If no qualifying business event happens, record the missing evidence and leave the operation alone.

The Green read returns three additional private fields called since, until and link. The last is a publication-specific hash over the contract, notice, attempt and provider references. Keep these private. Do not copy the Axios response, cookie, message ID, phone or row contents. Take the first database read after this observation while the same Green head is active. Never delay the operator's return for a sample. Take the second after the Blue browser readback and at least 15 seconds after the observed return. Use the same original Green head and three fields both times. Use the corresponding current arm and fresh output files.

Run the reviewed erp_write_window.py on the host as described above under the inherited deployment lock. Append the Green publication digest and link after the timestamps. The six positional arguments are operatorCommit, currentArm, since, until, greenHead and link. Require an armed edge and exactly one matching database event. A direct host cannot produce this receipt. The query compares the complete stored contract, notice and single completed attempt in one repeatable-read, read-only snapshot. An additional attempt, later notice or changed row makes this result inconclusive.

```powershell
node deploy/scripts/erp-passive-rollback.mjs $worker $candidate blue.json green.json back.json cancellation.json rows-green.json rows-return.json
```

Only the paired database samples can produce sampledDatabaseRows equal to matched. The interval permits another scheduled worker poll but does not prove that the poll ran. A matching provider reference in the database does not prove how many messages the provider accepted or delivered. The observer never calls the provider. The records are unsigned diagnostics and cannot authorize adoption, promotion or return.

Use version 2 database receipts on both sides. The observer checks the running worker container for exactly one cancellation template setting matching 774074 before and after the database query. The Docker template returns a fixed verdict only. In each snapshot, the provider reference must occur exactly once across all cancellation attempts, including attempts on different notices. The reader fails on a missing or reused reference and rejects version 1 database receipts. A second submission with an unrecorded reference is invisible to this check. Do not equate the local SENT status, the application acceptance log or a single ID lookup with an independent complete delivery report. Keep providerDeliveryUniqueness unproven without such evidence.
