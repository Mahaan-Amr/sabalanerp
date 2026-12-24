# Detached UI generation lock transfer

This is an offline proposal specific to the rolled-back UI at
`ui-64cb7491bd874964ab705bfaed0c321c`. Keep both OIDs, 73877 at 439
and fenced 16384 at 452, Maintenance, the interrupted postlease hold,
all existing packages, the immutable image and the 26 original records.
No terminal record is synthesized. See [shutdown](held-ui-quiescence.md)
and [vault](isolated-ui-vault.md). Nothing here permits an Engine,
a signal, changing a mount, cleanup, source removal or online admission.

## Transfer boundary

The supervisor from 693125e1 parks in pause after detachment. It has no
exit protocol and ignores TERM, INT and HUP. Do not terminate it, unlock
its FD, reopen the generation lock, inject work, or change its identity.
The [receiver](../../deploy/scripts/held_ui_transfer.py) only shares the
same open file description with pidfd_getfd from verified PID 142890 FD11.
It checks an exclusive FLOCK on device 8:112 inode 1254280 on both ends.
The first owner remains passive escrow. The receiver can accept operational
custody only after independent verification and a second approval. Both
sessions must stay protected. If passive escrow is unacceptable, stop.
This is a custody transfer, with the old generation still held.

Before either action the coordinator verifies the actual two storage
reports, independent remote readback and decryption, DPAPI durability,
continued private source identity, service ownership, both database
histories, no other operation, all holds and all receipt pins. Never
copy key.dpapi, the key or credentials. Verify the LF receiver from its
published commit separately. Use S from the shutdown procedure. Place the
receiver at S/held_ui_transfer.py and the five original non-secret JSON
evidence copies and authorizations under S/vault-review. Require root 0700
directories, root single-link 0400 files on the original QA root volume,
no links or rewrites. Preserve exact bytes across operating systems.
No executable staging or operational approval follows from this document.

Use the default isolated host namespaces of the original FD9 holder,
root, cwd S, a durable bidirectional session and no inherited lock.
The invocation form after approval is
`/usr/bin/python3 -IB "$S/held_ui_transfer.py" "$receiveSha256"`.
Use independently authenticated lowercase SHA-256 of exact files.
No caller-supplied PID, FD, script path or destination is selected.

Both grants are independent JSON files with the following fields.

| Field | Required value |
|---|---|
| format | held-ui-generation-transfer/v1 |
| generation, operation | Original UI generation above and deploy-20261224T132441Z-2d38b52d72d6e166-release |
| operatorSha256, detachedSha256 | Receiver SHA and 41229e70a39fced2ebcfdc0b0d398609e2cace7db0b07c4a16164f28fc9b423b |
| nonce, reservation | Fresh 32-byte lowercase hex nonce per grant and a separate common 32-byte reservation for a future UI allocation |
| issuedAt, deadline | Unix milliseconds, at most 300000 apart, second grant later than ready and ending by the first deadline |
| independentReview, exclusiveWindow, holdsPreserved, durableKeyVerified, vaultReadbackVerified, originalPreserved, capacityReviewed, referenceAware, safety452Preserved, restored439Preserved | true |
| releaseAdmission, releaseGeneration, engineAuthorized, deletionAuthorized, retry, signalAuthorized | false |

First file `receive.json` includes the following additional fields.

* action is `RECEIVE_SHARED_DESCRIPTION_ONCE`.
* vault has exactly shutdown, measurement, admission, commit and readback.
  Each reference has file (absolute path directly under vault-review with
  lowercase alphanumerics and hyphens and .json extension) and sha256.
  The receiver cross-checks the original vault contract including full raw
  digest, 2816 frames, sizes, remote request, encrypted archive pin,
  reference-aware floors, protected key pin and negative release flags.
* offlineEvidenceSha256 covers all 26 original offline-custody-once files
  as sorted ASCII basename:sha256 rows joined by LF with no final LF.
* referenceReviewSha256 and vaultClientSha256 identify the independently
  verified fresh review and actual Windows vault client. These pins,
  DPAPI access, source integrity and remote state are coordinator evidence.
  The Linux receiver cannot independently observe those Windows operations.
* blue, greenManifest, originalPlanSha256, controlCommit, controlPayload
  and backingBytes use the separate pins and budget below. The required
  vaultClientSha256 is c683c50abb0c3c77899a74f113ea34dde30595bcd8d3ca6ba9ce1024559e5159
  at 12181886. Host and launcher pins are deferred to the mandatory
  [post-provisioning freeze](held-ui-successor.md).

