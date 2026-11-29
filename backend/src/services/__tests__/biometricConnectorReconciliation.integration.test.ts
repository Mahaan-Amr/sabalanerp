import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { reconcileBiometricConnectorChallenges } from '../biometricConnectorReconciliation';

test('reconciliation keeps each stale challenge and its audit atomic and leaves current challenges alone', async () => {
  const url = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/sabalanerp'
    && url.port === '55432', 'Existing local Docker database required');
  const schema = 'qa_biometric_reconcile_' + randomUUID().replaceAll('-', '');
  const owner = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  url.searchParams.set('schema', schema);
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  try {
    await owner.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    for (const table of ['biometric_connector_challenges', 'dispatch_evidence_exceptions', 'dispatch_lifecycle_audits']) {
      await owner.$executeRawUnsafe(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
    }
    await owner.$executeRawUnsafe(`CREATE TYPE "${schema}"."UserRole" AS ENUM ('ADMIN', 'USER')`);
    await owner.$executeRawUnsafe(`CREATE TABLE "${schema}".users (
      id text PRIMARY KEY, role "${schema}"."UserRole" NOT NULL, "isActive" boolean NOT NULL, "erasedAt" TIMESTAMP(3))`);
    await db.$executeRaw`INSERT INTO users (id, role, "isActive") VALUES ('admin', 'ADMIN', true)`;
    const now = new Date('2026-11-29T09:00:00Z');
    const past = new Date('2026-11-29T08:00:00Z');
    const future = new Date('2026-11-29T10:00:00Z');
    await db.biometricConnectorChallenge.createMany({ data: [
      { id: 'expired', status: 'ISSUED', expiresAt: past },
      { id: 'abandoned', status: 'PROCESSING', processingStartedAt: past, expiresAt: future },
      { id: 'current', status: 'ISSUED', expiresAt: future },
    ].map(row => ({ ...row, nonceHash: row.id, workstationId: 'desk', actorId: 'admin',
      operation: 'VERIFY', subjectId: 'subject', contextId: 'context', commandDigest: 'digest', issuedAt: past })) });
    const first = await reconcileBiometricConnectorChallenges(db, { actorId: 'admin', now });
    assert.equal(first.staleCommandsFailed, 2);
    assert.deepEqual(first.statusCounts, { FAILED: 2, ISSUED: 1 });
    assert.equal(await db.dispatchEvidenceException.count(), 2);
    const events = await db.dispatchLifecycleAudit.findMany({ orderBy: { aggregateId: 'asc' } });
    assert.deepEqual(events.map(event => [event.aggregateId, (event.payload as { previousStatus: string }).previousStatus]),
      [['abandoned', 'PROCESSING'], ['expired', 'ISSUED']]);
    assert.equal((await reconcileBiometricConnectorChallenges(db, { actorId: 'admin', now })).staleCommandsFailed, 0);
    assert.equal(await db.dispatchLifecycleAudit.count(), 2);
  } finally {
    await db.$disconnect();
    await owner.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await owner.$disconnect();
  }
});
