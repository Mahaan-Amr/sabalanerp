import { CommitmentDecimal } from './money';
import { Prisma } from '@prisma/client';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';
import { attributedContract, openingAttribution, resolvedComponent } from './receiptAttribution';

const dateLabel = new Intl.DateTimeFormat('fa-IR', {timeZone: 'Asia/Tehran', dateStyle: 'short'});

type ChequeShare = {
  instrumentId: string; serialNumber: string; contractId: string; occurredAt: Date; amountRials: Prisma.Decimal;
  nonpayment: boolean; cancellationDate: Date | null; cancellationReference: string | null; cancellationReason: string | null;
};

export async function treasuryCheques({db, month}: CommitmentEvidenceContext, numbers: Map<string, string>): Promise<CommitmentEvidence[]> {
  if (!numbers.size) return [];
  const shares = await db.$queryRaw<ChequeShare[]>`
    WITH sources AS (
      SELECT receipt.id, receipt."profileId", instrument.id AS "instrumentId", instrument."serialNumber",
        -- An instrument created by a retrospective review inherits the original documented handover.
        CASE WHEN review.id IS NOT NULL AND part.value->>'existingCheckId' IS NULL THEN receipt."occurredAt"
          ELSE handover."occurredAt" END AS "occurredAt"
      FROM accounting_treasury_transactions receipt
      JOIN accounting_ledger_vouchers voucher ON voucher.id = receipt."postedVoucherId" AND voucher.status = 'POSTED'
      JOIN accounting_check_instruments instrument ON instrument.id = receipt."checkInstrumentId" AND instrument.direction = 'RECEIVABLE'
        AND instrument."amountRials" = receipt."amountRials" AND instrument."profileId" = receipt."profileId"
      JOIN accounting_check_instrument_events handover ON handover."checkInstrumentId" = instrument.id
        AND handover.sequence = 1 AND handover."eventType" = 'RECEIVED'
      LEFT JOIN accounting_customer_receipt_resolutions review ON review."receiptId" = receipt."sourceParentId"
      LEFT JOIN LATERAL (
        SELECT value FROM jsonb_array_elements(review.evidence->'parts') value
        WHERE receipt."sourceId" = review."idempotencyKey" || ':' || (value->>'key') AND value->>'kind' = 'CHECK'
      ) part ON true
      WHERE receipt.kind = 'CUSTOMER_RECEIPT' AND receipt.direction = 'INBOUND' AND receipt."componentKind" = 'CHECK'
        AND ((receipt."sourceParentId" IS NULL AND receipt."sourceType" = 'CHECK_INSTRUMENT' AND receipt."sourceId" = instrument.id
          AND voucher."sourceType" = receipt."sourceType" AND voucher."sourceId" = instrument.id AND voucher."sourceHash" = receipt."sourceHash")
        OR (${resolvedComponent} AND (
          part.value->>'existingCheckId' = instrument.id
          OR (part.value->>'existingCheckId' IS NULL AND part.value->'check'->>'serialNumber' = instrument."serialNumber"
            AND handover."occurredAt" = review."occurredAt" AND handover.evidence->>'receiptId' = receipt."sourceParentId")
        )))
        AND NOT EXISTS (SELECT 1 FROM accounting_sepidar_opening_cheques anchor WHERE anchor."instrumentId" = instrument.id)
        AND NOT EXISTS (SELECT 1 FROM accounting_customer_receipt_resolutions r WHERE r."receiptId" = receipt.id)
    ), handovers AS (
      SELECT * FROM sources WHERE "occurredAt" >= ${month.start} AND "occurredAt" < ${month.end}
    ), outcomes AS (
      SELECT adjustment.*, event.evidence
      FROM handovers receipt
      JOIN accounting_customer_receipt_adjustments adjustment ON adjustment."receiptId" = receipt.id
      JOIN accounting_check_instrument_events event ON event."checkInstrumentId" = receipt."instrumentId"
        AND event."ledgerVoucherId" = adjustment."ledgerVoucherId" AND event."evidenceHash" = adjustment."commandHash"
        AND event.evidence->>'receiptId' = receipt.id
      JOIN accounting_ledger_vouchers voucher ON voucher.id = event."ledgerVoucherId" AND voucher.status = 'POSTED'
      WHERE (adjustment.kind = 'CHECK_NONPAYMENT' AND adjustment."deltaRials" < 0 AND event.evidence->>'kind' = 'CHECK_SETTLE'
        AND voucher."sourceType" = 'CHECK_INSTRUMENT' AND voucher."sourceId" = receipt."instrumentId"
        AND voucher."sourceVersion" = event.sequence)
        OR (adjustment.kind = 'CANCEL_RECEIPT' AND event."eventType" = 'CANCELLED' AND event.evidence->>'kind' = 'CANCEL_RECEIPT'
          AND voucher."sourceType" = 'CUSTOMER_RECEIPT_CORRECTION' AND voucher."sourceId" = adjustment."idempotencyKey")
    ), receipt_lines AS (
      SELECT receipt.id AS "receiptId", line."openItemId", line."amountRials"
      FROM handovers receipt
      JOIN accounting_settlement_allocations allocation ON allocation."treasuryTransactionId" = receipt.id
        AND allocation."reversesId" IS NULL AND allocation."reversedById" IS NULL AND allocation."creditItemId" IS NULL
      JOIN accounting_ledger_vouchers settlement ON settlement.id = allocation."ledgerVoucherId" AND settlement.status = 'POSTED'
      JOIN accounting_settlement_allocation_lines line ON line."allocationId" = allocation.id
      UNION ALL
      -- A reversal closes the whole historical allocation. Only the exact lines removed by
      -- the bank outcome are additional handover evidence. Retained shares are already active.
      SELECT outcome."receiptId", original."openItemId", selected."amountRials"
      FROM outcomes outcome
      CROSS JOIN LATERAL jsonb_to_recordset(outcome.evidence->'reversals') reversal("allocationId" text, lines jsonb)
      CROSS JOIN LATERAL jsonb_to_recordset(reversal.lines) selected("openItemId" text, "amountRials" numeric)
      JOIN accounting_settlement_allocations allocation ON allocation.id = reversal."allocationId"
        AND allocation."treasuryTransactionId" = outcome."receiptId" AND allocation."reversesId" IS NULL AND allocation."creditItemId" IS NULL
      JOIN accounting_settlement_allocations undo ON undo.id = allocation."reversedById" AND undo."reversesId" = allocation.id
        AND undo."idempotencyKey" = outcome."idempotencyKey" || ':reverse:' || allocation.id
      JOIN accounting_ledger_vouchers reversal_post ON reversal_post.id = undo."ledgerVoucherId" AND reversal_post.status = 'POSTED'
      JOIN accounting_settlement_allocation_lines original ON original."allocationId" = allocation.id AND original."openItemId" = selected."openItemId"
        AND selected."amountRials" > 0 AND selected."amountRials" <= original."amountRials"
    )
    SELECT receipt."instrumentId", receipt."serialNumber", receipt."occurredAt", ${attributedContract} AS "contractId",
      CASE WHEN cancellation.id IS NULL THEN SUM(line."amountRials") ELSE 0 END AS "amountRials",
      cancellation."occurredAt" AS "cancellationDate", cancellation.reference AS "cancellationReference", cancellation.reason AS "cancellationReason",
      EXISTS (SELECT 1 FROM outcomes WHERE outcomes."receiptId" = receipt.id AND kind = 'CHECK_NONPAYMENT') AS nonpayment
    FROM handovers receipt
    LEFT JOIN outcomes cancellation ON cancellation."receiptId" = receipt.id AND cancellation.kind = 'CANCEL_RECEIPT'
    JOIN receipt_lines line ON line."receiptId" = receipt.id
    JOIN accounting_customer_open_items item ON item.id = line."openItemId" AND item."profileId" = receipt."profileId"
    ${openingAttribution}
    WHERE ${attributedContract} = ANY(${[...numbers.keys()]}::text[])
    GROUP BY cancellation.id, cancellation."occurredAt", cancellation.reference, cancellation.reason, receipt.id, receipt."instrumentId", receipt."serialNumber", receipt."occurredAt", ${attributedContract}`;
  return shares.map(row => ({id: row.instrumentId + ':' + row.contractId, reference: numbers.get(row.contractId)!,
    source: {kind: 'treasury', contractId: row.contractId, contractNumber: numbers.get(row.contractId),
      summary: row.cancellationDate ? 'لغو دریافت چک' : row.nonpayment ? 'چک، عدم پرداخت' : 'چک'},
    occurredAt: row.occurredAt, amountToman: new CommitmentDecimal(row.amountRials).div(10), note: 'چک ' + row.serialNumber + (row.nonpayment ? '، عدم پرداخت' : '') +
      (row.cancellationDate ? `، لغو دریافت ${dateLabel.format(row.cancellationDate)}، ${row.cancellationReference}، ${row.cancellationReason}` : '')}));
}
