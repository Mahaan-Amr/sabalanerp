import { refundReversalEvidence } from './refundReversalEvidence';
import { Prisma } from '@prisma/client';
import { CommitmentDecimal } from '../sellerCommitments/money';
import { attributedContract, compoundReceiptComponent, confirmedBankReceipt, openingAttribution,
  receiptVoucherIdentity, resolvedComponent } from '../sellerCommitments/receiptAttribution';
import { registeredPayment } from '../sellerCommitments/treasuryCollections';
import type { CommitmentEvidence, CommitmentEvidenceContext } from '../sellerCommitments/types';
import { mirroredCashReversals } from './recordedCashMovements';

export type CashContribution = {occurredAt: Date; reference: string; value: Prisma.Decimal; note: string; source: NonNullable<CommitmentEvidence['source']>};

const zero = () => new CommitmentDecimal(0);
const amountLimit = (balance: Prisma.Decimal, share: Prisma.Decimal) => CommitmentDecimal.max(0, CommitmentDecimal.min(balance, share));
const paymentInstruments: Record<string, string> = {CASH: 'دریافت وجه نقد', BANK: 'دریافت بانکی', CARD: 'دریافت کارت‌خوان', CHECK: 'وصول چک'};

type Share = {contractId: string | null; active: string; peak: string};
export type CashMovement = {occurredAt: string; amount: string; reference?: string; kind: 'receipt' | 'clearance' | 'refund' | 'refund-reversal' | 'unknown-clearance'};
type CashReceipt = {reversedLegacyPaymentId: string | null; component: string; face: Prisma.Decimal; shares: Share[]; peak: Prisma.Decimal; movements: CashMovement[]};

