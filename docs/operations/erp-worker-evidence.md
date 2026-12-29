# Worker evidence during API coexistence and return

This is an observation contract for the protected operator. It grants no
switch, delivery, deployment or rollback authority. Follow the
[protected procedure](protected-maintenance-next-update.md).

Keep the same standalone worker throughout an API-only change in either
direction. Bind each observation to the host, container, immutable image,
database identity and time. Compare the native ACTIVE claim bytes by SHA-256
and the shared control lock device and inode before, during and after the
change. Verify the holder and inventory independently on the host. A second
coordination mount can have a different lock with the same pathname.

Production processes with this change emit JSON `backend_worker_state` events.

| Runtime | Expected listening observation |
| --- | --- |
| Existing standalone with this instrumentation | `schedulerStarted=true`, controlLock matching the shared FD9, workerClaimSha256 matching the ACTIVE claim |
| Each erp-api | `schedulerStarted=false`, controlLock null, workerClaimSha256 pinned to that same worker via ERP_API_WORKER_SHA256 |

An API's own native lock does not confer scheduler ownership. The worker hash
on its drain event identifies its configured pin. Independently re-read the
worker claim. A drained event records local completion after shutdown and
`schedulerStarted` describes startup history. Neither event certifies fleet
uniqueness, terminal SQL closure or provider delivery. Older images emit no
such event. Never infer a clean drain from silence or replace the retained
worker to obtain telemetry.

Compare the existing same-release observer's `heldBuyerSms` count **and**
SHA-256 over the three UNKNOWN intents and matching alerts against the
reviewed pin. Preserve the original rows and alerts. The existing
`erp_release_operator.py` review binds the database and backend image too.
Any change requires separate reconciliation. Keep the delivery clearance
checks at the protected quiet boundary. Never requeue unknown attempts to
make the comparison pass.

If the worker itself must change, stop the API-only procedure. Require the
protected maintenance gates, including native descendant and database
closure, checkpoint readback and immutable rollback. A database restore
cannot undo a provider submission.
