# Isolated API generation after the UI witness

This handoff covers a new empty API Engine in the existing `sabalanerp-qa`
WSL distribution. It grants no release or cleanup authority. A stopped
deployment with an unresolved claim, lease, journal or recovery hold blocks
handoff even if its process exited or its lease expired. The UI recovery
owner retains FD9 until protected closure. Neither tool stops a service,
detaches a device, releases a lock held by another owner or reuses UI data.

## Physical sizing in bytes

The Green manifest pin is
`7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9`.
Use both full roles even when Docker later reports shared content.

| Component | Bytes |
|---|---:|
| Frontend archive | 272,373,760 |
| Backend archive | 623,769,600 |
| Staged archives plus 8 MiB and 64 KiB metadata | 904,597,504 |
| Installed archive content | 896,143,360 |
| Expanded frontend | 932,828,160 |
| Expanded backend | 1,773,641,216 |
| Docker load workspace during install | 896,143,360 |
| Four checkpoint packages and Inquiry at 160 MiB each | 838,860,800 |
| Raw control layer and first-stage allowance | 1,365,504 |
| Install peak including workspace and 1 GiB reserve | 7,317,321,728 |
| Preview peak including 2 GiB reserve after load | 7,494,920,192 |

Use the larger peak. Workspace and preview reserve belong to different
phases. Raise the estimate for larger measured packages, local plan gates
or forecast gates. The independent backup floor for these five packages
and first-stage allowance is 840,226,304 before any larger live gate.

At the UI review the 11 GiB file had 4,884,803,584 bytes available.
Its occupied and reserved 6,926,356,480 bytes include filesystem overhead,
Blue and control installation, source trees and initialized database.
Using this as the API baseline gives 14,421,276,672 bytes including preview.
The selected 15 GiB file leaves 1,684,850,688 bytes for differences such
as ext4 overhead and new sources. Remeasure after provisioning before
claiming a database. This estimate cannot substitute for either live gate.

With C free 5,820,000,000 and D free 5,610,000,000, the C requirement of
20,401,094,656 (15 GiB plus 4 GiB) is short 14,581,094,656. Even if later
authorized reclamation recovers all 11 GiB, C still needs 2,769,934,592
additional bytes plus preservation costs on C. D has 1,315,032,704 above
the 3 GiB reserve and 1 GiB host floor, before UI sidecars, WSL growth,
archive storage or a larger measured host gate. Keep at least 65 MiB plus
overhead for the eight UI files outside the loop. Neither drive has a
proven budget for a full additional archive and restore workspace. Obtain
additional protected capacity and remeasure. Treat compressed size as
unknown until independent readback. Never count future deletion as free.

The [UI preservation assessment](isolated-ui-preservation.md) records the
later physical estimate and the limits of the existing backup accounts.

## Required inputs from the UI owner

Follow [sequential custody](frozen-blue-qa-prefix.md#sequential-custody).
Keep both verified decision sets at
`/srv/sabalanerp-qa/retained-ui/ui-<32 lowercase hex digits>/` outside
the image on the QA root filesystem. Both parent directories are root
0700. Preserve original bytes and independent pins for both JSON decisions,
their runs, artifacts and SHA-256 sidecars. Keep the complete original
generation independently recoverable, including all external records.

After clean shutdown, verified detachment and full recovery readback,
the independent owner supplies a fresh root-only single-link 0400 JSON
receipt there and transfers the identical bytes and pin privately to
Windows. Independently validate the original shutdown record, archive,
readback, preserved holds and custody release before accepting the pin.
The tools consume this decision. They do not issue it.

| Field | Required value |
|---|---|
| `format`, `generation` | `sabalan-qa-ui-preserved/v1`, original UI directory basename |
| `observedAt` | Unix milliseconds of the fresh custody observation, under 15 minutes old |
| `manifestSha256`, `uiPlanSha256` | Green pin above and UI recorder plan pin |
| `bootstrapSha256`, `promoteSha256` | Independently retained UI decision pins |
| `rawBytes`, `rawSha256`, `readbackSha256` | 11,811,160,064 and identical whole-file and restored-stream SHA-256 values |
| `archiveSha256`, `shutdownSha256` | Retained archive and protected shutdown record pins |
| `engineStopped`, `unmounted`, `custodyReleased`, `holdsPreserved`, `restoreVerified` | All boolean true |
| `releaseAdmission` | Boolean false |

## Allocation and startup

1. Recheck both storage hosts, C and D, the six protected local instances,
   the QA anchor and the absence of a live QA Engine. Use a clean pinned
   LF checkout. Run PowerShell 7 `erp-edge-qa-allocate-api.ps1` with
   `-Manifest`, `-Preservation`, `-PreservationSha256` and
   `-Handoff ui-preserved-api-approved`. Retain the single JSON line as
   private 0400 bytes under the QA root and independently hash those bytes.
   The allocation is fully written and exclusive to the owner and SYSTEM.
2. Clone a private unshared mount namespace from the original read-only
   SSHFS anchor in the existing QA network namespace. Require its private
   cgroup2 view. Supply the anchor plan matching its original Docker bind,
   separately from the preserved UI plan. Run in the foreground from a
   trusted root-owned operator directory with no writable ancestors.

   ```sh
   python3 -IB erp_edge_qa_api.py "$allocation" "$allocation_pin" \
     "$anchor_plan" "$anchor_pin" "$preservation" "$preservation_pin"
   ```

3. Keep the supervisor alive. Any failure requires preservation and owner
   review. Check the sealed claim and daemon PID, birth, mount, network,
   device, socket, empty data root, fresh Engine ID and native snapshotter
   before provisioning. Verify the approved isolated SSHFS owner mapping
   and three views. Never use a default Docker context.
4. Provision a fresh plan, environment, database, volumes, credentials,
   adoption, checkpoint and output paths. Retain the same frozen Blue
   source and Green manifest. Use [the prefix procedure](frozen-blue-qa-prefix.md)
   with `api` for every witness and fresh `-Witness api -BackingFile`
   physical observations bound to the new plan. Require corrected and
   approved synthetic Maintenance sources for all 556 migrations. UI
   incident recovery scripts and their identifiers cannot authorize API.
5. Require a fully admitted isolated generation-one baseline and the same
   pinned mounted recorder, including the authorized socket witness. Use
   `prepare-api` and a fresh `record-api` output. Append the retained
   `bootstrap.json` path, bootstrap pin and UI promotion pin to its nine
   ordinary arguments. Run `verify-pair` with destination repository,
   API promotion path and pin, then those same three UI arguments. Preserve
   both evidence sets. API proves promotion only. No public switch follows.
