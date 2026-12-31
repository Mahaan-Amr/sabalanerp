import { projectCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import { readContractEditSession } from '../../contractEditSessionRead';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  PaymentPlanSchema,
  canonicalHash,
  inquiryConfigurationHash,
  partnerError,
  type PartnerCommand,
  type Result,
} from '@sabalanerp/partner-sales-contracts';
import { createAuditedPartnerAuthorization } from '../authorization/audited';
import { readAuthorizationDecisionByCorrelation } from '../../effectiveAuthorization/audit';
import { decodeTechnicalRecovery } from './technicalRecoveryRecords';
import { calculatePartnerCanonicalRetail, calculatePartnerCanonicalWholesale } from './canonicalWholesale';
import { decodeTechnicalSavedSnapshot } from './technicalSavedRecords';
import { SUBMISSION_EVIDENCE_OPERATION } from './submissionEvidence';
import type { PartnerCaseDependencies } from './aggregate';
import type { ResolvedCaseDraft } from './revisions';
import { parseInquiryDefinition } from '../inquiries/definition';
import { assertContractEditOwnership, PrismaContractEditSessionStore } from '../../contractEditSessionService';

type Transaction = Prisma.TransactionClient;
type DraftCommand = Extract<PartnerCommand, { type: 'CASE_SUBMIT' | 'CASE_DRAFT_REVISE' }>;

const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function requireCompleteCustomerParty(input: { displayName: string; phone?: string; address?: string }):
Result<{ displayName: string; phone: string; address?: string }> {
  const displayName = input.displayName.trim();
  if (!displayName || !input.phone) {
    return { ok: false, error: partnerError('INVALID_PAYLOAD') };
  }
  return { ok: true, value: { displayName, phone: input.phone, ...(input.address?.trim() ? { address: input.address.trim() } : {}) } };
}

/** Atomically binds immutable technical evidence on first save and records
 * later corrected recovery revisions without replacing earlier evidence. The
 * editable lease remains unavailable through the recovery API. */
export async function consumePrismaPartnerTechnicalRecovery(tx: Transaction, input: {
  actorId: string;
  recoveryId: string;
  recoveryRevision: number;
  caseId: string;
  customerContractId?: string;
}): Promise<Result<void>> {
  const current = await readContractEditSession(tx, input.recoveryId);
  const recovery = decodeTechnicalRecovery(current?.recovery);
  if (!current || current.ownerUserId !== input.actorId || current.purpose !== 'PARTNER_TECHNICAL') {
    return { ok: false, error: partnerError('NOT_FOUND') };
  }
  const boundCaseId = typeof recovery?.partnerCaseId === 'string' ? recovery.partnerCaseId : undefined;
  if ((boundCaseId && boundCaseId !== input.caseId) ||
      (input.customerContractId && current.contractId !== null && current.contractId !== input.customerContractId) ||
      recovery?.recoveryRevision !== input.recoveryRevision) {
    return { ok: false, error: partnerError('ROW_STALE') };
  }
  const evidence = { schemaVersion: 1, caseId: input.caseId,
    ...(input.customerContractId ? { customerContractId: input.customerContractId } : {}),
    recoveryRevision: input.recoveryRevision, validatedSnapshots: recovery.validatedSnapshots };
  const payloadHash = await canonicalHash(evidence);
  const evidencePrefix = input.customerContractId ? 'contract' : 'case';
  const originalKey = `${evidencePrefix}-v1`;
  const findEvidence = (key: string) => tx.partnerCommandOutcome.findUnique({
    where: { actorId_operation_targetScope_key: { actorId: input.actorId,
      operation: SUBMISSION_EVIDENCE_OPERATION, targetScope: input.recoveryId, key } },
  });
  const original = await findEvidence(originalKey);
  if (original && await canonicalHash(original.outcome) !== original.payloadHash) {
    return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
  }
  const originalEvidence = object(original?.outcome);
  if (original && original.payloadHash !== payloadHash &&
      (boundCaseId !== input.caseId || originalEvidence?.caseId !== input.caseId ||
        originalEvidence?.customerContractId !== input.customerContractId ||
        typeof originalEvidence?.recoveryRevision !== 'number' ||
        originalEvidence.recoveryRevision >= input.recoveryRevision)) {
    return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
  }
  const evidenceKey = original && original.payloadHash !== payloadHash
    ? `${evidencePrefix}-recovery-${input.recoveryRevision}` : originalKey;
  const prior = evidenceKey === originalKey ? original : await findEvidence(evidenceKey);
  if (prior && (prior.payloadHash !== payloadHash || await canonicalHash(prior.outcome) !== prior.payloadHash)) {
    return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
  }
  if (!prior) await tx.$executeRaw`INSERT INTO partner_command_outcomes
    (id, "actorId", operation, "targetScope", key, "payloadHash", outcome)
    VALUES (${randomUUID()}, ${input.actorId}, ${SUBMISSION_EVIDENCE_OPERATION}, ${input.recoveryId},
      ${evidenceKey}, ${payloadHash}, ${JSON.stringify(evidence)}::jsonb)`;
  const nextRecovery = json({ ...recovery, partnerCaseId: input.caseId });
  if (!input.customerContractId) {
    if (boundCaseId === input.caseId) return { ok: true, value: undefined };
    const updated = await tx.salesContractEditSession.updateMany({ where: { id: current.id, contractId: null,
      ownerUserId: input.actorId, purpose: 'PARTNER_TECHNICAL', recovery: { equals: json(current.recovery) } },
      data: { recovery: nextRecovery } });
    return updated.count === 1 ? { ok: true, value: undefined }
      : { ok: false, error: partnerError('ROW_STALE') };
  }
  if (current.contractId === input.customerContractId && boundCaseId === input.caseId) return { ok: true, value: undefined };
  const updated = await tx.salesContractEditSession.updateMany({ where: { id: current.id, contractId: null,
    ownerUserId: input.actorId, purpose: 'PARTNER_TECHNICAL', recovery: { equals: json(current.recovery) } },
    data: { contractId: input.customerContractId, recovery: nextRecovery } });
  return updated.count === 1 ? { ok: true, value: undefined }
    : { ok: false, error: partnerError('ROW_STALE') };
}