/** Use posted receipt shares and cash events. Allocation dates establish ownership only. */
async function treasuryCashSources({db, month}: CommitmentEvidenceContext, contracts: Map<string, string>) {
  return db.$queryRaw<CashReceipt[]>`
    WITH candidates AS (
      SELECT DISTINCT allocation."treasuryTransactionId" AS id
      FROM accounting_customer_open_items item
      JOIN accounting_settlement_allocation_lines line ON line."openItemId" = item.id
      JOIN accounting_settlement_allocations allocation ON allocation.id = line."allocationId"
      ${openingAttribution}
      WHERE ${attributedContract} = ANY(${[...contracts.keys()]}::text[]) AND allocation."treasuryTransactionId" IS NOT NULL
    ), sources AS (
      SELECT receipt.id, receipt."profileId", receipt."componentKind", receipt."occurredAt", receipt."sourceParentId",
        instrument.id AS "instrumentId", receipt."amountRials", voucher.id AS "originalVoucherId", voucher."bookId",
        CASE WHEN instrument.id IS NOT NULL AND receipt."sourceType" = 'CUSTOMER_RECEIPT_RESOLUTION'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(review.evidence->'parts') part
            WHERE receipt."sourceId" = review."idempotencyKey" || ':' || (part->>'key')
              AND part->>'existingCheckId' = instrument.id)
          THEN review."occurredAt" END AS "existingCheckReviewedAt",
        CASE WHEN receipt."sourceType" = 'CUSTOMER_PAYMENT_STATUS' AND legacy.status = 'REVERSED'
          THEN receipt."sourceId" END AS "reversedLegacyPaymentId"
      FROM candidates
      JOIN accounting_treasury_transactions receipt ON receipt.id = candidates.id
      JOIN accounting_ledger_vouchers voucher ON voucher.id = receipt."postedVoucherId" AND voucher.status = 'POSTED'
      LEFT JOIN accounting_check_instruments instrument ON instrument.id = receipt."checkInstrumentId"
        AND instrument.direction = 'RECEIVABLE' AND instrument."amountRials" = receipt."amountRials"
        AND instrument."profileId" = receipt."profileId"
      LEFT JOIN accounting_customer_receipt_resolutions review ON review."receiptId" = receipt."sourceParentId"
      LEFT JOIN accounting_payment_statuses legacy ON legacy.id = receipt."sourceId" AND receipt."sourceType" = 'CUSTOMER_PAYMENT_STATUS'
      WHERE receipt.kind = 'CUSTOMER_RECEIPT' AND receipt.direction = 'INBOUND' AND receipt."occurredAt" < ${month.end}
        AND NOT EXISTS (SELECT 1 FROM accounting_customer_receipt_resolutions review WHERE review."receiptId" = receipt.id)
        AND (
          (receipt."sourceParentId" IS NULL AND ${receiptVoucherIdentity}
            AND (${compoundReceiptComponent} OR ${confirmedBankReceipt} OR (${registeredPayment(false, true)})
              OR (receipt."sourceType" = 'CHECK_INSTRUMENT' AND receipt."sourceId" = instrument.id)))
          OR ${resolvedComponent}
        )
        AND (receipt."sourceType" <> 'CUSTOMER_PAYMENT_STATUS' OR (
          legacy.status IN ('RECEIVED', 'RECONCILED', 'REVERSED') AND legacy.method IN ('CASH', 'BANK_TRANSFER', 'CARD')
        ))
        AND (
          (receipt."componentKind" = 'CHECK' AND instrument.id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM accounting_sepidar_opening_cheques anchor WHERE anchor."instrumentId" = instrument.id))
          OR (receipt."componentKind" IN ('CASH', 'BANK', 'CARD') AND receipt."checkInstrumentId" IS NULL
            AND receipt."sourceType" <> 'CHECK_INSTRUMENT')
        )
    ), allocation_lines AS (
      SELECT receipt.id, ${attributedContract} AS contract, line."amountRials" AS amount, link."documentDate" AS added,
        CASE WHEN undo.id IS NOT NULL THEN undo_voucher."documentDate" END AS removed
      FROM sources receipt
      JOIN accounting_settlement_allocations allocation ON allocation."treasuryTransactionId" = receipt.id
        AND allocation."reversesId" IS NULL AND allocation."creditItemId" IS NULL
      JOIN accounting_ledger_vouchers link ON link.id = allocation."ledgerVoucherId" AND link.status = 'POSTED'
        AND link."sourceType" = 'SETTLEMENT_ALLOCATION' AND link."sourceId" = allocation."idempotencyKey"
        AND link."sourcePayload"->>'treasuryTransactionId' = receipt.id
      JOIN accounting_settlement_allocation_lines line ON line."allocationId" = allocation.id AND line."amountRials" > 0
        AND link."sourcePayload"->'allocations' @> jsonb_build_array(jsonb_build_object(
          'openItemId', line."openItemId", 'amountRials', line."amountRials"::text))
      JOIN accounting_customer_open_items item ON item.id = line."openItemId" AND item."profileId" = receipt."profileId"
      LEFT JOIN accounting_settlement_allocations undo ON undo.id = allocation."reversedById" AND undo."reversesId" = allocation.id
        AND undo."treasuryTransactionId" = receipt.id AND undo."creditItemId" IS NULL
      LEFT JOIN accounting_ledger_vouchers undo_voucher ON undo_voucher.id = undo."ledgerVoucherId" AND undo_voucher.status = 'POSTED'
        AND undo_voucher."sourceType" = 'SETTLEMENT_ALLOCATION_REVERSAL' AND undo_voucher."sourceId" = allocation.id
        AND undo_voucher."sourceVersion" = 1 AND undo_voucher."bookId" = link."bookId" AND undo_voucher."documentDate" >= link."documentDate"
        AND undo_voucher."sourcePayload"->>'reversesAllocationId' = allocation.id
        AND undo_voucher."sourcePayload"->'originalLines' @> jsonb_build_array(jsonb_build_object(
          'openItemId', line."openItemId", 'amountRials', line."amountRials"::text))
        AND EXISTS (SELECT 1 FROM accounting_settlement_allocation_lines undone
          WHERE undone."allocationId" = undo.id AND undone."openItemId" = line."openItemId" AND undone."amountRials" = line."amountRials")
      ${openingAttribution}
      WHERE allocation."reversedById" IS NULL OR undo_voucher.id IS NOT NULL
    ), share_changes AS (
      SELECT id, contract, added AS at, amount FROM allocation_lines
      UNION ALL
      SELECT id, contract, removed, -amount FROM allocation_lines WHERE removed IS NOT NULL
    ), share_balances AS (
      SELECT id, contract, SUM(SUM(amount)) OVER (PARTITION BY id, contract ORDER BY at) AS balance
      FROM share_changes GROUP BY id, contract, at
    ), peak_balances AS (
      SELECT id, SUM(SUM(amount)) OVER (PARTITION BY id ORDER BY at) AS balance FROM share_changes GROUP BY id, at
    ), shares AS (
      SELECT id, contract, SUM(amount) FILTER (WHERE removed IS NULL) AS active,
        (SELECT MAX(balance) FROM share_balances balances WHERE balances.id = allocation_lines.id
          AND balances.contract IS NOT DISTINCT FROM allocation_lines.contract) AS peak
      FROM allocation_lines GROUP BY id, contract
    ), clearances AS (
      SELECT receipt.id, event.id AS evidence_id, event."occurredAt" AS at,
        CASE WHEN event.evidence->>'amountRials' ~ '^[0-9]+$' THEN (event.evidence->>'amountRials')::numeric END AS amount,
        event.evidence->>'reference' AS reference, 'clearance' AS kind
      FROM sources receipt
      JOIN accounting_check_instrument_events event ON event."checkInstrumentId" = receipt."instrumentId"
        AND event."eventType" IN ('CLEARED', 'PARTIAL_SETTLED', 'PARTIAL_BANK_OUTCOME')
        AND event.evidence->>'kind' = 'CHECK_SETTLE' AND event.evidence->>'receiptId' = receipt.id
      JOIN accounting_ledger_vouchers outcome ON outcome.id = event."ledgerVoucherId" AND outcome.status = 'POSTED'
        AND outcome."sourceType" = 'CHECK_INSTRUMENT' AND outcome."sourceId" = receipt."instrumentId"
        AND outcome."sourceVersion" = event.sequence AND outcome."sourcePayload" = event.evidence
        AND outcome."documentDate" = event."occurredAt"
      WHERE event."occurredAt" >= receipt."occurredAt" AND event."occurredAt" < ${month.end}
    ), historical_clearances AS (
      -- A resolution can attach an existing cheque without rewriting its prior
      -- events. Require a dated bank-asset posting from that instrument's history.
      SELECT receipt.id, event.id AS evidence_id, event."occurredAt" AS at,
        COALESCE(proved.amount, 0) AS amount, event.evidence->>'reference' AS reference,
        CASE WHEN proved.amount IS NULL THEN 'unknown-clearance' ELSE 'clearance' END AS kind
      FROM sources receipt
      JOIN accounting_check_instrument_events event ON event."checkInstrumentId" = receipt."instrumentId"
        AND event.sequence > 1 AND event."occurredAt" <= receipt."existingCheckReviewedAt"
        AND event."occurredAt" >= receipt."occurredAt" AND event."occurredAt" < ${month.end}
        AND event.evidence->>'receiptId' IS DISTINCT FROM receipt.id
        AND (
          (event.evidence->>'kind' = 'CHECK_SETTLE' AND event.evidence->>'amountRials' ~ '^[1-9][0-9]*$')
          OR event."eventType" IN ('CLEARED', 'PARTIAL_SETTLED', 'PARTIAL_BANK_OUTCOME')
        )
        AND COALESCE(event.evidence->>'amountRials', '') <> '0'
      LEFT JOIN LATERAL (
        SELECT SUM(line."debitRials" - line."creditRials") AS amount
        FROM accounting_ledger_vouchers outcome
        JOIN accounting_ledger_lines line ON line."voucherId" = outcome.id
        JOIN accounting_ledger_accounts asset ON asset.id = line."accountId" AND asset."statementRole" = 'ASSET'
        JOIN accounting_financial_accounts bank ON bank.id = line."financialAccountId" AND bank.kind = 'BANK'
        WHERE outcome.id = event."ledgerVoucherId" AND outcome.status = 'POSTED'
          AND outcome."bookId" = receipt."bookId" AND outcome."documentDate" = event."occurredAt"
          AND (outcome.id = receipt."originalVoucherId" OR (outcome."sourceType" = 'CHECK_INSTRUMENT'
            AND outcome."sourceId" = receipt."instrumentId" AND outcome."sourceVersion" = event.sequence))
        HAVING SUM(line."debitRials" - line."creditRials") > 0
          AND SUM(line."debitRials" - line."creditRials") <= receipt."amountRials"
          AND CASE
            WHEN event.evidence->>'amountRials' ~ '^[1-9][0-9]*$' THEN
              SUM(line."debitRials" - line."creditRials") = (event.evidence->>'amountRials')::numeric
            ELSE event."eventType" = 'CLEARED' AND NOT (event.evidence ? 'amountRials')
          END
      ) proved ON true
    ), cash_receipts AS (
      SELECT receipt.id, receipt.id AS evidence_id, receipt."occurredAt" AS at, receipt."amountRials" + correction.delta AS amount,
        NULL AS reference, 'receipt' AS kind
      FROM sources receipt
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(adjustment."deltaRials"), 0) AS delta
        FROM accounting_customer_receipt_adjustments adjustment
        JOIN accounting_ledger_vouchers correction ON correction.id = adjustment."ledgerVoucherId" AND correction.status = 'POSTED'
          AND correction."sourceType" = 'CUSTOMER_RECEIPT_CORRECTION' AND correction."sourceId" = adjustment."idempotencyKey"
          AND correction."sourcePayload"->>'receiptId' = receipt.id AND correction."sourcePayload"->>'kind' = adjustment.kind
          AND correction."documentDate" = adjustment."occurredAt"
          AND adjustment."deltaRials" = CASE
            WHEN correction."sourcePayload"->>'expectedAmountRials' ~ '^[0-9]+$' THEN
              CASE
                WHEN adjustment.kind = 'CANCEL_RECEIPT' THEN -(correction."sourcePayload"->>'expectedAmountRials')::numeric
                WHEN correction."sourcePayload"->>'amountRials' ~ '^[0-9]+$' THEN
                  (correction."sourcePayload"->>'amountRials')::numeric - (correction."sourcePayload"->>'expectedAmountRials')::numeric
              END
          END
        WHERE adjustment."receiptId" = receipt.id AND adjustment.kind IN ('CORRECT_RECEIPT', 'CANCEL_RECEIPT')
      ) correction
      WHERE receipt."instrumentId" IS NULL
    ), refunds AS (
      SELECT receipt.id, refund.id AS evidence_id, refund."occurredAt" AS at, -refund."amountRials" AS amount,
        voucher."sourcePayload"->>'reference' AS reference, 'refund' AS kind
      FROM sources receipt
      JOIN accounting_treasury_transactions refund ON refund."refundOfId" = receipt.id AND refund."profileId" = receipt."profileId"
        AND refund.kind = 'CUSTOMER_REFUND' AND refund.direction = 'OUTBOUND' AND refund."amountRials" > 0
      LEFT JOIN accounting_treasury_transactions original ON original.id = refund."legacyRefundId"
        AND original."refundOfId" = receipt."sourceParentId" AND original.kind = 'CUSTOMER_REFUND'
        AND original."profileId" = refund."profileId" AND original."occurredAt" = refund."occurredAt"
        AND original."postedVoucherId" = refund."postedVoucherId" AND original."amountRials" >= refund."amountRials"
      JOIN accounting_ledger_vouchers voucher ON voucher.id = refund."postedVoucherId" AND voucher.status = 'POSTED'
        AND voucher."sourceType" = 'CUSTOMER_ACCOUNT_OPERATION' AND voucher."sourcePayload"->>'kind' = 'REFUND'
        AND voucher."documentDate" = refund."occurredAt"
      WHERE refund."occurredAt" >= receipt."occurredAt"
        AND (
          (refund."legacyRefundId" IS NULL AND voucher."sourceId" = refund."sourceId" AND voucher."sourceHash" = refund."sourceHash"
            AND voucher."sourcePayload"->>'receiptId' = receipt.id AND voucher."sourcePayload"->>'amountRials' = refund."amountRials"::text)
          OR (refund."sourceType" = 'CUSTOMER_RECEIPT_RESOLUTION_REFUND' AND original.id IS NOT NULL
            AND voucher."sourcePayload"->>'receiptId' = original."refundOfId" AND voucher."sourceHash" = original."sourceHash"
            AND EXISTS (SELECT 1 FROM accounting_customer_receipt_resolutions review
              CROSS JOIN LATERAL jsonb_array_elements(review.evidence->'shares') share
              WHERE review."receiptId" = receipt."sourceParentId" AND review."commandHash" = refund."sourceHash"
                AND refund."idempotencyKey" = review."idempotencyKey" || ':' || (share->>'partKey') || ':refund:' || original.id
                AND share->'refunds' @> jsonb_build_array(jsonb_build_object('refundId', original.id, 'amountRials', refund."amountRials"::text))))
        )
    ), movements AS (
      SELECT * FROM cash_receipts WHERE amount > 0
      UNION ALL
      SELECT * FROM clearances WHERE amount > 0
      UNION ALL
      SELECT * FROM historical_clearances
      UNION ALL
      SELECT * FROM refunds
      UNION ALL
      SELECT payout.id, reversal.id, reversal."occurredAt", reversal."amountRials",
        reversal_voucher."sourcePayload"->>'reference', 'refund-reversal'
      FROM refunds payout
      JOIN accounting_treasury_transactions refund ON refund.id = payout.evidence_id
      JOIN accounting_treasury_transactions reversal ON reversal."sourceId" = refund.id
      JOIN accounting_ledger_vouchers reversal_voucher ON reversal_voucher.id = reversal."postedVoucherId"
      WHERE reversal_voucher.status = 'POSTED' AND ${refundReversalEvidence}
    )
    SELECT receipt."reversedLegacyPaymentId", receipt."componentKind" AS component, receipt."amountRials" AS face,
      (SELECT MAX(balance) FROM peak_balances WHERE peak_balances.id = receipt.id) AS peak,
      (SELECT jsonb_agg(jsonb_build_object('contractId', contract, 'active', COALESCE(active, 0)::text, 'peak', peak::text))
        FROM shares WHERE shares.id = receipt.id) AS shares,
      (SELECT jsonb_agg(jsonb_build_object('occurredAt', at, 'amount', amount::text, 'reference', reference, 'kind', kind)
        ORDER BY at, CASE WHEN kind = 'refund' THEN 1 ELSE 0 END, evidence_id) FROM movements WHERE movements.id = receipt.id) AS movements
    FROM sources receipt
    WHERE receipt."reversedLegacyPaymentId" IS NOT NULL
      OR EXISTS (SELECT 1 FROM movements WHERE movements.id = receipt.id AND at >= ${month.start})`;
}

