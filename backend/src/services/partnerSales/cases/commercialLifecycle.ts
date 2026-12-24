import { hasCommercialDispatchObligation } from '../../dispatchFinancialFollowup';
import { partnerCommercialEditStatus } from './commercialEditStatus';
import { readPartnerCaseRecovery } from './creationRecoveryMetadata';
import { recordPartnerRecommitment } from './recommitment';
import { assertContractOperationMinimums } from '../../operationMinimumGuard';
import { recordPartnerCommercialCorrectionFinality } from './commercialCorrectionFinality';
import { readCasePricingPresentation } from './pricingResponse';
import { appendPartnerCommercialEvent } from './commercialEvents';
import { randomUUID } from 'node:crypto';
import { Prisma, type SalesContract } from '@prisma/client';
import { partnerCommercialStatus, type PartnerCommercialState } from '@sabalanerp/partner-sales-contracts';
import { finishCommercialCorrection, readCommercialExpiryDays } from '../../ordinaryContractLifecycle';
import { currentPricingEvidenceIsValid, readCurrentPartnerCaseViews } from './lifecycle';
import { buildCaseCommitmentEvent } from './events';
import { caseComparableAmount } from '../reporting/comparable';

type Tx = Prisma.TransactionClient;
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
export const isPartnerCommercialFlow = (contract: Pick<SalesContract, 'partnerKind' | 'commercialFlowVersion'>) =>
  contract.partnerKind === 'PARTNER_CUSTOMER' && contract.commercialFlowVersion === 2;
export const partnerDeadlinePassed = (contract: Pick<SalesContract, 'firstFinancialRecordAt' | 'commercialExpiresAt' | 'dispatchExpiryExempt'>, now = new Date()) =>
  !contract.firstFinancialRecordAt && !contract.dispatchExpiryExempt && !!contract.commercialExpiresAt && contract.commercialExpiresAt <= now;

/** Renewal never reactivates a cancelled/voided Case or reopens financial history. */
export function partnerContractCanRenew(contract: Pick<SalesContract, 'partnerKind' | 'commercialFlowVersion' |
  'status' | 'isInactive' | 'firstFinancialRecordAt' | 'commercialExpiresAt' | 'dispatchExpiryExempt'>,
  caseState: string, now = new Date()) {
  return isPartnerCommercialFlow(contract) && !contract.isInactive && !['CANCELLED', 'VOIDED'].includes(caseState)
    && contract.status !== 'CANCELLED' && !contract.firstFinancialRecordAt
    && (contract.status === 'EXPIRED' || partnerDeadlinePassed(contract, now));
}

export async function renewPartnerContract(tx: Tx, input: { caseId: string; actorId: string; revision: number; reason: string }) {
  const reason = input.reason.trim();
  if (!reason) throw new Error('دلیل تمدید قرارداد الزامی است.');
  const { root, contract } = await lockPartnerCommercialContract(tx, input.caseId);
  if (contract.commercialRevision !== input.revision) throw new Error('قرارداد تغییر کرده است؛ صفحه را تازه‌سازی کنید.');
  if (!partnerContractCanRenew(contract, root.state)) throw new Error('قرارداد قابل تمدید نیست.');
  await resetPartnerCommercialApprovals(tx, root.id, input.actorId, reason);
  const updated = await tx.salesContract.update({ where: { id: contract.id }, data: {
    commercialExpiresAt: new Date(Date.now() + (contract.commercialExpiryDays || 10) * 86_400_000),
    signatures: { ...((contract.signatures as Record<string, Prisma.JsonValue>) || {}),
      approve: null, sign: null, customerAcceptance: null, digitalConfirmation: null },
  } });
  await audit(tx, contract.id, input.actorId, 'COMMERCIAL_EXPIRY_RENEWED', contract, updated, reason);
  return updated;
}

