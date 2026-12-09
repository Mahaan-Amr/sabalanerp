import { Prisma, type AccountingPaymentStatus } from '@prisma/client';
import { amountInToman } from '../sellerCommitments/money';
import { partnerReceipts } from '../sellerCommitments/partnerReceipts';
import { treasuryPaymentIds } from '../sellerCommitments/treasuryCollections';
import type { CommitmentEvidenceContext } from '../sellerCommitments/types';
import { verifiedCollectionMovements, type DatedCollectionMovement } from './collectionMovements';
import type { CashContribution, CashMovement } from './treasuryCashMovements';

const receiptLabels: Record<string, string> = {CASH: 'دریافت وجه نقد', BANK_TRANSFER: 'دریافت بانکی', CARD: 'دریافت کارت‌خوان', CHECK: 'وصول چک'};

type Snapshot = {id?: unknown; method?: unknown; amount?: unknown; currency?: unknown; contractId?: unknown;
  receivableId?: unknown; occurredAt?: unknown; status?: unknown; checkStatus?: unknown; metadata?: {collectionMovements?: unknown}};
type Audit = {action: string; afterState: Prisma.JsonValue};

function matchedSnapshot(audit: Audit, payment: AccountingPaymentStatus) {
  const snapshot = audit.afterState as Snapshot | null;
  return snapshot?.id === payment.id && snapshot.method === payment.method && snapshot.currency === payment.currency &&
    snapshot.contractId === payment.contractId && snapshot.receivableId === payment.receivableId &&
    typeof snapshot.amount === 'string' && /^-?\d+(?:\.\d{1,2})?$/.test(snapshot.amount) && payment.amount.eq(snapshot.amount) ? snapshot : null;
}

function provesMovement(snapshot: Snapshot, movement: DatedCollectionMovement) {
  const ledger = snapshot.metadata?.collectionMovements;
  return Array.isArray(ledger) && ledger.some(entry => entry?.kind === movement.kind &&
    entry.effectiveAt === movement.occurredAt.toISOString() && typeof entry.amount === 'string' &&
    /^-?\d+(?:\.\d{1,2})?$/.test(entry.amount) && movement.amount.eq(entry.amount) &&
    (entry.confidence === undefined || entry.confidence === 'authoritative'));
}

function authorizesMovement(audit: Audit, movement: DatedCollectionMovement) {
  if (movement.kind === 'RECEIVED') return audit.action === 'REGISTER_RECEIPT';
  if (movement.kind === 'REVERSED') return audit.action === 'REVERSE_RECEIPT';
  return audit.action === 'UPDATE_CHECK_STATUS';
}

function recordedMovements(payment: AccountingPaymentStatus, audits: Audit[]) {
  const snapshots = audits.flatMap(audit => {
    const snapshot = matchedSnapshot(audit, payment);
    return snapshot ? [{audit, snapshot}] : [];
  });
  // A legacy reversal writer can backfill the old receipt. Upgrade that positive
  // date only when the immutable original registration independently proves it.
  const entries = (payment.metadata as Snapshot['metadata'])?.collectionMovements;
  const normalized = Array.isArray(entries) ? entries.map(entry => {
    if (entry?.kind === 'RECEIVED' && entry.confidence === 'legacy-fallback' &&
        snapshots.some(({audit, snapshot}) => audit.action === 'REGISTER_RECEIPT' && snapshot.status === 'RECEIVED' &&
          snapshot.occurredAt === entry.effectiveAt && typeof entry.amount === 'string' &&
          /^\d+(?:\.\d{1,2})?$/.test(entry.amount) && payment.amount.eq(entry.amount))) {
      return {...entry, confidence: 'authoritative'};
    }
    return entry;
  }) : entries;
  const movements = verifiedCollectionMovements({...payment, metadata: {collectionMovements: normalized} as Prisma.JsonObject});
  if (movements) {
    return movements.every(movement => snapshots.some(({audit, snapshot}) => authorizesMovement(audit, movement) &&
      (provesMovement(snapshot, movement) || (movement.kind === 'RECEIVED' && snapshot.status === 'RECEIVED'
        && snapshot.occurredAt === movement.occurredAt.toISOString() && movement.amount.eq(payment.amount))))) ? movements : [];
  }
  // Old cash records may carry the authoritative date only in their original
  // registration. Cheque clearance and reversals always need stronger evidence.
  const registered = snapshots.find(({audit, snapshot}) => audit.action === 'REGISTER_RECEIPT' && snapshot.status === 'RECEIVED')?.snapshot;
  if (payment.method !== 'CHECK' && ['RECEIVED', 'RECONCILED'].includes(payment.status) &&
      registered?.occurredAt === payment.occurredAt?.toISOString() && payment.occurredAt &&
      !Array.isArray(registered?.metadata?.collectionMovements)) {
    return [{occurredAt: payment.occurredAt, amount: payment.amount, kind: 'RECEIVED'}];
  }
  return [];
}

