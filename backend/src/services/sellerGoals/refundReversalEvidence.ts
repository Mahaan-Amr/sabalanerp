import { Prisma } from '@prisma/client';

// A reversal restores exactly one evidenced payout to the same receipt and account.
export const refundReversalEvidence = Prisma.sql`
  reversal.kind = 'CUSTOMER_REFUND_REVERSAL' AND reversal.direction = 'INBOUND'
  AND reversal."sourceType" = reversal.kind AND reversal."sourceId" = refund.id
  AND refund.kind = 'CUSTOMER_REFUND' AND refund.direction = 'OUTBOUND' AND refund."legacyRefundId" IS NULL
  AND reversal."refundOfId" = refund."refundOfId" AND reversal."profileId" = refund."profileId"
  AND reversal."financialAccountId" = refund."financialAccountId" AND reversal."amountRials" = refund."amountRials"
  AND reversal."occurredAt" >= refund."occurredAt"
  AND reversal_voucher.id = reversal."postedVoucherId" AND reversal_voucher."documentDate" = reversal."occurredAt"
  AND reversal_voucher."sourceType" = 'CUSTOMER_ACCOUNT_OPERATION'
  AND reversal_voucher."sourceId" = reversal."idempotencyKey" AND reversal_voucher."sourceHash" = reversal."sourceHash"
  AND reversal_voucher."sourcePayload"->>'kind' = 'REVERSE_REFUND'
  AND reversal_voucher."sourcePayload"->>'refundId' = refund.id
  AND reversal_voucher."sourcePayload"->>'amountRials' = refund."amountRials"::text`;
