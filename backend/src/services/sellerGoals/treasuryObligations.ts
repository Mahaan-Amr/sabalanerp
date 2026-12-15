import { refundReversalEvidence } from './refundReversalEvidence';
import { Prisma } from '@prisma/client';
import { CommitmentDecimal } from '../sellerCommitments/money';
import { resolvedComponent } from '../sellerCommitments/receiptAttribution';
import type { CommitmentEvidenceContext } from '../sellerCommitments/types';

type PostedObligation = {id: string; contractId: string; dueAt: Date; due: Prisma.Decimal};

// A voucher reversed later still supported the historical claim at this cutoff.
const effectiveVoucher = (voucher: Prisma.Sql, cutoff: Date) => Prisma.sql`
  ${voucher}."documentDate" < ${cutoff} AND (${voucher}.status = 'POSTED'
  OR (${voucher}.status = 'REVERSED' AND EXISTS (
    SELECT 1 FROM accounting_ledger_vouchers reversal WHERE reversal."reversalOfId" = ${voucher}.id
      AND reversal.status = 'POSTED' AND reversal."documentDate" >= ${cutoff}
  )))`;

export async function postedCommercialObligations({db, month}: CommitmentEvidenceContext, contractIds: string[]) {
  if (!contractIds.length) return [];
  return db.$queryRaw<PostedObligation[]>`
    SELECT item.id, invoice."contractId", item."dueAt", item."originalRials" AS due
    FROM accounting_customer_open_items item
    JOIN accounting_commercial_customer_invoices invoice ON invoice.id = item."invoiceId"
      AND invoice."contractId" = item."contractId" AND invoice."profileId" = item."profileId"
      AND invoice."dueAt" = item."dueAt" AND invoice."grossRials" = item."originalRials"
    JOIN accounting_ledger_vouchers voucher ON voucher.id = invoice."ledgerVoucherId" AND voucher."sourceType" = 'CONTROL_TRANSFER'
      AND voucher."sourceId" = invoice."controlEvidenceId" AND voucher."sourceVersion" = invoice."controlEvidenceVersion"
      AND voucher."sourcePayload"->>'contractId' = item."contractId"
    WHERE item."sourceKind" = 'SALE' AND item.kind = 'RECEIVABLE' AND invoice.status = 'POSTED'
      AND invoice."referenceInvoiceId" IS NULL AND item."contractId" = ANY(${contractIds}::text[])
      AND item."dueAt" >= ${month.start} AND item."dueAt" < ${month.end}
      AND ${effectiveVoucher(Prisma.sql`voucher`, month.end)}`;
}

type Share = {
  receiptId: string; openItemId: string; amount: Prisma.Decimal; collected: Prisma.Decimal | null; legacySourceId: string | null;
};

