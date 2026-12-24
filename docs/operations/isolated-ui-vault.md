# Offline UI image preservation via the administrative backup identity

The coordinator owns execution. Use only after independent protected
closure, verified clean shutdown, detachment, approval of the fresh
source identity and a reserved maintenance window for storage. Do not
change existing accounts, keys, permissions, locks or checkpoint roots.
Never use the QA SFTP account here. Neither a readback nor a rollback
receipt authorizes removal, unmount, release of custody or routing.

Use one independent run per 11 GiB source. A failed generation must
first have a verified rollback and terminal operation. Its archive cannot
establish UI qualification. A subsequent successful UI generation needs
its own two recorded decisions and six sidecars, admission, measurement,
key, archive and readback. The first object stays allocated. Recheck
capacity and references for every new run and count all partial attempts.

## Trust and files

* Use trusted LF copies of [the Windows client](../../deploy/scripts/isolated-ui-preservation.ps1)
  and [the Linux receiver](../../deploy/scripts/isolated_ui_vault.py)
  together. Independently validate the client pin and the receiver pin
  inside it. The administrator stages the identical receiver once as a
  **new** root-owned single-link mode 0400 file at
  `/root/sabalan-isolated-ui-vault.py`. A conflicting file blocks staging.
  The client checks its local and remote receiver bytes before use.
* Windows PowerShell 7.4+ uses the existing Windows OpenSSH alias
  `sabalan-backup` with strict host key verification, batch mode,
  no forwarding and no shared connection. Confirm the pinned admin host,
  existing root identity, Python 3.10+, working fallocate, both existing
  lock files and the common filesystem for `/srv` and both checkpoint
  directories. No sudo fallback or package installation is provided.
* Use private local JSON files, UTF-8 without BOM, under protected
  directories. Require an owner-only plus SYSTEM full-control ACL,
  inheritance disabled, one link, no reparse point, compression or sparse
  allocation. The independent coordinator supplies SHA-256 over exact
  bytes, lowercase hex. All times are Unix milliseconds. Use integer
  byte counts. The coordinator must verify the underlying evidence.
  The client consumes the reviewed summaries and pins. It cannot itself
  observe a WSL shutdown or reconstruct a host reference inventory.
* The client writes only new private files under
  `%USERPROFILE%\sabalan-preservation-<id>`. Keep these files and both
  reviews privately, including their original bytes and independent pins.
  The fresh 32-byte random key is protected with Windows DPAPI CurrentUser
  and verified by local unprotect before transfer. Neither key nor wrapped
  key goes to the receiver. Loss of that profile or DPAPI credentials may
  prevent recovery. Prove durable access before any later custody decision.

## 1. Measure without SSH

Supply a fresh independent shutdown review with these fields.

| Field | Value |
|---|---|
| `format`, `generation` | `isolated-ui-shutdown/v1`, `ui-<32 lowercase hex digits>` |
| `observedAt`, `shutdownSha256` | Review age below 15 minutes and protected shutdown record pin |
| `rawBytes`, `rawSha256` | 11,811,160,064 and independently established offline image digest |
| `engineStopped`, `unmounted`, `detached`, `cleanShutdown`, `noActiveOperation`, `holdsPreserved`, `independentReview` | All boolean true |
| `outcome` | `rolled-back` requires `rollbackVerified=true`. `verified-ui` requires `bootstrapVerified=true` and `promotionVerified=true` |
| `releaseAdmission` | Boolean false |

Invoke the client with `-Mode measure -Review $shutdown -ReviewPin $shutdownPin`.
The fixed source is `%USERPROFILE%\sabalanerp-qa-<generation suffix>\data.ext4`.
Each pass uses an exclusive read handle. First pass checks the full digest
and EOF and measures the exact compressed framed length. Keep `id`,
`measurementPin` and `bytes` from the output. Preserve `measure.json`.

## 2. Admit and commit

After measurement, obtain both fresh reference-aware capacity results.
Check deployment ownership, original evidence and locks independently.
Stop other writers that cannot honor the two locks through approved
coordination before reserving the window. Prepare a separate review.

| Field | Value |
|---|---|
| `format`, `id`, `generation` | `isolated-ui-admission/v1`, measured ID and original generation |
| `measurement`, `shutdown` | Measurement pin and original shutdown review pin |
| `observedAt`, `releaseAdmission` | Fresh review time and boolean false |
| `originalStillDetached`, `noActiveOperation`, `holdsPreserved`, `independentReview`, `referenceAware`, `exclusiveWindow` | All boolean true |
| `production`, `qa` | Separate objects with `pin` of the original report, `observedAt`, `ok=true`, `sufficient=true`, `requiredBytes` and `availableBytes` for the common backup filesystem |

Both observations and admission must be under 15 minutes old when
committing. Pin the complete admission independently. Invoke the client
with `-Mode commit -Review $admission -ReviewPin $admissionPin -Id $id
-MeasurementPin $measurementPin`. Keep `commit.json`, the printed
`commitPin`, ciphertext digest and local `key.dpapi`.

The receiver takes both existing locks nonblocking in fixed order,
`/run/lock/sabalan-backup-storage.lock` then
`/run/lock/sabalan-qa-backup-storage.lock`. It checks inode custody
and available bytes under those locks. The strict lower bound is
`max(production,5000000000) + max(qa,1000000000) + 1073741824`.
Retain an additional 16 MiB margin for metadata. Require free space
strictly above this sum plus the entire measured archive. Reserve the
whole file with fallocate before accepting ciphertext. Recheck at each
4 MiB write and final sync. Uncoordinated disk consumption cannot be
excluded by advisory locks alone.

At 14,213,214,208 available bytes, the absolute maximum at both floors
is 7,122,695,167 ciphertext bytes before any further growth. Using
5,252,705,741 for production and the QA floor instead gives 6,869,989,426.
These are illustrations only. Each new commit uses the smaller real
available measurement and live filesystem gate. Do not assume two fit.

Only `/srv/sabalan-isolated-preservation/<id>/image.gcm` and its
`commit.json` are written remotely. Directories are root 0700, files
root 0600. No existing object is overwritten. A failed attempt can
consume the full reserved size. Preserve it for owner investigation.
No automatic resume or cleanup exists.

## 3. Independent retrieval

Use a separate process and connection with `-Mode readback -Review
$admission -ReviewPin $admissionPin -Id $id -MeasurementPin $measurementPin
-CommitPin $commitPin`. This is a read of an existing committed object.
The original admission remains part of its identity even after expiry.
No original UI image, mounted filesystem or plaintext scratch is required.

The format contains 2,816 ordered 4 MiB raw frames. Each record has a
four-byte little-endian compressed length, encrypted gzip payload and
16-byte AES-256-GCM tag. Each object has a unique key. Nonces encode
the frame index, and associated data binds the ID, both review-chain
pins, index, count and length. The receiver and client independently
hash the complete ciphertext. The client authenticates before bounded
decompression, checks exact lengths, frame count and EOF, and compares
the full raw digest to the original. Preserve the fresh readback receipt
and its printed pin. Any mismatch, failed process or missing receipt
blocks handoff. This readback is not a running restore or a release.
The [API owner](isolated-api-generation.md) still requires independent
verification of all external configuration, evidence, recovery and custody.
