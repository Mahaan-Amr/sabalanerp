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
