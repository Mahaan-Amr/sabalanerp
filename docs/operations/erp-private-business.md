# Private sales contract rollback witness

The [business adapter](../../deploy/scripts/erp-private-business.mjs) qualifies one synthetic change under the [private expansion controller](erp-data-qualification.md). Run only under its existing isolation, review, ownership and checkpoint requirements. No production admission follows from this witness.

## Candidate fixture

Use [the inert candidate patch](../../tests/deployment-storage/erp-private-sale.patch) only in an authorized synthetic candidate checkout based on the exact serving commit. The serving build must already include the private cancellation gateway. Check the patch with `git apply --check tests/deployment-storage/erp-private-sale.patch`. Its three changes are the entire intended candidate diff. Review both commit IDs under the v2 exclusive worker handoff. Generate the candidate Prisma client as part of that build. The patch itself does not install a migration in this tree.

The migration adds nullable TEXT column `sales_contracts.privateQualificationMarker`. Its exact SQL digest is required with or without one terminal LF. The candidate sales route validates private HTTP ownership and copies a random synthetic note into that column within the creation transaction. The original detail endpoint returns the new field on green. Blue only needs the original fields. The controller checks the full persisted row on both sides of rollback.

## Inputs and sequence

Use a fresh disposable database seeded with the same synthetic actor, customer, department, project and products as [the edge sales witness](../../deploy/scripts/erp-edge-native-business.mjs). Supply its reviewed contract JSON as the parsed `business.fixture` object, credentials for road-native privately, and a fresh `business.providerCustody` Map separate from native process custody. The isolated test role also needs permission to insert a synthetic confirmation and read cancellation notices and attempts. Both HTTP containers need the same private contract PDF storage and the candidate needs a working PDF renderer.

1. The [provider controller](../../deploy/scripts/erp-private-provider.mjs) starts a separate test listener at 127.0.0.1 port 9 in each verified worker namespace. Only the green worker may submit one matching cancellation. The listener accepts a fixed test header and synthetic payload, retains its own randomly assigned message ID, and has no forwarding capability.
2. Green acquires a draft lease and creates one contract using the authenticated API. A pinned transaction inserts only the prerequisite verified confirmation, conditional on the newly created synthetic row and marker. This bypasses OTP interaction for fixture setup. OTP delivery is outside this test.
3. Green cancels through the API. Read-only polling waits up to two minutes between bounded database operations for one sent notice. Green generates the original PDF once. Further observations fetch its fixed storage path directly through each slot. They never call the generating endpoint again.
4. The receipt covers the original contract projection, delivered notice and attempt, provider receipt and PDF bytes. The controller compares these after switching back and after the returned worker drains. The listener protocol checks all three final receipt lists again at shutdown. A missing, extra or changed effect holds the run.

Each provider observation, HTTP exchange (including login) and business transaction requires fresh checks before and after the operation. The controller checks the selector, active HTTP and worker evidence, original lease and checkpoint. After the returned worker drains, its verified terminal record replaces live worker evidence for final readback. Each confirmation or delivery transaction locks the matching live deployment operation in its current phase. After the final blue observation the controller verifies the marker and full stored row digest again.

Retain both custody maps on failure. Never retry a write, start a replacement provider or restore earlier data to resolve uncertainty. Reconcile under the original lease. The focused Node tests simulate HTTP, PostgreSQL and process streams. They cannot establish actual network isolation, schema compatibility, shared storage durability or worker execution.
