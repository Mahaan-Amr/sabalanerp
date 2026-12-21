# Dispatch invoices by trip

Under ADR-0159 the queue turn identifies a trip, even when the same vehicle returns. Each trip can contain several contracts for one counterparty. Issuance creates an independently numbered, immutable PDF. It does not create financial records, receivables, charges, exit authorizations, or changes to the commercial contract lifecycle.

## Owning sources

| Printed value / rule | Authoritative source |
| --- | --- |
| Included rows and drivers | Latest `LogisticsAllocationRevision` for the selected queue turn, its frozen lines and admission snapshot |
| Readiness | Current trip revision sealed, candidate accepted, waybill issued or already exited, no unfinished correction |
| Ordinary quantities, gross, discount and net | `readBoundPricedAllocation`, which verifies priced-event hashes, row attribution and the global row ledger sequence |
| Ordinary price validity | `assessBoundAllocationPricingFreshness`, verified approved pricing version/row hashes, and its source financial record's current approval/status |
| Ordinary descriptions, dimensions and operations | The approved financial record's frozen contract snapshot, checked against the approval's source snapshot hash; saved longitudinal dimensions use the existing print normalization |
| Ordinary contract and project references | Approved pricing `sourceEvidence`, with frozen allocation metadata as fallback |
| Partner prices and counterparty | Official Sabalan-to-Partner preparation and financial approval, through the existing Partner priced-allocation reader; never the retail customer contract |
| Partner technical facts | `projectPartnerInternalContent` against the exact immutable Case revision bound to the allocation; its existing allowlist excludes retail amounts |
| Post-exit changes | Posted `DispatchStatementAdjustment` or `SalesInvoiceCorrection` snapshots whose hashes and owner identities verify, after the owning correction workflow; no recomputation from current catalog prices |
| Downloaded PDF | Current layout from the issued snapshot, or stored original bytes when already current; the original bytes and hash remain available for audit. Void and invalid historical views are visibly marked. |

All arithmetic on quantities and stored money uses decimal strings. Currency conversion is presentation only. The displayed all-in rate divides the approved shipped gross amount by the exact loaded quantity; services already included in that amount are not charged again. Driver summaries group quantities only within the same saved unit.

New ordinary allocation revisions freeze the same approved-price evidence before sealing even on the pre-cutover waybill-only path, without enabling the separate shipment-statement feature or changing its issuance gate. An already sealed historical loading with no priced binding is not silently repriced: it remains blocked with an evidence error and needs the owning audited correction/reconciliation route.

When the optional statement-artifact flow is inactive, the existing authorized correction-posting transaction freezes invoice-only monetary correction evidence with the same approved pricing calculator. Both consumers and subsequent allocations read one merged, hash-verified row ledger, counting a correction once. This does not issue a statement artifact or enable the optional statement workflow.

## Authorization and history

Accounting dispatch managers issue and void. Authorized Accounting dispatch viewers and Logistics loading viewers read/download. Partner-profile users cannot inherit access to price-bearing internal documents through residual workspace permissions. Partner Case authorization remains an additional boundary. Routes are mounted under their workspace's existing authentication and feature middleware, and mutation authority is evaluated again in the committing transaction.

The database enforces one unvoided invoice per queue turn, globally unique never-reused numbers, immutable source/file evidence, and complete void metadata. Request replay returns the same invoice; repeated downloads do not allocate numbers. Voiding and downloads append lifecycle audit events. Files are not published under a public static URL.

Physical Guard exit and retrospective outage registration require the current trip invoice **in addition to** all existing driver, vehicle, waybill and authorization checks. Retrospective registration also verifies that invoice issuance preceded the actual departure time. A voided or stale invoice cannot release the corresponding trip. Sepidar references remain on the loading.

A null queue turn preserves the original whole-loading scope and evidence. An active legacy invoice excludes new invoices on that loading. After void, each trip replacing a legacy multi-trip invoice links to it through `splitFromId`. Ordinary replacements continue to use `replacesId`. The original number and historical prints remain available.

## Reservation before departure

An issued trip holds designated sources without posting or settling a debt. The Accounting reservation action uses the same management and Partner Case authorization as issuance. It shows current and proposed amounts per contract, and prints source history separately from the immutable invoice PDF. Edit the cap in tomans, move a source up, or set a contract to zero to cancel its reservation. An exact retry returns the saved result. A changed preview requires a fresh read.

The immutable allocation line key resolves each contract, or the internal sale record for a Partner. Cumulative rounding preserves the printed whole-rial total. Positive and negative reserved deltas reference both the original advance and the invoice. Their sum is a subset of unused designated funds. Void or posted correction releases only the outstanding reservation. A post-exit replacement never reserves released money automatically.

Run `node --import tsx --test src/services/__tests__/reservationPlan.test.ts` from the backend. The isolated `tripReservation.integration.test.ts` requires the existing local Compose service and `ACCOUNTING_LEDGER_TEST_DATABASE_URL`. It covers a returning vehicle, two contracts, bank and cheque shares, concurrent edits, retries and cancellation.

## Verification

Run from `backend/`:

```sh
npx tsx src/utils/__tests__/printTemplateOperationalDocuments.test.ts
npx tsx src/services/__tests__/allocationPricingReadModel.test.ts
```

For the rollback-only database test, first verify `docker compose -f docker-compose.local.yml ps` from the repository root. Set `DATABASE_URL` explicitly to the existing `sabalanerp-local` database at `127.0.0.1:55432`, then run:

```sh
npx tsx src/services/__tests__/salesDispatchInvoice.integration.test.ts
```

The integration harness owns and closes its temporary client, rolls back all fixture rows, and intercepts number allocation so it never consumes the application's real invoice sequence. Browser interaction tests are in `tests/design-system-e2e/sales-dispatch-invoices.spec.ts`; their workflow fixtures are mocked and are separate evidence from the real database test.
