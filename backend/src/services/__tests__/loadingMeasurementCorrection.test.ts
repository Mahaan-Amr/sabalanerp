import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma, type PrismaClient } from '@prisma/client';
import { correctExitedLoadingMeasurement, readLoadingMeasurementCorrections } from '../dispatchAllocation';

function fixture(role = 'MANAGER') {
  const events: Array<Record<string, unknown>> = [];
  const allocation = {
    sealedAt: new Date(),
    physicalExit: { id: 'guard-exit' } as { id: string } | null,
    manualOutageExit: null as { id: string; status: string } | null,
    lines: [{ id: 'sealed-line', productRowId: 'stone', unit: 'squareMeter', quantity: new Prisma.Decimal('95.8') }],
  };
  const audit = {
    findMany: async () => events,
    findFirst: async () => events.at(-1) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const event = { id: 'measurement-audit', ...data };
      events.push(event);
      return event;
    },
  };
  const tx = {
    $queryRaw: async () => [],
    $executeRawUnsafe: async () => 1,
    partnerOperationsControl: { findUnique: async () => null },
    user: { findUnique: async () => ({ role, isActive: true }) },
    logisticsLoading: { findUnique: async () => ({ status: 'FINALIZED', partnerCaseId: null }) },
    logisticsAllocationRevision: { findMany: async () => [allocation] },
    dispatchLifecycleAudit: audit,
  };
  const db = { ...tx, $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) } as unknown as PrismaClient;
  return { db, events, allocation };
}

const command = { loadingId: 'loading-fixture', productRowId: 'stone', expectedQuantity: '95.8',
  actorId: 'manager', correlationId: 'request-origin', reason: 'واحد اندازه‌گیری اشتباه بوده است' };

test('records one audited display correction and preserves sealed shipment evidence', async () => {
  const { db, events, allocation } = fixture();
  const first = await correctExitedLoadingMeasurement(db, command);
  assert.equal(first.ok, true);
  assert.deepEqual(await correctExitedLoadingMeasurement(db, { ...command, correlationId: 'retry' }), first);
  assert.equal(events.length, 1);
  assert.equal(allocation.lines[0].unit, 'squareMeter');
  assert.deepEqual(await readLoadingMeasurementCorrections(db, command.loadingId), [
    { productRowId: 'stone', quantity: '95.8', unit: 'meter', reason: command.reason },
  ]);
  events[0].eventHash = 'invalid';
  assert.deepEqual(await readLoadingMeasurementCorrections(db, command.loadingId), []);
});

test('rejects non-managers, a stale quantity, and an unapproved manual exit', async () => {
  const operator = fixture('USER');
  assert.equal((await correctExitedLoadingMeasurement(operator.db, command)).ok, false);
  assert.equal(operator.events.length, 0);

  const manager = fixture('ADMIN');
  await assert.rejects(correctExitedLoadingMeasurement(manager.db, { ...command, expectedQuantity: '38.32' }), /مقدار ثبت‌شده/);
  manager.allocation.physicalExit = null;
  manager.allocation.manualOutageExit = { id: 'manual-exit', status: 'PENDING_APPROVALS' };
  await assert.rejects(correctExitedLoadingMeasurement(manager.db, command), /خروج قلم/);
  assert.equal(manager.events.length, 0);
  manager.allocation.manualOutageExit.status = 'REGISTERED';
  assert.equal((await correctExitedLoadingMeasurement(manager.db, command)).ok, true);
});
