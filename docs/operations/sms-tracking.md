# SMS delivery and release handoff

This branch is based on the running source c7cc8358. Its migration and backend changes require a separate protected release after reconciliation with the serving branch. Do not copy its files into a frozen Blue or Green, change a running worker, or reuse another build's qualification. Follow [developer handoff](developer-release-handoff.md) and [protected maintenance](protected-maintenance-next-update.md).

## Before switching versions

* Review queued buyer, delivery receipt, cancellation and hiring work under the deployment lock. Preserve incident holds and ambiguous outcomes. Stop old workers through the protected owner before migration. Check for unresolved delivery before any rollback to a version that lacks the cutoff.
* The additive migration records the database clock once. The new workers do not process queue entries created at or before that instant. Keep the activation row unchanged across restarts. Never move a timestamp, reset a status, reconstruct a send from a report, or backfill pending sends.
* Pre-activation queued hiring invitations remain on hold. HR can check the original invitation and provider evidence. If unresolved, preserve it for review. Where a new invitation is needed, use the authorized fresh invitation process only after resolving the earlier case. Do not clear the queued marker to make retry available.
* The approved manual exit template is 342946. Set SMS_IR_DISPATCH_EXIT_MANUAL_RETRY_TEMPLATE_ID to 342946 in the protected release environment. The backend maps the known legacy typo to this value. This does not enable any new resend command. The retired invoice template 488762 must not be used to replay old invoices.
* The existing application database role needs SELECT on the activation table and SELECT, INSERT and UPDATE on the delivery table. Validate runtime permissions and the exact migration ledger through protected release checks. Keep a single owner of background work. Hold release if ownership or data integrity cannot be established.

## Operations

Production gateway calls reserve an attempt before submission. The delivery ledger retains a recipient suffix, template ID, timestamps, state, provider ID and status codes. It contains no SMS body or OTP. Existing business evidence is unchanged. Administrator history is available through authenticated GET /api/notifications/admin/sms-deliveries. Pass nextCursor as the cursor query parameter to read the next 50 entries. This endpoint cannot send or retry.

ACCEPTED means the provider assigned an ID. Only a positive delivery report marks DELIVERED. UNDELIVERED is a negative delivery report. REJECTED includes blocked invalid submissions. Treat UNKNOWN or stale SUBMITTING as unresolved and check the provider. Never send on the strength of a missing report. A failed tracking write after a successful submission must preserve the original result. Reporting stops after a day. Hiring retains its existing five-minute reporting schedule.

Active admins receive in-app alerts grouped by template and cause in fixed 15-minute windows. If the notification store itself is unavailable, inspect SMS_ADMIN_ALERT_FAILED in application logs. No SMS is used to report another SMS failure.

Automatic attempts for new retryable work are limited to five including the initial attempt. Delays are one, two, four and eight minutes, subject to expiry and ownership. Never use these waits to infer that a delivery failed. Existing one-shot and uncertain-delivery protections take precedence.
