import type { PrismaClient } from '@prisma/client';

export type CustomerChequeQualification = { receipt: boolean; lifecycle: true; manifestSha256: string };
type CustomerChequeCheckpoint = { checksum: string };

export async function recordCustomerChequeAdmission(db: Pick<PrismaClient, '$executeRaw'>, input: {
  deploymentId: string; releaseId: string; buildCommit: string; leaseToken: string;
  checkpoint: CustomerChequeCheckpoint; qualification: CustomerChequeQualification;
}) {
  const { deploymentId, releaseId, buildCommit, leaseToken, checkpoint, qualification } = input;
  const decision = {
    format: 'sabalan-customer-cheque-admission/v1', deploymentId, releaseId, buildCommit,
    checkpointSha256: checkpoint.checksum, ...qualification,
  };
  const changed = await db.$executeRaw`
    UPDATE public.deployment_operations AS d SET "customerChequeAdmission" = ${JSON.stringify(decision)}::jsonb
    WHERE d.id = ${deploymentId} AND d."releaseId" = ${releaseId} AND d."targetCommit" = ${buildCommit}
      AND d."activeKey" = 'production' AND d."leaseToken" = ${leaseToken}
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
  return decision;
}
