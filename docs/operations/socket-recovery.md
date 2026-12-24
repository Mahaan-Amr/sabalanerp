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
