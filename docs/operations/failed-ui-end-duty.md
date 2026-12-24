# End of duty for the failed 9a9b UI rehearsal

This is a separate, optional prerequisite to [transport retirement](ui-private-transport-retirement.md)
and [failed UI custody](failed-ui-custody.md). It grants no authority. The only outcome in scope
is `FAILED_UI_RETURNED_BLUE` on the original boot and generation. No successful witness,
qualified release, API admission, new generation, transport retirement, shutdown or detach
can be inferred. No other generation can use the helper.

## Order and trust boundary

* Wait strictly past `2026-12-25T18:49:20.785Z` on the independently verified clocks,
  including PostgreSQL. Recheck extensions. Finish the failure investigation, verified
  automatic return to Blue, checkpoint writes, independent readback and authorized drain.
  Preserve every hold. Any unresolved duty or pending work blocks this procedure.
* Maintain one independently enforced exclusion window through detach. Require healthy
  PostgreSQL alone and clean stops for every other container. Both 539172 and 539206
  must already be absent. The helper does not drain services.
* Independently verify the reviewed Git blob of `deploy/scripts/failed_ui_end_duty.py`
  before loading it. The original closure module must match
  `5307498ec7c3e1731a49082b848e8e18ef7f1824e86df1175e45bed21a4d7512`.
  Only its inspection functions are used. Keep its original private review inputs under
  `failed-closure-review`. Preserve originals and allocate the evidence window before
  collecting the time-limited failure observations.
* The private working directory is `end-duty-review` under
  `/srv/sabalanerp-qa/ui-9a9bac9b5b2740488a7a0c3dcd03832f`. Use the reviewed absolute
  helper path, isolated Python with bytecode writes disabled, root in the outer QA
  namespaces and private, root-owned directories 0700. Files must be regular 0400,
  single-link, canonical on device 8:112. Keep raw records private. Use exact SHA-256
  of bytes including any LF, duplicate-free JSON, epoch milliseconds and 64 lowercase
  hex digits for pins and random nonces.
* Interface in argument order is `inspect | end-duty`, `anchor | holder`, independent
  request or decision digest respectively. Supply the digest via an independently
  authenticated approval channel. Local hashes alone cannot establish who reviewed
  the decision. There is no approval generator or arbitrary process selector.
* Finish `anchor` (418646) first. Keep 155881 FD9 until a separately reviewed `holder`
  decision after verified anchor exit. Preserve 143730 FD4, 142890 FD11 and 144156
  FD5 throughout. The launcher and daemon must independently retain the namespaces.
  Never signal a relay, supervisor, child, escrow process or namespace keeper elsewhere.

## Private evidence for each stage

Names below are prefixed with the stage and a hyphen and end in `.json`. The exact
field checks are in `run`, `process` and `review`. No inputs may be overwritten.

1. `state` uses `failed-ui-pre-duty/v1` with stage and the failed closure incident
   fields, including all eight observations, original failure, index, journal and
   publication evidence. Require `fd9Closed=false`, deploymentLockInode 401362 and
   runtimeLockInode 528372. It is not a later closure receipt. `postgres` uses
   `failed-ui-postgres/v1` with the closure inventory, rows, edgeBinds and independent
   observation. The helper rechecks the 556 ledger, four protected operations,
   109/7/1 seals, terminal history, expiry, no recovery work and no other sessions.
2. `custodians` maps anchor and holder for the first stage, then only holder with
   identical fields. Each contains pid, birth, parent, command, parentCommand, comm,
   source and fds. Hash raw NUL-delimited command lines, the holder script and the
   anchor's raw fourth argument. Key fds by decimal strings. Each value contains
   integer dev and inode, literal link text and info (digest of raw fdinfo).
   Parent relay identity, namespaces, exact pause state, task count, absence of
   children, signal masks and every descriptor must match the pinned operator.
3. `request` uses `failed-ui-end-duty-request/v1` with stage, target PID, generation,
   boot, operatorSha256, state, postgres, custodians, issuedAt, deadline, nonce,
   signalAuthorized and releaseAdmission both false. previous is null for anchor
   and the digest of the actual anchor completed.json for holder. Maximum lifetime
   is 15 minutes. Observe the stage after expiry of client support and before issuance.
4. Inspection requires the decision file to be absent. Independently retain the exact
   private stdout JSON line as `inspection`. Review both stable observations, duty
   and references. No signal is authorized by inspection. A later `decision` uses
   `failed-ui-end-duty/v1` with action `END_ANCHOR_ONLY` or `END_HOLDER_ONLY`,
   pid, signal `SIGTERM`, the request digest, inspectionRecord digest, matching
   inspection and challenge from that record, a distinct nonce and a fresh window
   within the request. Bind the same previous, state, postgres, custodians, generation,
   boot and operatorSha256, plus engineId, custody, freeze, closureOperator and all
   explicit positive and negative decisions checked by `review`. Only holder may
   authorize FD9 release.
