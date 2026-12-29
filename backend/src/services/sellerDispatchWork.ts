import type { Prisma } from '@prisma/client';
import { getEffectiveUserAccess } from './effectiveAccessService';
import { projectAccountingDispatchCandidateSummary, projectAccountingDispatchLines } from './accountingDispatchCandidatePresentation';
import { readAccountingDispatchContinuity } from './accountingDispatchContinuity';

type Tx = Prisma.TransactionClient;
export const sellerDispatchAction = 'SELLER_DISPATCH_REVIEW';
export const sellerDispatchSource = 'SELLER_DISPATCH';

export async function mayManageSellerDispatch(tx: Tx, actorId: string) {
  const actor = await tx.user.findUnique({ where: { id: actorId },
    select: { role: true, isActive: true, partnerProfile: { select: { id: true } } } });
  return Boolean(actor?.isActive && !actor.partnerProfile && ['ADMIN', 'MANAGER'].includes(actor.role));
}

export async function readSellerDispatchLoading(tx: Tx, loadingId: string) {
  const loading = await tx.logisticsLoading.findUnique({
    where: { id: loadingId },
    select: {
      id: true, status: true, loadingNumber: true, partnerCaseId: true,
      partnerCase: { select: { customerContractId: true, customerContract: { select: { contractNumber: true } }, profile: { select: { userId: true, state: true } } } },
      canonicalAllocationRevisions: {
        orderBy: [{ revisionNumber: 'desc' }, { id: 'asc' }],
        select: { id: true, snapshot: true, queueTurnId: true, queueTurn: { select: { driverSource: true } },
          lines: { orderBy: { id: 'asc' }, select: { id: true, sourceContractId: true, quantity: true, unit: true, snapshot: true } },
          candidate: { select: { id: true, status: true, pickupVerification: { select: { verifiedAt: true } },
            waybills: { where: { status: { in: ['ISSUED', 'EXIT_RECORDED'] } }, select: { id: true, number: true, status: true,
              exitAuthorizations: { where: { status: 'ACTIVE', validUntil: { gt: new Date() } }, select: { id: true } } } } } },
        },
      },
    },
  });
  if (!loading || loading.status !== 'FINALIZED') return null;
  const current = new Map<string, typeof loading.canonicalAllocationRevisions[number]>();
  for (const revision of loading.canonicalAllocationRevisions) {
    if (!current.has(revision.queueTurnId)) current.set(revision.queueTurnId, revision);
  }
  const revisions = [...current.values()];
  if (!revisions.length) return null;
  const contractIds = [...new Set(revisions.flatMap(revision => revision.lines.map(line => line.sourceContractId).filter((id): id is string => !!id)))];
  let sellerId: string;
  let contracts: Array<{ id: string; contractNumber: string }>;
  if (loading.partnerCaseId) {
    if (!loading.partnerCase?.customerContractId || !loading.partnerCase.customerContract || loading.partnerCase.profile.state !== 'ACTIVE' || contractIds.length) return null;
    sellerId = loading.partnerCase.profile.userId;
    contracts = [{ id: loading.partnerCase.customerContractId, contractNumber: loading.partnerCase.customerContract.contractNumber }];
  } else {
    if (!contractIds.length || revisions.some(revision => revision.lines.some(line => !line.sourceContractId))) return null;
    const sources = await tx.salesContract.findMany({ where: { id: { in: contractIds }, partnerCaseId: null, partnerKind: null },
      select: { id: true, contractNumber: true, responsibleSellerId: true } });
    if (sources.length !== contractIds.length || new Set(sources.map(contract => contract.responsibleSellerId)).size !== 1) return null;
    sellerId = sources[0].responsibleSellerId;
    contracts = sources.map(({ id, contractNumber }) => ({ id, contractNumber }));
  }
  const seller = await tx.user.findUnique({ where: { id: sellerId },
    select: { role: true, isActive: true, partnerProfile: { select: { id: true } } } });
  if (!seller?.isActive || Boolean(seller.partnerProfile) !== Boolean(loading.partnerCaseId)) return null;
  if (!seller.partnerProfile) {
    const access = await getEffectiveUserAccess(tx, { userId: sellerId, userRole: seller.role });
    if (!access.workspaces.some(item => item.workspace === 'sales') ||
        !access.features.some(item => item.feature === 'sales_contracts_view')) return null;
  }
  return { ...loading, revisions, sellerId, contracts, contractId: contracts[0].id };
}