export async function lockPartnerCommercialContract(tx: Tx, caseId: string) {
  await tx.$queryRaw`SELECT id FROM partner_sale_cases WHERE id = ${caseId} FOR UPDATE`;
  const root = await tx.partnerSaleCase.findUnique({ where: { id: caseId }, include: { customerContract: true, profile: { select: { userId: true } } } });
  if (!root?.customerContractId) throw new Error('قرارداد مشتری هنوز آماده نشده است.');
  await tx.$queryRaw`SELECT id FROM sales_contracts WHERE id = ${root.customerContractId} FOR UPDATE`;
  const contract = await tx.salesContract.findUniqueOrThrow({ where: { id: root.customerContractId } });
  if (isPartnerCommercialFlow(contract)) {
    const exempt = await hasCommercialDispatchObligation(tx, contract.id) ||
      !!await tx.contractDispatchAuthority.findFirst({ where: { contractId: contract.id, kind: 'MANAGER',
      status: 'APPROVED', revision: contract.commercialRevision } });
    if (contract.dispatchExpiryExempt !== exempt) {
      await tx.salesContract.update({ where: { id: contract.id }, data: { dispatchExpiryExempt: exempt } });
      contract.dispatchExpiryExempt = exempt;
    }
  }
  return { root, contract };
}

export function assertPartnerCommercialAvailable(contract: Pick<SalesContract,
  'isInactive' | 'status' | 'firstFinancialRecordAt' | 'commercialExpiresAt' | 'dispatchExpiryExempt'>) {
  if (contract.isInactive || ['CANCELLED', 'EXPIRED'].includes(contract.status) || partnerDeadlinePassed(contract)) {
    throw new Error('قرارداد لغو، غیرفعال یا منقضی شده است.');
  }
}

async function audit(tx: Tx, contractId: string, actorId: string, action: string, before: unknown, after: unknown, note?: string) {
  await tx.accountingAuditLog.create({ data: { contractId, actorId, action, entityType: 'SalesContract', entityId: contractId,
    beforeState: json(before), afterState: json(after), note: note || null } });
}

async function partnerPreparationIsComplete(tx: Tx, root: { id: string; headRevision: number }) {
  const head = await tx.partnerCaseRevision.findUnique({ where: { caseId_revision: { caseId: root.id, revision: root.headRevision } },
    select: { retailEnvelope: true } });
  return !!head && (head.retailEnvelope as Prisma.JsonObject)?.preparationCompleted !== false;
}

async function assertPartnerPreparationComplete(tx: Tx, root: { id: string; headRevision: number }) {
  if (!await partnerPreparationIsComplete(tx, root)) throw new Error('برنامه تحویل و پرداخت را با محصولات فعلی تطبیق دهید و تکمیل قرارداد را دوباره ثبت کنید.');
}

