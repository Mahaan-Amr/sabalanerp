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
The initial name census is supplemented by the static checks below.
Generator evaluation and proof of absent startup are outside this reader. This cannot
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
the scanned trees. The lack of direct links alone does not exclude indirect activation. The independent NTFS incident remains unresolved.
No guardian start or assignment of new custody is supported by this evidence.

## Supplementary static activation review

The same exclusive VHDX guard was applied for the extended read. System and
global user unit roots under /etc, /usr/local/lib and /usr/lib were inspected
without executing binaries. The graph takes the union of definitions,
drop-ins and activation links, retaining shadowed candidates and treating
some non-starting dependencies as possible references. It includes named
aliases, wants/requires/upholds directories, explicit trigger targets and
implicit same-stem services for sockets, timers and paths. It distinguishes
ordering and install metadata from active edges. It does not follow arbitrary
link destinations. It checks matching Exec directives without retaining
their values in output. The search begins at default, basic, sockets, timers
and paths targets plus system multi-user, graphical and sysinit targets.

| Tree | Definitions | Drop-ins | Links | Sockets | Timers | Paths |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| System | 278 | 13 | 137 | 19 | 14 | 3 |
| Global user | 42 | 0 | 13 | 9 | 2 | 0 |

No candidate named Sabalan, PostgreSQL, Docker, containerd, Podman or SSHFS
was reachable in this static graph. The only two matching unit definitions
and the only two matching Exec lines belong to the two Sabalan PostgreSQL
units. The main unit requires and follows the check unit. The check unit
specifies Before for the main unit. Neither is masked. The main unit has
WantedBy installation metadata. No corresponding enabled link was found.
No matching timer, socket, path, drop-in or alias supplied an activation edge.

System unit and link index SHA256
ba68d308885e8b64a48964b508d97181212a4e6f37d29bb7172d274180c93363.
Global user index SHA256
dc818193e6286a0fc9babff9f721646bc05c7fa2bf4ce8f4b06d794c46d310bd.
These are digests over sorted paths with content hashes or link destinations,
not filesystem identity proofs.

The generator name census yielded 14 executable system entries, one link
and one mask, plus two executable global user entries. The GPT auto generator
is masked. SysV, fstab, rc-local, getty and system-update generators were
executable. No matching names or link destinations were found in /etc/init.d
or rc0 through rc6 and rcS directories. No active fstab lines or rc.local
were found. Executability does not establish output. Generator binaries and
scripts were never executed. Their runtime products remain unknown.

## Windows scope

cold-qa-windows.ps1 searches only for the exact QA name, registration GUID
or location. It emits counts only. The existing local Scheduler must already
be running. No scheduled action, service or shortcut is invoked. No literal
matches were observed in accessible scheduled task names or executable
actions, service names or ImagePath, current-user and machine Run, RunOnce
and policy Run values (including WOW6432Node), or filenames in the two
standard Startup directories. The current user's default WSL registration
was different. The scan reported zero caught enumeration errors.

This does not cover indirect wrapper scripts, encoded arguments, resolved
shortcut targets, hidden or inaccessible principals, COM task handlers,
event consumers, profile-specific or relocated startup locations, external
integration or other accounts. Inside the distro, 12 system dependency
tokens contain specifiers. Instance expansion, arbitrary scripts, runtime
units, per-user home units, transient overrides, dynamic generators, D-Bus
activation, restart policies, cron and indirect host launches are unresolved.
Neither this negative search nor the earlier file matches grant a cold start.
Retain all incident holds. No admission interface consumes these summaries.
