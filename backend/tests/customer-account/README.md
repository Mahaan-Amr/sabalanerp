# Customer account acceptance checks for #459

Use installed root, frontend and backend dependencies, built shared packages, the generated Prisma client and Chrome. Run from the repository root with `ACCOUNTING_LEDGER_TEST_DATABASE_URL` set to the existing local Compose PostgreSQL URL for the `sabalanerp` database. In a linked worktree, set `SABALAN_LOCAL_REPOSITORY_ROOT` to the checkout that owns the existing project and verify Compose there.

```powershell
npm run docker:local:ps
if ($LASTEXITCODE) { throw 'Check the local Compose project' }
Set-Location backend
node --import tsx --test --test-concurrency=1 tests/customer-account/forms.test.cjs tests/customer-account/indicators.test.cjs tests/customer-account/partner.test.cjs tests/customer-account/cheque.test.cjs tests/customer-account/previous.test.cjs src/services/__tests__/tripReservation.integration.test.ts
```

Each file owns a separate migrated database via the repository concurrency harness. Keep Node's default process isolation. The test router binds a random loopback port, checks the current database, creates an authoritative session, and uses the real auth and ledger endpoints. The browser runs in Persian with Tehran time, fixed to ۱۴۰۵/۰۷/۱۸ for the synthetic fiscal period. Each request marked as lost is either aborted before delivery for cancellation or forwarded and committed before its response is discarded.

## Evidence on integrated source d73465ca

- **Forms** exercised bank, mixed bank and card, cash, cheque, correction, refund, set balance, debit, credit, opening and partial cheque settlement. The single payment and each mixed component round-tripped ۱۲۳٫۴ tomans as 1234 rials. Total receipts were 3702 rials. The separate fee voucher balanced at 4 rials. A 2468-rial cheque split into 1234 collected and 1234 unpaid. Identical retries kept each original request key.
- **Allocation** split 500 tomans into 200 designated, 150 settled on an invoice, 100 applied to a 300 obligation and 50 free. The single-receipt case used a verified opening debit. The other case established an actual dishonoured cheque and verified its original 300 settlement and instrument link after the new payment. Both left 200 outstanding. Cancellation rejected delayed delivery. Recovery and replay kept the same allocation identifiers.
- **Analytics** showed 11 measures. Gross receipts stayed at 500 tomans while reservations moved from 0 to 80 and back to 0 on void. The drill-downs matched the receipt, source movement, contract and invoice. The party ledger stayed unchanged at −500 rials. A reversal required manager access and replay restored the same balances once.
- **Retained form** loads the earlier TypeScript component sources from Git on the first navigation. The default revision is 317eeb26. Override `CUSTOMER_ACCOUNT_PREDECESSOR` with a compatible commit if needed. The candidate recovered the old command after reload with 1234 rials applied and 266 still due on the invoice.
- **Concurrency** covered competing intents sharing only a receipt, credit or debt and concurrent posts with the same key or a legacy writer. The successful group applied 734 and 500 rials with two vouchers. The remaining net was −200 rials. Wrong period, posting rule, foreign receipt, excessive credit and changed payload failed without additional posting. The repeat-trip service test also passed with a bounded wait for host and database clocks.

## Historical and Partner regressions

The Partner browser case selects the internal account from the Persian list, follows the issued profile link and designates ۱۲۳٫۴ tomans of a seeded ۱۵۰ toman receipt. After reload, check the internal sale ID, the single 1234-rial movement and the remaining 266 rials. The retail contract must stay out of the account.

For the report cutoff, run `customerCheckReplacement.integration.test.ts` and `customerAdvance.integration.test.ts` under `backend/src/services/__tests__` with the same isolated database harness. The first verifies the 5000-rial uncollected instrument in the workspace and Excel detail using the effective receipt date. The second verifies that both contract measures require review when the contract was edited after the cutoff, while a current preview still supports designation.

## Scope

These are authenticated component and HTTP checks on synthetic ordinary customer and Partner data. They exercise application permissions with the local fixture database owner. The harness supplies Next navigation, the component host, CSS module loading and a placeholder dispatch PDF. The predecessor check uses current dependencies and CSS. Only the two-contract field validation uses a synthetic reservation preview. Separate tests cover Partner exits, mixed returns, repeated opening reviews and production-role behavior. These checks do not certify the full Next application, deployed browser assets, production roles, login UI, ingress or deployment readiness.