/** All gates share the Case then Contract lock order. A quote is never a customer acceptance. */
export async function reconcilePartnerCommercialFinality(tx: Tx, caseId: string, actorId: string) {
  const { root, contract } = await lockPartnerCommercialContract(tx, caseId);
  if (!isPartnerCommercialFlow(contract)) return contract;
  if (contract.isInactive || ['CANCELLED', 'EXPIRED'].includes(contract.status)) return contract;
  const owner = { caseId, revision: root.headRevision, integrityHash: root.integrityHash };
  const alreadyFinal = contract.status === 'SIGNED' && contract.salesApprovalRevision === contract.commercialRevision
    && contract.customerAcceptanceRevision === contract.commercialRevision;
  const pricingAccepted = await partnerPreparationIsComplete(tx, root) && root.pricingState === 'READY_TO_FINALIZE'
    && (alreadyFinal || await currentPricingEvidenceIsValid(tx, owner));
  const now = new Date();
  let current = contract;
  if (pricingAccepted && !contract.commercialExpiresAt && !contract.commercialExpiryPausedAt && !contract.firstFinancialRecordAt) {
    const days = await readCommercialExpiryDays(tx);
    current = await tx.salesContract.update({ where: { id: contract.id }, data: {
      commercialStartedAt: now, commercialExpiryDays: days, commercialExpiresAt: new Date(now.getTime() + days * 86_400_000),
    } });
  }
  const state = partnerCommercialStatus({ salesApproved: current.salesApprovalRevision === current.commercialRevision,
    customerAccepted: current.customerAcceptanceRevision === current.commercialRevision,
    pricingAccepted, edited: current.commercialRevision > 1,
    expired: partnerDeadlinePassed(current, now) });
  const status = { NOTE: 'DRAFT', DRAFT: 'PENDING_APPROVAL', CUSTOMER_SIGNED: 'APPROVED', FINAL: 'SIGNED', QUOTED: 'PENDING_APPROVAL', WAITING: 'PENDING_APPROVAL',
    EXPIRED: 'EXPIRED', CANCELLED: 'CANCELLED' }[state] as SalesContract['status'];
  if (state === 'FINAL' && root.state !== 'COMMITTED') {
    const views = await readCurrentPartnerCaseViews(tx, caseId);
    if (!views?.accounting || !root.internalRecordId) throw new Error('شواهد قیمت قرارداد کامل نیست.');
    const eventId = randomUUID(), commandId = randomUUID();
    const maximum = await tx.partnerCaseEvent.aggregate({ where: { caseId }, _max: { sequence: true } });
    const event = buildCaseCommitmentEvent({ eventId, commandId, correlationId: commandId, actorId,
      recordedAt: now.toISOString(), effectiveDate: now.toISOString().slice(0, 10), owner, trigger: 'FINALIZED',
      internalRecordId: root.internalRecordId, salesCreditOwnerId: current.responsibleSellerId!,
      sabalanNetAmount: { amount: caseComparableAmount(views.accounting.totals), currency: views.accounting.totals.currency } });
    await tx.partnerSaleCase.update({ where: { id: caseId }, data: { state: 'COMMITTED',
      stateRevision: { increment: 1 }, committedAt: now, commitmentTrigger: 'FINALIZED',
      committedRevision: root.headRevision, commitmentEventId: eventId } });
    await tx.partnerCaseEvent.create({ data: { id: eventId, caseId, caseRevision: root.headRevision,
      integrityHash: root.integrityHash, sequence: (maximum._max.sequence ?? 0) + 1,
      stateRevision: root.stateRevision + 1, type: 'CASE_COMMITTED', fromState: root.state, toState: 'COMMITTED',
      actorId, commandId, correlationId: commandId, effectiveDate: new Date(`${event.effectiveDate}T00:00:00.000Z`),
      evidence: json({ publicEvent: event, commercialRevision: current.commercialRevision }) } });
  }
  if (state === 'FINAL' && root.state === 'COMMITTED') {
    await recordPartnerRecommitment(tx, root.id, actorId);
    await recordPartnerCommercialCorrectionFinality(tx, root.id, current, actorId);
  }
  const updated = await tx.salesContract.update({ where: { id: current.id }, data: { status } });
  if (state === 'FINAL' && contract.status !== 'SIGNED') await finishCommercialCorrection(tx, contract.id, actorId);
  if (updated.status !== current.status) await audit(tx, current.id, actorId, 'PARTNER_COMMERCIAL_STATUS_CHANGED', current, updated);
  return updated;
}

export async function approvePartnerCommercialSales(tx: Tx, input: { caseId: string; actorId: string; revision: number }) {
  const { root, contract } = await lockPartnerCommercialContract(tx, input.caseId);
  if (!isPartnerCommercialFlow(contract)) throw new Error('این قرارداد در گردش جدید نیست.');
  assertPartnerCommercialAvailable(contract);
  await assertPartnerPreparationComplete(tx, root);
  if (contract.commercialRevision !== input.revision) throw new Error('قرارداد تغییر کرده است؛ صفحه را تازه‌سازی کنید.');
  if (contract.salesApprovalRevision !== input.revision) {
    await assertContractOperationMinimums(tx, contract.id);
    const updated = await tx.salesContract.update({ where: { id: contract.id }, data: {
      salesApprovalRevision: input.revision, approvedBy: input.actorId,
    } });
    await audit(tx, contract.id, input.actorId, 'PARTNER_COMMERCIAL_SALES_APPROVED', contract, updated);
  }
  return reconcilePartnerCommercialFinality(tx, input.caseId, input.actorId);
}

