import type { Prisma } from '@prisma/client';

/** Multi-step customer commands must stay inside the caller's transaction. */
export function assertCustomerFinanceTransaction(tx: Prisma.TransactionClient) {
  if ('$transaction' in tx) throw new Error('CUSTOMER_SEMANTIC_TRANSACTION_REQUIRED');
}
