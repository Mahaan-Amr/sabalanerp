# People, duties and attendance

Search [Human Resources and Leave](../../CONTEXT.md#human-resources-and-leave) for `Employment Relationship`, `Employment Assignment` and `Personnel Schedule Override`.

## Identity and hiring

Keep a stable person across employment periods ([ADR-0016](../adr/0016-separate-personnel-from-employment-periods.md)). HR owns Personnel writes ([ADR-0021](../adr/0021-canonical-hr-personnel-write-model.md)). Coordinate name corrections with the linked User where one exists ([ADR-0134](../adr/0134-coordinate-personnel-and-linked-user-identity-corrections.md)). Keep organizational hierarchy, Job, Position and assignments distinct ([ADR-0015](../adr/0015-typed-organizational-unit-hierarchy.md)). Apply lifecycle checks ([ADR-0026](../adr/0026-use-lifecycle-safe-crud-for-phase-2-hr.md)). Resolve all live dependencies before deleting a foundation record and retain the version behind a reused code ([ADR-0055](../adr/0055-use-governed-deletion-and-versioned-reusable-hr-foundation-codes.md)). Cancel future assignments or end current ones with a reason. Preserve historical voids and issue no new ones ([ADR-0056](../adr/0056-retire-new-employment-assignment-voids.md)).

Follow the backend's derived hiring stage and blockers ([ADR-0029](../adr/0029-derive-guided-hiring-lifecycle-on-the-backend.md)). Check effective action permissions at each transition.

| Stage | Owner and required evidence |
| --- | --- |
| Application | Candidate enters through /apply with mobile and Application OTP ([ADR-0028](../adr/0028-use-fixed-applicant-entry-with-mobile-otp.md)). Retain SMS attempts ([ADR-0052](../adr/0052-model-candidate-sms-delivery-as-an-attempt-ledger.md)). HR separates reusable profile, Application responses and confidential assessments ([ADR-0020](../adr/0020-split-recruitment-form-by-purpose-and-confidentiality.md)). |
| Clearance | HR resolves identity conflicts before linking. A National Code match alone cannot merge records ([ADR-0049](../adr/0049-reconcile-candidate-personnel-identity-before-linking.md)). Company Management selects a versioned assessment plan including an explicit none option. Require valid results for selected assessments ([ADR-0038](../adr/0038-use-versioned-formal-assessment-plans-as-hiring-gates.md)). |
| Offer | Management owns the compensation version. One authorized Payroll verifier reviews or returns it under [ADR-0045](../adr/0045-use-one-payroll-verification-for-applicant-compensation.md). Candidate decides. When portal completion is unavailable, the assigned authorized HR processor records an audited offline decision on the approved offer ([ADR-0030](../adr/0030-allow-audited-offline-offer-decisions-by-hr-processor.md)). |
| Custody and conversion | Finance tracks each accepted collateral line in its versioned bundle ([ADR-0053](../adr/0053-version-collateral-requirements-as-ordered-bundles.md)). Keep custody and verification distinct, including the narrowly authorized audited second action in [ADR-0051](../adr/0051-allow-audited-managerial-collateral-self-verification.md). HR uses Hire Conversion for routine creation. Keep exceptional registration explicit ([ADR-0027](../adr/0027-require-hire-conversion-for-routine-personnel-creation.md)). |
| Start | HR submits signed paper versions for Accounting review with limited evidence ([ADR-0050](../adr/0050-review-paper-employment-contracts-in-accounting-duties.md)). Derive preparation from contract, Payroll participation and insurance enrollment. Retire manual preparation tasks ([ADR-0048](../adr/0048-retire-manual-start-preparation-tasks.md)). |

New seven-level evaluations use a versioned Job profile and optional Position addendum tied to the assignment and fixed six-month period ([ADR-0059](../adr/0059-use-job-scoped-seven-level-personnel-performance-evaluation.md)). Keep earlier unit-based KPI results in their original context ([ADR-0057](../adr/0057-use-simple-kpi-based-personnel-performance-evaluation.md)).

## Who decides?

| Surface | Authority |
| --- | --- |
| Notification | Read or read-all updates visibility. Account-security resolution needs an explicit decision ([ADR-0034](../adr/0034-require-explicit-security-notification-resolution.md)). |
| Personal area and support | Keep inbox, reporter requests, handler tasks and managed queues separate ([ADR-0035](../adr/0035-separate-personal-notification-and-support-task-surfaces.md)). |
| HR work | Workspace access supports viewing. Check specific effective action and prerequisites before deciding ([ADR-0037](../adr/0037-authorize-hr-work-through-workspace-and-action-permissions.md)). |
| Shared decision | Eligible users see the same duty. First valid committed decision completes it for all. Execution and custody stay individually attributable ([ADR-0046](../adr/0046-use-workspace-scoped-shared-duty-decisions.md)). Respect more specific separation rules such as [managerial dispatch](dispatch.md). |

## From schedule to payment

| Owner | Responsibility |
| --- | --- |
| HR | Own leave and expected schedules ([ADR-0014](../adr/0014-hr-owns-leave-security-consumes-consequences.md), [ADR-0017](../adr/0017-hr-owns-work-schedules-security-owns-rota.md)). Supervisor proposes, HR prepares, separate authorized reviewer approves ([ADR-0032](../adr/0032-require-separated-work-schedule-preparation-and-approval.md)). Anchor rotations, version permanent changes, use non-overlapping temporary overrides and freeze finalized attendance references ([ADR-0018](../adr/0018-versioned-anchored-schedules-preserve-attendance.md)). |
| Guard | Maintain the published annual rota with explicit exceptions ([ADR-0004](../adr/0004-security-shift-baseline-and-exceptions.md)). Preserve raw punches, occurrence-time identity and manual corrections separately ([ADR-0132](../adr/0132-preserve-device-attendance-evidence-and-guard-reconciliation.md)). |
| Supervisor | Decide whether extra presence was authorized work. HR can correct classification. Only approved overtime reaches Payroll ([ADR-0019](../adr/0019-overtime-approval-separates-attendance-from-payroll.md)). |
| Payroll and Accounting | Payroll calculates and approves effective-dated immutable detail ([ADR-0022](../adr/0022-use-effective-dated-immutable-payroll.md)). Accounting posts the approved summary and reconciles payment confidentially. Use supplemental or reversal corrections ([ADR-0023](../adr/0023-separate-payroll-calculation-from-accounting-settlement.md), [ADR-0089](../adr/0089-post-approved-payroll-summaries-with-confidential-reconciliation.md)). Consult [ADR-0025](../adr/0025-cut-over-payroll-with-controlled-legacy-break-glass.md) only for payroll cutover and legacy exception access. |

Use corrected live occurrence time only with a clock sample within two minutes and uncertainty at most ±15 seconds. The buffered outage exception permits original device time when valid receipt evidence shows both raw and estimated times precede that window. Never back-apply the new offset ([ADR-0133](../adr/0133-preserve-source-time-when-compensating-attendance-terminal-clocks.md)).

For device-managed staff start a new Tehran calendar day with entry when no valid same-day boundary precedes it. Keep overnight Guard manual attendance separate ([ADR-0137](../adr/0137-scope-device-personnel-movements-to-tehran-calendar-days.md)). Known, valid, ordered movements can count directly. Refer conflicts for review. Exclude only entitled rest overlap from required time. Leave from 12:30 to 14:30 overlapping 13:00 to 14:00 rest consumes one hour ([ADR-0135](../adr/0135-use-effective-dated-assigned-rest-windows-for-attendance.md)).

## Sensitive records

Distinguish reversible archive from Admin-only irreversible erasure and verify the specific application or Personnel scope ([ADR-0033](../adr/0033-separate-archival-from-irreversible-hr-erasure.md)). Keep enrolled images encrypted with audited access ([ADR-0061](../adr/0061-retain-encrypted-fingerprint-capture-images.md)). Enroll two distinct accepted live captures atomically within five minutes for the same actor, Personnel, workstation and attempt ([ADR-0127](../adr/0127-accept-biometric-fingers-before-final-enrollment.md)).
