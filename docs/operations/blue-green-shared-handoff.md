# Shared Maintenance and ERP edge handoff

This is a source comparison for the release owner. It confers no authority to deploy,
change a host, replay a controller invocation or switch public traffic.

## What belongs in the shared baseline

The comparison uses Blue-Green at `317a64f3`, the private Maintenance controller at
`ff8e9a30` and published main at `b1ad5204`. Check the actual published successor and
serving release again at handoff. None of these references establishes a running version.

* The shared changes include the Prisma schema and the attendance reader diagnostics
  migration. Use protected Maintenance. Do not treat this change as a UI-only pair.
  Complete the shared release and obtain the release owner's handoff before any edge work.
* The independent branch carries the exact `browser-release-proxy.mjs` from that main
  revision and its reader cases. It does not import the personnel, socket client, schema
  or other business changes. Keep those from the shared branch when integrating.
* Compare the mounted proxy, common edge, socket proxy and retirement channel to the
  reviewed operator and stage. Requalify the resulting source and immutable images.
  A copied proxy file cannot update a running edge.

## Controller boundaries

| Component | Shared requirement | Remains private to Maintenance |
| --- | --- | --- |
| `erp_native_release.py` | Compare the enrolled PostgreSQL identity with a fresh observation. Accept only the exact short pin or the entire fresh sample. Match the live database name, OID and system identifier inside the rollback image query. Keep the bootstrap-scoped approval paths. | Historical database exchanges, exception lineage, command grants, delivery transfer and operation-specific proofs. An OID mismatch blocks the normal edge path. |
| `deploy.sh` | Explicitly select `RELEASE` for the ordinary release gate invocation. Preserve separate unchanged, rollback and recovery modes. | The private entry point, migration sequence, ingress namespace and controlled restore. |
| `native_postgres.py` and `same-release-host.py` | Keep each approved observation SQL and its exact digest together. Verify the installed observer and its complete authority before any transition. | The earlier rollback reports, recovery enrollment and observer installation receipts. Never transplant a digest to bless a different query. |
| Worker and delivery | Keep one original standalone worker. Require the exact three held SMS and exclusions throughout. API-only carriers cannot take worker ownership. | A different worker or database requires fresh protected transfer evidence. Never recreate a missing receipt or mark uncertain delivery complete. |

Static merge-tree comparisons against both references were conflict-free. This does not
qualify a combined controller. Do not merge the private controller wholesale. Preserve its
original source, archives, holds and recovery points.

## Routing and restart contract

Only ERP requests without a build selector use the current API for the exact readiness,
health and authenticated reader request shapes in the shared proxy. The token format is
a routing condition. The backend authenticates the terminal. Forward the body once to
the selected API, including empty heartbeats. Keep explicit browser identities on their
published owners across promotion and return. Never retry an uncertain POST on the other
slot. Retain the original journal entry until completion is proven.

The shared client owns cookie authentication, expected-user checks, reconnect backoff
and authorized catch-up. Preserve `__sabalan_build` across polling and upgrade. The
edge initiates 1012 only for an eligible expired connection under its original fence.
Unknown work stays held. Follow the shared release's realtime recovery procedure and the
[native operator contract](native-erp-operator.md).

## Outstanding admission evidence

The last handoff describes a direct fleet and archived edge. Re-observe both hosts,
the terminal ledger, no active lease or recovery hold, the current ARMED pin, actual
images, migration ledger and delivery owner. Protect the two independently verified
recovery points and all retained clients. A direct fleet must first undergo separately
authorized same-image adoption. The current v1 refresh preflight expects an enrolled
edge with the original frontend and a verified `frontend-green` carrier. A bare adopted
edge is insufficient. Do not invent a carrier, reuse an archived publication or relax
the fleet check. Require the fresh checkpoint and independent readback, compatible
pair and current-write return evidence, separate online admission and the reviewed
automatic return decision before any switch.
