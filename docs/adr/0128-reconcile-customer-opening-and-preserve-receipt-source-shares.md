---
status: accepted
---

# Reconcile customer openings and preserve receipt source shares

Issue #406 implements the customer-account decisions confirmed on 2026-10-14, extending ADR-0114 within ADR-0063's internal development boundary. No production authority transfers and no Sepidar records change.

An opening review owns a customer-specific basis date, confirmed total, evidence-backed lines, the reviewed snapshot, and posted-source matches. Only each line's unposted remainder creates an immutable opening item. A zero transfer persists its review without a zero voucher. Contracts and operational invoice records do not become financial postings merely through association. Subsequent attribution revisions retain evidence and change the shared read projection without modifying or reposting the original item.

Receipt components reuse the existing treasury transaction owner. Cash, bank, card and each cheque have independent identities within one confirmed parent command. Allocation uses the existing immutable settlement owner, with exactly one receipt component or independent credit item as its source. Compound commands commit all source shares together and retain a parent idempotency identity. Independent credits never fabricate cash receipts.

Receipt corrections append related posted adjustments. Selected consumption is reversed and any retained share reapplied in the same transaction. Cancellation reverses effective consumption; prior cash refunds must be resolved before reducing the source below them. Original debts reopen rather than being duplicated. Source, debt, customer, book, date, period and concurrent consumption limits remain governed by the existing ledger.

A linked cheque's bank deposit and bank outcome create instrument events and ledger postings together. Collection moves an asset without creating another customer receipt. Documented nonpayment invalidates only that instrument's unpaid amount and selected invalid consumption; collected amounts remain valid. Generic independent status transitions cannot bypass this coordination. Returned endorsed instruments remain distinct from bank nonpayment and retain the existing supply-chain owner; this work does not create a competing supplier-payables authority.

Allocatable credit and refundable cash are separate projections. Uncleared valid cheques can be allocated, but only collected unused amounts can be refunded. Independent documented credits can be refunded up to their remaining effective amount. Company bank fees create separate expense postings while preserving the gross customer receipt. Instrument receivables cannot be represented through standalone credit commands to evade cheque refund limits.

Historical sale recognition at or before a reviewed customer's basis is blocked, including unattributed openings. Old invoice identities remain historical even if control evidence is submitted later. A new sale on a historically reconciled contract requires a distinct approved financial record dated after the basis; exact already-posted command replay remains valid.

Legacy receipt resolution is an immutable, accountant-confirmed split of an existing economic receipt. It preserves the original receipt, corrections, allocation reversals and refunds, and maps all effective consumption and each refund explicitly to verified components. Only the asset classification is reposted; no second customer advance, revenue, tax or cash receipt is recognized. Original and correction movements remain in statements, while resolved components add zero receipt movements. Later source commands cannot precede the resolution date. Existing cheque events and posted asset movements determine carrying positions, including a separate collected bank share and pending instrument share; incomplete or contradictory positions fail closed. Cash refund attribution still requires evidenced collection at the original refund date.

Endorsement and recipient return reuse the supplier-payables application inside the customer command's transaction. Endorsement moves the instrument asset into the recipient's payable/advance; return restores custody and reopens the same supplier obligations. Neither changes customer credit or customer allocations. Re-endorsement preserves prior payment and custody history. Both the generic instrument-status path and generic supplier assignment/transition path reject bypasses for a linked customer receipt; coordinated vouchers cannot be reversed independently in the ledger.

## Single-cheque customer receipt

Issue #528 uses the existing cheque and treasury transaction identities for one confirmed customer receipt. Attaching a Treasury cheque uses its recorded handover date and face amount. The coordinated bank and endorsement commands retain their existing accounting rules and operate on the original receipt.

Receipt intake and existing-cheque lifecycle use independently scoped database checks. The migration grants execute on the two checks to the restricted runtime role. The checks require an exact serving release and both a verified checkpoint and a cheque admission decision bound to that checkpoint, deployment, release, and build. Lifecycle admission can remain open while intake is closed. Intake requires lifecycle admission. The application cannot write the decision.

Ordinary protected deployment supplies no cheque admission decision and leaves both scopes closed until the first activation. Once a release has published a lifecycle decision, its successor must carry a qualified lifecycle decision. A lifecycle-only release closes intake. Automatic rollback restores the original serving release identity with the verified checkpoint. Before activating the feature, the protected controller must verify a separate qualification for the exact build and rollback reader and record its digest and scoped decision on the deployment operation, separately from the verified checkpoint metadata. The grouped allocation admission from #454 grants neither cheque scope. Qualification includes populated migration and rollback, receipt and instrument identity, ledger evidence, and coordinated outcome handling after intake closure.
