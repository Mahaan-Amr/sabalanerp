# Customer account measures (#566)

[ADR-0159](../adr/0159-settle-dispatch-from-designated-customer-advances.md) defines the eleven overlapping amounts. Use **تحلیل** for the current authorized account. In **ریزگردش**, **تاریخ گزارش و شاخص‌ها** selects the snapshot, including the posting cutoff. The optional **از تاریخ** and **تا تاریخ** limit the statement by document date. They preserve the prior balance. A backdated document posted after the snapshot remains absent. The snapshot date is printed separately from the statement period.

| Measure | Detail |
| --- | --- |
| Finalized | Commercially final contract value, using internal partner amounts where applicable |
| Awaiting exit | Contract value prorated over outstanding goods. Unverified quantities require review |
| Invoiced | Posted sale and signed dispatch corrections |
| Outstanding | Remaining invoice receivables including correction debits |
| Designated | Signed contract advance movements including reserved amounts |
| Free | Spendable balance of each receipt and independent credit after restrictions |
| Uncollected | Incoming cheque face less collection, dishonour and replacement, excluding cancellations |
| Overdue | Remaining past-due debits and bounced obligations, counted once each |
| Net | Posted customer receivable and advance control lines, debit less credit |
| Receipts | Effective components grouped by receipt. Historical parent rows remain in the statement. Cheque components exclude unpaid or replaced principal even if consumed |
| Reserved | Signed reservation changes including release and consumption, with original source, designation, contract and dispatch invoice |

Amounts are exact signed rial strings in the API and Excel. The interface displays tomans and Jalali dates. A missing control account leaves net unknown. Compare the statement closing with the period ledger closing and investigate differences before relying on either amount. The Excel sheets **شاخص‌ها** and **گردش شاخص‌ها** contain the snapshot and additive detail per measure. Never sum across measures.

The report uses the same contract eligibility and prices as the allocation preview. The cutoff filters contract creation, shipments and financial events. It does not reconstruct superseded mutable contract terms.