function sellerShareAt(balance: Prisma.Decimal, seller: Prisma.Decimal, other: Prisma.Decimal) {
  return {low: amountLimit(balance.minus(other), seller), high: amountLimit(balance, seller)};
}

function exactChange(before: Prisma.Decimal, after: Prisma.Decimal, own: Prisma.Decimal, total: Prisma.Decimal) {
  const net = amountLimit(after, total).minus(amountLimit(before, total));
  if (net.isZero()) return net;
  const other = total.minus(own);
  const increases = net.gt(0);
  const start = sellerShareAt(increases ? before : after, own, other);
  const end = sellerShareAt(increases ? after : before, own, other);
  const minimum = CommitmentDecimal.max(0, end.low.minus(start.high));
  const maximum = CommitmentDecimal.min(net.abs(), end.high.minus(start.low));
  if (!minimum.eq(maximum)) return null;
  return increases ? minimum : minimum.negated();
}

export async function treasuryCashMovements(context: CommitmentEvidenceContext, contracts: Map<string, string>): Promise<CashContribution[] | null> {
  if (!contracts.size) return [];
  const {month} = context;
  const receipts = await treasuryCashSources(context, contracts);
  const mirrors = await mirroredCashReversals(context.db, receipts.flatMap(row => row.reversedLegacyPaymentId ?? []));
  const rows: CashContribution[] = [];
  for (const receipt of receipts) {
    const shares = receipt.shares ?? [];
    const owns = (share: Share) => share.contractId !== null && contracts.has(share.contractId);
    const mirrored = receipt.reversedLegacyPaymentId ? mirrors.get(receipt.reversedLegacyPaymentId) : [];
    if (!mirrored) continue;
    const moves = (receipt.movements ?? []).concat(mirrored);
    const dateOf = (entry: CashMovement) => new Date(entry.occurredAt.endsWith('Z') ? entry.occurredAt : entry.occurredAt + 'Z');
    const order = (entry: CashMovement) => entry.kind === 'refund-reversal' ? 2 : entry.kind === 'refund' ? 1 : 0;
    moves.sort((a, b) => dateOf(a).getTime() - dateOf(b).getTime() ||
      order(a) - order(b));
    const historical = moves.some(movement => movement.kind === 'refund');
    const amounts = (share: Share) => historical ? share.peak : share.active;
    const relevant = shares.filter(share => new CommitmentDecimal(amounts(share)).gt(0));
    const selected = relevant.filter(owns);
    if (!selected.length) continue;
    const sum = (items: Share[]) => items.reduce((total, share) => total.plus(amounts(share)), zero());
    const total = historical ? new CommitmentDecimal(receipt.peak) : sum(relevant);
    const own = selected.length === relevant.length ? total : sum(selected);
    const mixedHistory = historical && selected.length !== relevant.length && !sum(relevant).eq(total);
    const reference = selected.length === 1 ? contracts.get(selected[0].contractId!)! : 'دریافت منتسب به چند قرارداد';
    let balance = zero();
    let gross = zero();
    let missingClearance = false;
    for (const movement of moves) {
      const occurredAt = dateOf(movement);
      if (occurredAt >= month.end) break;
      if (movement.kind === 'unknown-clearance') missingClearance = true;
      if (occurredAt >= month.start && missingClearance) return null;
      const amount = new CommitmentDecimal(movement.amount);
      const after = balance.plus(amount);
      if (amount.gt(0) && movement.kind !== 'refund-reversal') gross = gross.plus(amount);
      if (after.isNegative() || (receipt.component === 'CHECK' && gross.gt(receipt.face))) return null;
      if (occurredAt >= month.start) {
        // Refund capacity follows proven preceding credited proceeds. A shared
        // source cannot credit any seller for an amount whose ownership is unknown.
        if (mixedHistory && !amountLimit(balance, total).eq(amountLimit(after, total))) return null;
        const change = exactChange(balance, after, own, total);
        if (!change) return null;
        if (!change.isZero()) {
          const label = movement.kind === 'refund' ? 'استرداد وجه' : movement.kind === 'refund-reversal' ? 'برگشت استرداد وجه' : paymentInstruments[receipt.component];
          const contractId = selected.length === 1 ? selected[0].contractId! : undefined;
          rows.push({occurredAt, reference, value: change.div(10), note: movement.reference ? label + ' ' + movement.reference : label,
            source: {kind: 'treasury', contractId, contractNumber: contractId ? reference : undefined, summary: label}});
        }
      }
      balance = after;
    }
  }
  return rows;
}
