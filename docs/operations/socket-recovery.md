# Realtime recovery during protected Maintenance

The durable inbox and authorized personnel reads remain authoritative. A socket
hint can arrive twice, arrive late or be suppressed when authorization changes.
It carries no instruction to repeat a business command.

## Browser and server contract

* Keep each tab on its compiled producer identity (`__sabalan_build`) on
  WebSocket, polling and reconnect. Retained polling-only tabs keep their
  behavior until a normal reload. Never force a reload over an open form.
* Share one Socket.IO connection per tab and session generation. Each attempt
  presents the browser's current cookie and expected user. Only the server
  authenticates the session. A blocked tab stops reconnecting until its owner
  resumes. A new login replaces the old connection even for the same owner.
* Route Engine.IO v4 through `/socket.io/` with the maintenance include,
  HTTP/1.1 upgrade and the same backend for polling and upgrade. Keep the
  proxy timeout above the heartbeat interval plus timeout. Do not route a
  polling session across different processes.
* During Maintenance close public admission first. The backend stops new work,
  drains writes, HTTP, recovery and worker tasks, then waits for realtime
  authorization reads before closing Socket.IO and the database. A disconnect,
  503 or elapsed timer proves no completion. Require the protected controller's
  drain evidence before advancing. Follow the [operator procedure](protected-maintenance-next-update.md)
  for checkpoint, rollback and reopening.
* Transport failures, rejected namespace connections and server disconnects
  use one jittered backoff capped at 30 seconds. On connect, reconcile inbox
  and personnel through authorized reads. Visible views retain periodic and
  focus catch-up even while connected. Preserve dirty edits through same-owner
  reauthentication and defer replacement while editing. Respect confirmed
  permission loss. Never resend writes from this path.

## Evidence and diagnosis

For the active and supported builds distinguish HTTP 101 and the Engine.IO
open packet from Socket.IO namespace admission. An unauthenticated namespace
must be rejected. With an authorized session observe a naturally occurring
notification or personnel invalidation and its successful authorized read.
Keep cookies, identifiers, packet bodies and personal data out of reports.
If the session is unavailable, record authenticated delivery as unverified.
Check the worker's ordinary monitoring cycles for recurrence of
`PERFORMANCE_MAINTENANCE_FAILED` after the combined release.

## Passive browser observation for a separately authorized private run

The [observer](../../deploy/scripts/observe-notification-recovery.mjs) takes a
Playwright Page in an already authorized context. Use one fresh, blank page
per identified browser build, without request interception, service workers,
trace capture or HTTP recording. Supply the actual same-origin ERP origin and
the compiled build ID from the independently verified artifact. Attach before
the first navigation to `/dashboard/personal/notifications`. Keep that page
visible and untouched through both changes. A full navigation after the first,
changed account or session, or mismatched producer invalidates observation.

| Caller action | Observation boundary |
| --- | --- |
| `const watch = observeNotificationRecovery(page, { origin, buildId })` | Starts baseline before navigation |
| `await watch.snapshot()` | Save the baseline once connected and both reads finish |
| `watch.begin('promotion')` | Start a new window at the independently observed promotion boundary |
| `await watch.snapshot()` | Save promotion observations before starting return |
| `watch.begin('return')` | Start a new window at the independently observed return boundary |
| `await watch.snapshot()` | Save return observations |
| `await watch.stop()` | Always detach in the caller's finally block |

Bound the caller's wait and preserve incomplete snapshots. Each window needs
a fresh Engine.IO open and default namespace acceptance on that connection.
Event numbers give local order within one observer. Check `previousClose`
against the prior snapshot and current `open` for direct disconnect evidence.
A null value leaves disconnect unverified. Compare `namespace` with
both GET start and finish numbers. `readsObserved` requires successful scoped
badge and first inbox page responses after acceptance. `hintReadsObserved`
also requires fresh reads after a natural notification. A periodic read can
coincide with a hint. These observations cannot establish causation, rendered
content, delivery completeness, HTTP 101, backend slot, drain or admission.
Keep separate protected route and artifact receipts for both boundaries.
No new handshake, an unidentified legacy build, or a polling-to-WebSocket
upgrade without observed namespace acceptance leaves coverage unverified.
Never force a disconnect, send a notification or replay a write for evidence.

### Check the three snapshots offline

Import `validateNotificationRecovery` from the same module and call
`validateNotificationRecovery([baseline, promotion, returned])` on the saved
snapshots in capture order. Use the same observer throughout. Start each
transition window **before** the old socket closes and independently correlate
the new handshake with the actual routing change. A late start loses evidence.

The validator requires one observer ID and browser build, a fresh WebSocket
creation, Engine.IO open, namespace acceptance and distinct successful badge
and inbox reads in each window. For promotion and return it also requires
the previous snapshot's WebSocket to close during the new window before the
next WebSocket is created. Namespace disconnect packets alone do not count.
Both reads must also be observed after a received notification in each of
these two windows. A read begun after the hint can satisfy both requirements.
Polling remains diagnostic only. Older snapshots lacking connection and
observer references are incomplete.

`status: "incomplete"` lists gaps in `missing`. Preserve them without filling
in inferred events. `status: "sequence-observed"` describes local event order
only. The random observer ID does not authenticate a receipt. Verify the
server, routing boundary, browser artifact, session identity and natural
origin of any hint independently. The validator always returns
`serverVerified: false`, `identityVerified: false` and `admission: false`.

The browser bounds each notification list, metadata and badge GET and both
session probes on that path to 30 seconds per request. The shared session
probe also precedes other API operations. A stalled probe fails before the
command is sent. Only later read hints can refresh the inbox. A timeout is
never evidence that work on the server has finished.

## Historical hold

The 23 December 2026 archive records **256 UNKNOWN** outcomes. Its independent
copy was read back on 24 December with SHA-256
`e1875e1da244df8b3e746133adb3a0c454e861c32678485344c6f9234b92e39a`.
The manifest denies retry, replay and release admission. Retirement remains
unproven. Absence from the live journal cannot establish drain, success or
failure. Keep the original evidence and independent copy immutable, along
with all incident holds. Never repopulate the journal, delete records or
infer outcomes from later successful connections. Investigate individual
operations against original receipts and durable business history. Record
any later determination separately with links to the original evidence.
