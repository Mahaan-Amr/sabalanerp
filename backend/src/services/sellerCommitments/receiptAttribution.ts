import { Prisma } from '@prisma/client';

// Accounting opening reviews can supply or clear an item's contract long after the receipt.
// Match the latest review by its immutable item and line identities, including financial-record-only links.
export const openingAttribution = Prisma.sql`
  LEFT JOIN accounting_customer_opening_reviews review ON review."profileId" = item."profileId"
  LEFT JOIN LATERAL (
    SELECT link->>'lineKey' AS key FROM jsonb_array_elements(review.evidence->'itemLinks') link
    WHERE link->>'itemId' = item.id LIMIT 1
  ) opening ON true
  LEFT JOIN LATERAL (
    SELECT id, "contractId", "financialRecordId" FROM accounting_customer_opening_attributions
    WHERE "openingReviewId" = review.id AND "lineKey" = opening.key ORDER BY sequence DESC LIMIT 1
  ) attribution ON true
  LEFT JOIN LATERAL (
    SELECT line->>'financialRecordId' AS id FROM jsonb_array_elements(review.evidence->'review'->'lines') line
    WHERE line->>'key' = opening.key LIMIT 1
  ) initial_record ON true
  LEFT JOIN accounting_financial_records record ON record.id =
    CASE WHEN attribution.id IS NULL THEN initial_record.id ELSE attribution."financialRecordId" END
`;
export const attributedContract = Prisma.sql`CASE WHEN attribution.id IS NULL THEN COALESCE(item."contractId", record."contractId")
  ELSE COALESCE(attribution."contractId", record."contractId") END`;

export const resolvedComponent = Prisma.sql`(receipt."sourceType" = 'CUSTOMER_RECEIPT_RESOLUTION' AND EXISTS (
          SELECT 1 FROM accounting_customer_receipt_resolutions r
          JOIN accounting_treasury_transactions parent ON parent.id = r."receiptId"
          JOIN accounting_ledger_vouchers resolved ON resolved.id = r.evidence->>'ledgerVoucherId' AND resolved.status = 'POSTED'
          WHERE r."receiptId" = receipt."sourceParentId" AND parent."postedVoucherId" = voucher.id
            AND (parent."sourceType" <> 'CUSTOMER_PAYMENT_STATUS' OR EXISTS (
              SELECT 1 FROM accounting_payment_statuses live WHERE live.id = parent."sourceId" AND live.status <> 'REVERSED'
            ))
            AND parent."occurredAt" = receipt."occurredAt" AND parent."profileId" = receipt."profileId"
            AND r."commandHash" = receipt."sourceHash" AND resolved."sourceType" = receipt."sourceType"
            AND resolved."sourceHash" = r."commandHash" AND resolved."sourceId" = r."idempotencyKey" AND r."idempotencyKey" = receipt."receiptGroupId"
            AND starts_with(receipt."sourceId", r."idempotencyKey" || ':')
            AND r.evidence->'children' @> jsonb_build_array(jsonb_build_object('id', receipt.id,
              'key', substr(receipt."sourceId", length(r."idempotencyKey") + 2)))
            AND r.evidence->'parts' @> jsonb_build_array(jsonb_build_object(
              'key', substr(receipt."sourceId", length(r."idempotencyKey") + 2), 'kind', receipt."componentKind",
              'amountRials', receipt."amountRials"::text, 'financialAccountId', receipt."financialAccountId"))
        ))`;

export const receiptVoucherIdentity = Prisma.sql`voucher."sourceType" = receipt."sourceType"
  AND voucher."sourceId" = receipt."sourceId" AND voucher."sourceHash" = receipt."sourceHash"`;

export const compoundReceiptComponent = Prisma.sql`(receipt."sourceType" = 'CUSTOMER_ACCOUNT_RECEIPT' AND receipt."receiptGroupId" IS NOT NULL
  AND starts_with(receipt."sourceId", receipt."receiptGroupId" || ':') AND voucher."sourcePayload"->>'profileId' = receipt."profileId"
  AND voucher."sourcePayload"->'parts' @> jsonb_build_array(jsonb_build_object(
    'key', substr(receipt."sourceId", length(receipt."receiptGroupId") + 2), 'kind', receipt."componentKind",
    'amountRials', receipt."amountRials"::text, 'financialAccountId', receipt."financialAccountId")))`;

export const confirmedBankReceipt = Prisma.sql`EXISTS (
  SELECT 1 FROM accounting_bank_reconciliation_matches m
  JOIN accounting_bank_statement_lines bank ON bank.id = m."bankStatementLineId"
  WHERE m."treasuryTransactionId" = receipt.id AND m.status = 'CONFIRMED' AND bank.direction = 'INBOUND'
    AND bank."financialAccountId" = receipt."financialAccountId" AND bank."amountRials" = receipt."amountRials"
)`;