export async function acceptPartnerCustomer(tx: Tx, input: { caseId: string; revision: number; actorId: string;
  method: 'DIGITAL' | 'PAPER'; sessionId?: string }) {
  const { root, contract } = await lockPartnerCommercialContract(tx, input.caseId);
  assertPartnerCommercialAvailable(contract);
  await assertPartnerPreparationComplete(tx, root);
  if (contract.commercialRevision !== input.revision) throw new Error('این نسخه قرارداد تغییر کرده است.');
  if (contract.customerAcceptanceRevision === input.revision) return contract;
  const updated = await tx.salesContract.update({ where: { id: contract.id }, data: {
    customerAcceptanceRevision: input.revision, customerAcceptanceMethod: input.method, signedAt: new Date(),
    ...(input.method === 'DIGITAL' ? { isSigned: true } : {}),
  } });
  await tx.partnerSaleCase.update({ where: { id: root.id }, data: { customerConfirmationState: 'APPROVED', stateRevision: { increment: 1 } } });
  await appendPartnerCommercialEvent(tx, root.id, input.actorId, 'PARTNER_CUSTOMER_ACCEPTED', { commercialRevision: input.revision, method: input.method, sessionId: input.sessionId });
  await audit(tx, contract.id, input.actorId, `PARTNER_CUSTOMER_${input.method}_ACCEPTED`, contract,
    { ...updated, sessionId: input.sessionId });
  return reconcilePartnerCommercialFinality(tx, root.id, input.actorId);
}

export async function rejectPartnerCustomer(tx: Tx, caseId: string, actorId: string) {
  const { root, contract } = await lockPartnerCommercialContract(tx, caseId);
  assertPartnerCommercialAvailable(contract);
  if (contract.customerAcceptanceRevision === contract.commercialRevision) throw new Error('این نسخه قبلاً توسط مشتری پذیرفته شده است.');
  await tx.salesContract.update({ where: { id: contract.id }, data: { customerAcceptanceRevision: null,
    customerAcceptanceMethod: null, signedAt: null, isSigned: false } });
  await tx.partnerSaleCase.update({ where: { id: root.id }, data: { customerConfirmationState: 'REJECTED', stateRevision: { increment: 1 } } });
  await appendPartnerCommercialEvent(tx, root.id, actorId, 'PARTNER_CUSTOMER_REJECTED', { commercialRevision: contract.commercialRevision });
  await audit(tx, contract.id, actorId, 'PARTNER_CUSTOMER_REJECTED', contract, { decision: 'REJECTED' });
  return reconcilePartnerCommercialFinality(tx, caseId, actorId);
}

export async function resetPartnerCommercialApprovals(tx: Tx, caseId: string, actorId: string, reason?: string,
  options: { preserveCustomerAcceptance?: boolean } = {}) {
  const { root, contract } = await lockPartnerCommercialContract(tx, caseId);
  const retainedAcceptance = options.preserveCustomerAcceptance && contract.customerAcceptanceRevision === contract.commercialRevision;
  const updated = await tx.salesContract.update({ where: { id: contract.id }, data: {
    commercialFlowVersion: 2, commercialRevision: { increment: 1 }, status: 'DRAFT', dispatchExpiryExempt: false,
    salesApprovalRevision: null, customerAcceptanceRevision: retainedAcceptance ? contract.commercialRevision + 1 : null,
    approvedBy: null,
    ...(!retainedAcceptance ? { customerAcceptanceMethod: null, signedBy: null, signedAt: null, isSigned: false,
      signedByPhoneNumber: null, verificationCodeId: null } : {}),
  } });
  const { closeContractDispatchDuty } = await import('../../crossWorkspaceDutyAdapters/contractDispatchDutyAdapter');
  const authorities = await tx.contractDispatchAuthority.findMany({ where: { contractId: contract.id,
    kind: { in: ['MANAGER', 'DATE'] }, status: { in: ['PENDING', 'APPROVED'] } } });
  for (const authority of authorities) {
    await tx.contractDispatchAuthority.update({ where: { id: authority.id }, data: { status: 'SUPERSEDED' } });
    await closeContractDispatchDuty(tx, authority.id, actorId, 'SUPERSEDED', reason);
  }
  await tx.partnerSaleCase.update({ where: { id: root.id }, data: { commercialFlowVersion: 1,
    ...(!retainedAcceptance ? { customerConfirmationState: 'RECONFIRMATION_REQUIRED' as const } : {}), stateRevision: { increment: 1 } } });
  await appendPartnerCommercialEvent(tx, root.id, actorId, 'PARTNER_COMMERCIAL_APPROVALS_RESET', {
    commercialRevision: updated.commercialRevision, ...(retainedAcceptance ? { retainedCustomerAcceptanceFromRevision: contract.commercialRevision } : {}) }, reason);
  await tx.contractPublicConfirmation.updateMany({ where: { contractId: contract.id, status: 'PENDING' },
    data: { status: 'CANCELLED', cancelledAt: new Date() } });
  await audit(tx, contract.id, actorId, 'PARTNER_COMMERCIAL_EDIT_RESET', contract, updated, reason);
  return updated;
}

