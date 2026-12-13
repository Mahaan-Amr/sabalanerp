# Activate dispatch delivery receipts

The environment variable `DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT` is optional. Set it to the approved activation instant in ISO 8601 format with a timezone, for example `2026-12-13T08:30:00+03:30`. A missing value keeps the legacy workflow available before activation. A future value schedules activation while the application and dispatch workers are running. The first reached cutoff is recorded in PostgreSQL. Later environment edits or removal leave the recorded cutoff in effect. Preserve the activation record with the dispatch data during backup and recovery.

At activation the old public invoice links and their queued messages retire. Existing buyer decisions remain in history. For internal and external drivers, the actual exit instant determines eligibility for the new receipt and admission check. The fixed public driver page is `/delivery-receipt`.

For live buyer SMS, configure `SMS_IR_DISPATCH_DELIVERY_RECEIPT_TEMPLATE_ID` with the approved SMS.ir template ID. The template takes one parameter named `CODE` and sends the delivery code. The backend uses the existing `JWT_SECRET` to issue and validate codes. Set the SMS configuration before the planned activation when possible. An unavailable template or provider leaves the SMS available for follow-up after the exit has been committed.
