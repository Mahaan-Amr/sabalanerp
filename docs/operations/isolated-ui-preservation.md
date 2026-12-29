# UI image custody before an independent API generation

The existing QA transfer account cannot satisfy the whole-image handoff.
Keep the UI generation, original lock owner, all incident evidence and
holds intact. A recovery in progress blocks quiescence. This assessment
does not authorize an upload, shutdown, mount, reclamation or release.

The separately authorized [administrative vault](isolated-ui-vault.md)
uses a different namespace and both storage locks. Its authenticated
streaming readback requires no local raw scratch. The full-file restore
budget below describes the separate physical-volume alternative.

## What the backup account can prove

* [The provisioner](../../deploy/scripts/provision-qa-backup-host.sh)
  creates a root-owned 0755 chroot and a transfer-owned 0700
  `/checkpoints` directory. It forces internal SFTP. There is no separate
  writable image vault in that contract. A new subdirectory would still
  be in the checkpoint namespace.
* [Sequential custody](frozen-blue-qa-prefix.md#sequential-custody)
  excludes controller secrets from that namespace. Treat a full Engine
  disk with its database, private volumes and historical blocks as
  sensitive. Compression or wrapping a disk in ciphertext does not
  create a new destination or a whole-image retention policy.
* [The operations key](../../deploy/scripts/qa-backup-preflight-client.sh)
  can request compatibility, forecast, preflight or retention. The
  [root wrapper](../../deploy/scripts/qa-backup-preflight-root.sh)
  holds the QA storage lock only for that command. It neither reserves
  bytes across an SFTP stream nor coordinates the production storage
  lock. Only forecast is appropriate for a read-only estimate.
  [Storage preflight](../../deploy/scripts/storage-preflight.mjs) uses
  zero implicit reserve for this unstaged request. Check `sufficient`
  and required bytes, since forecast can return `ok` with a shortfall.
* [Checkpoint inventory](../../backend/src/services/deploymentCheckpointStorage.ts)
  recognizes specific checkpoint sidecars and online records. An opaque
  disk file outside that inventory receives no verified hold, restore
  or lifecycle guarantee. Never manufacture a checkpoint sidecar or
  repurpose an Inquiry archive.

For illustration only, the earlier QA observation of 14,214,180,864
available bytes less the earlier production requirement of 5,252,705,741
and the API five-package floor of 840,226,304 leaves 8,121,248,819 bytes.
That is 3,689,911,245 below the raw UI size, before growth, concurrent
commitments, metadata or filesystem reserve. Those observations were
at different times. Neither value certifies current admission. A smaller
compressed stream would still lack the required custody and reservation.

## Local estimate after dependency compression

Use the supplied approximate C and D observations as decimal bytes.
The [API allocation](isolated-api-generation.md) remains 15 GiB.

| Budget | Bytes |
|---|---:|
| C free | 8,840,000,000 |
| C disposable above 4 GiB before any UI release | 4,545,032,704 |
| C shortage for API while retaining the UI working file | 11,561,094,656 |
| C margin after hypothetical recovery of the entire 11 GiB UI file | 250,065,408 |
| D free | 5,610,000,000 |
| D above 3 GiB reserve and 1 GiB host floor | 1,315,032,704 |
| D after also budgeting 65 MiB for the eight UI files | 1,246,875,264 |

These are ceilings before any other growth or reversal of compression.
Do not count compressed dependency savings twice. Recheck actual free
bytes and the current host gate at each transition. The small hypothetical
C margin cannot fund a guaranteed archive or restoration workspace.

## Feasible alternative requiring separate owner authorization

Use an independent, private, capacity-isolated storage volume outside
both checkpoint namespaces, C, D and every existing generation. The
destination and its readback identity require owner approval. Do not
grant the QA SFTP account more capabilities. Keep decryption identities
under independent offline custody. Provide a separate readable copy of
the two UI decisions and their six sidecars on the QA root.

1. After protected closure and explicit handoff, require verified clean
   shutdown, no live deployment or resource owner, unmounted filesystem,
   detached loop and an exact source identity. Preserve private external
   configuration, credentials, incident evidence and receipts separately.
   Record the 11,811,160,064-byte raw length and SHA-256 before streaming.
2. Allow 12 GiB for **one** encrypted archive, 11 GiB for an independent
   restore destination and at least 1 GiB headroom. This totals 24 GiB
   (25,769,803,776 bytes) of free space **in addition to** existing
   commitments, required volume reserves and external evidence. Increase
   the budget for any partial attempts, auxiliary storage or larger
   recovery workspace. Reserve capacity exclusively for the whole run.
3. Use an approved streaming compressor followed by an authenticated
   recipient encryption implementation such as age. Pin both tools and
   verify the recipient independently. Write a new exclusive private
   object, without plaintext staging, under a hard 12 GiB ciphertext
   cap. Reject short reads, any failed pipeline component, insufficient
   remaining reserve or identity change. Persist ciphertext length and
   SHA-256, sync the object and its directory and rehash the raw source.
4. Reopen through an independent read-only path after durable storage.
   Verify the entire ciphertext length and digest. Authenticate, decrypt
   and decompress into a new private restore file, bounded to exactly
   11 GiB. Require a clean end of stream, full raw length and matching
   SHA-256 for the initial source, final source and independently restored
   bytes. Verify recovery with the preservation owner. A hash of the
   upload stream alone cannot establish retrieval.
5. Seal the inventory, original shutdown proof, readback and custody
   records. Preserve partial attempts on failure. Only the preservation
   owner can issue a fresh handoff once all API prerequisites are met.
   No verification result automatically frees a working copy or
   terminates an existing hold.

Alternatively, increase C free space by at least the reported shortage
plus live growth and retain the original UI working file alongside the
new allocation. This still requires independent preservation, controlled
quiescence and a single private QA Engine at a time.
