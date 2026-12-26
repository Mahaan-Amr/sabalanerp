# Evidence review after the 26 December Windows reboot

This offline reader compares submitted records only. It never opens a supplied
path, starts a process, contacts a host, reads the backing disk, acquires a lock
or writes a receipt file. It cannot grant preservation, source access, archival,
detachment, allocation or release. No output is a decision or a replacement for
any historical record. The existing interrupted-generation procedure and holds
remain in force. Feed only approved non-secret evidence. Never include a key,
DPAPI blob, credentials, command lines or database payloads.

## Interface

Interpreter flags -I -B, script deploy/scripts/post-reboot-custody.py, one
positional argument containing an independently obtained lowercase SHA-256 of
the exact standard input including any final newline. Supply one UTF-8 JSON
object up to 8 MiB. No duplicate keys. Compare the script pin independently
before use. The digest binds bytes and cannot identify the reviewer. Protect the
review channel independently. No current observations are collected here.

Standard output is one compact post-reboot-custody-report/v1 JSON line.
Exit 2 rejects the envelope. Exit 3 reports an interrupted generation even if
every submitted record agrees. Neither is success. Require a complete report
and keep the exact private input, reviewer identity, evidence sources and output
together. Never pipe this into an admission tool. Times are integer UTC epoch
milliseconds. Current observations must follow 2026-12-26 06:13:31 UTC,
precede or equal reviewedAt and be less than 15 minutes old when reviewed.
No fresh window can repair a historical gap.

## Envelope

Required fields are format post-reboot-custody/v1, generation
ui-9a9bac9b5b2740488a7a0c3dcd03832f, priorGeneration
ui-64cb7491bd874964ab705bfaed0c321c, reviewedAt, independentReview true,
releaseAdmission false. Optional sections are originals, boot, historical,
before, after, gap, exclusion, inPlace and priorHold. Omit unavailable sections
or unavailable facts. Never manufacture an observation. Missing or inadequate
evidence remains unresolved. The reader rejects unexpected top-level keys and
positive authority claims on observations.

Except originals, each supplied section includes observedAt, independentReview
true, releaseAdmission false and evidenceSha256 of the independently retained
primary observation. Current sections except boot also carry bootEvidence
equal to boot.evidenceSha256. Digests are lowercase SHA-256. These references
are compared as declarations only. Independent review must verify the physical
source, completeness, time and provenance of each declared pin. Only the
originals below and the complete envelope are byte-hashed by this reader.

* originals maps startup, custody, ready, readback and commit to standard
  Base64 of exact historical JSON bytes, up to 1 MiB per object. Use the
  original 9a9b start.json, the 64cb generation-transfer-once custody.json
  and ready.json, then the original 64cb vault readback and commit receipts.
  Startup and custody are fixed in the reader. Custody pins ready, which pins
  readback, which pins commit. The reader cross-checks the old raw digest,
  archived object, operation bindings, key digest and OIDs. This cannot
  establish current availability of either keys or ciphertext.
* boot has generation, rebootAt (the exact reboot above), previousMonitorLost
  true, distinct monitorLossEvidence digest and qaDistro equal to Stopped.
  Its primary observation must identify this Windows boot independently.
  The historical Linux kernel identifier is not a current boot identity.
* gap has status UNRESOLVED, continuousMonitoring false,
  missingIntervalPreserved true, lastVerifiedAt (null when unknown, otherwise
  include lastEvidence digest), firstNewObservationAt and firstEvidence digest.
  Record times at their true bounds. First observation must precede or equal
  before.observedAt. The reboot time cannot stand in for the monitor loss time.
* historical, before and after each have generation, path
  C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f\data.ext4,
  filesystem NTFS, ntfsVolume "158262914271363137", ntfsFile, ntfsParent,
  changeTime and lastWriteTime as canonical positive decimal strings from the
  same NTFS units, bytes and allocated each 11811160064, singleLink true,
  reparse, deletePending, sparse and compressed false. historical predates
  reboot and includes wslInode "1970324838631720", correlation
  independent-cross-os and separate crossOS digest. Never infer NTFS index
  from the Linux inode. Use two temporally distinct current records. Only
  fullHash true and rawSha256 on all three enable content comparison. Omit
  these if absent. Do not read the file to fill gaps in this review.
* exclusion binds generation, path, before and after evidence digests, from
  and through times spanning both current samples, reattachmentFenced and
  writerFenceEnforced true. coverage maps windowsHandles, mappings,
  vmAttachments, loops, mounts, namespaceReferences, pendingTransfers,
  writers and unknowns to objects with complete true, integer count zero
  and source digest. Scope includes all relevant owners, VM and namespace
  aliases, mapped writes and pending transfers. A stopped distribution or
  unchanged metadata cannot justify these assertions. Evidence concerns
  this bounded period only. No fence is enforced by this reader.
* inPlace and priorHold require their corresponding generation,
  holdsPreserved, originalRecordsHeld and noReuse true, mandateReleased
  and locksContinuous false and distinct inventory digest. inPlace binds
  path, after digest, bytesReserved 11811160064, sourceRetained, noCleanup,
  supportPreserved and isolationRequired true. priorHold binds archiveSha256,
  keyPin and readback digest from 64cb, with permanentHold,
  durableKeyProtected, safety452Held and restored439Held true.
  Preserve the 64cb vault and records without assuming its old backing exists.

## Interpretation

checks distinguishes incomplete evidence, actual compared mismatches,
bounded exclusion records and matching observations. unresolved lists
section exceptions. unresolvedAlways, outcome INTERRUPTED_UNRESOLVED,
monitoringGap UNRESOLVED and newGeneration BLOCKED always apply. No amount
of matching metadata or content proves uninterrupted control. Retain all
records, holds and both recovery points. Never reuse old PIDs or locks, count
the original allocation as free space, or infer permission for another
generation. New-generation decisions remain with the independent coordinator.
