# Cold review and foreground observer after the 26 December reboot

Scope is one independently supervised sabalanerp-qa cold start for observation.
No service, Engine, allocation, deployment lock, migration, witness, disposal,
generation handoff or release authority. Never invoke the older interrupted
operators with these receipts. The old kernel, 9P mounts, loop, PID and
descriptor observations are historical. Neither a fresh kernel nor elapsed
support proves an orderly exit. Keep both incident holds, all records and
all old objects inaccessible. Do not reattach, open, repair or dispose of
9a9b. No operator here inspects its contents.

## External evidence first

Use an independent reviewer and an exclusive host-wide start fence covering
other sessions, scheduled work, Docker integration and administrative entry
throughout review and observation. Do not start WSL to obtain these proofs.
If offline evidence is missing, untrusted, incomplete or stale, stop. Obtain
new authority separately for any other inspection method. There is no
override, synthetic proof or fallback to a previous approval.

Use a new private C:\Users\PC\sabalan-post-reboot-<token> directory and files
owned by the current user, protected ACL with only user and SYSTEM full control,
no reparse, compression, sparse files or hard links. Token and nonce are
independently random 32-byte lowercase hex. Privately stage both LF scripts
from the verified commit, verify their bytes independently before invocation.
All pins are lowercase SHA256 of exact file bytes. JSON is UTF-8, unique keys,
timestamps are Unix milliseconds unless specified. Each input is 1..65536 bytes.
Large records use a separately retained private index of independently verified
artifact paths and pins as the evidence file. Never include secret values.

The reviewer supplies an out-of-band review pin. The script authenticates
files against this trust input. It cannot certify the truth of attestations.
Use review.json with format sabalan-cold-review/v1, token, operator (ps1 pin),
guest (py pin), distro sabalanerp-qa, wslSha256 of the reviewed System32
binary, registration (exact Lxss subkey GUID including braces), windowsBootTicks
(string of CIM LastBootUpTime UTC ticks, UTC second 2026-12-26T06:13:31Z),
vhdx (canonical local D drive ext4.vhdx path without extended prefix),
vhdxBytes (integer), vhdxWriteTicks (UTC ticks string), observedAt, independentReview
and incidentHeld true and proofs mapping each name below to its JSON pin.
Review age must stay below 120 seconds. All review, proof and permit files
must have these JSON booleans false explicitly:

    releaseAdmission priorCustodyInherited cleanExitProven oldAccessAuthorized serviceStart lockAuthority

Each <kind>.json has format sabalan-cold-proof/v1, kind, token, windowsBootTicks,
registration, independentReview true, observedAt no later than review and less
than 300 seconds old, sha256 of a distinct <kind>.evidence. Include all exact
positive booleans from the $checks table in post-reboot-guardian.ps1. Require
actual independent readback for each.

- stopped binds matching vhdx, vhdxBytes and vhdxWriteTicks. Prove trusted
  clock and Windows boot event, stopped status, exact account and registration,
  distro disk identity and custody, no prior competing launch since review.
- autostart covers the exact offline guest configuration with continuity to
  the reviewed disk, /etc/wsl.conf, fstab, boot commands, enabled units,
  sockets, timers, generators, startup scripts, container restart policies,
  integration, host tasks, services, mounts and delivery isolation. A previous
  process list, clean unmount or a free file handle is insufficient.
- overlap covers host-wide borrowers, mounts, open handles, competing work,
  previous controllers, pending claims and the fence against old execution.
- incident includes rollbackIndex and liveRecords matching the fixed hashes
  in the script, all three publications and journals, verified 64cb archival
  readback, preserved UNKNOWN and three SMS holds, lastDeadline 1798224560785,
  extensions 0 and independent expiry and no-extension evidence.
- ntfs.evidence is the independent NTFS owner's reviewed custody receipt
  or private index binding that receipt. Verify original allocation, volume,
  file and parent identities, metadata, ACL, continuity and absence of aliases
  or access. No inference from Linux inode arithmetic or size alone.
- capacity covers both reference-aware forecasts, protected recovery points,
  six local instances and headroom. It cannot grant operational admission.

## Two separate decisions

Use a dedicated persistent Windows PowerShell 7.4+ session outside the job
tree with no auto-restart. Default Preflight takes Token and ReviewPin only.
It checks the registration, disk metadata and availability of an exclusive
read handle on the distro VHDX without reading contents, attaching storage
or calling wsl.exe. It writes one private preflight.json. No service starts.
The exclusive probe is transient. External fencing must span the gap.

After independent review only, a separate authority supplies permit.json and
its external PermitPin. Require format sabalan-cold-permit/v1, action
ONE_FOREGROUND_GUARDIAN_ONLY, token, review pin, preflight pin, nonce,
issuedAt at or after preflight, independentReview and exclusiveStartFence
true and all negative flags above. Guardian mode additionally requires this
PermitPin. Preflight expires in 90 seconds, permit in 60. Recheck all proofs
and the cold boundary. A create-only guardian-intent.json consumes the attempt.
Never repeat it or replace evidence. The Windows mutex serializes this
observer only. It cannot block unrelated entry points.

Only this separately authorized mode starts the foreground wsl.exe with
isolated Python and the pinned guest bytes in argv. No guest file staging
before cold start. /run/sabalan-post-reboot-guardian is private and volatile.
Its observer checks visible processes, old paths, loop backing names,
deployment-generation lock identity and absence of holders at startup and
the first three exchanges. This is supplementary. The guest cannot attest
other distributions or host-wide aliases. A post-start failure may leave
the distro running. Do not terminate, take over or retry automatically.

Require three matching exchanges and independent readback of guest
guardian.json, current pulse and Windows guardian.json, exchange-1..3.json
and pulse. Compare the exact guest pulse hash, sequence, challenge, PID
births, boot and init namespaces. Preserve volatile evidence independently.
Monitor both pulses continuously, at most 12 seconds old. Block on mismatch,
suspend, hold.json, stale or missing pulse, new conflict or interruption.
The observer has no stop or lock authority. GUARDIAN_OBSERVED grants no
next stage. A separate operator and independent admission remain necessary.
