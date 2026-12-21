# Project return exchanges

[ADR-0159](../adr/0159-settle-dispatch-from-designated-customer-advances.md) governs both paths. A warehouse exchange and a financial return are mutually exclusive for a case.

## Same visit

1. Receive the goods against the open Guard visit. Accounting saves the exact sales references, services and seller consultation for every healthy item. Leave redelivery at zero. Do not issue a return PDF, register a Sepidar reference or post a credit for this exchange.
2. On the Logistics receipt, select the replacement inventory for each line. Confirm the products, quantities and lot identities before Guard closes the visit. The receipt is already the inbound movement. The exchange creates the corresponding outbound inventory event without a sale, ledger voucher, customer credit or advance.
3. Reopen the receipt after a lost response. The two event identifiers are shown together. Retrying the identical command against the same case returns the same result even after exit. A changed command conflicts.

The server checks accepted project-return lots at the Sabalan warehouse. Identical goods use the same product, configuration, dimensions, unit, quantity and sales terms. For different goods the entire available replacement lot must have an independently posted valuation matching the original share total in whole rials for the same financial party. An equal amount typed by an operator is insufficient. The system excludes unproven stock, incompatible valuation layers, damaged cases, moved or reserved intake and insufficient free replacement stock. Split substitutions across several outgoing lots for one item require separate review. Stock dependencies continue to block edits and reversals.

## Later shipment

Accounting records redelivery by sales share during the full return workflow. A different rate requires the new agreement reference and the all-in net price per delivery unit. Enter tomans with Persian digits. For example, ۱۲۳٫۴ is stored as 1234 rials. This agreement never changes the original return credit or writes a new approved sales price.

Only evidenced exits reopen delivery. After posting, create the next loading against the original contract or Partner lineage. Finalization assigns available redelivery evidence oldest first and checks the approved sale against the original all-in rate or the documented agreement. A mismatch requires resolution in the approved pricing workflow. It cannot be bypassed by typing an amount during loading. The ordinary Accounting acceptance, new dispatch invoice, reservation and Guard exit controls still apply.

The return history shows the linked loading and new invoice number. Released allocations free their claims. An active dependent allocation blocks reversal of the return. Pending reconciliation quantities have no claim on a loading.
