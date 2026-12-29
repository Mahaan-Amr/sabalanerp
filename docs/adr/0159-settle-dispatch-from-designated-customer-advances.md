---
status: accepted
---

# Settle dispatched sales from explicitly designated customer advances

This decision describes the agreed target workflow. It preserves ADR-0138's non-posting invoice issuance. Exceptions to ADR-0076's manual allocation rule are limited to designated contract advances and the return offsets described below.

Apply these rules to ordinary and Partner sales. Under ADR-0105 the Partner is Sabalan's financial counterparty. Use Sabalan's internal sale to the Partner for amounts, including net return rates. Do not post against the Partner's retail customer.

Commercial finality and financial approval alone create no customer debt. Invoice issuance previews settlement and reserves the applicable designated amount. Guard-confirmed physical exit establishes the corresponding invoiced debt once and consumes the reservation against it. Existing financial evidence must be reconciled to prevent duplicate recognition.

Undirected receipts remain free until an accountant chooses a destination. An accountant may release or redirect unused designated value for the same customer. Final contract closure automatically releases any surplus to free customer credit with traceable history.

Cancellation releases the remaining unused advance. A reduction in contract value releases only the unused excess. Preserve source identity and eligibility restrictions on released amounts.

A valid deferred cheque can settle an invoice before collection. Show settlement by cheque and track the outstanding instrument separately. When the original instrument is accounted for and its obligation fully replaced by linked money, cheques or both, preserve the original invoice settlement and the replacement chain without counting another settlement.

## Settlement rules

For each trip, one vehicle exit corresponds to one active invoice and vice versa. This replaces ADR-0138's multi-vehicle invoice assumption for the target workflow. There is no partial settlement by vehicle within an invoice. One invoice may contain several contracts. Apply each contract's designated funds only to its own lines unless an accountant explicitly transfers unused value.

When assigning an advance, warn if the resulting unused designated balance exceeds the value of goods still awaiting exit. Show the difference without blocking the assignment or automatically moving it to free credit. Neither the original contract value nor the remaining goods value caps designation. Available source balances still apply. The separate release rule for a subsequent downward contract amendment remains in force.

By default reserve the maximum eligible amount against the invoice, cash before cheques. An accountant may change the amount and source order before exit. Reuse reserved funds only after adjusting or cancelling the reservation and recalculating the invoice settlement preview. A later receipt can settle selected outstanding invoices in individually specified amounts.

At first posting, supplement an automatic reservation from eligible advances designated to that contract between issuance and physical exit. Preserve existing reservations and apply only the uncovered amount of that contract’s invoice share. An accountant’s manual plan, including a zero reservation, remains binding. A later designation, release or correction cannot supply funds retroactively. Keep the supplemental reservation and its source order in the same audited transaction as consumption.

An invoice reduction restores excess consumption to the original sources for that contract with correction history. A bounced cheque without replacement leaves the historical invoice settlement intact and creates a separate obligation for the unpaid exposure, counted once.

On full dishonour, reverse the unused cheque credit and record only the portion already consumed as an overdue obligation. Preserve the full instrument history. For a cheque of 500 with 200 consumed, remove 300 of unused credit and record 200 overdue.

### Correcting a posted trip

Retain the original invoice, PDF, buyer evidence and commercial posting. Administrative void alone does not release consumed funds. When a replacement changes the amount, or a verified dispatch correction is posted, compute the difference against the latest posted amount by contract using the frozen price and original tax rule. Link the difference voucher to the original commercial invoice, exit, reason, actor and correction. The same correction cannot be posted a second time on reissue.

Apply a reduction to outstanding debt first. Unwind excess from later allocations first and then in reverse reservation order. Preserve the exact source and unaffected destinations. Restore designated consumption to its original contract and release restored credit if the contract is closed. Keep other released funds free. A new charge remains payable until an explicit allocation. Reject corrections conflicting with a closed period, dependent return or a consumed cheque linked to a separate obligation. The original financial effect survives a failed replacement.

## Cheque obligations and customer identity

Before maturity, a customer may replace a cheque with multiple cheques and cash together. Record the disposition of the original instrument. Partial payments reduce the open obligation by the applied amount only. For a cheque endorsed to a supplier, accept linked replacement receipts but keep the original instrument open until its disposition with the supplier is resolved. Count the exposure once.

Record a third-party payer separately from the customer whose account receives the payment. Moving existing free credit between customers requires the customer's request, supporting evidence, manager approval and linked history on both accounts.

## Customer account summary

Show separate amounts with drill-down history for finalized contracts, goods awaiting exit, dispatch invoices, outstanding invoice debt, designated advances, free credit, uncollected cheques, overdue or bounced obligations, net account balance, total receipts and active reservations. These measures overlap and must not be summed to calculate the net balance.

## Accountant workflow and authority

The customer file and the standalone customer receipts page share one intake workflow. A single receipt may include multiple bank transfers, cheques, POS payments and cash components, each with its own identity and history. The accountant may save the receipt and stop or continue directly to allocation.

Present available sources alongside finalized contracts, outstanding dispatch invoices and prior obligations. Allow multiple sources and destinations, suggest source shares and allow edits before confirmation. Trace every amount from receipt to destination and back, including intermediate contract designations, invoice consumption and unused balances. Use tomans, Persian numerals and Jalali dates in operational forms while retaining exact whole rials internally.