export async function readPartnerCommercialState(tx: Tx, caseId: string,
  response?: 'READY' | 'PARTIAL' | 'WAITING' | 'REJECTED' | 'EXPIRED',
  presentation?: { complete: boolean; resubmittedWaiting: boolean }): Promise<PartnerCommercialState | undefined> {
  return (await readPartnerCommercialDetails(tx, caseId, response, presentation))?.commercial;
}

const commercialRootSelect = {
  id: true,
  state: true, headRevision: true, integrityHash: true, pricingState: true,
  profileId: true, profile: { select: { userId: true } },
  customerContract: { select: { id: true, partnerKind: true, commercialFlowVersion: true,
    status: true, salesApprovalRevision: true, customerAcceptanceRevision: true, commercialRevision: true,
    firstFinancialRecordAt: true, commercialExpiresAt: true, dispatchExpiryExempt: true } },
} satisfies Prisma.PartnerSaleCaseSelect;
type CommercialRoot = Prisma.PartnerSaleCaseGetPayload<{ select: typeof commercialRootSelect }>;

export async function readAccountingCommercialRoots(tx: Tx, caseIds: ReadonlySet<string>) {
  const rows = await tx.partnerSaleCase.findMany({ where: { id: { in: [...caseIds] } }, select: commercialRootSelect });
  return new Map(rows.map(row => [row.id, row]));
}

/** Commercial evidence for an audited Accounting snapshot that already holds
 * the shared Case fence. The owning Case also fences Inquiry successor writes. */
export async function readAccountingCommercialState(tx: Tx, caseId: string,
  commercialRoot?: CommercialRoot): Promise<PartnerCommercialState | undefined> {
  if (commercialRoot && commercialRoot.id !== caseId) throw new Error('Accounting commercial Case mismatch');
  const value = await readPartnerCommercialDetailsInternal(tx, caseId, undefined, undefined, { accountingSnapshot: true, commercialRoot });
  return value && 'commercial' in value ? value.commercial : undefined;
}

/** Reuse only inside this authorized read transaction. The public state reader
 * continues to load current evidence on every independent invocation. */
export async function readPartnerCommercialDetails(tx: Tx, caseId: string,
  response?: 'READY' | 'PARTIAL' | 'WAITING' | 'REJECTED' | 'EXPIRED',
  presentation?: { complete: boolean; resubmittedWaiting: boolean }) {
  const value = await readPartnerCommercialDetailsInternal(tx, caseId, response, presentation);
  return value && 'commercial' in value ? value : undefined;
}

export async function readPartnerCommercialEditingDetails(tx: Tx, caseId: string) {
  const value = await readPartnerCommercialDetailsInternal(tx, caseId, undefined, undefined, { navigationOnly: true });
  return value && 'editingStatus' in value ? value : undefined;
}

