import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { guardPhysicalExitIntegrityHash } from '../physicalGateExit';
import { planHistoricalBuyerConfirmations, recordHistoricalBuyerConfirmations } from '../historicalBuyerConfirmations';

test('historical confirmation preserves full returns, previous confirmations, and a frozen exit population', async () => {
  const cutoff = new Date('2026-12-14T12:00:00Z');
  const occurredAt = new Date('2026-12-13T10:00:00Z');
  const snapshot = { occurredAt: occurredAt.toISOString() };
  const writes: unknown[] = [];
  const exits = [
    { id: 'to-confirm', deliveryReceipt: null },
    { id: 'pending', deliveryReceipt: { id: 'r1', status: 'PENDING' } },
    { id: 'returned', deliveryReceipt: { id: 'r2', status: 'RETURNED' } },
    { id: 'confirmed', deliveryReceipt: { id: 'r3', status: 'CONFIRMED' } },
  ].map(row => ({ ...row, occurredAt, snapshot, integrityHash: guardPhysicalExitIntegrityHash(snapshot) }));
  const db = {
    user: { findFirst: async () => ({ id: 'actor', role: 'ADMIN' }) },
    guardPhysicalExit: { findMany: async () => exits },
    manualOutageExit: { findMany: async () => [] },
    securityVehicleMovement: { findMany: async () => [] },
    dispatchDeliveryReceipt: {
      updateMany: async (input: { where: { physicalExitId: string }; data: unknown }) => {
        if (input.where.physicalExitId === 'pending') { writes.push(input); return { count: 1 }; }
        return { count: 0 };
      },
      createMany: async (input: unknown) => { writes.push(input); return { count: 1 }; },
    },
  } as unknown as Prisma.TransactionClient;
  const manifest = await planHistoricalBuyerConfirmations(db, cutoff);
  assert.deepEqual(manifest.entries.map(row => row.id), ['pending', 'to-confirm']);
  assert.deepEqual(manifest.conflicts.map(row => row.id), ['returned']);
  assert.equal(manifest.alreadyConfirmed, 1);
  exits.push({ ...exits[0], id: 'late-recorded-exit' });
  assert.deepEqual(await recordHistoricalBuyerConfirmations(db, { actorId: 'actor', manifest, now: cutoff }),
    { recorded: 2, skipped: 0, conflicts: 1 });
  assert.equal(writes.length, 2);
  assert.match(JSON.stringify(writes), /historicalConfirmationCutoff/);
  assert.doesNotMatch(JSON.stringify(writes), /late-recorded-exit|returned|r3/);
});
