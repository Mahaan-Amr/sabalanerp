import type { PrismaClient } from '@prisma/client';

export type CustomerChequeQualification = { receipt: boolean; lifecycle: true; manifestSha256: string };
type CustomerChequeCheckpoint = { checksum: string };

export async function recordCustomerChequeAdmission(db: Pick<PrismaClient, '$transaction'>, input: {
  deploymentId: string; releaseId: string; buildCommit: string; leaseToken: string;
  checkpoint: CustomerChequeCheckpoint; qualification: CustomerChequeQualification; mutationDeadlineMs: number;
}) {
  const { deploymentId, releaseId, buildCommit, leaseToken, checkpoint, qualification, mutationDeadlineMs } = input;
  const remainingMs = mutationDeadlineMs - Date.now();
  if (!Number.isSafeInteger(mutationDeadlineMs) || remainingMs < 2 || remainingMs > 900_000) {
    throw new Error('CUSTOMER_CHEQUE_ADMISSION_DEADLINE_EXCEEDED');
  }
  const maxWait = Math.min(1_000, Math.floor(remainingMs / 2));
  const timeout = Math.min(10_000, remainingMs - maxWait);
  const decision = {
    format: 'sabalan-customer-cheque-admission/v1', deploymentId, releaseId, buildCommit,
    checkpointSha256: checkpoint.checksum, ...qualification,
  };
  await db.$transaction(async transaction => {
    const statementMs = Math.min(timeout, mutationDeadlineMs - Date.now());
    if (statementMs <= 0) throw new Error('CUSTOMER_CHEQUE_ADMISSION_DEADLINE_EXCEEDED');
    await transaction.$queryRaw`SELECT set_config('statement_timeout', ${statementMs + 'ms'}, true),
      set_config('lock_timeout', ${Math.min(1_000, statementMs) + 'ms'}, true)`;
    const changed = await transaction.$executeRaw`
      UPDATE public.deployment_operations AS d SET "customerChequeAdmission" = ${JSON.stringify(decision)}::jsonb
      WHERE d.id = ${deploymentId} AND d."releaseId" = ${releaseId} AND d."targetCommit" = ${buildCommit}
        AND d."activeKey" = 'production' AND d."leaseToken" = ${leaseToken}
        AND clock_timestamp() < ${new Date(mutationDeadlineMs)}::timestamptz
        AND d."leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' AND d.phase = 'MIGRATIONS_APPLIED'
        AND d."customerChequeAdmission" IS NULL AND d."checkpointJson" = ${JSON.stringify(checkpoint)}::jsonb
        AND d."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
        AND d."checkpointJson"->>'deploymentId' = d.id AND d."checkpointJson"->>'releaseId' = d."releaseId"
        AND d."checkpointJson"->>'checksum' ~ '^[0-9a-f]{64}$'
        AND EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
            AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1
            AND a.datname = 'postgres' AND a.application_name = ${`sabalan-lock-${deploymentId}`})
    `;
    if (changed !== 1) throw new Error('CUSTOMER_CHEQUE_ADMISSION_LEASE_OR_CHECKPOINT_UNPROVEN');
  }, { maxWait, timeout });
  return decision;
}
