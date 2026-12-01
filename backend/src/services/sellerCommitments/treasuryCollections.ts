import { CommitmentDecimal, rialUnits, tomanUnits } from './money';
import { Prisma } from '@prisma/client';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

import { openingAttribution, attributedContract, resolvedComponent } from './receiptAttribution';

// A treasury source can explicitly represent a previously registered direct payment. Prove the
// economic identity with Accounting's posted source and its immutable registration snapshot.
const registeredPayment = (admitResolvedCheques: boolean) => Prisma.sql`receipt."sourceType" = 'CUSTOMER_PAYMENT_STATUS' AND EXISTS (
  SELECT 1 FROM accounting_audit_logs log JOIN accounting_payment_statuses payment ON payment.id = log."entityId"
  WHERE log.action = 'REGISTER_RECEIPT' AND log."entityType" = 'AccountingPaymentStatus' AND payment.id = receipt."sourceId"
    AND log."afterState" = voucher."sourcePayload" AND log."afterState"->>'id' = payment.id
    AND log."afterState"->>'status' = 'RECEIVED' AND log."afterState"->>'method' = payment.method::text
    AND (payment.method IN ('CARD', 'BANK_TRANSFER') OR (${admitResolvedCheques} AND payment.method = 'CHECK'
      AND EXISTS (
        SELECT 1 FROM accounting_customer_receipt_resolutions r
        JOIN accounting_ledger_vouchers resolved ON resolved.id = r.evidence->>'ledgerVoucherId' AND resolved.status = 'POSTED'
        WHERE r."receiptId" = receipt.id AND resolved."sourceType" = 'CUSTOMER_RECEIPT_RESOLUTION'
          AND resolved."sourceId" = r."idempotencyKey" AND resolved."sourceHash" = r."commandHash"
      )))
    AND receipt."amountRials" = CASE WHEN upper(trim(payment.currency)) IN (${Prisma.join(rialUnits)}) THEN payment.amount
      WHEN upper(trim(payment.currency)) IN (${Prisma.join(tomanUnits)}) THEN payment.amount * 10 END
)`;

export async function treasuryPaymentIds(db: Prisma.TransactionClient, paymentIds: string[]) {
  if (!paymentIds.length) return new Set<string>();
  const linked = await db.$queryRaw<{id: string}[]>`
    SELECT receipt."sourceId" AS id FROM accounting_treasury_transactions receipt
    JOIN accounting_ledger_vouchers voucher ON voucher.id = receipt."postedVoucherId" AND voucher.status = 'POSTED'
      AND voucher."sourceHash" = receipt."sourceHash" AND voucher."sourceType" = receipt."sourceType" AND voucher."sourceId" = receipt."sourceId"
    WHERE receipt.kind = 'CUSTOMER_RECEIPT' AND receipt.direction = 'INBOUND' AND receipt."sourceId" = ANY(${paymentIds}::text[])
      AND ${registeredPayment(true)}`;
  return new Set(linked.map(row => row.id));
}

export async function treasuryCollections({db, month}: CommitmentEvidenceContext, numbers: Map<string, string>): Promise<CommitmentEvidence[]> {
  if (!numbers.size) return [];
  const shares = await db.$queryRaw<{receiptId: string; contractId: string; occurredAt: Date; amountRials: Prisma.Decimal; component: string}[]>`
    SELECT receipt.id AS "receiptId", ${attributedContract} AS "contractId", receipt."occurredAt",
      receipt."componentKind" AS component, SUM(line."amountRials") AS "amountRials"
    FROM accounting_treasury_transactions receipt
    JOIN accounting_ledger_vouchers voucher ON voucher.id = receipt."postedVoucherId" AND voucher.status = 'POSTED'
    JOIN accounting_settlement_allocations allocation ON allocation."treasuryTransactionId" = receipt.id
      AND allocation."reversesId" IS NULL AND allocation."reversedById" IS NULL AND allocation."creditItemId" IS NULL
    JOIN accounting_ledger_vouchers settlement ON settlement.id = allocation."ledgerVoucherId" AND settlement.status = 'POSTED'
    JOIN accounting_settlement_allocation_lines line ON line."allocationId" = allocation.id
    JOIN accounting_customer_open_items item ON item.id = line."openItemId" AND item."profileId" = receipt."profileId"
    ${openingAttribution}
    WHERE receipt.kind = 'CUSTOMER_RECEIPT' AND receipt.direction = 'INBOUND' AND receipt."checkInstrumentId" IS NULL
      AND receipt."componentKind" IN ('BANK','CARD') AND receipt."sourceType" <> 'CHECK_INSTRUMENT'
      AND (receipt."sourceType" <> 'CUSTOMER_PAYMENT_STATUS' OR EXISTS (
        SELECT 1 FROM accounting_payment_statuses live WHERE live.id = receipt."sourceId"
          AND live.status IN ('RECEIVED','RECONCILED') AND live.method IN ('CARD','BANK_TRANSFER')
      ))
      AND receipt."occurredAt" >= ${month.start} AND receipt."occurredAt" < ${month.end}
      AND ${attributedContract} = ANY(${[...numbers.keys()]}::text[])
      AND NOT EXISTS (SELECT 1 FROM accounting_customer_receipt_resolutions r WHERE r."receiptId" = receipt.id)
      AND (
        (receipt."sourceParentId" IS NULL AND voucher."sourceType" = receipt."sourceType" AND voucher."sourceId" = receipt."sourceId"
          AND voucher."sourceHash" = receipt."sourceHash" AND (
            (receipt."sourceType" = 'CUSTOMER_ACCOUNT_RECEIPT' AND receipt."receiptGroupId" IS NOT NULL
              AND starts_with(receipt."sourceId", receipt."receiptGroupId" || ':')
              AND voucher."sourcePayload"->>'profileId' = receipt."profileId"
              AND voucher."sourcePayload"->'parts' @> jsonb_build_array(jsonb_build_object(
                'key', substr(receipt."sourceId", length(receipt."receiptGroupId") + 2), 'kind', receipt."componentKind",
                'amountRials', receipt."amountRials"::text, 'financialAccountId', receipt."financialAccountId")))
            OR (${registeredPayment(false)})
            OR EXISTS (
              SELECT 1 FROM accounting_bank_reconciliation_matches m
              JOIN accounting_bank_statement_lines bank ON bank.id = m."bankStatementLineId"
              WHERE m."treasuryTransactionId" = receipt.id AND m.status = 'CONFIRMED' AND bank.direction = 'INBOUND'
                AND bank."financialAccountId" = receipt."financialAccountId" AND bank."amountRials" = receipt."amountRials"
            )
          ))
        OR ${resolvedComponent}
      )
    GROUP BY receipt.id, ${attributedContract}`;
  return shares.map(row => ({id: row.receiptId + ':' + row.contractId, reference: numbers.get(row.contractId)!,
    occurredAt: row.occurredAt, amountToman: new CommitmentDecimal(row.amountRials).div(10),
    source: {kind: 'treasury', contractId: row.contractId, contractNumber: numbers.get(row.contractId),
      summary: row.component === 'CARD' ? 'رسید کارت‌خوان' : 'رسید واریز بانکی'},
    note: (row.component === 'CARD' ? 'رسید کارت‌خوان ' : 'رسید واریز بانکی ') + row.receiptId}));
}