async function auditedPaymentMovements(db: Prisma.TransactionClient, payments: AccountingPaymentStatus[]) {
  const result = new Map<string, DatedCollectionMovement[]>();
  if (!payments.length) return result;
  const audits = await db.accountingAuditLog.findMany({where: {entityType: 'AccountingPaymentStatus',
    entityId: {in: payments.map(row => row.id)}, action: {in: ['REGISTER_RECEIPT', 'UPDATE_CHECK_STATUS', 'REVERSE_RECEIPT']}},
    select: {entityId: true, action: true, afterState: true}});
  const byPayment = new Map<string, Audit[]>();
  for (const audit of audits) {
    if (!audit.entityId) continue;
    const bucket = byPayment.get(audit.entityId) ?? [];
    bucket.push(audit);
    byPayment.set(audit.entityId, bucket);
  }
  for (const payment of payments) result.set(payment.id, recordedMovements(payment, byPayment.get(payment.id) ?? []));
  return result;
}

export async function mirroredCashReversals(db: Prisma.TransactionClient, ids: string[]) {
  const result = new Map<string, CashMovement[]>();
  if (!ids.length) return result;
  // The caller has already verified the posting and attributed receipt shares.
  // Read just the linked source's signed evidence even when its original contract
  // is outside the seller scope. Its original owner is not disclosed.
  const payments = await db.accountingPaymentStatus.findMany({where: {id: {in: ids}, status: 'REVERSED'}});
  const byPayment = await auditedPaymentMovements(db, payments);
  for (const payment of payments) {
    const reversals = byPayment.get(payment.id)!.flatMap(movement => {
      if (movement.kind !== 'REVERSED') return [];
      const amount = amountInToman(movement.amount, payment.currency)?.times(10);
      return amount ? [{kind: 'refund' as const, occurredAt: movement.occurredAt.toISOString(), amount: amount.toFixed()}] : [];
    });
    if (reversals.length) result.set(payment.id, reversals);
  }
  return result;
}

export async function recordedCashMovements(context: CommitmentEvidenceContext, ordinary: Map<string, string>) {
  const {db, month} = context;
  const instruments: Prisma.AccountingPaymentStatusWhereInput = {
    method: {in: ['CASH', 'BANK_TRANSFER', 'CARD', 'CHECK']}, status: {in: ['EXPECTED', 'RECEIVED', 'RECONCILED', 'REVERSED']},
  };
  const partner = await partnerReceipts(context, {...instruments, contractId: null}, true);
  const direct = ordinary.size ? await db.accountingPaymentStatus.findMany({where: {
    ...instruments, contractId: {in: [...ordinary.keys()]},
  }}) : [];
  const payments = direct.concat(partner.payments);
  const linked = await treasuryPaymentIds(db, payments.map(row => row.id), true);
  const candidates = payments.filter(payment => !linked.has(payment.id));
  const movements = await auditedPaymentMovements(db, candidates);
  const result: CashContribution[] = [];
  for (const payment of candidates) {
    const reference = payment.contractId ? ordinary.get(payment.contractId) : partner.references.get(payment.id);
    if (!reference) continue;
    for (const movement of movements.get(payment.id)!) {
      if (movement.occurredAt < month.start || movement.occurredAt >= month.end) continue;
      const value = amountInToman(movement.amount, payment.currency);
      if (!value || value.isZero()) continue;
      const note = value.isNegative() ? 'برگشت وجه' : receiptLabels[payment.method];
      result.push({occurredAt: movement.occurredAt, reference, value, note, source: {kind: 'payment',
        contractId: payment.contractId ?? undefined, contractNumber: payment.contractId ? reference : undefined,
        ...partner.caseIds.get(payment.id), summary: note}});
    }
  }
  return result;
}