function phone(values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const digits = value.replace(/\D/g, '');
    const normalized = digits.startsWith('0098') ? `0${digits.slice(4)}`
      : digits.startsWith('98') && digits.length === 12 ? `0${digits.slice(2)}`
        : digits.startsWith('9') && digits.length === 10 ? `0${digits}` : digits;
    if (/^09\d{9}$/.test(normalized)) return normalized;
  }
  return undefined;
}

/** Resolves the opaque technical recovery and every mutable business identity
 * in the command transaction. No browser-provided display, price, terms or
 * authority value is trusted by the Case aggregate. */
export async function resolvePrismaPartnerCaseDraft(tx: Transaction, input: {
  actorId: string;
  command: DraftCommand;
  purpose?: 'QUOTE';
  expectedCustomerContractId?: string;
  revisionAuthority?: 'CASE_EDIT_LEASE' | 'CORRECTION_WORKFLOW';
}): Promise<Result<ResolvedCaseDraft>> {
  const { command, actorId } = input;
  const session = await readContractEditSession(tx, command.intent.recoveryId);
  const recovery = decodeTechnicalRecovery(session?.recovery);
  const boundCaseId = typeof recovery?.partnerCaseId === 'string' ? recovery.partnerCaseId : undefined;
  const revisionBound = command.type !== 'CASE_DRAFT_REVISE' || (input.revisionAuthority && (
    (input.expectedCustomerContractId && session?.contractId === input.expectedCustomerContractId) ||
    (!input.expectedCustomerContractId && session?.contractId === null && boundCaseId === command.expected.caseId)
  ));
  if (!session || session.ownerUserId !== actorId || session.purpose !== 'PARTNER_TECHNICAL' ||
      (command.type === 'CASE_SUBMIT' && session.contractId && input.purpose !== 'QUOTE') ||
      !revisionBound) {
    return { ok: false, error: partnerError('NOT_FOUND') };
  }
  if (command.type === 'CASE_DRAFT_REVISE' && input.revisionAuthority === 'CASE_EDIT_LEASE') {
    const ownership = await assertContractEditOwnership(new PrismaContractEditSessionStore(tx), {
      draftId: command.editLease.recoveryId, userId: actorId,
      browserSessionId: command.editLease.browserSessionId, leaseToken: command.editLease.leaseToken,
      baseRevision: command.editLease.baseRevision,
    });
    if (!ownership.ok) return { ok: false, error: partnerError(ownership.code === 'revision-conflict'
      ? 'ROW_STALE' : ownership.code === 'edit-session-missing' ? 'NOT_FOUND' : 'FORBIDDEN') };
    if (input.expectedCustomerContractId
      ? ownership.session.contractId !== input.expectedCustomerContractId
      : ownership.session.contractId !== null || boundCaseId !== command.expected.caseId) {
      return { ok: false, error: partnerError('NOT_FOUND') };
    }
  }
  const history = object(session.recovery)?.validatedSnapshots;
  if (!recovery || recovery.recoveryRevision !== command.intent.recoveryRevision || !Array.isArray(history)) {
    return { ok: false, error: partnerError('ROW_STALE') };
  }
  let saved: Awaited<ReturnType<typeof decodeTechnicalSavedSnapshot>> | undefined;
  for (const candidate of history) {
    const decoded = await decodeTechnicalSavedSnapshot(candidate);
    if (decoded?.view.recoveryRevision === command.intent.recoveryRevision) saved = decoded;
  }
  if (!saved || saved.sessionId !== session.id || saved.view.recoveryId !== session.draftId) {
    return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
  }

  const serviceIds = command.intent.serviceRows?.map(row => row.serviceRowId) ?? [];
  const savedServiceIds = saved.serviceRows?.map(row => row.serviceRowId) ?? [];
  if (serviceIds.length !== savedServiceIds.length || new Set(serviceIds).size !== serviceIds.length || serviceIds.some(id => !savedServiceIds.includes(id))) return { ok: false, error: partnerError('CONFIG_MISMATCH') };
  const profile = await tx.partnerProfile.findUnique({ where: { userId: actorId }, select: {
    id: true, state: true,
    user: { select: { departmentId: true } },
    commercialAccount: { select: { id: true,
      identities: { orderBy: { version: 'desc' }, take: 1 },
    } },
  } });
  const account = profile?.commercialAccount;
  const identity = account?.identities[0];
  if (!profile || profile.state !== 'ACTIVE' || !account || !identity || !profile.user.departmentId) {
    return { ok: false, error: partnerError('PARTNER_NOT_ACTIVE') };
  }
  const customer = await tx.crmCustomer.findUnique({ where: { id: command.intent.customerId }, select: {
    id: true, firstName: true, lastName: true, companyName: true, address: true, homeAddress: true, workAddress: true,
    homeNumber: true, workNumber: true, projectManagerNumber: true, partnerOwnerProfileId: true,
    phoneNumbers: { where: { isActive: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
    primaryContact: { select: { mobile: true, phone: true } },
  } });
  const customerPhone = customer && phone([
    ...customer.phoneNumbers.map(item => item.number), customer.primaryContact?.mobile, customer.primaryContact?.phone,
    customer.projectManagerNumber, customer.homeNumber, customer.workNumber,
  ]);
  if (!customer || customer.partnerOwnerProfileId !== profile.id || !customerPhone) {
    return { ok: false, error: partnerError('NOT_FOUND') };
  }
  if (!command.intent.projectId) return { ok: false, error: partnerError('INVALID_PAYLOAD') };
  await tx.$executeRaw`SELECT set_config('sabalan.partner_crm_profile', ${profile.id}, true)`;
  const customerProject = await tx.projectAddress.findFirst({ where: {
    id: command.intent.projectId, customerId: customer.id, isActive: true,
  }, select: { customerId: true, projectName: true, address: true } });
  const legacyProject = customerProject ? null : await tx.crmPotentialProject.findUnique({ where: { id: command.intent.projectId },
    select: { customerId: true, responsibleSellerId: true, wonSalesContractId: true, partnerRevision: true,
      title: true, address: true } });
  if (!customerProject && (!legacyProject || legacyProject.customerId !== customer.id ||
      legacyProject.responsibleSellerId !== actorId || legacyProject.partnerRevision === null ||
      (command.type === 'CASE_SUBMIT' && legacyProject.wonSalesContractId !== null))) {
    return { ok: false, error: partnerError('NOT_FOUND') };
  }
  const project = customerProject
    ? { title: customerProject.projectName?.trim() || customerProject.address, address: customerProject.address }
    : { title: legacyProject!.title, address: legacyProject!.address };

  const materialBindings = command.intent.additionalMaterialApprovals ?? [];
  const approvalRowIds = [...new Set([...command.intent.rows.flatMap(row => row.approvedRowBinding ? [row.approvedRowBinding.rowId] : []),
    ...materialBindings.map(row => row.approvedRowBinding.rowId)])];
  const approvals = await tx.partnerInquiryApproval.findMany({ where: { rowId: { in: approvalRowIds } },
    select: { rowId: true, wholesaleUnitPrice: true, wholesaleMandatory: true, currency: true,
      row: { select: { configurationHash: true, definition: true } } } });
  if (approvals.length !== approvalRowIds.length || new Set(approvals.map(item => item.rowId)).size !== approvals.length) {
    return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
  }
  const graphIds = new Set<string>(saved.graph.rows.map(row => row.productRowId));
  const supplemental = saved.identities.filter(item => !graphIds.has(item.productRowId));
  if (materialBindings.some(binding => !supplemental.some(item =>
      binding.pricingSubjectId === item.productRowId))) return { ok: false, error: partnerError('CONFIG_MISMATCH') };
  const additionalMaterialApprovals: ResolvedCaseDraft['additionalMaterialApprovals'] = [];
  const additionalRates = new Map<string, string>();
  const additionalMandatoryPolicies = new Map<string, unknown>();
  for (const identity of supplemental) {
    const binding = materialBindings.find(item => item.pricingSubjectId === identity.productRowId);
    if (!binding) continue;
    const approval = approvals.find(item => item.rowId === binding.approvedRowBinding.rowId);
    const definition = approval && parseInquiryDefinition(approval.row.definition);
    const currentSubjectHash = await inquiryConfigurationHash(identity.identity);
    const approvedSubjectHash = definition && await inquiryConfigurationHash(definition.identity);
    const approvedLegacyHash = definition && await canonicalHash(definition.identity);
    if (!approval || approval.currency !== 'IRT' || !definition || definition.identity.partnerSellerId !== actorId ||
        approvedSubjectHash !== currentSubjectHash ||
        (approval.row.configurationHash !== approvedSubjectHash && approval.row.configurationHash !== approvedLegacyHash)) {
      return { ok: false, error: partnerError('CONFIG_MISMATCH') };
    }
    const configurationHash = approval.row.configurationHash;
    const rate = approval.wholesaleUnitPrice.toString();
    const previousRate = additionalRates.get(identity.identity.catalogProductId);
    if (previousRate && previousRate !== rate) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
    additionalRates.set(identity.identity.catalogProductId, rate);
    if (identity.productRowId.startsWith('layer-material:')) additionalMandatoryPolicies.set(identity.productRowId.slice('layer-material:'.length), approval.wholesaleMandatory);
    additionalMaterialApprovals.push({ pricingSubjectId: identity.productRowId, configurationHash,
      catalogProductId: identity.identity.catalogProductId, wholesaleUnitPriceAmount: rate });
  }
  const rows: ResolvedCaseDraft['rows'] = [];
  const catalog = object(saved.context)?.catalog;
  const catalogProducts = Array.isArray(object(catalog)?.products) ? object(catalog)!.products as unknown[] : [];
  const operationsByProduct = new Map(projectCanonicalProductGraph(saved.graph, 'accounting').products
    .map(product => [product.productRowId, product.operations]));
  const materialPricingReady = additionalMaterialApprovals.length === supplemental.length;
  for (const row of saved.graph.rows) {
    const view = saved.view.rows.find(item => item.configurationRef.productRowId === row.productRowId);
    let materialRowId: string = row.productRowId;
    const visited = new Set<string>();
    while (!visited.has(materialRowId)) {
      visited.add(materialRowId);
      const child = saved.draft.dependents?.find(item => item.kind === 'remainder' && item.productRowId === materialRowId);
      if (!child || child.kind !== 'remainder') break;
      materialRowId = child.sourceProductRowId;
    }
    const identityRow = saved.identities.find(item => item.productRowId === materialRowId)?.identity;
    const displayIdentity = saved.identities.find(item => item.productRowId === row.productRowId)?.identity;
    const intentRow = command.intent.rows.find(item => item.productRowId === row.productRowId);
    const paidRemainder = materialRowId !== row.productRowId;
    // Material was paid by the source row; child services use canonical owner rates.
    const sourceIntent = command.intent.rows.find(item => item.productRowId === materialRowId);
    const approval = approvals.find(item => item.rowId === sourceIntent?.approvedRowBinding?.rowId);
    const definition = approval && parseInquiryDefinition(approval.row.definition);
    const currentSubjectHash = identityRow && await inquiryConfigurationHash(identityRow);
    const approvedSubjectHash = definition && await inquiryConfigurationHash(definition.identity);
    const approvedLegacyHash = definition && await canonicalHash(definition.identity);
    const hash = approval?.row.configurationHash;
    const product = catalogProducts.map(object).find(item => item?.catalogItemId === displayIdentity?.catalogProductId);
    if (!view || !identityRow || !intentRow || !sourceIntent ||
        (paidRemainder && JSON.stringify(intentRow.approvedRowBinding) !== JSON.stringify(sourceIntent.approvedRowBinding)) || typeof product?.name !== 'string' || typeof product?.code !== 'string' ||
        (approval && (approval.currency !== 'IRT' || !definition || definition.identity.partnerSellerId !== actorId ||
          approvedSubjectHash !== currentSubjectHash ||
          (hash !== approvedSubjectHash && hash !== approvedLegacyHash)))) {
      return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
    }
    const operations = operationsByProduct.get(row.productRowId);
    let wholesale: ReturnType<typeof calculatePartnerCanonicalWholesale> | undefined;
    if (approval && materialPricingReady) {
      try { wholesale = calculatePartnerCanonicalWholesale(row, paidRemainder ? '0' : approval.wholesaleUnitPrice.toString(),
        saved.graph.layerConfigurations, additionalRates, approval.wholesaleMandatory, additionalMandatoryPolicies, operations); }
      catch { return { ok: false, error: partnerError('INTEGRITY_CONFLICT') }; }
    }
    const commercialQuantity = new Prisma.Decimal(view.quantity);
    if (commercialQuantity.lte(0)) return { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
    let retail: ReturnType<typeof calculatePartnerCanonicalRetail>;
    try { retail = calculatePartnerCanonicalRetail(row, intentRow.retailUnitPrice.amount,
      saved.graph.layerConfigurations, operations); }
    catch { return { ok: false, error: partnerError('INTEGRITY_CONFLICT') }; }
    rows.push({ productRowId: row.productRowId, configurationHash: hash ?? currentSubjectHash!, quantity: view.quantity,
      unit: view.unit, precisionPolicyVersion: identityRow.roundingPolicyVersion, description: row.contractualTitle, productCode: product.code,
      retailUnitPriceAmount: new Prisma.Decimal(retail.totalAmount).div(commercialQuantity).toString(),
      retailLineTotalAmount: retail.totalAmount,
      ...(retail.wholesalePricing?.billingServices ? { retailServices: retail.wholesalePricing.billingServices } : {}),
      ...(row.commercial.calculationSnapshot?.salesRounding === true ? { retailMaterialAmount: retail.materialAmount } : {}),
      ...(wholesale ? { wholesaleUnitPriceAmount: new Prisma.Decimal(wholesale.totalAmount).div(commercialQuantity).toString(),
        wholesaleLineTotalAmount: wholesale.totalAmount, ...(wholesale.wholesalePricing ? { wholesalePricing: wholesale.wholesalePricing } : {}) } : {}) });
  }
  const planVersion = command.type === 'CASE_DRAFT_REVISE' ? command.expected.revision + 1 : 1;
  const caseId = command.idempotency.targetId;
  const sabalanPaymentPlan = PaymentPlanSchema.parse({
    planId: `${caseId}-sabalan-plan-${planVersion}`, version: planVersion,
    ...(planVersion > 1 ? { predecessorPlanId: `${caseId}-sabalan-plan-${planVersion - 1}` } : {}),
    effectiveDate: command.intent.contractDate,
    installments: [],
  });
  const customerDisplayName = customer.companyName || `${customer.firstName} ${customer.lastName}`.trim();
  const customerAddress = customer.address || customer.workAddress || customer.homeAddress;
  const customerParty = requireCompleteCustomerParty({ displayName: customerDisplayName,
    ...(customerPhone ? { phone: customerPhone } : {}), ...(customerAddress ? { address: customerAddress } : {}) });
  if (!customerParty.ok) return customerParty;
  return { ok: true, value: {
    profileId: profile.id, partnerSellerId: actorId, customerId: customer.id,
    ...(command.intent.projectId ? { projectId: command.intent.projectId } : {}),
    project: { title: project.title, ...(project.address ? { address: project.address } : {}) },
    commercialAccountId: account.id, departmentId: profile.user.departmentId,
    sabalanTermsVersionId: 'ACCOUNTING_PENDING_V1', graph: saved.graph, technicalSnapshot: saved.view, rows, ...(saved.serviceRows ? { serviceRows: saved.serviceRows } : {}),
    partner: { displayName: identity.tradeName || identity.legalName, phone: identity.phone, address: identity.address },
    customer: customerParty.value,
    legalText: 'قرارداد فروش کالا و خدمات مطابق مشخصات، برنامه پرداخت و برنامه تحویل ثبت‌شده است.', sabalanPaymentPlan,
    additionalMaterialApprovals,
  } };
}

export function createPrismaPartnerCaseDependencies(input: {
  database: PrismaClient;
  actorId: string;
  correlationId: string;
}): Omit<PartnerCaseDependencies, 'transaction'> {
  return {
    actorId: input.actorId,
    authorize: async (tx, request) => {
      if (request.actorId !== input.actorId) return { ok: false, error: partnerError('NOT_FOUND') };
      const policy = createAuditedPartnerAuthorization(tx, { actorId: input.actorId, purpose: request.purpose, channel: 'API' },
        { correlationId: input.correlationId });
      const decision = await policy.authorize(request.action, request.root);
      if (!decision.ok) return decision;
      const evidence = await readAuthorizationDecisionByCorrelation(tx, { domain: 'PARTNER', actorId: input.actorId,
        action: request.action, rootKind: request.root.kind, rootId: request.root.id, purpose: request.purpose,
        channel: 'API', correlationId: input.correlationId, allowed: true });
      return evidence ? { ok: true, value: { evidenceId: evidence.id } }
        : { ok: false, error: partnerError('INTEGRITY_CONFLICT') };
    },
    authorizeProject: async (tx, request) => {
      if (request.actorId !== input.actorId) return { ok: false, error: partnerError('NOT_FOUND') };
      const profile = await tx.partnerProfile.findUnique({ where: { userId: input.actorId }, select: { id: true } });
      if (!profile) return { ok: false, error: partnerError('NOT_FOUND') };
      await tx.$executeRaw`SELECT set_config('sabalan.partner_crm_profile', ${profile.id}, true)`;
      const customerProject = await tx.projectAddress.findFirst({ where: {
        id: request.projectId, customerId: request.customerId, isActive: true,
      }, select: { id: true, updatedAt: true } });
      if (customerProject) return { ok: true, value: {
        evidenceId: `customer-project:${customerProject.id}:${customerProject.updatedAt.toISOString()}`,
      } };
      const project = await tx.crmPotentialProject.findUnique({ where: { id: request.projectId },
        select: { customerId: true, responsibleSellerId: true, updatedAt: true, partnerRevision: true } });
      return project && project.customerId === request.customerId && project.responsibleSellerId === input.actorId &&
          project.partnerRevision !== null
        ? { ok: true, value: { evidenceId: `crm-project:${request.projectId}:${project.updatedAt.toISOString()}` } }
        : { ok: false, error: partnerError('NOT_FOUND') };
    },
    recordEvidenceReview: async (tx, review) => {
      const key = randomUUID();
      await tx.partnerCommandOutcome.create({ data: { id: key, actorId: input.actorId,
        operation: `EVIDENCE_REVIEW_${review.code}`, targetScope: review.caseId || review.profileId || 'partner-case',
        key, payloadHash: await canonicalHash(review.evidence),
        outcome: json({ schemaVersion: 1, correlationId: review.correlationId, code: review.code, evidence: review.evidence }) } });
    },
    resolveDraft: (tx, request) => resolvePrismaPartnerCaseDraft(tx, { ...request,
      ...(request.command.type === 'CASE_DRAFT_REVISE' ? { revisionAuthority: 'CASE_EDIT_LEASE' as const } : {}) }),
    consumeRecovery: (tx, request) => request.actorId === input.actorId
      ? consumePrismaPartnerTechnicalRecovery(tx, request)
      : Promise.resolve({ ok: false as const, error: partnerError('NOT_FOUND') }),
  };
}