async function readPartnerCommercialDetailsInternal(tx: Tx, caseId: string,
  response?: 'READY' | 'PARTIAL' | 'WAITING' | 'REJECTED' | 'EXPIRED',
  presentation?: { complete: boolean; resubmittedWaiting: boolean },
  { navigationOnly = false, accountingSnapshot = false, commercialRoot }: {
    navigationOnly?: boolean; accountingSnapshot?: boolean; commercialRoot?: CommercialRoot;
  } = {}) {
  const root = commercialRoot ?? await tx.partnerSaleCase.findUnique({ where: { id: caseId }, select: commercialRootSelect });
  const contract = root?.customerContract;
  if (!root || !contract || !isPartnerCommercialFlow(contract)) return undefined;
  const final = contract.status === 'SIGNED';
  const salesApproved = contract.salesApprovalRevision === contract.commercialRevision;
  const customerAccepted = contract.customerAcceptanceRevision === contract.commercialRevision;
  // Current approvals and signed, accepted pricing determine Accounting status
  // before Inquiry presentation. Detailed reads still need the technical draft.
  const settledAccounting = accountingSnapshot && final && root.pricingState === 'READY_TO_FINALIZE'
    && salesApproved && customerAccepted;
  let recovery: { draftId: string; baseRevision: number; recovery: Prisma.JsonValue } | null = null;
  let pricingPresentation: Awaited<ReturnType<typeof readCasePricingPresentation>>;
  if (response === undefined && !navigationOnly && !settledAccounting) {
    recovery = await readPartnerCaseRecovery(tx, { ownerUserId: root.profile.userId, contractId: contract.id, caseId });
    if (recovery) {
      const current = await readCasePricingPresentation(tx, { caseId, headRevision: root.headRevision,
        profileId: root.profileId, actorId: root.profile.userId, recovery: recovery.recovery });
      response = current?.state; presentation = current; pricingPresentation = current;
    }
  }
  const validPricing = root.pricingState === 'READY_TO_FINALIZE' && (final || await currentPricingEvidenceIsValid(tx,
    { caseId, revision: root.headRevision, integrityHash: root.integrityHash }, accountingSnapshot ? 'SHARE' : 'UPDATE'));
  // Accepted pricing can precede completion. Only a recorded commitment and
  // signed commercial revision can be presented as final or block further editing.
  const statusPricing = validPricing && (!salesApproved || !customerAccepted || (final && root.state === 'COMMITTED'));
  const expired = contract.status === 'EXPIRED' || partnerDeadlinePassed(contract);
  if (navigationOnly) return { actorId: root.profile.userId,
    editingStatus: partnerCommercialEditStatus({ salesApproved, customerAccepted, pricingAccepted: statusPricing,
      edited: contract.commercialRevision > 1, expired, cancelled: ['CANCELLED', 'VOIDED'].includes(root.state) }),
    expiresAt: contract.commercialExpiresAt?.toISOString() ?? null,
    firstFinancialRecordAt: contract.firstFinancialRecordAt?.toISOString() ?? null };
  const priceRejection = !settledAccounting && await tx.partnerCaseEvent.findFirst({ where: { caseId, caseRevision: root.headRevision, type: 'PARTNER_PRICING_REJECTED' }, select: { id: true } });
  const inquiry = validPricing ? 'ACCEPTED' : response === 'EXPIRED' || response === 'REJECTED'
    || root.pricingState === 'INCOMPLETE' || root.pricingState === 'EXPIRED' ? 'CORRECTION_REQUIRED' : priceRejection ? 'REJECTED' : 'WAITING';
  const commercial: PartnerCommercialState = { version: 1, revision: contract.commercialRevision,
    status: partnerCommercialStatus({ salesApproved, customerAccepted, pricingAccepted: statusPricing,
      pricingReceived: presentation?.complete ?? response === 'READY', inquiryWaiting: presentation?.resubmittedWaiting,
      edited: contract.commercialRevision > 1,
      expired,
      cancelled: ['CANCELLED', 'VOIDED'].includes(root.state) }), salesApproved, customerAccepted, inquiry,
    expiresAt: contract.commercialExpiresAt?.toISOString() ?? null,
    firstFinancialRecordAt: contract.firstFinancialRecordAt?.toISOString() ?? null };
  return { commercial, actorId: root.profile.userId, recovery, pricingPresentation };
}

export async function assertPartnerFinancialFinality(tx: Tx, caseId: string) {
  const { root, contract } = await lockPartnerCommercialContract(tx, caseId);
  if (contract.isInactive || ['CANCELLED', 'VOIDED'].includes(root.state) || contract.status === 'CANCELLED') {
    throw new Error('ثبت مالی برای قرارداد لغو یا غیرفعال مجاز نیست.');
  }
  if (isPartnerCommercialFlow(contract) && (contract.status !== 'SIGNED' || partnerDeadlinePassed(contract)
    || contract.salesApprovalRevision !== contract.commercialRevision || contract.customerAcceptanceRevision !== contract.commercialRevision)) {
    throw new Error('ثبت مالی فقط پس از قطعی‌شدن نسخه جاری قرارداد همکار مجاز است.');
  }
  return contract;
}
