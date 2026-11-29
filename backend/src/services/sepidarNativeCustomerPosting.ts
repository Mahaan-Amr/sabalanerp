import { isDeepStrictEqual } from 'node:util';
import { Prisma, type PrismaClient } from '@prisma/client';
import { customerAccountOperationEvidence, recordCustomerAccountOperation, resolveCustomerWorkspace,
  type SepidarNativeOpeningExecution } from './accountingCustomerWorkspace';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { listPostedTrialBalance } from './accountingLedgerPrismaRepository';
import { parseCustomerAccountOperation } from './parseCustomerAccountOperation';
import { readReconciledSepidarCustomerEvidence, readSepidarCustomerOpeningPreparation } from './prepareSepidarCustomerOpening';
import { requireSepidarCustomerOpeningWithin } from './sepidarCustomerOpeningAdmission';

type ManifestLine = {
  destinationKey: string;
  actorId: string;
  sourceCustomerId: string;
  sourceVoucherItemId: string;
  totalRials: string;
  commandHash: string;
  idempotencyKey: string;
};

const reject = () => { throw new Error('SEPIDAR_OPENING_POSTING_REJECTED'); };

export async function createSepidarNativeCustomerPostingGateway(database: PrismaClient, input: {
  source: Buffer; bookId: string; counterAccountId: string; basisAt: string; execution: SepidarNativeOpeningExecution;
}) {
  const { execution, basisAt, source, bookId, counterAccountId } = input;
  const basis = new Date(basisAt);
  const actor = { id: execution.authorizedBy, profile: 'ACCOUNTANT' as const };
  const { rows, sourcePackageHash } = readReconciledSepidarCustomerEvidence(source);
  const bySource = new Map(rows.map(row => [row.sourceVoucherItemId, row]));
  const [principal] = await database.$queryRaw<Array<{ verified: boolean }>>`
    SELECT session_user = 'sabalan_application_runtime' AND current_user = session_user
      AND EXISTS (SELECT FROM pg_catalog.pg_roles role WHERE role.rolname = session_user
        AND role.rolcanlogin AND NOT (role.rolsuper OR role.rolcreatedb OR role.rolcreaterole
          OR role.rolinherit OR role.rolreplication OR role.rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members member WHERE member.roleid = role.oid OR member.member = role.oid))
      AS verified
  `;
  if (principal?.verified !== true || bySource.size !== 57) reject();

  return {
    readWorkspace: (line: ManifestLine, body: unknown) => database.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const command = parseCustomerAccountOperation(body, actor);
      const sourceRow = bySource.get(line.sourceVoucherItemId);
      const resolved = await resolveCustomerWorkspace(tx, line.destinationKey);
      const profileId = resolved.profile?.id;
      if (!sourceRow || sourceRow.targetWorkspaceKey !== line.destinationKey || sourceRow.sourceCustomerId !== line.sourceCustomerId
        || line.actorId !== actor.id || resolved.book?.id !== bookId
        || hashAccountingEvidence(customerAccountOperationEvidence(resolved.customerId, command)) !== line.commandHash) return reject();

      if (profileId) {
        await requireSepidarCustomerOpeningWithin(tx, { bookId, profileId, actorId: actor.id, occurredAt: basis,
          counterAccountId, commandHash: line.commandHash, sourcePackageHash, sourceCustomerId: line.sourceCustomerId,
          sourceVoucherItemId: line.sourceVoucherItemId, idempotencyKey: line.idempotencyKey });
      } else if (line.destinationKey !== 'customer:' + resolved.customerId || !resolved.customer || resolved.customer.cardDeletedAt) {
        return reject();
      }

      const priorByKey = await tx.accountingCustomerOpeningReview.findUnique({ where: { idempotencyKey: line.idempotencyKey } });
      if (priorByKey && priorByKey.profileId !== profileId) return reject();
      const openingReview = profileId
        ? await tx.accountingCustomerOpeningReview.findUnique({ where: { profileId } })
        : null;
      if (openingReview) {
        const evidence = openingReview.evidence as { voucherIds?: string[]; sepidarExecution?: SepidarNativeOpeningExecution };
        if (evidence.sepidarExecution && !isDeepStrictEqual(execution, evidence.sepidarExecution)) return reject();
        if (evidence.voucherIds?.length) {
          const vouchers = await tx.accountingLedgerVoucher.count({ where: { id: { in: evidence.voucherIds },
            bookId, periodId: command.periodId, documentDate: basis, status: 'POSTED' } });
          if (vouchers !== evidence.voucherIds.length) return reject();
        }
        return { bookId, openingReview: { ...openingReview, basisAt: openingReview.basisAt.toISOString(),
          totalRials: openingReview.totalRials.toString(), transferRials: openingReview.transferRials.toString() } };
      }
      const reproduced = await readSepidarCustomerOpeningPreparation(tx, sourceRow, { actor, basisAt: basis, bookId,
        counterAccountId, periodId: command.periodId, postingRuleId: command.postingRuleId }, command.openingReview?.expectedSnapshotHash);
      if (!isDeepStrictEqual(reproduced.manifestLine, line)) return reject();
      return { bookId, openingSnapshotHash: reproduced.command.openingReview?.expectedSnapshotHash, openingSources: [] };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }),

    async readFiscalYear(_line: ManifestLine, periodId: string) {
      const period = await database.accountingPostingPeriod.findFirst({ where: { id: periodId, status: 'OPEN',
        fiscalYear: { bookId } }, select: { fiscalYearId: true } });
      return period?.fiscalYearId;
    },

    async readTrialBalance(fiscalYearId: string) {
      const rows = await listPostedTrialBalance(database, { bookId, fiscalYearId });
      return rows.map(row => ({ accountId: row.accountId, debitRials: row.debitRials.toString(), creditRials: row.creditRials.toString() }));
    },

    postOperation: (line: ManifestLine, body: unknown) =>
      recordCustomerAccountOperation(database, line.destinationKey, parseCustomerAccountOperation(body, actor), execution),
  };
}
