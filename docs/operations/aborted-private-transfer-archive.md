# Cold archive of the December 18 private PostgreSQL transfers

This one-time tool covers only the two stopped scratch copies named in
`deploy/scripts/native_abort_archive.py`. It grants no release admission,
rollback, recovery-point retirement or database startup authority.

Use the reviewed code alongside its original host verifier dependencies.
The protected operator must already hold the exclusive deployment lock on
inherited FD 9. Confirm no incident, evidence preservation request, external
dependency or offline recovery consumer needs either tree in place. The tool
can observe only host-local references. Stop on any uncertainty.

1. Run `/usr/bin/python3 -IB deploy/scripts/native_abort_archive.py` from the
   reviewed checkout. Inspect both operations, original directories, byte
   counts, inventory digests, journal hashes and serving identity.
2. In the same locked session run the identical command with
   `--apply <previewSha256>` using that reviewed preview. There is no path
   argument or override. Both archives must pass GNU tar comparison and
   independent streamed metadata and content checks before retirement.
3. Preserve each original root, including its configuration, physical-copy
   marker, read-only `cold-data.tar.zst`, `cold-data.verified.json` manifest
   and `cold-data.receipt.json`. Check the receipt and manifest hashes against
   the command result. Repeat the ordinary protected storage preflight on
   both hosts before taking credit for recovered capacity.

An interrupted run blocks automatic retries. Preserve every partial file and
remaining source. Reconcile under recovery review using the original journal
pins, sealed manifests and per-file hashes. A verified archive contains
`data/` relative to the original `state/` directory. For an authorized
recovery inspection, verify its SHA-256 against the authenticated manifest,
extract with numeric ownership and permissions into a separate empty
root-only directory, and check every name, type, owner, mode, modification
time and file digest. Never extract over an active or existing cluster.

The local reference scan streams deployment state and report trees, direct
JSON and JSONL records, and recursively marked incident or hold evidence
under the repository and /root. Both scratch trees are scanned recursively
except the independently inventoried state/data directories. It checks literal and
JSON-escaped identifiers. It cannot interpret compressed payloads or
external references. A possible hold and matching operation anywhere in
one record block retirement even if they describe independent events.
The reviewed journal pins and generated manifests are checked separately.

The sealed inventory records nanosecond access, modification and change
times and Linux inode flags. Only filesystem-managed extents and directory
indexing flags are accepted. Unsupported flag queries block retirement.
During authorized inspection restore access times from the manifest after
reading files and directories. Original change times and inode numbers
are retained as evidence and cannot be recreated through extraction.

Any hold or incident evidence in a scratch copy applies to that operation
even without a deployment identifier. The tool verifies config/runtime.raw
by its reviewed size and SHA-256 when present. All six before and after
checkpoint retention reports must match the reviewed empty arrays exactly.
During retirement only the archives, manifests and receipts authenticated
by the current run are accepted as generated files. The archive must still
be a single-link regular file matching its seal immediately before removal
of the source tree.