export function sellerDispatchLoadingContext(loading: NonNullable<Awaited<ReturnType<typeof readSellerDispatchLoading>>>) {
  const summary = projectAccountingDispatchCandidateSummary(loading.revisions[0].snapshot);
  const contractNumbers = loading.contracts.map(contract => contract.contractNumber);
  const contractLabel = contractNumbers.length === 1 ? 'قرارداد' : 'قراردادهای';
  const reference = contractNumbers.map(number => number.replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)])).join('، ');
  const title = ['رسیدگی به بارگیری', `${contractLabel} ${reference}`, summary.customerName].filter(Boolean).join(' · ');
  return { title, customerName: summary.customerName, projectName: summary.projectName, projectAddress: summary.projectAddress,
    contractNumbers };
}

export function sellerDispatchLoadingParts(loading: NonNullable<Awaited<ReturnType<typeof readSellerDispatchLoading>>>) {
  return loading.revisions.flatMap(revision => {
    if (!revision.candidate) return [];
    const { driverName, plate, vehicleType } = projectAccountingDispatchCandidateSummary(revision.snapshot);
    const lines = projectAccountingDispatchLines(revision.lines).map((line, index) => ({
      ...line, id: revision.lines[index].id, quantity: revision.lines[index].quantity.toFixed(),
      contractNumber: line.contractNumber ?? loading.contracts.find(contract =>
        contract.id === (revision.lines[index].sourceContractId ?? loading.contractId))?.contractNumber ?? null,
    }));
    return [{
      id: revision.candidate.id, queueTurnId: revision.queueTurnId, source: revision.queueTurn.driverSource, driverName, plate, vehicleType, lines,
      pickupVerified: Boolean(revision.candidate.pickupVerification?.verifiedAt),
      waybills: revision.candidate.waybills.map(waybill => ({ id: waybill.id, number: waybill.number.toString(),
        exitRecorded: waybill.status === 'EXIT_RECORDED',
        closed: waybill.status === 'EXIT_RECORDED' || waybill.exitAuthorizations.length > 0 })),
    }];
  });
}

export async function hasOpenSellerDispatchDuty(tx: Tx, loadingId: string) {
  return Boolean(await tx.crossWorkspaceDuty.findFirst({
    where: { sourceType: sellerDispatchSource, sourceId: loadingId, status: 'OPEN' },
    select: { id: true },
  }));
}

export async function authorizeSellerDispatch(tx: Tx, actorId: string, loadingId: string, options: { lock?: boolean } = {}) {
  if (options.lock) {
    await tx.$executeRaw`LOCK TABLE "sales_contracts" IN ROW SHARE MODE`;
    await tx.$queryRaw`SELECT "id" FROM "accounting_dispatch_continuity" WHERE "id" = 'company' FOR SHARE`;
  }
  const mode = await readAccountingDispatchContinuity(tx);
  if (!mode.activatedAt) return null;
  const loading = await readSellerDispatchLoading(tx, loadingId);
  if (!loading || (loading.sellerId !== actorId && !await mayManageSellerDispatch(tx, actorId))) return null;
  const stableKey = `${sellerDispatchSource}:${loadingId}:${mode.revision}`;
  if (options.lock) await tx.$queryRaw`SELECT "id" FROM "hr_duties" WHERE "stableKey" = ${stableKey} FOR UPDATE`;
  const duty = await tx.crossWorkspaceDuty.findUnique({ where: { stableKey },
    select: { status: true, currentAssigneeUserId: true } });
  return duty?.status === 'OPEN' && duty.currentAssigneeUserId === loading.sellerId ? loading : null;
}

export async function readSellerDispatchDuty(tx: Tx, actorId: string, loadingId: string, options: { lock?: boolean } = {}) {
  const open = await authorizeSellerDispatch(tx, actorId, loadingId, options);
  if (open) return { loading: open, canAct: true };
  const completed = await tx.crossWorkspaceDuty.findFirst({
    where: { sourceType: sellerDispatchSource, sourceId: loadingId, status: 'COMPLETED' },
    orderBy: { sourceVersion: 'desc' }, select: { currentAssigneeUserId: true },
  });
  if (!completed) return null;
  const loading = await readSellerDispatchLoading(tx, loadingId);
  if (!loading || completed.currentAssigneeUserId !== loading.sellerId ||
      (loading.sellerId !== actorId && !await mayManageSellerDispatch(tx, actorId))) return null;
  return { loading, canAct: false };
}