Keep S/generation-transfer-once and every partial artifact. Never replay.
Verify ready.json, receiver birth, command, FD, live lock inode, paused
original, reference chain and lack of competing work. Then provide
`accept.json` with action `ASSUME_DETACHED_CUSTODY_KEEP_ESCROW`,
receiveSha256, readySha256, passiveEscrowApproved=true and
bothDescriptionsVerified=true. Transmit its independently checked hash
plus LF through the still-open private input within the deadline. The
receiver seals custody.json or hold.json and parks, retaining custody.

### Independent startup interlock

No Engine can start with this transfer alone. The separate
[inherited startup](held-ui-successor.md) verifies custody.json,
both actual FDs and a new explicit prior-generation disposition and release
of the old ownership mandate. Bind the reservation once to the actual new
allocator-generated suffix, fresh disk receipt, new plan and fresh host
pins. A successor must acquire the same open description by pidfd and
prove the lock before any owner can relinquish its role. No unlock and
relock interval is acceptable. The original UI startup opens a separate
description and will refuse while escrow is held. Do not use it as an
inherited-lock launcher. This proposal grants no such startup or authority.
If an actual exit of the old supervisor is required, the parked version
cannot do that cooperatively. Preserve both holders pending separate review.

## Separate identity and space accounting

| Input | Value |
|---|---|
| blue | f0957f6366df809c5e1ef52571d3385f98a383c9 |
| Blue backend image | sha256:5f933a655c3892ece507e03f069b645ee9890155301d130d5bf4c9de95c054e4 |
| greenManifest | 7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9 |
| originalPlanSha256, historical only | 33a788b2be6cd2b85d0f4049302f477a84778114d7ad36e73b8a50c3b1abdad0 |
| controlCommit | e72a3a787cd6da728c258d319057d8b2c5b06574 |
| controlPayload, expected 10 rows and 308543 bytes | ba22f06c6b670f8af2c8595ff31f2c855131fab17af3f4351b655e29ad00c355 |
| Candidate host revision | 481e0c99fb9d366bb453a26b9a5a05dc3534e77a |
| hostSha256, 14-file candidate | ccd17b50df927f2d08f324581f888cd738609d5ed31dfc8726bb3e73a59d2507 |
| launcherSha256, candidate | d999c2975b9e457bfb12f1ca5e9465063a6e56f8f3269712b426e6e928bf9a40 |
| backingBytes | 11811160064 |

The built control image ID, layer digest, control input and QA plan
SHA are unknown until separately authorized preparation. Require the
actual 320000-byte layer, payload rows, original Blue parent identity
and complete image inspection. Neither historical control image is valid.
Do not use the payload hash as an image ID or reuse old plan evidence.

The last shutdown-only report measured 4501782528 Engine bytes available.
The old witness peak of 4673394232 already includes the paired Green
frontend transfer, expanded content, staging, metadata, reserves and five
checkpoint allowances (1039880760). Do not count the 272373760 archive
again. The new raw layer allowance plus 1048576 current-stage bytes
raises that peak to 4674762808. Corresponding remote forecast is at least
1041249336 before fresh reference-aware checks.

At 4096-byte rounding of LF Git blobs the three historical emergency
trees ac3d3d5b, 686ad13d and f7c81dbc account for 103731200, 103755776
and 103854080 bytes respectively. Keep them on the preserved disk. For
a new generation place the fresh host and control workspaces on the D
root volume in separately pinned private directories. Do not re-create
those three emergency trees in the new Engine. Assuming their full
independent allocation on the old volume, the projection becomes
4813123584 available and 138360776 margin. This is a planning estimate.
Sparse files, shared storage, checkout metadata, WAL, later migrations
and fresh checkpoint sizes can change it. Require live staged forecasts
at every gate, preserving all reserves. Keep 11 GiB unless measured
evidence requires a new reviewed backing contract.

At the previous C free 9167040512, D free 5512802304, C must gain at
least 6939086848 before the existing allocator can reserve 11 GiB plus
4 GiB. D has 1217835008 above 4 GiB. Two clean code trees at 103759872
each leave 1010315264 for all other D overhead, including Git objects,
toolchain, logs and WSL growth. Measure before any allocation. The raw
disk must remain intact. Archive verification does not reclaim capacity.
