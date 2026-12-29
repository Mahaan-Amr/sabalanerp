# Blue-Green phase one engineering handoff

The integration branch combines application and operator changes. It must take
the protected baseline review path. Do not select this combined tree as the
frontend-only Green for the existing Blue. No route returned by the source
classifier authorizes a deployment.

## Source and operating boundaries

* The reference Blue is f0957f63. The original notification-only Green
  e18dd457 still qualifies for private review against that Blue. It lacks
  later browser lifecycle changes. Build a distinct Green from the reviewed
  baseline and recheck the exact application and operator trees before any
  qualification. Never transfer an older artifact approval.
* Integrated work includes the private catalog checks (81b00725), the
  browser and socket observer (616e4df0), transport retirement (b6a66e1e)
  and private API preparation (859891ca). Historical pins, hosts and fixtures
  do not apply to a new run. The post-reboot proposal remains a draft.
  Keep both incident holds. Do not start or reconstruct either environment
  from this branch.
* A retained browser keeps its API after code rollback. One standalone
  process owns delivery. A versioned API cannot take the worker lock.
  Interrupted requests with an unknown outcome must never be resubmitted
  automatically. Read the authorized inbox after reconnect.
* Database schema and migration changes stay on protected Maintenance.
  Even an optional column requires independent evidence for old and new
  readers, old and new writers, lock bounds and return with current rows
  before any future change in policy. Never restore over acknowledged writes.
  This phase changes no Prisma schema or migration.

## Offline checks

With project dependencies installed, run from the backend directory.

~~~sh
node --import tsx --test src/services/__tests__/runtimeStartup.test.ts src/services/__tests__/scopedRecoveryBackground.test.ts ../frontend/src/lib/notificationCatchup.test.ts
node --test ../tests/deployment-storage/erp-blue-green-candidate.test.mjs ../tests/deployment-storage/erp-blue-green-routing.test.mjs ../tests/deployment-storage/browser-release-routing.test.mjs ../tests/online-deployment/api-release-routing.test.mjs ../tests/deployment-storage/erp-api-carrier.test.mjs ../tests/deployment-storage/erp-edge-native-qualification.test.mjs
~~~

Run npm run architecture:check and npm run design-system:check at the repository
root. The classifier test creates a temporary Git repository. The evidence
tests use in-memory fixtures. These checks do not contact production.

## Before live use

Follow [the shared handoff](blue-green-shared-handoff.md) and
[the native operator procedure](native-erp-operator.md). Separate synthetic
UI and paired API runs must demonstrate the exact promotion, lost acknowledgement
reconciliation, authorized socket reads, contract creation and cancellation,
one delivery attempt and a Blue readback preserving the new write. An upgrade
and unread count alone cannot show that an event missed during disconnect was
recovered. Verify that scenario separately in the same authenticated session.
Recheck worker and recovery ownership, storage on both hosts and independent
checkpoint verification. Obtain separate online admission under ADR-0157.