Authorized accountants can record receipts, allocate, release unused amounts and transfer between the same customer's contracts. Reversal of consumed allocations and cancellation of confirmed receipts require an accounting manager. Cross-customer transfers retain the manager approval and evidence requirements above. Preserve the actor and history of every action.

## Sales return valuation

The existing project return quantity rule in ADR-0147 is outside this change. No new manager approval step is introduced for exceeding the reference line's remaining quantity.

The warehouse records the physical return. After consulting the salesperson, Accounting may split the returned quantity of one product across several original contracts. Value each share at its original net selling rate after discount. Related services may be included or excluded. Apply the return against the corresponding outstanding debt first. This target rule replaces the shared negotiated product rate in the project return workflow, including the pricing assumption in ADR-0146 on project returns.

Only accepted healthy quantities generate automatic credit. Record damaged quantities separately. Accounting selects each eligible service independently at its original net contract rate. For an invoice settled with an uncollected cheque, credit the customer and leave the cheque unchanged.

An equal-value exchange during the same visit records both warehouse movements without a new financial transaction. When the replacement is delayed, complete the full return process and issue a new sales invoice. A return may leave the contract fulfilled or reopen a delivery obligation. The financial credit alone does not determine which outcome applies.

After consulting the salesperson, Accounting may split a returned quantity between final return and redelivery. Only the redelivery quantity reopens the original contract's delivery balance. Use the original contract rate for redelivery unless a new agreement is recorded. After applying the return to the corresponding debt, automatically designate the residual redelivery credit as an advance for that contract. Only the residual final-return share becomes free credit.

For each corresponding debt, consume final-return credit before redelivery credit. For example, against 50 of debt, 60 of final return and 40 of redelivery leave 10 free and 40 designated. Correct a confirmed return only with accounting manager approval, reversing its previous financial effects and recording the corrected version with linked history.

## Historical reconciliation

Sepidar remains the accounting authority and Sabalan is auxiliary. Review and approve customer openings independently under ADR-0128 and ADR-0146. Discrepancies require documented accountant review before confirming the balance. Per-customer review does not transfer accounting authority.

Keep historical receipts with unverified usage unavailable for spending pending review. For partially dispatched contracts, reconcile evidenced prior settlements and designate only the proven unused advance without reposting existing effects. Preserve each cheque's actual status and event history. A verified historical debt lacking invoice detail can be an independent opening debit available for subsequent settlement.

## Confirmed boundary cases (60–64)

Each trip may depart independently once its own Accounting acceptance, invoice and all other controls are complete. This supersedes the cross-driver wait in ADR-0138. External Sepidar references remain on the loading.

Preserve a valid past departure under ADR-0149 even when no valid invoice exists. Place it in Accounting review and recognize once after invoice reconciliation. Never silently reclaim released funds.

On partial dishonour reduce free credit first, then unreserved designated value, then reservations. Refresh affected invoice previews. Only the uncovered consumed amount becomes overdue. For a cheque of 500 with 200 consumed, 200 reserved and 100 free, dishonour of 250 leaves 50 reserved and no overdue.

Return credit from settlement by an uncleared cheque remains allocatable. Refund cash only up to proven collection or confirmed cash replacement, without reusing backing.

If all 10 healthy metres are for redelivery but only 8 have evidenced exits, credit all 10 and reopen 8. Hold the remaining 2 for reconciliation. Keep residual redelivery credit designated to the contract.

## Operational acceptance for the eleven measures and mixed allocation

At the reporting date count each economic receipt once through its effective components. Drill from total receipts to the receipt and components and from active reservations to their source, contract and invoice. Reservation, release, designation and consumption never increase receipts. The net comes from the ledger.

Use the effective receipt event for ordinary cheques and the opening event for imported opening cheques. For a legacy instrument without a receipt event, use the creation cutoff and any available event history. If an ordinary contract changed after the cutoff and its earlier commercial terms cannot be verified, omit its allocation preview and mark the finalized and awaiting-exit totals as requiring review. Preserve traceable rows for other contracts. A missing historical amount must never be treated as zero.

Use the same allocation screen for partial or complete settlement of prior financial obligations, including cheque obligations. Show references, before and after balances, editable source shares and the link to the original instrument. Do not reopen an invoice settled with that instrument.

Enter, display and confirm operational amounts in tomans with Persian digits and dates in the Jalali calendar. Keep API and ledger values in exact whole rials. A draft restored after an uncertain command must round-trip ۱۲۳٫۴ tomans as 1234 rials exactly once.

With one receipt of 500 tomans, designate 200, apply 150 to an invoice and 100 to a prior obligation of 300 in one command. Replay must leave 50 free and 200 outstanding on the obligation. Reserve 80 of the designation and verify independent totals of 500 and 80. Consumption or release returns reservations to zero with receipts still at 500.

## Customer statement amendment (#567)

Recognize a verified departure at its commercial total once. Missing tax configuration leaves fiscal evidence pending without inventing a rate or exemption. Preserve the document identity for reconciliation. Prior departures require explicit individual or batch posting with independent outcomes. Consume only matching contract reservations.

The statement includes balance movements only. Keep neutral allocations and releases in history. Corrections post the difference against the current voucher and preserve the original. Active dependent credit notes prevent repricing. A physical return requires a confirmed financial document to change the balance. Show confirmed credits and reversals against the original sale and keep cash refunds separate.

See the [accountant walkthrough](../operations/customer-statement-fa.md).