5. The decision pins `localSix`, `capacity`, `recoveryPoints`, `drain` and `accounting`.
   Use `end-duty-<key>/v1`, generation, boot, stage, target, observedAt, independent
   review, holds preserved, releaseAdmission false and evidence arrays of distinct
   {name, sha256} records in this directory. Capacity, recovery points and drain each
   need at least two underlying records. Drain also binds state and postgres.

## Independent accounting is mandatory

Both lock files must remain original empty root-owned single-link 0600 files on
7:2. Runtime inode 528372 must have zero owners, mappings and locks. Deployment
inode 401362 must have exactly the original exclusive flock and 155881 FD9 until
holder exit, then none. No release by reopening the file or moving the description.

The helper enumerates visible tasks, descriptors, mappings and kernel locks.
A process listing, fdinfo, lock list or socket queue count alone cannot establish
zero outstanding references. Require independently reviewed, complete evidence
from a kernel reference census or gapless continuous provenance since original
open, with an enforceable fence through exit. Cover all file tables and namespaces,
queued SCM_RIGHTS including unreachable sockets and transfers in flight, registered
io_uring files, other kernel pins and pending handoffs. If such evidence does not
exist or a capture has gaps, **stop before authorization**. The helper cannot
establish completeness of external kernel observations itself.

The accounting sources map pins six distinct stage files named lock, descriptors,
queues, kernel, fence and namespaces. The queues, kernel and fence records use
`end-duty-<name>/v1` with independently pinned underlying evidence and matching
method, custodians, boot, generation, stage, observedAt and coverage through the
decision deadline. See `review` for required coverage flags and exact zero counters.
Use new accounting for holder after anchor exit.

## One attempt

Revalidation precedes an exclusive `end-duty-<stage>-once` directory and synced
intent. Only the exact retained pidfd can receive one TERM. Require pidfd readiness,
process disappearance and fresh postchecks. Independently review completed.json
and both lock paths after each action. Any existing attempt, missing outcome,
unexpected change or hold blocks replay. Preserve the complete attempt even across
a crash. No escalation or replacement receipt. Include both review packages and
all outputs in the retained external evidence. Later transport and closure still
require their own fresh observations and independent decisions.

## Returned file description on 9a9b

The alternate case is limited to this original boot, holder, source, namespace
and deployment file. Include returnedOFD in the holder record, decision and
accounting. All three pin the same independently reviewed fd9-returned.json.
Accounting must also affirm noProcLockRow. The normal case still requires the
original PID in both lock views. Mixing the two views is forbidden.

Use format failed-ui-returned-ofd/v1, boot, generation, holder [155881,2872890,9],
device "7:2", inode 401362, mountId 1386, comparison "KCMP_FILE", fdinfo equal
to the SHA-256 of the raw fd9-info file
b43038f29c81762cbe329d295b2bc2f2e01273f6210fc3135a85afc51ed745a0,
releaseAdmission false and independently verify historicalBooleanReceipts,
independentReview, sameFD9, borrowerExited, noReopen and continuityVerified.
The history object maps the three exact private copies to the RETURN_HISTORY
digests. Preserve originals at their initial locations.

* fd9-owner.json is synthetic/fd9/owner.json.
* fd9-post-adoption.json is the original post-adoption-observation.json from
  runtime-resume-7762d8bd/adopt-once-a4a703b8 with primaryFD9Restored true.
* fd9-record-ui-two-return.json is the original record-ui-two-return.json
  from post-adoption-a4a703b8 with sameFD9 true.

These two Boolean results record the operator's earlier equality comparison.
No separate numeric receipt exists. Do not construct one or borrow the file.
The raw fdinfo must still have position 0, flags 02500002, mount 1386, inode
401362 and exactly one FLOCK ADVISORY WRITE 0 07:02:401362 0 EOF at index 1.
Neither lock may have any entry in /proc/locks in this case. Validate mount
and file identity inside the daemon namespace. The original owner and earlier
comparison do not establish current exclusivity.

Independent reference accounting can be scoped to the two specified lock
objects and any references or transfers affecting these custodians and their
namespace duty. All possible holders and transfer paths for them must be
covered across namespaces. Unrelated socket contents and unrelated file
identities are unnecessary. Retain the separate generation lock checks.
See failed-ui-custody.md for the required engineMembers snapshot.
