import type { Prisma } from '@prisma/client';

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;

// Use only contracts already resolved for this ordinary customer and cutoff.
export async function customerSalesTerms(tx: Prisma.TransactionClient, ids: string[], asOf: Date) {
  const result = new Map<string, { historical: boolean; rows: SalesTerm[] }>();
  if (!ids.length) return result;
  const payments = await tx.payment.findMany({
    where: { contractId: { in: ids } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { contractId: true, paymentMethod: true, cashType: true, totalAmount: true, currency: true,
      paymentDate: true, handoverDate: true, checkNumber: true, checkOwnerName: true, notes: true, updatedAt: true, createdAt: true,
      installments: { where: { createdAt: { lte: asOf }, updatedAt: { lte: asOf } }, orderBy: { installmentNumber: 'asc' },
        select: { installmentNumber: true, amount: true, dueDate: true, notes: true } } },
  });
  const missing = new Set(ids);
  for (const payment of payments) {
    missing.delete(payment.contractId);
    if (payment.updatedAt > asOf || payment.createdAt > asOf) continue;
    const { contractId, createdAt, updatedAt, totalAmount, installments, ...fields } = payment;
    const terms = result.get(contractId) ?? { historical: false, rows: [] as SalesTerm[] };
    terms.rows.push({ ...fields, amount: totalAmount.toString(),
      installments: installments.map(row => ({ ...row, amount: row.amount.toString() })) });
    result.set(contractId, terms);
  }
  if (missing.size) {
    const snapshots = await tx.salesContract.findMany({
      where: { id: { in: [...missing] }, updatedAt: { lte: asOf } },
      select: { id: true, contractData: true, currency: true },
    });
    for (const contract of snapshots) {
      const rows = historicalTerms(contract.contractData, contract.currency);
      if (rows.length) result.set(contract.id, { historical: true, rows });
    }
  }
  return result;
}

type SalesTerm = {
  paymentMethod: string | null; cashType: string | null; amount: string | null; currency: string;
  paymentDate: Date | string | null; handoverDate: Date | string | null;
  checkNumber: string | null; checkOwnerName: string | null; notes: string | null;
  installments: { installmentNumber: number; amount: string; dueDate: Date; notes: string | null }[];
};

export function historicalTerms(data: Prisma.JsonValue, currency: string): SalesTerm[] {
  const rows = (data as { payment?: { payments?: unknown } } | null)?.payment?.payments;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return [];
    const amount = row.totalAmount ?? row.amount;
    return [{ paymentMethod: text(row.paymentMethod ?? row.method), cashType: text(row.cashType),
      amount: typeof amount === 'number' && Number.isSafeInteger(amount) ? String(amount) : text(amount),
      currency: text(row.currency) ?? currency, paymentDate: text(row.paymentDate), handoverDate: text(row.handoverDate),
      checkNumber: text(row.checkNumber), checkOwnerName: text(row.checkOwnerName), notes: text(row.notes ?? row.description),
      installments: [] }];
  });
}
