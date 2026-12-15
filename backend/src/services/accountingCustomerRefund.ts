import type { Prisma } from '@prisma/client';

export const customerRefundKinds = ['CUSTOMER_REFUND', 'CUSTOMER_REFUND_REVERSAL'];

export async function activeCustomerRefunds(tx: Prisma.TransactionClient, refundOfId: string) {
  const rows = await tx.accountingTreasuryTransaction.findMany({ where: { refundOfId, kind: { in: customerRefundKinds } } });
  const reversed = new Set(rows.filter(row => row.kind === 'CUSTOMER_REFUND_REVERSAL').map(row => row.sourceId));
  return rows.filter(row => row.kind === 'CUSTOMER_REFUND' && !reversed.has(row.id));
}

export async function customerRefundTotal(tx: Prisma.TransactionClient, receiptId: string) {
  const refunds = await activeCustomerRefunds(tx, receiptId);
  return refunds.reduce((sum, row) => sum + BigInt(row.amountRials.toString()), 0n);
}