export async function synchronizeSellerDispatchDuty(tx: Tx, loadingId: string, actorId: string, revision?: number) {
  const mode = revision === undefined ? await readAccountingDispatchContinuity(tx) : { revision, activatedAt: true };
  if (!mode.activatedAt) return;
  const loading = await readSellerDispatchLoading(tx, loadingId);
  if (!loading || loading.revisions.some(item => !item.candidate || !['PENDING', 'ACCEPTED'].includes(item.candidate.status)) ||
      loading.revisions.every(item => item.candidate?.waybills.some(waybill => waybill.status === 'EXIT_RECORDED' || waybill.exitAuthorizations.length))) return;
  const definition = { destinationWorkspaceCode: 'SALES', destinationFeatureCode: 'SALES_CONTRACTS_VIEW',
    allowedFieldsJson: ['title', 'description'], allowedEvidenceJson: [], allowedActionCodesJson: [],
    responseSchemaJson: { type: 'object', properties: {}, additionalProperties: false }, isActive: true };
  await tx.crossWorkspaceDutyEnvelope.upsert({ where: { code_version: { code: sellerDispatchAction, version: 1 } },
    update: {}, create: { ...definition, code: sellerDispatchAction, version: 1, createdByUserId: actorId } });
  const stableKey = `${sellerDispatchSource}:${loadingId}:${mode.revision}`;
  const duty = await tx.crossWorkspaceDuty.upsert({ where: { stableKey }, update: {}, create: {
    stableKey, sourceType: sellerDispatchSource, sourceId: loadingId, sourceActionCode: sellerDispatchAction,
    sourceVersion: mode.revision, envelopeCode: sellerDispatchAction, envelopeVersion: 1,
    destinationWorkspaceCode: 'SALES', destinationQueueCode: sellerDispatchAction, currentAssigneeUserId: loading.sellerId,
    sourceActorUserId: actorId, createdByUserId: actorId,
  } });
  await tx.crossWorkspaceDutyAssignmentHistory.upsert({ where: { dutyId_sequence: { dutyId: duty.id, sequence: 1 } },
    update: {}, create: { dutyId: duty.id, sequence: 1, assignedUserId: loading.sellerId, destinationWorkspaceCode: 'SALES',
      destinationQueueCode: sellerDispatchAction, startedAt: new Date(), changedByUserId: actorId, policyVersion: 1 } });
  await tx.crossWorkspaceDutyAuditVersion.upsert({ where: { dutyId_version: { dutyId: duty.id, version: 1 } },
    update: {}, create: { dutyId: duty.id, version: 1, eventCode: 'ASSIGNED', actorUserId: actorId, sourceVersion: mode.revision,
      envelopeVersion: 1, policyVersion: 1, afterJson: { status: 'OPEN', currentAssigneeUserId: loading.sellerId } } });
}

export async function closeSellerDispatchDuties(tx: Tx, actorId: string, status: 'COMPLETED' | 'CANCELLED', loadingId?: string) {
  const now = new Date();
  const duties = await tx.crossWorkspaceDuty.findMany({ where: { sourceType: sellerDispatchSource, status: 'OPEN',
    ...(loadingId ? { sourceId: loadingId } : {}) }, select: { id: true, sourceVersion: true, sourceId: true, currentAssigneeUserId: true } });
  for (const duty of duties) {
    const closed = await tx.crossWorkspaceDuty.updateMany({ where: { id: duty.id, status: 'OPEN' }, data: { status,
      ...(status === 'COMPLETED' ? { structuredResultJson: {} } : {}),
      respondedAt: status === 'COMPLETED' ? now : null, respondedByUserId: status === 'COMPLETED' ? actorId : null } });
    if (!closed.count) continue;
    if (status === 'CANCELLED' && duty.currentAssigneeUserId) {
      const sessions = await tx.dispatchConfirmationSession.findMany({ where: { status: 'ACTIVE',
        continuityRevision: duty.sourceVersion,
        waybill: { candidate: { allocationRevision: { loadingId: duty.sourceId } } },
      }, select: { id: true } });
      const ids = sessions.map(session => session.id);
      if (ids.length) {
        await tx.dispatchConfirmationSession.updateMany({ where: { id: { in: ids }, status: 'ACTIVE' },
          data: { status: 'CANCELLED', cancelledAt: now } });
        await tx.dispatchOtpChallenge.updateMany({ where: { sessionId: { in: ids }, invalidatedAt: null },
          data: { invalidatedAt: now } });
      }
    }
    await tx.crossWorkspaceDutyAssignmentHistory.updateMany({ where: { dutyId: duty.id, endedAt: null },
      data: { endedAt: now, endReason: status, changedByUserId: actorId } });
    await tx.crossWorkspaceDutyAuditVersion.create({ data: { dutyId: duty.id, version: 2, eventCode: status,
      actorUserId: actorId, sourceVersion: duty.sourceVersion, envelopeVersion: 1, policyVersion: 1, afterJson: { status } } });
  }
}
