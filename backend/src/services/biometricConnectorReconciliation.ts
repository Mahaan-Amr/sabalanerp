import { purgeExpiredBiometricCaptures } from './biometricStagedCaptureMaintenance';
import { createHash } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { dispatchRecoveryIntegrityHash } from './dispatchDocumentAuditRecovery';

export const reconcileBiometricConnectorChallenges = async (prisma: PrismaClient, input: { actorId: string; now?: Date }) => {
  const now = input.now || new Date();
  return prisma.$transaction(async (tx) => {
    const actor = await tx.user.findFirst({ where: { id: input.actorId, role: 'ADMIN', isActive: true, erasedAt: null }, select: { id: true } });
    if (!actor) throw new Error('Biometric connector reconciliation requires an active system administrator');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('BIOMETRIC_CONNECTOR_RECONCILIATION'))`;
    await purgeExpiredBiometricCaptures(tx, now);
    const abandonedBefore = new Date(now.getTime() - 5 * 60_000);
    const staleFilter = { OR: [{ status: 'ISSUED', expiresAt: { lt: now } },
      { status: 'PROCESSING', processingStartedAt: { lt: abandonedBefore } }] };
    const stale = await tx.biometricConnectorChallenge.findMany({ where: staleFilter, select: { id: true } });
    const ids = stale.map(row => row.id).sort();
    let reconciledCount = 0;
    if (ids.length) {
      const lockChallenges = (prefix: string, challengeIds: string[]) => tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${prefix} || key))
        FROM jsonb_array_elements_text(${JSON.stringify(challengeIds)}::jsonb) AS challenge(key)
        ORDER BY key COLLATE "C"`;
      await lockChallenges('BIOMETRIC_CONNECTOR_CHALLENGE:', ids);
      const changed = await tx.$queryRaw<Array<{
        id: string; status: string; workstationId: string; operation: string; issuedAt: Date; expiresAt: Date;
      }>>`
        WITH stale AS MATERIALIZED (
          SELECT id, status, "workstationId", operation, "issuedAt", "expiresAt"
          FROM biometric_connector_challenges
          WHERE id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
            AND ((status = 'ISSUED' AND "expiresAt" < ${now})
              OR (status = 'PROCESSING' AND "processingStartedAt" < ${abandonedBefore}))
          FOR UPDATE
        ), changed AS (
          UPDATE biometric_connector_challenges challenge
          SET status = 'FAILED', "completedAt" = ${now}
          FROM stale WHERE challenge.id = stale.id
          RETURNING challenge.id
        )
        SELECT stale.* FROM stale JOIN changed USING (id)`;
      reconciledCount = changed.length;
      if (changed.length) {
        const changedIds = changed.map(row => row.id).sort();
        await lockChallenges('DISPATCH_AUDIT:BIOMETRIC_CONNECTOR_CHALLENGE:', changedIds);
        const aggregateType = 'BIOMETRIC_CONNECTOR_CHALLENGE';
        const exceptionType = 'BIOMETRIC_CONNECTOR_COMMAND_UNRECONCILED';
        const eventType = 'UNRECONCILED_COMMAND_FAILED';
        const recordedAt = now.toISOString();
        const [existing, previous] = await Promise.all([
          tx.dispatchEvidenceException.findMany({
            where: { exceptionType, aggregateType, aggregateId: { in: changedIds }, status: 'OPEN' },
            select: { aggregateId: true },
          }),
          tx.$queryRaw<Array<{ aggregateId: string; eventHash: string }>>`
            SELECT DISTINCT ON ("aggregateId") "aggregateId", "eventHash" FROM dispatch_lifecycle_audits
            WHERE "aggregateType" = ${aggregateType}
              AND "aggregateId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(changedIds)}::jsonb))
            ORDER BY "aggregateId", "recordedAt" DESC, id DESC`,
        ]);
        const withException = new Set(existing.map(row => row.aggregateId));
        const previousHashes = new Map(previous.map(row => [row.aggregateId, row.eventHash]));
        const exceptions: Prisma.DispatchEvidenceExceptionCreateManyInput[] = [];
        const events: Prisma.DispatchLifecycleAuditCreateManyInput[] = [];
        for (const challenge of changed) {
          const evidence = { workstationId: challenge.workstationId, operation: challenge.operation,
            previousStatus: challenge.status, reconciledAt: recordedAt };
          const exceptionCreated = !withException.has(challenge.id);
          if (exceptionCreated) exceptions.push({
            exceptionType, aggregateType, aggregateId: challenge.id, createdBy: input.actorId,
            detail: { ...evidence, issuedAt: challenge.issuedAt.toISOString(), expiresAt: challenge.expiresAt.toISOString() },
          });
          const payload = { ...evidence, challengeId: challenge.id, exceptionCreated };
          const previousHash = previousHashes.get(challenge.id) ?? null;
          const eventHash = dispatchRecoveryIntegrityHash({ aggregateType, aggregateId: challenge.id,
            eventType, payload, actorId: input.actorId, recordedAt, previousHash });
          events.push({ aggregateType, aggregateId: challenge.id, eventType,
            payload, actorId: input.actorId, recordedAt: now, previousHash, eventHash });
        }
        if (exceptions.length) await tx.dispatchEvidenceException.createMany({ data: exceptions });
        await tx.dispatchLifecycleAudit.createMany({ data: events });
      }
    }
    const statusCounts = await tx.biometricConnectorChallenge.groupBy({ by: ['status'], _count: { _all: true } });
    const report = { reconciledAt: now.toISOString(), staleCommandsFailed: reconciledCount,
      statusCounts: Object.fromEntries(statusCounts.map((item) => [item.status, item._count._all])) };
    return { ...report, reportHash: createHash('sha256').update(JSON.stringify(report)).digest('hex') };
  });
};