export async function currentTreasuryShares({db, month}: CommitmentEvidenceContext, obligations: PostedObligation[]) {
  const byOpenItem = new Map<string, Prisma.Decimal>();
  const sharedLegacySources: string[] = [];
  if (!obligations.length) return {byOpenItem, sharedLegacySources};
  const ids = new Set(obligations.map(item => item.id));
  const rows = await db.$queryRaw<Share[]>`
    WITH candidates AS (
      SELECT DISTINCT allocation."treasuryTransactionId" AS "receiptId"
      FROM accounting_settlement_allocation_lines line
      JOIN accounting_settlement_allocations allocation ON allocation.id = line."allocationId"
      WHERE line."openItemId" = ANY(${[...ids]}::text[]) AND allocation."treasuryTransactionId" IS NOT NULL
    ), active_lines AS (
      SELECT allocation."treasuryTransactionId" AS "receiptId", line."openItemId", item."profileId",
        SUM(line."amountRials") AS amount
      FROM accounting_settlement_allocation_lines line
      JOIN accounting_customer_open_items item ON item.id = line."openItemId"
      JOIN accounting_settlement_allocations allocation ON allocation.id = line."allocationId"
      JOIN candidates ON candidates."receiptId" = allocation."treasuryTransactionId"
      JOIN accounting_ledger_vouchers link ON link.id = allocation."ledgerVoucherId"
        AND link."sourceType" = 'SETTLEMENT_ALLOCATION' AND link."sourceId" = allocation."idempotencyKey"
        AND link."sourcePayload"->>'treasuryTransactionId' = allocation."treasuryTransactionId"
        AND link."sourcePayload"->'allocations' @> jsonb_build_array(jsonb_build_object(
          'openItemId', line."openItemId", 'amountRials', line."amountRials"::text))
      LEFT JOIN accounting_settlement_allocations undo ON undo.id = allocation."reversedById" AND undo."reversesId" = allocation.id
      LEFT JOIN accounting_ledger_vouchers undo_voucher ON undo_voucher.id = undo."ledgerVoucherId"
      WHERE allocation."reversesId" IS NULL AND allocation."creditItemId" IS NULL
        AND allocation."treasuryTransactionId" IS NOT NULL AND ${effectiveVoucher(Prisma.sql`link`, month.end)}
        AND (allocation."reversedById" IS NULL OR (undo.id IS NOT NULL AND undo_voucher.status = 'POSTED'
          AND undo_voucher."documentDate" >= ${month.end}))
      GROUP BY allocation."treasuryTransactionId", line."openItemId", item."profileId"
    )
    SELECT receipt.id AS "receiptId", line."openItemId", line.amount,
      CASE WHEN checks.valid IS NOT TRUE OR source.valid IS NOT TRUE OR refund.invalid THEN NULL ELSE
        GREATEST(0, CASE WHEN instrument.id IS NULL THEN receipt."amountRials" + corrections.delta
          ELSE LEAST(receipt."amountRials" + corrections.delta, checks.collected) END - refund.amount) END AS collected,
      CASE WHEN receipt."sourceType" = 'CUSTOMER_PAYMENT_STATUS' THEN receipt."sourceId"
        WHEN parent."sourceType" = 'CUSTOMER_PAYMENT_STATUS' THEN parent."sourceId" END AS "legacySourceId"
    FROM candidates
    JOIN active_lines line ON line."receiptId" = candidates."receiptId"
    JOIN accounting_treasury_transactions receipt ON receipt.id = line."receiptId"
    LEFT JOIN accounting_treasury_transactions parent ON parent.id = receipt."sourceParentId"
    LEFT JOIN accounting_ledger_vouchers voucher ON voucher.id = receipt."postedVoucherId"
    LEFT JOIN accounting_check_instruments instrument ON instrument.id = receipt."checkInstrumentId"
    CROSS JOIN LATERAL (SELECT (
      receipt.kind = 'CUSTOMER_RECEIPT' AND receipt.direction = 'INBOUND' AND receipt."occurredAt" < ${month.end}
      AND receipt."profileId" = line."profileId"
      AND voucher.id IS NOT NULL AND ${effectiveVoucher(Prisma.sql`voucher`, month.end)}
      AND NOT EXISTS (SELECT 1 FROM accounting_customer_receipt_resolutions review WHERE review."receiptId" = receipt.id)
      AND ((receipt."sourceParentId" IS NULL AND voucher."sourceType" = receipt."sourceType"
        AND voucher."sourceId" = receipt."sourceId" AND voucher."sourceHash" = receipt."sourceHash"
        AND ((receipt."sourceType" = 'CHECK_INSTRUMENT' AND receipt."sourceId" = instrument.id)
          OR (receipt."sourceType" = 'CUSTOMER_ACCOUNT_RECEIPT' AND receipt."receiptGroupId" IS NOT NULL
            AND starts_with(receipt."sourceId", receipt."receiptGroupId" || ':')
            AND voucher."sourcePayload"->>'profileId' = receipt."profileId"
            AND voucher."sourcePayload"->'parts' @> jsonb_build_array(jsonb_build_object('key',
              substr(receipt."sourceId", length(receipt."receiptGroupId") + 2), 'kind', receipt."componentKind",
              'amountRials', receipt."amountRials"::text, 'financialAccountId', receipt."financialAccountId")))
          OR (receipt."sourceType" = 'CUSTOMER_PAYMENT_STATUS' AND EXISTS (
            SELECT 1 FROM accounting_audit_logs log JOIN accounting_payment_statuses payment ON payment.id = log."entityId"
            WHERE action = 'REGISTER_RECEIPT' AND log."entityType" = 'AccountingPaymentStatus' AND payment.id = receipt."sourceId"
              AND log."afterState" = voucher."sourcePayload" AND log."afterState"->>'status' = 'RECEIVED'
              AND payment.status IN ('RECEIVED','RECONCILED') AND payment.method IN ('CARD','BANK_TRANSFER','CASH')
          )) OR EXISTS (
            SELECT 1 FROM accounting_bank_reconciliation_matches reconciled
            JOIN accounting_bank_statement_lines bank ON bank.id = reconciled."bankStatementLineId"
            WHERE reconciled."treasuryTransactionId" = receipt.id AND reconciled.status = 'CONFIRMED' AND bank.direction = 'INBOUND'
              AND bank."financialAccountId" = receipt."financialAccountId" AND bank."amountRials" = receipt."amountRials"
          ))) OR ${resolvedComponent})
    ) AS valid) source
    CROSS JOIN LATERAL (
      SELECT (instrument.id IS NULL AND receipt."componentKind" IN ('BANK','CARD','CASH') AND receipt."sourceType" <> 'CHECK_INSTRUMENT')
        OR (instrument.id IS NOT NULL AND receipt."componentKind" = 'CHECK' AND instrument.direction = 'RECEIVABLE'
          AND instrument."profileId" = receipt."profileId" AND instrument."amountRials" = receipt."amountRials"
          AND NOT EXISTS (SELECT 1 FROM accounting_check_instrument_events outcome_event
            LEFT JOIN accounting_ledger_vouchers clearance ON clearance.id = outcome_event."ledgerVoucherId"
              AND clearance."sourceType" = 'CHECK_INSTRUMENT' AND clearance."sourceId" = instrument.id
              AND clearance."sourceVersion" = outcome_event.sequence AND clearance."sourcePayload" = outcome_event.evidence
            WHERE outcome_event."checkInstrumentId" = instrument.id AND outcome_event."occurredAt" < ${month.end}
              AND outcome_event."eventType" IN ('CLEARED','PARTIAL_SETTLED','PARTIAL_BANK_OUTCOME')
              AND (outcome_event.evidence->>'kind' = 'CHECK_SETTLE' AND outcome_event.evidence->>'receiptId' = receipt.id
                AND outcome_event.evidence->>'amountRials' ~ '^[0-9]+$' AND clearance.id IS NOT NULL) IS NOT TRUE)
        ) AS valid,
        COALESCE(SUM((event.evidence->>'amountRials')::numeric), 0) AS collected
      FROM accounting_check_instrument_events event
      JOIN accounting_ledger_vouchers outcome ON outcome.id = event."ledgerVoucherId"
        AND outcome."sourceType" = 'CHECK_INSTRUMENT' AND outcome."sourceId" = instrument.id AND outcome."sourceVersion" = event.sequence
        AND outcome."sourcePayload" = event.evidence AND ${effectiveVoucher(Prisma.sql`outcome`, month.end)}
      WHERE event."checkInstrumentId" = instrument.id AND event."occurredAt" < ${month.end}
        AND event.evidence->>'kind' = 'CHECK_SETTLE' AND event.evidence->>'receiptId' = receipt.id
        AND event.evidence->>'amountRials' ~ '^[0-9]+$'
    ) checks
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(adjustment."deltaRials"), 0) AS delta FROM accounting_customer_receipt_adjustments adjustment
      JOIN accounting_ledger_vouchers correction ON correction.id = adjustment."ledgerVoucherId"
        AND ${effectiveVoucher(Prisma.sql`correction`, month.end)}
      WHERE adjustment."receiptId" = receipt.id AND adjustment."occurredAt" < ${month.end}
    ) corrections
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(refund."amountRials") FILTER (WHERE ${effectiveVoucher(Prisma.sql`refund_voucher`, month.end)}), 0) AS amount,
        COALESCE(BOOL_OR(refund_voucher.id IS NULL), false) AS invalid
      FROM accounting_treasury_transactions refund
      LEFT JOIN accounting_ledger_vouchers refund_voucher ON refund_voucher.id = refund."postedVoucherId"
      WHERE refund."refundOfId" = receipt.id AND refund.kind = 'CUSTOMER_REFUND' AND refund."occurredAt" < ${month.end}
        AND NOT EXISTS (
          SELECT 1 FROM accounting_treasury_transactions reversal
          JOIN accounting_ledger_vouchers reversal_voucher ON reversal_voucher.id = reversal."postedVoucherId"
          WHERE ${refundReversalEvidence} AND ${effectiveVoucher(Prisma.sql`reversal_voucher`, month.end)}
        )
    ) refund
    WHERE EXISTS (SELECT 1 FROM active_lines due WHERE due."receiptId" = receipt.id AND due."openItemId" = ANY(${[...ids]}::text[]))
    ORDER BY receipt.id, line."openItemId"`;
  const byReceipt = new Map<string, Share[]>();
  for (const row of rows) {
    const group = byReceipt.get(row.receiptId) ?? [];
    group.push(row);
    byReceipt.set(row.receiptId, group);
  }
  for (const shares of byReceipt.values()) {
    const value = shares[0].collected;
    if (value === null || shares.some(row => row.collected === null || !row.collected.eq(value) || !row.amount.gt(0))) return null;
    const total = shares.reduce((sum, row) => sum.plus(row.amount), new CommitmentDecimal(0));
    // One partially cleared check can fund one obligation. With multiple shares,
    // only a cleared amount covering every share proves each obligation's credit.
    if (shares.length > 1 && value.gt(0) && value.lt(total)) return null;
    for (const row of shares) {
      if (!ids.has(row.openItemId)) continue;
      if (row.legacySourceId) sharedLegacySources.push(row.legacySourceId);
      const credit = value.lt(row.amount) ? value : row.amount;
      byOpenItem.set(row.openItemId, (byOpenItem.get(row.openItemId) ?? new CommitmentDecimal(0)).plus(credit));
    }
  }
  return {byOpenItem, sharedLegacySources};
}
