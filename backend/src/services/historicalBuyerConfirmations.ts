import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { canReadLogisticsReport } from './logisticsReportAccess';
import { guardPhysicalExitIntegrityHash } from './physicalGateExit';

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
type Kind = 'physical' | 'paper' | 'legacy';
type Entry = { kind: Kind; id: string; occurredAt: string };
type Manifest = { version: 1; cutoffAt: string; entries: Entry[]; conflicts: Entry[]; alreadyConfirmed: number };

const legacyWhere = (cutoff: Date) => ({
  loadingId: { not: null }, status: 'EXITED', direction: 'OUTBOUND', voidedAt: null, occurredAt: { lte: cutoff },
  purpose: { in: ['SALES_EXIT', 'CUSTOMER_PERSONAL_CAR_EXIT'] },
  loading: { canonicalAllocationRevisions: { none: {} } },
}) satisfies Prisma.SecurityVehicleMovementWhereInput;
const legacySelect = {
  id: true, occurredAt: true, historicalBuyerConfirmation: { select: { movementId: true } },
  loading: { select: { securityVehicleMovements: {
    where: { direction: 'INBOUND', purpose: 'SALES_RETURN', status: 'INFO_COMPLETED', voidedAt: null },
    select: { id: true }, take: 1,
  } } },
} satisfies Prisma.SecurityVehicleMovementSelect;
const receiptSelect = { id: true, status: true } as const;
const sourceSelect = { id: true, snapshot: true, integrityHash: true, deliveryReceipt: { select: receiptSelect } } as const;

export async function planHistoricalBuyerConfirmations(db: Prisma.TransactionClient, cutoff: Date): Promise<Manifest> {
  const [physical, paper, legacy] = await Promise.all([
    db.guardPhysicalExit.findMany({ where: { occurredAt: { lte: cutoff } }, select: { ...sourceSelect, occurredAt: true } }),
    db.manualOutageExit.findMany({ where: { status: 'REGISTERED', actualOccurredAt: { lte: cutoff }, allocationRevision: { physicalExit: null } },
      select: { ...sourceSelect, actualOccurredAt: true } }),
    db.securityVehicleMovement.findMany({ where: legacyWhere(cutoff), select: legacySelect }),
  ]);
  const manifest: Manifest = { version: 1, cutoffAt: cutoff.toISOString(), entries: [], conflicts: [], alreadyConfirmed: 0 };
  for (const row of [...physical.map(row => ({ ...row, kind: 'physical' as const, date: row.occurredAt, field: 'occurredAt' })),
    ...paper.map(row => ({ ...row, kind: 'paper' as const, date: row.actualOccurredAt, field: 'actualOccurredAt' }))]) {
    const entry = { kind: row.kind, id: row.id, occurredAt: row.date.toISOString() };
    if (row.deliveryReceipt?.status === 'CONFIRMED') { manifest.alreadyConfirmed++; continue; }
    const snapshot = record(row.snapshot);
    const valid = snapshot[row.field] === entry.occurredAt && guardPhysicalExitIntegrityHash(snapshot) === row.integrityHash;
    (valid && row.deliveryReceipt?.status !== 'RETURNED' ? manifest.entries : manifest.conflicts).push(entry);
  }
  for (const row of legacy) {
    if (row.historicalBuyerConfirmation) { manifest.alreadyConfirmed++; continue; }
    const entry: Entry = { kind: 'legacy', id: row.id, occurredAt: row.occurredAt.toISOString() };
    (row.loading?.securityVehicleMovements.length === 0 ? manifest.entries : manifest.conflicts).push(entry);
  }
  const byKey = (a: Entry, b: Entry) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id);
  manifest.entries.sort(byKey);
  manifest.conflicts.sort(byKey);
  return manifest;
}

export const historicalManifestFingerprint = (manifest: Manifest) =>
  createHash('sha256').update(JSON.stringify(manifest)).digest('hex');

export async function recordHistoricalBuyerConfirmations(db: Prisma.TransactionClient, input: {
  actorId: string; manifest: Manifest; now: Date;
}) {
  const { actorId, manifest, now } = input;
  const cutoff = new Date(manifest.cutoffAt);
  if (!Number.isFinite(cutoff.getTime()) || cutoff > now) throw new Error('Invalid historical cutoff.');
  const actor = await db.user.findFirst({ where: { id: actorId, isActive: true, erasedAt: null }, select: { id: true, role: true } });
  if (!actor || !await canReadLogisticsReport(db, actor, now)) throw new Error('Company management authority is required.');
  const current = await planHistoricalBuyerConfirmations(db, cutoff);
  const candidateKeys = new Set(current.entries.map(row => JSON.stringify(row)));
  let recorded = 0, skipped = 0;
  for (const row of manifest.entries) {
    if (!candidateKeys.has(JSON.stringify(row))) { skipped++; continue; }
    if (row.kind === 'legacy') {
      recorded += (await db.historicalMovementBuyerConfirmation.createMany({
        data: [{ movementId: row.id, cutoffAt: cutoff, recordedBy: actorId, recordedAt: now }], skipDuplicates: true,
      })).count;
      continue;
    }
    const identity = row.kind === 'physical' ? { physicalExitId: row.id } : { manualOutageExitId: row.id };
    const outcome = { status: 'CONFIRMED' as const, confirmedAt: now, confirmedBy: actorId, historicalConfirmationCutoff: cutoff };
    const updated = await db.dispatchDeliveryReceipt.updateMany({
      where: { ...identity, status: 'PENDING' }, data: { ...outcome, outcomeVersion: { increment: 1 } },
    });
    recorded += updated.count || (await db.dispatchDeliveryReceipt.createMany({
      data: [{ ...identity, ...outcome, outcomeVersion: 1, createdAt: now }], skipDuplicates: true,
    })).count;
  }
  return { recorded, skipped, conflicts: current.conflicts.length };
}
