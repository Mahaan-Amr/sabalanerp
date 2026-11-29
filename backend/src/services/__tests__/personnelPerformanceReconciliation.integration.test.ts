import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Prisma } from '@prisma/client';
import { reconcilePerformanceProjectionSubjects } from '../personnelPerformancePolicyStore';
import { runDailyPerformanceErasure } from '../personnelPerformanceErasureStore';
import { createPartnerLifecycleDatabase } from './partnerCaseLifecycleDatabase';
import { publishPerformanceTestRetentionPolicy } from './personnelPerformanceTestRelease';

test('Personnel maintenance revalidates employment and resumes bounded daily retention assessment', async () => {
  const temporary = await createPartnerLifecycleDatabase({
    repositoryRoot: path.resolve(__dirname, '../../../..'),
    sourceDatabaseUrl: process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL ?? '',
  });
  const foreground = temporary.client();
  const background = temporary.client();
  const input = { actorUserId: null, now: new Date(),
    keyring: { keyId: 'reconciliation-test', key: Buffer.from('0123456789abcdef0123456789abcdef') } };
  try {
    await foreground.$executeRaw`INSERT INTO performance_disclosure_revision (id, revision) VALUES (1, 0)`;
    const whileForegroundHoldsFence = async (update: (tx: Prisma.TransactionClient) => Promise<unknown>, compete: () => Promise<unknown>) => {
      let entered!: () => void;
      const holding = new Promise<void>(resolve => { entered = resolve; });
      let unlock!: () => void;
      const release = new Promise<void>(resolve => { unlock = resolve; });
      const writer = foreground.$transaction(async tx => {
        await tx.$queryRaw`SELECT revision FROM performance_disclosure_revision WHERE id = 1 FOR UPDATE`;
        await update(tx);
        entered();
        await release;
      });
      try {
        await Promise.race([writer, holding]);
        await compete();
      } finally {
        unlock();
        await writer;
      }
    };
    let maintenance: ReturnType<typeof reconcilePerformanceProjectionSubjects> | undefined;
    try {
      await whileForegroundHoldsFence(async () => undefined, async () => {
        maintenance = reconcilePerformanceProjectionSubjects(background, input);
        assert.equal(await Promise.race([maintenance, delay(1000).then(() => 'blocked')]), null);
      });
      const actorId = 'reconciliation-test-actor';
      await foreground.user.create({ data: { id: actorId, username: actorId, email: `${actorId}@example.invalid`,
        password: 'not-a-login', firstName: 'Reconciliation', lastName: 'Actor' } });
      const person = await foreground.personnel.create({ data: { firstName: 'Reconciliation', lastName: 'Fixture' } });
      const relationship = await foreground.hrEmploymentRelationship.create({ data: {
        personnelId: person.id, status: 'ACTIVE', effectiveFrom: new Date('2010-01-01Z'), createdBy: actorId,
      } });
      const subject = await foreground.performanceSubject.create({ data: {
        stableKey: 'reconciliation-subject', nonDisplayKey: 'reconciliation-private', personnelId: person.id,
        employmentRelationshipId: relationship.id, createdByUserId: actorId,
      } });
      await whileForegroundHoldsFence(async tx => {
        await tx.hrEmploymentRelationship.update({ where: { id: relationship.id },
          data: { status: 'ENDED', effectiveTo: new Date(), endReason: 'Reconciliation test' } });
      }, async () => {
        maintenance = reconcilePerformanceProjectionSubjects(background, input);
        const deadline = Date.now() + 3000;
        do {
          const [state] = await foreground.$queryRaw<Array<{ waiting: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
              AND wait_event_type = 'Lock' AND query LIKE '%performance_disclosure_revision%FOR UPDATE%') AS waiting`;
          if (state.waiting) return;
          await delay(15);
        } while (Date.now() < deadline);
        assert.fail('reconciliation did not wait for the employment change at the disclosure fence');
      });
      assert.equal(await maintenance, null);
      assert.equal(await foreground.performanceCurrentLevelProjection.count({ where: { subjectId: subject.id } }), 0);

      const migration = readFileSync(path.resolve(__dirname,
        '../../../prisma/migrations/20261129123000_performance_retention_assessment_schedule/migration.sql'), 'utf8');
      await foreground.$transaction(async tx => {
        for (const statement of migration.split(';').map(value => value.trim()).filter(Boolean)) {
          await tx.$executeRawUnsafe(statement);
        }
      });
      await publishPerformanceTestRetentionPolicy(foreground, actorId);
      const evaluation = (index: number) => ({ id: `reconciliation-evaluation-${String(index).padStart(2, '0')}`,
        stableKey: `evaluation-${index}`, subjectId: subject.id, measurementFrom: new Date(Date.UTC(2010, 0, index + 1)),
        measurementTo: new Date(Date.UTC(2010, 0, index + 2)), createdByUserId: actorId });
      await foreground.performanceEvaluation.createMany({ data: Array.from({ length: 11 }, (_, index) => evaluation(index)) });
      const savedThreshold = process.env.PERFORMANCE_ERASURE_BULK_THRESHOLD;
      process.env.PERFORMANCE_ERASURE_BULK_THRESHOLD = '100';
      try {
        const now = new Date();
        await runDailyPerformanceErasure(background, now);
        assert.equal(await foreground.performanceRetentionState.count(), 10, 'one tick assesses only one page');
        await runDailyPerformanceErasure(foreground, now);
        assert.equal(await foreground.performanceRetentionState.count(), 11, 'another worker resumes the same assessment');
        await foreground.performanceEvaluation.create({ data: evaluation(11) });
        await whileForegroundHoldsFence(async () => undefined, async () => {
          assert.deepEqual(await Promise.race([
            runDailyPerformanceErasure(background, now), delay(1000).then(() => 'blocked'),
          ]), { prepared: 0, executed: [] });
        });
        assert.equal(await foreground.performanceRetentionState.count(), 11, 'a completed day does not reassess');
        await runDailyPerformanceErasure(background, new Date(now.getTime() + 86400000));
        await runDailyPerformanceErasure(background, new Date(now.getTime() + 86400000));
        assert.equal(await foreground.performanceRetentionState.count(), 12, 'the next daily assessment visits new evaluations');
      } finally {
        if (savedThreshold === undefined) delete process.env.PERFORMANCE_ERASURE_BULK_THRESHOLD;
        else process.env.PERFORMANCE_ERASURE_BULK_THRESHOLD = savedThreshold;
      }
    } finally {
      await maintenance?.catch(() => undefined);
    }
  } finally {
    await Promise.all([foreground.$disconnect(), background.$disconnect()]);
    await temporary.cleanup();
  }
});
