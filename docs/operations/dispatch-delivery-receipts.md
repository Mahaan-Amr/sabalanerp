# Activate dispatch delivery receipts

The environment variable `DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT` is optional. Set it to the approved activation instant in ISO 8601 format with a timezone, for example `2026-12-13T08:30:00+03:30`. A missing value keeps the legacy workflow available before activation. A future value schedules activation while the application and dispatch workers are running. The first reached cutoff is recorded in PostgreSQL. Later environment edits or removal leave the recorded cutoff in effect. Preserve the activation record with the dispatch data during backup and recovery.

At activation the old public invoice links and their queued messages retire. Existing buyer decisions remain in history. For internal and external drivers, the actual exit instant determines eligibility for the new receipt and admission check. The fixed public driver page is `/delivery-receipt`.

SMS.ir approved the five-parameter template below under the existing ID `269419` (`SMS_IR_DISPATCH_DELIVERY_RECEIPT_TEMPLATE_ID`). The ID did not change. Check that the sending worker supplies all five parameters. A code-only worker leaves the other placeholders visible to buyers. Rolling back to such a worker also requires a compatible code-only template.

The backend uses the existing `JWT_SECRET` to issue and validate codes. Set the SMS configuration before the planned activation when possible. An unavailable template or provider leaves the SMS available for follow-up after the exit has been committed.

```text
سنگبری سبلان
راننده: #DRIVER#
پلاک: #PLATE#
پروژه: #PROJECT#
فاکتور فروش: #INVOICENO#
کد تحویل: #CODE#
پس از دریافت بار، این کد را فقط به راننده فوق بدهید.
```

Initial sends and resends use the allocation snapshot and sales invoice bound to the exit. Missing fields use «ثبت نشده». A destination address is never substituted for a missing project name. Customer pickup and personal pickup retain their separate exit notices.
