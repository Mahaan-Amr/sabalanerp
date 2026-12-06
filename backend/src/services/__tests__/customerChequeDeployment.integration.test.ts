import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { Client } from 'pg';
import { recordCustomerChequeAdmission } from '../customerChequeDeployment';
import { createTemporaryConcurrencyDatabase } from './shipmentStatementConcurrency/database';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('the protected controller records one cheque decision only with the exact owned checkpoint and live leases', {
  skip: !url, timeout: 240_000,
}, async () => {
  const fixture = await createTemporaryConcurrencyDatabase({
    repositoryRoot: path.resolve(process.cwd(), '..'), sourceDatabaseUrl: url!, migrateEmptySchema: true,
  });
  const db = fixture.client();
  const deploymentId = 'deploy-test-cheque-' + randomBytes(8).toString('hex');
  const releaseId = 'test-cheque-' + randomBytes(8).toString('hex');
  const buildCommit = 'a'.repeat(40);
  const leaseToken = randomBytes(32).toString('hex');
  const checkpoint = {
    deploymentId, releaseId, checksum: 'b'.repeat(64), localVerified: true, remoteVerified: true,
    restoreVerified: true, manifestReadable: true,
  };
  const qualification = { receipt: false, lifecycle: true as const, manifestSha256: 'c'.repeat(64) };
  const owned = { deploymentId, releaseId, buildCommit, leaseToken, checkpoint, qualification, mutationDeadlineMs: Date.now() + 60_000 };
  const postgres = new URL(url!);
  postgres.pathname = '/postgres';
  postgres.searchParams.set('application_name', 'sabalan-lock-' + deploymentId);
  const lockOwner = new Client({ connectionString: postgres.href, connectionTimeoutMillis: 5_000 });
  const rejection = /CUSTOMER_CHEQUE_ADMISSION_LEASE_OR_CHECKPOINT_UNPROVEN/;
  try {
    await db.deploymentOperation.create({ data: {
      id: deploymentId, releaseId, targetCommit: buildCommit, owner: 'fixture', phase: 'MIGRATIONS_APPLIED',
      activeKey: 'production', leaseToken, leaseExpiresAt: new Date(Date.now() + 60_000),
      heartbeatAt: new Date(), startedAt: new Date(), checkpointJson: checkpoint,
    } });
    await assert.rejects(recordCustomerChequeAdmission(db, owned), rejection);
    await lockOwner.connect();
    const lock = await lockOwner.query('SELECT pg_try_advisory_lock(741936425::bigint) AS owned');
    assert.equal(lock.rows[0].owned, true);
    await assert.rejects(recordCustomerChequeAdmission(db, { ...owned, leaseToken: 'wrong-token' }), rejection);
    await assert.rejects(recordCustomerChequeAdmission(db, {
      ...owned, checkpoint: { ...checkpoint, checksum: 'f'.repeat(64) },
    }), rejection);
    await assert.rejects(recordCustomerChequeAdmission(db, { ...owned, mutationDeadlineMs: Date.now() - 1 }),
      /CUSTOMER_CHEQUE_ADMISSION_DEADLINE_EXCEEDED/);
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM public.deployment_operations WHERE id = ${deploymentId} FOR UPDATE`;
      await assert.rejects(recordCustomerChequeAdmission(db, owned), /lock timeout/);
    }, { timeout: 5000 });
    assert.deepEqual(await recordCustomerChequeAdmission(db, owned), {
      format: 'sabalan-customer-cheque-admission/v1', deploymentId, releaseId, buildCommit,
      checkpointSha256: checkpoint.checksum, ...qualification,
    });
    await assert.rejects(recordCustomerChequeAdmission(db, owned), rejection);
    const check = () => db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL SESSION AUTHORIZATION sabalan_application_runtime`;
      const [row] = await tx.$queryRaw<Array<{ receipt: boolean; lifecycle: boolean }>>`
        SELECT public.customer_cheque_receipt_runtime_admitted(${buildCommit}, ${releaseId}) AS receipt,
          public.customer_cheque_lifecycle_runtime_admitted(${buildCommit}, ${releaseId}) AS lifecycle
      `;
      return row;
    });
    assert.deepEqual(await check(), { receipt: false, lifecycle: false });
    await db.deploymentOperation.update({ where: { id: deploymentId }, data: { phase: 'COMPLETED', activeKey: null } });
    assert.deepEqual(await check(), { receipt: false, lifecycle: true });
    await db.deploymentOperation.update({ where: { id: deploymentId }, data: { phase: 'COMPLETED_WITH_NOTIFICATION_FAILURE' } });
    assert.deepEqual(await check(), { receipt: false, lifecycle: true });
    await db.deploymentOperation.update({ where: { id: deploymentId }, data: { phase: 'RECOVERY_REQUIRED' } });
    assert.deepEqual(await check(), { receipt: false, lifecycle: false });
  } finally {
    await lockOwner.end();
    await db.$disconnect();
    await fixture.cleanup();
  }
});
