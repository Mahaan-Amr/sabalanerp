# Cold inspection of the registered Ubuntu QA distro

Scope is a read-only observation. This path cannot permit start or release.
Require independent stopped status for sabalanerp-qa. Check Windows hosts
and distro registration before entry. Reject a QA launch or ambiguous host.
The continued presence of the shared VM alone is inconclusive. The reader
requires a unique matching GUID, name, Ubuntu 24.04 WSL2, exact D drive path,
single link, no reparse point, size and timestamp. Require an exclusive
GENERIC_READ share-none handle and verify its canonical final path and
metadata before any byte read. A running or attached distro must never be
inspected. No WSL, mount, journal repair, guest commands, helper executables
or secondary storage. No paths supplied at runtime. Use isolated Python
with -IBS and no output redirection.

Only read VHDX format metadata and the ext4 superblock first. Verify both
header CRC32C values and sequence selection, no active log, matching protected
region tables, dynamic parentless layout and non-overlapping BAT ranges.
Only fully present mappings can be read. Require a checksummed clean raw
ext4 superblock without recovery flag or pending legacy orphan. Stop on any
ambiguity. This first format check alone cannot prove journal state or permit
reading files. No autostart conclusion follows from a clean filesystem.
UNMAPPED blocks with an offset are reserved for overlap checks only and never read.
Next require the exact clean ext4 feature profile, no filesystem errors or orphan recovery, validated group/inode and extent checksums, journal inode 8, matching JBD2 v2 UUID and no journal start or error. Read no transactions.

After those checks, walk only the two fixed receipt paths and listed boot
configuration paths. Validate directory blocks and one-level indexed roots.
No symlink traversal. No compressed, encrypted, sparse or unwritten reads.
Check original receipt hashes before reporting private metadata. Emit only
counts and digests for boot inputs and a bounded classification of WSL boot
settings. Never emit command text, contents or other directory entries.
The systemd index is a partial name census, not a dependency resolution,
mask analysis, generator evaluation or proof of absent startup. This cannot
supply an approval or establish NTFS continuity. The reader does not audit
guest enablement comprehensively. Absent checks remain unresolved.

Use the matching cold-qa-reader.ps1 process guard before Python. The profile
permits only observed shared-VM helper hosts and Desktop distro processes
identified by parentage. Check decoded script bytes against the independent
Git pin. The guard cannot prevent a competing launch. Share denial on the
verified VHDX handle is required through every read. Reject any other
registration, VHDX or process layout. Never retry by changing the target.

Observed under exclusive share denial with unmodified 2026-12-25 19:16:06.8911591 UTC
VHDX write time and 73099378688 bytes. Both headers valid, no active VHDX
log, ext4 clean, JBD2 start and errno zero. Both historical files were root-owned
single-link 0400. Exact byte hashes matched the previously recorded pins.

- filesystem-identity.json, 491 bytes, dd32d30b79ee7a73da92874296295617aa05674b62492724435396b555aa1d38
- allocation-v2.json, 668 bytes, 709b3c339cee7b952d27af7756ff7d3e8bc3c73fdf2967444e7b530e4306c8c0

Boot observation found systemd=true, no explicit boot command, no active fstab
line, no rc.local or ld.so.preload. The recovery-named multi-user link was
snapd.recovery-chooser-trigger.service. sabalan-postgres.service contains
WantedBy=multi-user.target and ExecStart. sabalan-postgres-check.service
contains ExecStart. No direct enablement links for these two were found in
the scanned trees. This limited check does not exclude indirect activation,
long aliases, unit overrides, generators, timers, cron, sockets, user sessions,
host tasks or integration. The independent NTFS incident remains unresolved.
No guardian start or assignment of new custody is supported by this evidence.
