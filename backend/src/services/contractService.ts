import { releaseOnReduction, releaseContractAdvanceWithin } from './customerAdvanceRelease';
import { metreRowIds, sealContractMetres, usesCentimetrePolicy } from './contractMetres';
import { validateContractAccess } from './salesContractAccess';
export { validateContractAccess } from './salesContractAccess';
import { prisma } from '../lib/prisma';
import { enqueueContractCancellationNotice } from './contractCancellationNotice';
import { synchronizeSellerCredit } from './contractDispatchCredit';
import { validateSpecialCustomerCreditPlan } from './specialCustomerCredit';
import { refreshDispatchExpiryExemption } from './ordinaryContractLifecycle';
import { closeContractDispatchDuty } from './crossWorkspaceDutyAdapters/contractDispatchDutyAdapter';
import { contractConfirmationService, type RequestEvidenceMeta } from './contractConfirmationService';
import { contractCustomerProfileSelect } from './crmContractCustomerProfile';
import { isQualifyingCrmSale } from './crmFirstSale';
import { commercialStartFields, isOrdinaryCommercialFlow, assertCommercialActionAvailable, invalidateCommercialApprovals, approveOrdinarySales, lockOrdinaryContract } from './ordinaryContractLifecycle';
import { randomUUID } from 'node:crypto';
// Contract service
// Handles contract business logic

import { CorrectionRequestStatus, Prisma, PrismaClient } from '@prisma/client';
import { generateContractNumberAssignment } from './contractNumberService';
import { buildAccountingSummaryForContracts } from './accountingService';
import { recordRealizedAdjustment } from './salesAttributionService';
import { remainingRecoveryGuidance } from './remainingRecoveryGuidance';
import {
  parseCanonicalProductGraph,
  projectCanonicalProductGraph,
  serializeCanonicalProductGraph,
  type LegacyProductSemanticRepairEvidence,
  type OperationIdentityRepairEvidence
} from '@sabalanerp/contract-product-graph';
import {
  buildLegacyContractMigrationPlan,
  CURRENT_CONTRACT_PRODUCT_POLICY,
  CURRENT_CONTRACT_PRODUCT_POLICY_V2,
  CURRENT_CONTRACT_PRODUCT_POLICY_V3
} from './contractProductGraphMigration';
import { repairContractDataOperationIdentities } from './contractOperationIdentityRepair';
import { repairContractDataProductSemantics } from './contractProductSemanticRepair';
import {
  contractDiscountEligibleBase,
  isExplicitZeroDiscountInput,
} from './contractDiscountEvidence';
import { sanitizeContractDataCustomerSnapshot } from './contractSnapshotBoundary';
import { assertContractQuantityEvidenceReadyForFinalization } from './contractQuantityEvidenceGuard';
import { completeSalesContractCorrectionEdit } from './salesContractCorrectionDuty';
import { assertContractPayableTotal, sealContractPayableTotal } from './contractPayableTotal';
import { assertContractDiscountReadyForSave } from './contractDiscountSavePolicy';
import { provisionApprovedSalesContractCustomer } from './accountingCustomerTreasuryPrisma';
import {
  validateContractPartyChangeCompleteness,
  validateContractPartyIdentity
} from './contractPartyIdentity';


// Contract writes intentionally reload the built canonical graph package so
// validation and financial reconciliation use the same policy implementation.
const getApprovedSalesCorrection = (contractId: string, tx: Prisma.TransactionClient | PrismaClient = prisma) =>
  tx.accountingCorrectionRequest.findFirst({
    where: {
      contractId,
      status: CorrectionRequestStatus.APPROVED_FOR_SALES_EDIT
    },
    orderBy: { updatedAt: 'desc' }
  });

const toJsonValue = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
const OPERATION_REPAIR_COLLISION_KINDS = new Set([
  'operation-owner-mismatch',
  'duplicate-operation-group',
  'duplicate-tool-selection',
  'duplicate-finishing-selection',
  'derived-no-operation-group-collision'
]);
const PRODUCT_SEMANTIC_REPAIR_KINDS = new Set([
  'longitudinal-customer-geometry',
  'unsplit-whole-row-operation-scope'
]);
const PRODUCT_SEMANTIC_REPAIR_FIELDS = new Set([
  'longitudinalPolicyInput.lengthMeters',
  'longitudinalPolicyInput.requestedAreaSquareMeters',
  'operationPolicyInput.groups.0.scope'
]);

const sanitizeReportedOperationRepairEvidence = (
  value: unknown,
  contractData: unknown
): OperationIdentityRepairEvidence[] => {
  if (!Array.isArray(value)) return [];
  const productRowIds = new Set(
    productRecordsFrom(contractData)
      .map(product => product.rowId ?? product.productRowId)
      .filter((rowId): rowId is string =>
        typeof rowId === 'string' && rowId.length > 0
      )
  );
  return value.slice(0, productRowIds.size).flatMap(candidate => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return [];
    }
    const record = candidate as Record<string, unknown>;
    if (
      typeof record.productRowId !== 'string' ||
      !productRowIds.has(record.productRowId) ||
      !Array.isArray(record.collisionKinds)
    ) {
      return [];
    }
    const collisionKinds = Array.from(new Set(
      record.collisionKinds.filter(
        (kind): kind is OperationIdentityRepairEvidence['collisionKinds'][number] =>
          typeof kind === 'string' && OPERATION_REPAIR_COLLISION_KINDS.has(kind)
      )
    ));
    if (collisionKinds.length === 0) return [];
    return [{
      productRowId: record.productRowId,
      collisionKinds,
      collisionCount: collisionKinds.length
    }];
  });
};

const sanitizeReportedProductSemanticRepairEvidence = (
  value: unknown,
  contractData: unknown
): LegacyProductSemanticRepairEvidence[] => {
  if (!Array.isArray(value)) return [];
  const productRowIds = new Set(
    productRecordsFrom(contractData)
      .map(product => product.rowId ?? product.productRowId)
      .filter((rowId): rowId is string =>
        typeof rowId === 'string' && rowId.length > 0
      )
  );
  return value.slice(0, productRowIds.size).flatMap(candidate => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return [];
    }
    const record = candidate as Record<string, unknown>;
    if (
      typeof record.productRowId !== 'string' ||
      !productRowIds.has(record.productRowId) ||
      !Array.isArray(record.repairKinds) ||
      !Array.isArray(record.repairedFields) ||
      String(record.legacyTotalAmountToman) !==
        String(record.canonicalTotalAmountToman)
    ) {
      return [];
    }
    const repairKinds = Array.from(new Set(
      record.repairKinds.filter(
        (kind): kind is LegacyProductSemanticRepairEvidence['repairKinds'][number] =>
          typeof kind === 'string' && PRODUCT_SEMANTIC_REPAIR_KINDS.has(kind)
      )
    ));
    const repairedFields = Array.from(new Set(
      record.repairedFields.filter(
        (field): field is string =>
          typeof field === 'string' && PRODUCT_SEMANTIC_REPAIR_FIELDS.has(field)
      )
    ));
    if (repairKinds.length === 0 || repairedFields.length === 0) return [];
    return [{
      productRowId: record.productRowId,
      repairKinds,
      repairedFields,
      legacyTotalAmountToman: String(record.legacyTotalAmountToman),
      canonicalTotalAmountToman: String(record.canonicalTotalAmountToman)
    }];
  });
};

export interface ContractProductGraphValidationIssue {
  readonly sourceProductRowId?: string;
  readonly relatedProductRowIds?: readonly string[];
  readonly rebuildProductRowIds?: readonly string[];
  readonly code: string;
  readonly causeCode?: string;
  readonly path: readonly string[];
  readonly message: string;
  readonly productRowId?: string;
}

interface ContractProductGraphConflictLike {
  readonly code: string;
  readonly causeCode?: string;
  readonly path: readonly string[];
  readonly message: string;
  readonly productRowId?: string;
}

const DUPLICATE_DEPENDENCY_MESSAGE =
  'وابستگی‌های محصول تکثیرشده قابل تشخیص نیست؛ محصول را باز کرده و دوباره ذخیره کنید';
const OPERATION_STRUCTURE_MESSAGE =
  'ساختار عملیات این محصول قابل تشخیص نیست؛ ابزارها و پرداخت‌ها را بازبینی و دوباره ذخیره کنید';
const PRODUCT_FINANCIAL_DRIFT_MESSAGE =
  'مبلغ ذخیره‌شده این محصول با محاسبه معتبر آن یکسان نیست؛ محصول را بازبینی و دوباره ذخیره کنید';
const GLOBAL_PRODUCT_GRAPH_MESSAGE =
  'ساختار محصولات قرارداد قابل تشخیص نیست؛ محصولات را بازبینی و دوباره ذخیره کنید';

const productRecordsFrom = (contractData: unknown): Readonly<Record<string, unknown>>[] => {
  if (!contractData || typeof contractData !== 'object' || Array.isArray(contractData)) return [];
  const products = (contractData as Record<string, unknown>).products;
  return Array.isArray(products)
    ? products.filter((product): product is Readonly<Record<string, unknown>> =>
        Boolean(product) && typeof product === 'object' && !Array.isArray(product))
    : [];
};

const hasCurrentLayerEvidence = (
  product: Readonly<Record<string, unknown>>,
  meta: Readonly<Record<string, unknown>>,
) => meta.layerInfo != null ||
  meta.layerType != null ||
  meta.layerSourcePlan != null ||
  product.layerTypeId != null ||
  product.layerTypeName != null ||
  product.layerTypePrice != null;

export const normalizeCurrentContractDiscountEligibilityEvidence = (contractData: unknown) => {
  if (!contractData || typeof contractData !== 'object' || Array.isArray(contractData)) return contractData;
  const data = contractData as Record<string, unknown>;
  if (!Array.isArray(data.products)) return contractData;
  let changed = false;
  const products = data.products.map(product => {
    if (!product || typeof product !== 'object' || Array.isArray(product)) return product;
    const record = product as Record<string, unknown>;
    if (record.meta !== undefined && (
      !record.meta || typeof record.meta !== 'object' || Array.isArray(record.meta)
    )) return product;
    const meta = (record.meta || {}) as Record<string, unknown>;
    if (typeof meta.isLayer === 'boolean' || meta.isLayer !== undefined) return product;
    if (hasCurrentLayerEvidence(record, meta)) return product;
    changed = true;
    return { ...record, meta: { ...meta, isLayer: false } };
  });
  return changed ? { ...data, products } : contractData;
};

const normalizeNewContractNoDiscountEvidence = (
  contractData: unknown,
  currency: string,
  totalAmount: Prisma.Decimal | number | string | null,
) => {
  if (!contractData || typeof contractData !== 'object' || Array.isArray(contractData)) return contractData;
  const data = contractData as Record<string, unknown>;
  const submittedDiscount = data.discount;
  if (submittedDiscount !== null && submittedDiscount !== undefined) {
    if (typeof submittedDiscount !== 'object' || Array.isArray(submittedDiscount)) {
      throw new Error('New contract discount evidence is malformed');
    }
    const enabled = (submittedDiscount as Record<string, unknown>).enabled;
    if (enabled !== true && !isExplicitZeroDiscountInput(submittedDiscount)) {
      throw new Error('New contract zero-discount evidence is malformed or conflicting');
    }
  }
  const shouldNormalize = submittedDiscount === null || submittedDiscount === undefined ||
    isExplicitZeroDiscountInput(submittedDiscount);
  const plan = buildLegacyContractMigrationPlan({
    id: 'new-contract-discount-evidence',
    totalAmount,
    contractData,
  }, 1, CURRENT_CONTRACT_PRODUCT_POLICY_V3, true);
  if (!plan.ok) throw new ContractProductGraphValidationError(plan.conflicts, contractData);
  if (!shouldNormalize) return contractData;
  return withCanonicalNoDiscountEvidence(data, currency, projectCanonicalProductGraph(plan.graph, 'accounting').products);
};

const withCanonicalNoDiscountEvidence = (
  data: Record<string, unknown>,
  currency: string,
  rows: Parameters<typeof contractDiscountEligibleBase>[1],
) => {
  const submittedDiscount = data.discount;
  const productByRowId = new Map(productRecordsFrom(data).map(product => [
    String(product.rowId ?? product.productRowId ?? ''),
    product,
  ]));
  const baseSubtotal = contractDiscountEligibleBase(productByRowId, rows);
  const payment = data.payment && typeof data.payment === 'object' && !Array.isArray(data.payment)
    ? data.payment as Record<string, unknown>
    : null;
  return {
    ...data,
    discount: {
      ...(submittedDiscount && typeof submittedDiscount === 'object' && !Array.isArray(submittedDiscount)
        ? submittedDiscount as Record<string, unknown>
        : {}),
      enabled: false,
      baseSubtotal: baseSubtotal.toString(),
      percent: 0,
      amount: 0,
      currency: typeof payment?.currency === 'string' && payment.currency.trim()
        ? payment.currency.trim()
        : currency,
    },
  };
};

const productIndexForConflict = (
  conflict: ContractProductGraphConflictLike,
  products: readonly Readonly<Record<string, unknown>>[]
): number | undefined => {
  if (conflict.productRowId) {
    const directIndex = products.findIndex(product =>
      (product.rowId ?? product.productRowId) === conflict.productRowId
    );
    if (directIndex >= 0) return directIndex;
  }
  if (conflict.path[0] === 'products') {
    const index = Number(conflict.path[1]);
    if (Number.isInteger(index) && products[index]) return index;
  }
  const identity = conflict.path.find((segment, index) =>
    index > 0 && typeof segment === 'string' && segment.length > 0
  );
  if (!identity) return undefined;
  const matches = products
    .map((product, index) => JSON.stringify(product).includes(`"${identity}"`) ? index : -1)
    .filter(index => index >= 0);
  return matches.length > 0 ? matches[matches.length - 1] : undefined;
};

export class ContractProductGraphValidationError extends Error {
  readonly trackingId = randomUUID();
  readonly code = 'contract-product-graph-validation-failed';
  readonly issues: readonly ContractProductGraphValidationIssue[];

  constructor(
    conflicts: readonly ContractProductGraphConflictLike[],
    contractData: unknown
  ) {
    super('Canonical product graph validation failed');
    this.name = 'ContractProductGraphValidationError';
    const products = productRecordsFrom(contractData);
    this.issues = conflicts.map(conflict => {
      const productIndex = productIndexForConflict(conflict, products);
      const productRowId = productIndex === undefined
        ? undefined
        : typeof (products[productIndex]?.rowId ?? products[productIndex]?.productRowId) === 'string'
          ? (products[productIndex].rowId ?? products[productIndex].productRowId) as string
          : undefined;
      const inRemainingChain = productRowId && products.some(product => {
        const remaining = (product.meta as any)?.remainingSource;
        return remaining?.sourceProductRowId === productRowId ||
          ((product.rowId ?? product.productRowId) === productRowId && remaining?.sourceProductRowId);
      });
      const guidance = (conflict.code === 'legacy-remaining-recovery-required' || inRemainingChain) && productRowId
        ? remainingRecoveryGuidance(products, productRowId, conflict.causeCode) : undefined;
      return {
        ...(guidance ? { sourceProductRowId: guidance.sourceProductRowId,
          relatedProductRowIds: guidance.relatedProductRowIds, rebuildProductRowIds: guidance.rebuildProductRowIds } : {}),
        code: conflict.code,
        ...(conflict.causeCode ? { causeCode: conflict.causeCode } : {}),
        path: productRowId ? [`productRow:${productRowId}`] : ['products'],
        message:
          guidance
            ? `${guidance.message} کد پیگیری: ${this.trackingId}`
            : conflict.code === 'legacy-financial-drift' && productRowId
            ? PRODUCT_FINANCIAL_DRIFT_MESSAGE
            : conflict.code === 'legacy-canonical-input-invalid' &&
          ['operationGroups', 'toolSelections', 'finishingSelections']
            .includes(conflict.path[0])
            ? OPERATION_STRUCTURE_MESSAGE
            : conflict.code.includes('duplicate') ||
                conflict.code.includes('reference') ||
                conflict.code.includes('ambiguous') ||
                conflict.causeCode?.includes('duplicate') ||
                conflict.causeCode?.includes('reference')
              ? DUPLICATE_DEPENDENCY_MESSAGE
              : productRowId
                ? 'اطلاعات محصول برای ثبت معتبر نیست؛ محصول را باز کرده و دوباره ذخیره کنید'
                : GLOBAL_PRODUCT_GRAPH_MESSAGE,
        productRowId
      };
    });
  }
}

const assertNoAmbiguousOperationIdentityRepair = (
  blockedProductRowIds: readonly string[],
  contractData: unknown
) => {
  if (blockedProductRowIds.length === 0) return;
  throw new ContractProductGraphValidationError(
    blockedProductRowIds.map(productRowId => ({
      code: 'legacy-canonical-input-invalid',
      causeCode: 'ambiguous-operation-ownership',
      path: ['operationGroups', productRowId],
      productRowId,
      message: OPERATION_STRUCTURE_MESSAGE
    })),
    contractData
  );
};

const writeCanonicalGraphSnapshot = async (
  tx: Prisma.TransactionClient,
  input: {
    readonly contractId: string;
    readonly actorId: string;
    readonly contractData: unknown;
    readonly totalAmount: Prisma.Decimal | number | string | null;
    readonly revision: number;
    readonly calculationPolicy: typeof CURRENT_CONTRACT_PRODUCT_POLICY;
    readonly operationIdentityRepairEvidence?: readonly OperationIdentityRepairEvidence[];
    readonly operationIdentityRepairStages?: readonly string[];
    readonly productSemanticRepairEvidence?: readonly LegacyProductSemanticRepairEvidence[];
    readonly productSemanticRepairStages?: readonly string[];
  }
) => {
  const plan = buildLegacyContractMigrationPlan({
    id: input.contractId,
    totalAmount: input.totalAmount,
    contractData: input.contractData
  }, input.revision, input.calculationPolicy, true);
  if (!plan.ok) {
    throw new ContractProductGraphValidationError(plan.conflicts, input.contractData);
  }
  assertContractPayableTotal(
    plan.reconciliation.canonicalTotalAmountToman,
    input.contractData,
    input.totalAmount,
  );
  const graph = toJsonValue(JSON.parse(serializeCanonicalProductGraph(plan.graph)));
  await tx.salesContractProductGraphState.upsert({
    where: { contractId: input.contractId },
    create: {
      contractId: input.contractId,
      schemaVersion: plan.graph.schemaVersion,
      revision: plan.graph.revision,
      graph,
      policySnapshot: toJsonValue(input.calculationPolicy),
      inputHash: plan.provenanceHash,
      resultHash: plan.provenanceHash,
      totalAmountToman: new Prisma.Decimal(plan.reconciliation.canonicalTotalAmountToman)
    },
    update: {
      schemaVersion: plan.graph.schemaVersion,
      revision: plan.graph.revision,
      graph,
      policySnapshot: toJsonValue(input.calculationPolicy),
      inputHash: plan.provenanceHash,
      resultHash: plan.provenanceHash,
      totalAmountToman: new Prisma.Decimal(plan.reconciliation.canonicalTotalAmountToman)
    }
  });
  await tx.salesContractProductGraphAudit.create({
    data: {
      commandId: `wizard-save:${input.contractId}:${input.revision}:${plan.provenanceHash}`,
      contractId: input.contractId,
      actorId: input.actorId,
      baseRevision: Math.max(0, input.revision - 1),
      resultRevision: input.revision,
      command: toJsonValue({
        kind: 'canonical-wizard-save',
        writerVersion: 1,
        policy: input.calculationPolicy,
        provenanceHash: plan.provenanceHash,
        ...(input.operationIdentityRepairEvidence?.length
          ? {
              operationIdentityRepair: {
                correlationId:
                  `wizard-save:${input.contractId}:${input.revision}`,
                stages: input.operationIdentityRepairStages?.length
                  ? [...input.operationIdentityRepairStages]
                  : ['server-write-boundary'],
                affectedProductRowIds:
                  input.operationIdentityRepairEvidence.map(
                    evidence => evidence.productRowId
                  ),
                collisionKinds: Array.from(new Set(
                  input.operationIdentityRepairEvidence.flatMap(
                    evidence => evidence.collisionKinds
                  )
                )),
                collisionCount: input.operationIdentityRepairEvidence.reduce(
                  (total, evidence) => total + evidence.collisionCount,
                  0
                )
              }
            }
          : {}),
        ...(input.productSemanticRepairEvidence?.length
          ? {
              productSemanticRepair: {
                correlationId:
                  `wizard-save:${input.contractId}:${input.revision}`,
                stages: input.productSemanticRepairStages?.length
                  ? [...input.productSemanticRepairStages]
                  : ['server-write-boundary'],
                affectedProductRowIds:
                  input.productSemanticRepairEvidence.map(
                    evidence => evidence.productRowId
                  ),
                repairKinds: Array.from(new Set(
                  input.productSemanticRepairEvidence.flatMap(
                    evidence => evidence.repairKinds
                  )
                )),
                repairedFields: Array.from(new Set(
                  input.productSemanticRepairEvidence.flatMap(
                    evidence => evidence.repairedFields
                  )
                ))
              }
            }
          : {})
      }),
      resultGraph: graph,
      inputHash: plan.provenanceHash,
      resultHash: plan.provenanceHash
    }
  });
  return plan;
};

export interface CreateContractData {
  title: string;
  titlePersian: string;
  customerId: string;
  departmentId: string;
  templateId?: string;
  content: string;
  totalAmount?: number;
  currency?: string;
  notes?: string;
  contractData?: any;
  potentialProjectId?: string;
  operationIdentityRepairEvidence?: unknown;
  productSemanticRepairEvidence?: unknown;
  _relations?: UpdateContractData['_relations'];
}

export interface ContractTransactionRunner {
  $transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, options?: {
    maxWait?: number;
    timeout?: number;
  }): Promise<T>;
}

// Creation and editing write the contract, rows, deliveries, payments, canonical graph and
// audit as one atomic unit. Give this path bounded headroom beyond Prisma's
// default 5s; do not raise the global timeout or retry ambiguous failed writes.
const CONTRACT_SAVE_TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const;

export interface UpdateContractData {
  cancelContract?: boolean;
  cancelSavedVersionAt?: string;
  customerId?: string;
  title?: string;
  titlePersian?: string;
  content?: string;
  totalAmount?: number;
  currency?: string;
  notes?: string;
  contractData?: any;
  operationIdentityRepairEvidence?: unknown;
  productSemanticRepairEvidence?: unknown;
  _relations?: {
    items?: Array<{
      productId: string;
      productRowId?: string | null;
      productType?: string | null;
      quantity: number;
      unitPrice: number | string;
      totalPrice: number | string;
      description?: string | null;
      isMandatory?: boolean;
      mandatoryPercentage?: number | null;
      originalTotalPrice?: number | string | null;
      stairSystemId?: string | null;
      stairPartType?: string | null;
    }>;
    deliveries?: Array<{
      deliveryDate: string;
      deliveryAddress: string;
      driver?: string | null;
      vehicle?: string | null;
      notes?: string | null;
      products: Array<{
        productId: string;
        productRowId?: string | null;
        quantity: number;
        notes?: string | null;
      }>;
    }>;
    payments?: Array<{
      paymentMethod: 'CASH' | 'RECEIPT' | 'CHECK' | 'SELLER_CREDIT' | 'SPECIAL_CUSTOMER_CREDIT';
      totalAmount: number;
      currency?: string;
      status?: 'PENDING' | 'PARTIAL' | 'COMPLETED' | 'CANCELLED';
      paymentDate?: string | null;
      checkNumber?: string | null;
      checkOwnerName?: string | null;
      handoverDate?: string | null;
      cashType?: string | null;
      nationalCode?: string | null;
      notes?: string | null;
    }>;
  };
}

type ContractRelationItem = NonNullable<
  NonNullable<UpdateContractData['_relations']>['items']
>[number];

export class ContractItemSynchronizationError extends Error {
  readonly code: 'contract-item-stable-identity-required' | 'contract-item-has-downstream-evidence';
  readonly status: 409 | 422;
  readonly item?: { contractItemId: string; productRowId: string | null };

  constructor(
    code: ContractItemSynchronizationError['code'],
    message: string,
    status: ContractItemSynchronizationError['status'],
    item?: ContractItemSynchronizationError['item'],
  ) {
    super(message);
    this.name = 'ContractItemSynchronizationError';
    this.code = code;
    this.status = status;
    this.item = item;
  }
}

/** Match equal rows by value, including repeated identical terms. */
function matchContractRelations<Stored extends { id: string }, Incoming>(
  stored: Stored[], incoming: Incoming[], keyOf: (row: Stored | Incoming) => string,
) {
  const remaining = new Map<string, string[]>();
  for (const row of stored) {
    const key = keyOf(row);
    const ids = remaining.get(key);
    if (ids) ids.push(row.id);
    else remaining.set(key, [row.id]);
  }
  const create = incoming.filter(row => !remaining.get(keyOf(row))?.pop());
  return { create, remove: [...remaining.values()].flat() };
}

const toDecimalNumber = (value: unknown, fallback = 0): number => {
  const parsed = parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const persistContractMonetaryAmount = (value: string | number): Prisma.Decimal => {
  const amount = new Prisma.Decimal(String(value));
  if (!amount.isFinite() || amount.isNegative()) {
    throw new Error('مبلغ واردشده معتبر نیست؛ مقدار را بررسی کنید و دوباره قرارداد را ذخیره کنید.');
  }
  return amount;
};

const persistNullableContractMonetaryAmount = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === '' ? null : persistContractMonetaryAmount(value);

export const persistContractQuantityAtPolicyScale = (
  value: unknown,
  calculationPolicy: typeof CURRENT_CONTRACT_PRODUCT_POLICY,
  metreDelivery = false,
) => {
  let quantity: Prisma.Decimal;
  try {
    if (value === null || value === undefined || value === '') throw new Error('missing');
    quantity = new Prisma.Decimal(String(value));
  } catch {
    throw new Error('کمیت واردشده معتبر نیست؛ مقدار را بررسی کنید و دوباره قرارداد را ذخیره کنید.');
  }
  if (!quantity.isFinite() || quantity.isNegative()) {
    throw new Error('کمیت واردشده معتبر نیست؛ مقدار باید صفر یا یک عدد مثبت باشد.');
  }
  const scale = !metreDelivery && calculationPolicy.rounding === 'rounding-v2' ? 3 : 2;
  return quantity.toDecimalPlaces(scale, Prisma.Decimal.ROUND_HALF_UP);
};

const toNullableDecimalNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : null;
};

const contractItemWriteData = (
  item: ContractRelationItem,
  calculationPolicy: typeof CURRENT_CONTRACT_PRODUCT_POLICY,
) => ({
  productId: item.productId,
  productRowId: item.productRowId,
  productType: item.productType || null,
  quantity: persistContractQuantityAtPolicyScale(item.quantity, calculationPolicy),
  unitPrice: persistContractMonetaryAmount(item.unitPrice),
  totalPrice: persistContractMonetaryAmount(item.totalPrice),
  description: item.description || null,
  isMandatory: item.isMandatory || false,
  mandatoryPercentage: toNullableDecimalNumber(item.mandatoryPercentage),
  originalTotalPrice: persistNullableContractMonetaryAmount(item.originalTotalPrice),
  stairSystemId: item.stairSystemId || null,
  stairPartType: item.stairPartType || null,
});

type ContractItemWriteData = ReturnType<typeof contractItemWriteData>;

async function updateChangedContractItems(
  tx: Prisma.TransactionClient, items: { id: string; data: ContractItemWriteData }[],
) {
  for (let offset = 0; offset < items.length; offset += 500) {
    const batch = items.slice(offset, offset + 500);
    if (batch.length === 1) {
      await tx.contractItem.update({ where: { id: batch[0].id }, data: batch[0].data });
      continue;
    }
    const values = batch.map(({ id, data }) => Prisma.sql`(
      ${id}::text, ${data.productId}::text, ${data.productType}::text,
      ${data.quantity}::numeric, ${data.unitPrice}::numeric, ${data.totalPrice}::numeric,
      ${data.description}::text, ${data.isMandatory}::boolean, ${data.mandatoryPercentage}::numeric,
      ${data.originalTotalPrice}::numeric, ${data.stairSystemId}::text, ${data.stairPartType}::text
    )`);
    await tx.$executeRaw(Prisma.sql`
      UPDATE "contract_items" AS item
      SET "productId" = batch.product_id, "productType" = batch.product_type,
          "quantity" = batch.quantity, "unitPrice" = batch.unit_price, "totalPrice" = batch.total_price,
          "description" = batch.description, "isMandatory" = batch.is_mandatory,
          "mandatoryPercentage" = batch.mandatory_percentage, "originalTotalPrice" = batch.original_total_price,
          "stairSystemId" = batch.stair_system_id, "stairPartType" = batch.stair_part_type, "updatedAt" = ${new Date()}
      FROM (VALUES ${Prisma.join(values)}) AS batch(
        id, product_id, product_type, quantity, unit_price, total_price, description,
        is_mandatory, mandatory_percentage, original_total_price, stair_system_id, stair_part_type
      )
      WHERE item.id = batch.id
    `);
  }
}

export const synchronizeContractItems = async (
  tx: Prisma.TransactionClient,
  contractId: string,
  items: readonly ContractRelationItem[],
  calculationPolicy: typeof CURRENT_CONTRACT_PRODUCT_POLICY,
  retirement?: {
    correctionId: string; retiredAt: Date; actorId: string;
    contractRevision: number; contractData: unknown; reason: string;
  },
) => {
  const productRowIds = items.map(item => item.productRowId?.trim()).filter(Boolean) as string[];
  if (productRowIds.length !== items.length || new Set(productRowIds).size !== productRowIds.length) {
    throw new ContractItemSynchronizationError(
      'contract-item-stable-identity-required',
      'شناسه پایدار یکی از ردیف‌های محصول معتبر نیست؛ محصولات قرارداد را بازبینی و دوباره ذخیره کنید.',
      422,
    );
  }

  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "contract_items"
    WHERE "contractId" = ${contractId} ORDER BY "id" FOR UPDATE`);
  if (retirement && !await tx.accountingCorrectionRequest.findFirst({ where: {
    id: retirement.correctionId, contractId, status: CorrectionRequestStatus.APPROVED_FOR_SALES_EDIT,
  }, select: { id: true } })) {
    throw new Error('Existing accounting financial record requires an approved formal correction');
  }

  const existingItems = await tx.contractItem.findMany({
    where: { contractId },
    select: {
      id: true, productRowId: true, retiredAt: true,
      productId: true, productType: true, quantity: true, unitPrice: true, totalPrice: true,
      description: true, isMandatory: true, mandatoryPercentage: true, originalTotalPrice: true,
      stairSystemId: true, stairPartType: true,
      _count: { select: { logisticsLoadingLines: true, logisticsLoadingDriverAllocations: true, logisticsLoadingCorrections: true } },
      shipmentQuantityEvidence: { select: { kind: true } },
    },
  });
  const existingByProductRowId = new Map(
    existingItems.flatMap(item => item.productRowId ? [[item.productRowId, item] as const] : []),
  );

  const changed: { id: string; data: ContractItemWriteData }[] = [];
  const added: Prisma.ContractItemCreateManyInput[] = [];
  for (const item of items) {
    const productRowId = item.productRowId!.trim();
    const existing = existingByProductRowId.get(productRowId);
    if (existing?.retiredAt) {
      throw new ContractItemSynchronizationError(
        'contract-item-stable-identity-required',
        'این ردیف از نسخه جاری کنار گذاشته شده است؛ محصول جایگزین را به‌صورت ردیف جدید اضافه کنید.',
        422,
        { contractItemId: existing.id, productRowId: existing.productRowId },
      );
    }
    const data = contractItemWriteData({ ...item, productRowId }, calculationPolicy);
    if (existing) {
      if ((Object.keys(data) as (keyof ContractItemWriteData)[]).some(field => {
        const current = existing[field];
        const next = data[field];
        return current instanceof Prisma.Decimal
          ? next == null || !current.eq(field === 'mandatoryPercentage'
            ? new Prisma.Decimal(String(next)).toDecimalPlaces(2)
            : String(next))
          : current !== next;
      })) changed.push({ id: existing.id, data });
    } else {
      added.push({ contractId, ...data });
    }
  }
  await updateChangedContractItems(tx, changed);
  if (added.length) await tx.contractItem.createMany({ data: added });

  const retainedProductRowIds = new Set(productRowIds);
  for (const existing of existingItems) {
    if (existing.retiredAt) continue;
    if (existing.productRowId && retainedProductRowIds.has(existing.productRowId)) continue;
    if (retirement) {
      // Financial correction preserves the old row and every foreign-key link.
      // Physical work must be reconciled through its own correction workflow.
      if (Object.values(existing._count).some(count => count > 0) ||
          existing.shipmentQuantityEvidence.some(evidence => evidence.kind !== 'CONTRACTED_SET')) {
        throw new ContractItemSynchronizationError(
          'contract-item-has-downstream-evidence',
          'این ردیف دارای سابقه بارگیری یا ارسال است؛ ابتدا اصلاح عملیات مرتبط را پیگیری کنید.',
          409,
          { contractItemId: existing.id, productRowId: existing.productRowId },
        );
      }
      const productSnapshot = (retirement.contractData as any)?.products?.find(
        (product: any) => product.rowId === existing.productRowId);
      if (!productSnapshot) throw new ContractItemSynchronizationError(
        'contract-item-stable-identity-required',
        'سابقه کامل این ردیف قابل تشخیص نیست؛ پیش از حذف، اطلاعات قرارداد را بازبینی کنید.',
        422, { contractItemId: existing.id, productRowId: existing.productRowId },
      );
      await tx.contractItem.update({ where: { id: existing.id }, data: {
        retiredAt: retirement.retiredAt, retiredByCorrectionId: retirement.correctionId,
        retirementEvidence: JSON.parse(JSON.stringify({
          actorId: retirement.actorId, contractRevision: retirement.contractRevision,
          reason: retirement.reason,
          productSnapshot,
        })),
      } });
      continue;
    }
    try {
      await tx.contractItem.delete({ where: { id: existing.id } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new ContractItemSynchronizationError(
          'contract-item-has-downstream-evidence',
          'این ردیف محصول دارای سابقه مالی یا عملیاتی است و حذف آن مجاز نیست؛ ردیف را اصلاح کنید یا ابتدا فرایند اصلاح مرتبط را انجام دهید.',
          409,
          { contractItemId: existing.id, productRowId: existing.productRowId },
        );
      }
      throw error;
    }
  }
};

const toNullableDate = (value: unknown): Date | null => {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Create a new sales contract
 */
export async function createContract(
  data: CreateContractData,
  userId: string,
  onCreated?: (tx: Prisma.TransactionClient, contract: any) => Promise<void>,
  client: ContractTransactionRunner = prisma,
) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await client.$transaction(async (tx) => {
        await validateContractPartyIdentity({
          customerId: data.customerId,
          contractData: data.contractData,
          content: data.content
        }, {
          findCustomer: id => tx.crmCustomer.findUnique({
            where: { id },
            select: { id: true, companyName: true, ...contractCustomerProfileSelect }
          }),
          findProject: id => tx.projectAddress.findUnique({ where: { id }, select: { id: true, customerId: true } })
        });
        const { contractNumber, creatorSequenceNumber } = await generateContractNumberAssignment(userId, tx);
        const potentialProject = data.potentialProjectId
          ? await tx.crmPotentialProject.findUnique({
            where: { id: data.potentialProjectId },
            select: { id: true, customerId: true, responsibleSellerId: true, wonSalesContractId: true }
          })
          : null;
        if (data.potentialProjectId && !potentialProject) {
          throw new Error('CRM potential project not found');
        }
        if (potentialProject && potentialProject.customerId !== data.customerId) {
          throw new Error('CRM potential project customer does not match contract customer');
        }
        if (potentialProject?.wonSalesContractId) {
          throw new Error('CRM potential project is already linked to a sales contract');
        }
        const previousContractNumber = data.contractData?.contractNumber;
        const operationIdentityRepair = repairContractDataOperationIdentities({
          ...(data.contractData || {}),
          contractNumber,
          creatorSequenceNumber
        });
        const productSemanticRepair = repairContractDataProductSemantics(
          operationIdentityRepair.contractData,
          `new-contract:${contractNumber}`,
          0
        );
        const contractDataWithDiscountEligibility =
          normalizeCurrentContractDiscountEligibilityEvidence(productSemanticRepair.contractData);
        let contractData = sanitizeContractDataCustomerSnapshot(
          normalizeNewContractNoDiscountEvidence(
            contractDataWithDiscountEligibility,
            data.currency || 'تومان',
            data.totalAmount ?? null,
          )
        ) as any;
        const monetaryPlan = buildLegacyContractMigrationPlan({ id: `new-contract:${contractNumber}`,
          totalAmount: data.totalAmount ?? null, contractData }, 1, CURRENT_CONTRACT_PRODUCT_POLICY_V3, true);
        if (!monetaryPlan.ok) throw new ContractProductGraphValidationError(monetaryPlan.conflicts, contractData);
        assertContractDiscountReadyForSave(contractData, projectCanonicalProductGraph(monetaryPlan.graph, 'accounting').products);
        const monetary = sealContractPayableTotal(monetaryPlan.reconciliation.canonicalTotalAmountToman,
          contractData, data.totalAmount, data.currency || 'تومان');
        contractData = sealContractMetres(monetary.contractData, true);
        const metreRows = metreRowIds(contractData);
        data.totalAmount = Number(monetary.totalAmount);
        assertNoAmbiguousOperationIdentityRepair(
          operationIdentityRepair.blockedProductRowIds,
          contractData
        );
        const reportedOperationRepairEvidence =
          sanitizeReportedOperationRepairEvidence(
            data.operationIdentityRepairEvidence,
            contractData
          );
        const operationIdentityRepairEvidence = [
          ...reportedOperationRepairEvidence,
          ...operationIdentityRepair.evidence
        ];
        const reportedProductSemanticRepairEvidence =
          sanitizeReportedProductSemanticRepairEvidence(
            data.productSemanticRepairEvidence,
            contractData
          );
        const productSemanticRepairEvidence = [
          ...reportedProductSemanticRepairEvidence,
          ...productSemanticRepair.evidence
        ];
        const content = previousContractNumber
          ? String(data.content).split(String(previousContractNumber)).join(contractNumber)
          : data.content;

        const contract = await tx.salesContract.create({
          data: {
            ...(await commercialStartFields(tx)),
            contractNumber,
            creatorSequenceNumber,
            title: data.title,
            titlePersian: data.titlePersian,
            content,
            customerId: data.customerId,
            departmentId: data.departmentId,
            templateId: data.templateId || null,
            createdBy: userId,
            responsibleSellerId: potentialProject?.responsibleSellerId || userId,
            responsibleSellerSource: potentialProject ? 'CRM_PROJECT_DEFAULT' : 'CREATOR_DEFAULT',
            totalAmount: data.totalAmount == null ? null : parseFloat(String(data.totalAmount)),
            currency: data.currency || 'تومان',
            notes: data.notes || null,
            contractData
          },
          include: {
            customer: {
              include: {
                primaryContact: true
              }
            },
            department: true,
            template: true,
            createdByUser: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                username: true,
              }
            },
            responsibleSeller: {
              select: { id: true, firstName: true, lastName: true, username: true }
            }
          }
        });
        const relations = data._relations;
        if (relations?.items?.length) {
          await tx.contractItem.createMany({
            data: relations.items.map(item => ({
              contractId: contract.id,
              productId: item.productId,
              productRowId: item.productRowId || null,
              productType: item.productType || null,
              quantity: persistContractQuantityAtPolicyScale(item.quantity, CURRENT_CONTRACT_PRODUCT_POLICY_V3),
              unitPrice: persistContractMonetaryAmount(item.unitPrice),
              totalPrice: persistContractMonetaryAmount(item.totalPrice),
              description: item.description || null,
              isMandatory: item.isMandatory || false,
              mandatoryPercentage: toNullableDecimalNumber(item.mandatoryPercentage),
              originalTotalPrice: persistNullableContractMonetaryAmount(item.originalTotalPrice),
              stairSystemId: item.stairSystemId || null,
              stairPartType: item.stairPartType || null
            }))
          });
        }
        for (const delivery of relations?.deliveries || []) {
          await tx.delivery.create({
            data: {
              contractId: contract.id,
              deliveryDate: toNullableDate(delivery.deliveryDate) || new Date(),
              deliveryAddress: delivery.deliveryAddress,
              driver: delivery.driver || null,
              vehicle: delivery.vehicle || null,
              notes: delivery.notes || null,
              products: {
                create: delivery.products.map(product => ({
                  productId: product.productId,
                  productRowId: product.productRowId || null,
                  quantity: persistContractQuantityAtPolicyScale(product.quantity, CURRENT_CONTRACT_PRODUCT_POLICY_V3, metreRows.has(product.productRowId ?? '')),
                  notes: product.notes || null
                }))
              }
            }
          });
        }
        for (const payment of relations?.payments || []) {
          await tx.payment.create({
            data: {
              contractId: contract.id,
              paymentMethod: payment.paymentMethod,
              totalAmount: toDecimalNumber(payment.totalAmount),
              currency: payment.currency || 'تومان',
              status: payment.status || 'PENDING',
              paymentDate: toNullableDate(payment.paymentDate),
              checkNumber: payment.checkNumber || null,
              checkOwnerName: payment.checkOwnerName || null,
              handoverDate: toNullableDate(payment.handoverDate),
              cashType: payment.cashType || null,
              nationalCode: payment.nationalCode || null,
              notes: payment.notes || null
            }
          });
        }
        await writeCanonicalGraphSnapshot(tx, {
          contractId: contract.id,
          actorId: userId,
          contractData,
          totalAmount: data.totalAmount ?? null,
          revision: 1,
          calculationPolicy: CURRENT_CONTRACT_PRODUCT_POLICY_V3,
          operationIdentityRepairEvidence,
          operationIdentityRepairStages: [
            ...(reportedOperationRepairEvidence.length
              ? ['client-final-preflight']
              : []),
            ...(operationIdentityRepair.evidence.length
              ? ['server-write-boundary']
              : [])
          ],
          productSemanticRepairEvidence,
          productSemanticRepairStages: [
            ...(reportedProductSemanticRepairEvidence.length
              ? ['client-final-preflight']
              : []),
            ...(productSemanticRepair.evidence.length
              ? ['server-write-boundary']
              : [])
          ]
        });
        await assertContractQuantityEvidenceReadyForFinalization(tx, contract.id);
        await assertContractOperationMinimums(tx, contract.id);
        if (potentialProject) {
          await tx.crmPotentialProject.update({
            where: { id: potentialProject.id },
            data: { wonSalesContractId: contract.id }
          });
        }
        await synchronizeSellerCredit(tx, contract, userId);
        await validateSpecialCustomerCreditPlan(tx, contract);
        await onCreated?.(tx, contract);
        return contract;
      }, CONTRACT_SAVE_TRANSACTION_OPTIONS);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        attempt < 2
      ) {
        continue;
      }
      throw error;
    }
  }
  throw new Error('Unable to create contract number after retry');
}

/**
 * Update an existing contract
 */
export async function updateContract(
  contractId: string,
  data: UpdateContractData,
  userId: string,
  client: PrismaClient = prisma,
  options: { cancellationAuthority?: { canCancelApproved: boolean; meta?: RequestEvidenceMeta } } = {}
) {
  // Get existing contract
  const contract = await client.salesContract.findUnique({
    where: { id: contractId },
    include: { department: true }
  });

  if (!contract) {
    throw new Error('Contract not found');
  }

  const user = await client.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, departmentId: true }
  });

  if (!user) {
    throw new Error('User not found');
  }

  if (!validateContractAccess(contract, user)) {
    throw new Error('Access denied');
  }

  if (contract.isInactive) {
    throw new Error('Contract cannot be modified in current status');
  }

  const financiallyApprovedRecord = await client.accountingFinancialRecord.findFirst({
    where: {
      contractId,
      financiallyApprovedAt: { not: null }
    },
    select: { id: true }
  });
  const existingFinancialRecord = await client.accountingFinancialRecord.findFirst({
    where: { contractId }, select: { id: true },
  });
  const approvedSalesCorrection = await getApprovedSalesCorrection(contractId, client);

  if (!isOrdinaryCommercialFlow(contract) && (contract.status === 'SIGNED' || contract.status === 'PRINTED') && !approvedSalesCorrection) {
    throw new Error('Signed contract commercial evidence can only change through an approved formal correction');
  }

  if (financiallyApprovedRecord && !approvedSalesCorrection) {
    throw new Error('Contract cannot be modified after accounting financial approval');
  }
  if ((existingFinancialRecord || (isOrdinaryCommercialFlow(contract) && contract.firstFinancialRecordAt)) && !approvedSalesCorrection) {
    throw new Error('Existing accounting financial record requires an approved formal correction');
  }

  const relations = data._relations;

  // Update contract and relation snapshots atomically.
  const saveEdit = (data: UpdateContractData) => client.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "sales_contracts" WHERE "id" = ${contractId} FOR UPDATE
    `);
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "accounting_correction_requests" WHERE "contractId" = ${contractId} FOR UPDATE
    `);
    const transactionContract = await tx.salesContract.findUnique({
      where: { id: contractId },
      include: { department: true },
    });
    if (!transactionContract) throw new Error('Contract not found');
    if (transactionContract.updatedAt.getTime() !== contract.updatedAt.getTime()) {
      throw new Error('Contract changed concurrently; reload before saving');
    }
    if (!validateContractAccess(transactionContract, user)) throw new Error('Access denied');
    if (transactionContract.isInactive) throw new Error('Contract cannot be modified in current status');
    if (data.cancelContract === true) {
      if (!options.cancellationAuthority || transactionContract.partnerKind || transactionContract.partnerCaseId) {
        throw new Error('Access denied');
      }
      if (transactionContract.status === 'APPROVED' && !options.cancellationAuthority.canCancelApproved) {
        throw new Error('این قرارداد تایید شده است و بدون دسترسی ویژه قابل لغو نیست');
      }
    }
    const transactionCorrection = await getApprovedSalesCorrection(contractId, tx);
    const transactionFinancialApproval = await tx.accountingFinancialRecord.findFirst({
      where: { contractId, financiallyApprovedAt: { not: null } },
      select: { id: true },
    });
    const transactionFinancialRecord = await tx.accountingFinancialRecord.findFirst({
      where: { contractId }, select: { id: true, createdAt: true },
    });
    const historicalFinancialAction = !isOrdinaryCommercialFlow(transactionContract) ? await tx.accountingAuditLog.findFirst({
      where: { contractId, action: { in: ['CREATE_INVOICE', 'CREATE_RECEIVABLE', 'APPROVE_FINANCIAL_INVOICE', 'DELETE_DRAFT_ACCOUNTING_RECORD'] } },
      orderBy: { createdAt: 'asc' }, select: { createdAt: true },
    }) : null;
    if (!isOrdinaryCommercialFlow(transactionContract) && (transactionContract.status === 'SIGNED' || transactionContract.status === 'PRINTED') && !transactionCorrection) {
      throw new Error('Signed contract commercial evidence can only change through an approved formal correction');
    }
    if (transactionFinancialApproval && !transactionCorrection) {
      throw new Error('Contract cannot be modified after accounting financial approval');
    }
    if ((transactionFinancialRecord || (isOrdinaryCommercialFlow(transactionContract) && transactionContract.firstFinancialRecordAt)) && !transactionCorrection) {
      throw new Error('Existing accounting financial record requires an approved formal correction');
    }
    await refreshDispatchExpiryExemption(tx, transactionContract);
    assertCommercialActionAvailable(transactionContract);
    if (transactionCorrection) {
      const correctionDuty = await tx.crossWorkspaceDuty.findFirst({ where: {
        sourceType: 'SALES_CONTRACT_CORRECTION', sourceId: transactionCorrection.id,
        sourceActionCode: 'SALES_EDIT_CONTRACT_CORRECTION', status: 'OPEN',
      } });
      if (!correctionDuty?.dueAt || correctionDuty.dueAt <= new Date()) throw new Error('DUTY_SALES_EDIT_EXPIRED');
      if (user.role !== 'ADMIN' && correctionDuty.currentAssigneeUserId !== userId) throw new Error('Access denied');
    }

    const finishCancellation = async (sameCustomer: boolean, note: string) => {
      const cancellation = await contractConfirmationService.cancelContract({
        contractId, requestedBy: userId, transaction: tx,
        canCancelApproved: options.cancellationAuthority!.canCancelApproved,
        meta: options.cancellationAuthority!.meta,
        wasQualifyingCrmSaleBeforeEdit: sameCustomer && isQualifyingCrmSale(transactionContract),
      });
      if (!cancellation.success) throw new Error(cancellation.error);
      if (transactionCorrection) await completeSalesContractCorrectionEdit(tx, {
        contractId, actorUserId: userId, policyVersion: 2,
        note,
      });
      return tx.salesContract.findUniqueOrThrow({ where: { id: contractId } });
    };

    // Legacy rows can lack stable identities. A cancellation of the persisted
    // version must never infer item retirements from a reconstructed form.
    if (data.cancelSavedVersionAt !== undefined) {
      if (data.cancelContract !== true || transactionContract.commercialFlowVersion !== 0 ||
          Object.keys(data).some(key => key !== 'cancelContract' && key !== 'cancelSavedVersionAt')) {
        throw new Error('Contract cannot be modified in current status');
      }
      if (transactionContract.updatedAt.toISOString() !== data.cancelSavedVersionAt) {
        throw new Error('Contract changed concurrently; reload before saving');
      }
      return finishCancellation(true, 'نسخه ثبت‌شده قرارداد بدون تغییر اقلام و برنامه‌های تحویل و پرداخت لغو شد.');
    }

    const nextCustomerId = data.customerId || transactionContract.customerId;
    validateContractPartyChangeCompleteness({
      previousCustomerId: transactionContract.customerId,
      customerId: nextCustomerId,
      contractData: data.contractData,
      content: data.content
    });
    await validateContractPartyIdentity({
      customerId: nextCustomerId,
      contractData: (data.contractData ?? transactionContract.contractData) as Record<string, unknown>,
      content: data.content ?? transactionContract.content
    }, {
      findCustomer: id => tx.crmCustomer.findUnique({
        where: { id },
        select: { id: true, companyName: true, ...contractCustomerProfileSelect }
      }),
      findProject: id => tx.projectAddress.findUnique({ where: { id }, select: { id: true, customerId: true } })
    });
    const existingGraph = await tx.salesContractProductGraphState.findUnique({
      where: { contractId },
      select: { revision: true, graph: true }
    });
    const calculationPolicy = transactionContract.status === 'DRAFT' && !transactionFinancialRecord
      ? CURRENT_CONTRACT_PRODUCT_POLICY_V3
      : existingGraph ? parseCanonicalProductGraph(existingGraph.graph).calculationPolicy
        : CURRENT_CONTRACT_PRODUCT_POLICY_V2;
    const operationIdentityRepair = repairContractDataOperationIdentities(
      data.contractData ?? transactionContract.contractData
    );
    const productSemanticRepair = repairContractDataProductSemantics(
      operationIdentityRepair.contractData,
      contractId,
      (existingGraph?.revision ?? 0) + 1
    );
    let nextContractData = normalizeCurrentContractDiscountEligibilityEvidence(productSemanticRepair.contractData) as any;
    const preparedGraph = buildLegacyContractMigrationPlan({ id: contractId,
      totalAmount: data.totalAmount ?? transactionContract.totalAmount, contractData: nextContractData },
      (existingGraph?.revision ?? 0) + 1, calculationPolicy, true);
    if (!preparedGraph.ok) throw new ContractProductGraphValidationError(preparedGraph.conflicts, nextContractData);
    const accountingRows = projectCanonicalProductGraph(preparedGraph.graph, 'accounting').products;
    assertContractDiscountReadyForSave(nextContractData, accountingRows);
    if (data.contractData && isExplicitZeroDiscountInput(nextContractData.discount)) {
      nextContractData = withCanonicalNoDiscountEvidence(
        nextContractData, data.currency || transactionContract.currency || 'تومان', accountingRows,
      );
    }
    if (transactionContract.status === 'DRAFT' && !transactionFinancialRecord) {
      const monetary = sealContractPayableTotal(preparedGraph.reconciliation.canonicalTotalAmountToman,
        nextContractData, data.totalAmount ?? transactionContract.totalAmount, data.currency || transactionContract.currency || 'تومان');
      nextContractData = monetary.contractData;
      data.totalAmount = Number(monetary.totalAmount);
    }
    assertNoAmbiguousOperationIdentityRepair(
      operationIdentityRepair.blockedProductRowIds,
      nextContractData
    );
    const reportedOperationRepairEvidence =
      sanitizeReportedOperationRepairEvidence(
        data.operationIdentityRepairEvidence,
        nextContractData
      );
    const operationIdentityRepairEvidence = [
      ...reportedOperationRepairEvidence,
      ...operationIdentityRepair.evidence
    ];
    const reportedProductSemanticRepairEvidence =
      sanitizeReportedProductSemanticRepairEvidence(
        data.productSemanticRepairEvidence,
        nextContractData
      );
    const productSemanticRepairEvidence = [
      ...reportedProductSemanticRepairEvidence,
      ...productSemanticRepair.evidence
    ];
    const useCentimetres = !transactionContract.partnerKind && (
      (transactionContract.status === 'DRAFT' && !transactionFinancialRecord && !!relations && !!data.contractData)
      || usesCentimetrePolicy(transactionContract.contractData)
    );
    nextContractData = sealContractMetres(nextContractData, useCentimetres);
    const metreRows = useCentimetres ? metreRowIds(nextContractData) : new Set<string>();
    if (relations) {
      await synchronizeContractItems(tx, contractId, relations.items || [], calculationPolicy,
        transactionCorrection && !transactionContract.partnerKind
          ? { correctionId: transactionCorrection.id, retiredAt: new Date(), actorId: userId,
            contractRevision: transactionContract.commercialRevision,
            contractData: transactionContract.contractData,
            reason: transactionCorrection.accountantNote || 'Approved accounting contract correction' }
          : undefined);

      const [savedDeliveries, savedPayments] = await Promise.all([
        tx.delivery.findMany({ where: { contractId }, include: { products: true }, orderBy: { id: 'asc' } }),
        tx.payment.findMany({ where: { contractId }, orderBy: { id: 'asc' } }),
      ]);
      const deliveryKey = (delivery: typeof savedDeliveries[number] | typeof deliveries[number]) => JSON.stringify([
        delivery.deliveryDate, delivery.deliveryAddress, delivery.driver, delivery.vehicle, delivery.notes,
        delivery.products.map(product => JSON.stringify([
          product.productId, product.productRowId, product.quantity.toString(), product.notes,
        ])).sort(),
      ]);
      const deliveries = (relations.deliveries || []).map(delivery => ({
        deliveryDate: toNullableDate(delivery.deliveryDate) || new Date(),
        deliveryAddress: delivery.deliveryAddress || '',
        driver: delivery.driver || null,
        vehicle: delivery.vehicle || null,
        notes: delivery.notes || null,
        products: (delivery.products || []).map(product => ({
          productId: product.productId,
          productRowId: product.productRowId || null,
          quantity: persistContractQuantityAtPolicyScale(product.quantity, calculationPolicy, metreRows.has(product.productRowId ?? '')),
          notes: product.notes || null,
        })),
      }));
      const deliveryChanges = matchContractRelations(savedDeliveries, deliveries, deliveryKey);
      if (deliveryChanges.remove.length) {
        await tx.deliveryProduct.deleteMany({ where: { deliveryId: { in: deliveryChanges.remove } } });
        await tx.delivery.deleteMany({ where: { id: { in: deliveryChanges.remove } } });
      }
      if (deliveryChanges.create.length) {
        const parents = deliveryChanges.create.map(({ products, ...delivery }) => ({
          row: { ...delivery, id: randomUUID(), contractId }, products,
        }));
        await tx.delivery.createMany({ data: parents.map(parent => parent.row) });
        const products = parents.flatMap(parent => parent.products.map(product => ({ ...product, deliveryId: parent.row.id })));
        if (products.length) await tx.deliveryProduct.createMany({ data: products });
      }

      const payments = (relations.payments || []).map(payment => ({
        paymentMethod: payment.paymentMethod,
        totalAmount: new Prisma.Decimal(toDecimalNumber(payment.totalAmount)).toDecimalPlaces(2),
        currency: payment.currency || 'تومان',
        status: payment.status || 'PENDING',
        paymentDate: toNullableDate(payment.paymentDate),
        checkNumber: payment.checkNumber || null,
        checkOwnerName: payment.checkOwnerName || null,
        handoverDate: toNullableDate(payment.handoverDate),
        cashType: payment.cashType || null,
        nationalCode: payment.nationalCode || null,
        notes: payment.notes || null,
      }));
      const paymentKey = (payment: typeof payments[number] | typeof savedPayments[number]) => JSON.stringify([
        payment.paymentMethod, payment.totalAmount.toString(), payment.currency, payment.status,
        payment.paymentDate, payment.checkNumber, payment.checkOwnerName, payment.handoverDate,
        payment.cashType, payment.nationalCode, payment.notes,
      ]);
      const paymentChanges = matchContractRelations(savedPayments, payments, paymentKey);
      if (paymentChanges.remove.length) {
        await tx.paymentInstallment.deleteMany({ where: { paymentId: { in: paymentChanges.remove } } });
        await tx.payment.deleteMany({ where: { id: { in: paymentChanges.remove } } });
      }
      if (paymentChanges.create.length) await tx.payment.createMany({
        data: paymentChanges.create.map(payment => ({ ...payment, contractId })),
      });
    }

    if (transactionCorrection && transactionContract.partnerKind) {
      await completeSalesContractCorrectionEdit(tx, {
        contractId,
        actorUserId: userId,
        note: data.notes ? `Sales correction save note: ${data.notes}` : null,
        policyVersion: 1,
      });
    }

    if (transactionContract.realizedAt && data.totalAmount !== undefined) {
      await recordRealizedAdjustment(tx, {
        contractId,
        previousAmount: transactionContract.totalAmount,
        nextAmount: data.totalAmount,
        sourceKey: transactionCorrection
          ? isOrdinaryCommercialFlow(transactionContract)
            ? `accounting-correction:${transactionCorrection.id}:commercial-revision:${transactionContract.commercialRevision + 1}`
            : `accounting-correction:${transactionCorrection.id}`
          : `contract-adjustment:${contractId}:${Date.now()}`,
        actorId: userId,
        reason: transactionCorrection?.accountantNote || data.notes || 'Sales contract amount corrected'
      });
    }

    await writeCanonicalGraphSnapshot(tx, {
      contractId,
      actorId: userId,
      contractData: nextContractData,
      totalAmount: data.totalAmount ?? transactionContract.totalAmount,
      revision: (existingGraph?.revision ?? 0) + 1,
      calculationPolicy,
      operationIdentityRepairEvidence,
      operationIdentityRepairStages: [
        ...(reportedOperationRepairEvidence.length
          ? ['client-final-preflight']
          : []),
        ...(operationIdentityRepair.evidence.length
          ? ['server-write-boundary']
          : [])
      ],
      productSemanticRepairEvidence,
      productSemanticRepairStages: [
        ...(reportedProductSemanticRepairEvidence.length
          ? ['client-final-preflight']
          : []),
        ...(productSemanticRepair.evidence.length
          ? ['server-write-boundary']
          : [])
      ]
    });

    const persistedContract = await tx.salesContract.update({
      where: { id: contractId },
      data: {
        ...(!transactionContract.partnerKind ? {
          ...(isOrdinaryCommercialFlow(transactionContract) ? {} : await commercialStartFields(tx)),
          commercialRevision: isOrdinaryCommercialFlow(transactionContract) ? transactionContract.commercialRevision + 1 : 1,
          ...(transactionContract.firstFinancialRecordAt || !(transactionFinancialRecord || historicalFinancialAction) ? {} : { firstFinancialRecordAt: historicalFinancialAction?.createdAt || transactionFinancialRecord!.createdAt }),
          status: 'DRAFT' as const, salesApprovalRevision: null, customerAcceptanceRevision: null, dispatchExpiryExempt: false,
          customerAcceptanceMethod: null, approvedBy: null, signedBy: null, signedAt: null,
          isSigned: false, signedByPhoneNumber: null, verificationCodeId: null,
          signatures: { ...((transactionContract.signatures as any) || {}), approve: null, sign: null,
            customerAcceptance: null, digitalConfirmation: null },
        } : {}),
        title: data.title,
        titlePersian: data.titlePersian,
        content: data.content,
        customerId: nextCustomerId,
        totalAmount: data.totalAmount !== undefined ? parseFloat(String(data.totalAmount)) : transactionContract.totalAmount,
        currency: data.currency,
        notes: data.notes,
        contractData: nextContractData,
      },
      include: {
        customer: {
          include: {
            primaryContact: true
          }
        },
        department: true,
        template: true,
        createdByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        responsibleSeller: {
          select: { id: true, firstName: true, lastName: true, username: true }
        },
        realizedSeller: {
          select: { id: true, firstName: true, lastName: true, username: true }
        },
        items: { where: { retiredAt: null },
          include: {
            product: true
          }
        },
        deliveries: {
          include: {
            products: true
          }
        },
        payments: true
      }
    });
    if (!transactionContract.partnerKind) {
      await invalidateCommercialApprovals(tx, contractId);
      await tx.accountingAuditLog.create({ data: { contractId, actorId: userId,
        action: 'COMMERCIAL_EDIT_RESET', entityType: 'SalesContract', entityId: contractId,
        beforeState: toJsonValue(transactionContract), afterState: toJsonValue(persistedContract),
        note: transactionCorrection ? `اصلاح مجاز: ${transactionCorrection.id}` : null,
      } });
    }
    await assertContractQuantityEvidenceReadyForFinalization(tx, contractId);
    const staleAuthorities = await tx.contractDispatchAuthority.findMany({ where: { contractId, revision: { not: persistedContract.commercialRevision },
      OR: [{ kind: 'MANAGER', status: { in: ['PENDING','APPROVED'] } }, { kind: { in: ['DATE','TRANSFER','CUSTOMER_DATE'] }, status: 'PENDING' }] } });
    for (const authority of staleAuthorities) {
      await tx.contractDispatchAuthority.update({ where: { id: authority.id }, data: { status: 'SUPERSEDED' } });
      await closeContractDispatchDuty(tx, authority.id, userId, 'SUPERSEDED', 'نسخه قرارداد تغییر کرد.');
      await tx.accountingAuditLog.create({ data: { contractId, actorId: userId, action: 'DISPATCH_AUTHORITY_SUPERSEDED',
        entityType: 'ContractDispatchAuthority', entityId: authority.id, beforeState: toJsonValue(authority), afterState: { status: 'SUPERSEDED' } } });
    }
    if (transactionContract.customerId !== persistedContract.customerId) {
      // The ownership trigger requires releases against the original customer.
      const balance = await tx.accountingCustomerAdvanceMovement.aggregate({
        where: { ordinaryContractId: contractId }, _sum: { deltaRials: true },
      });
      if (balance._sum.deltaRials?.gt(0)) throw new Error('ابتدا پیش‌دریافت مشتری قبلی را آزاد کنید.');
    } else if (!data.cancelContract) {
      await releaseOnReduction(tx, contractId, userId, transactionContract, persistedContract);
    }
    await synchronizeSellerCredit(tx, persistedContract, userId);
    await validateSpecialCustomerCreditPlan(tx, persistedContract);
    if (data.cancelContract === true) {
      const cancelled = await finishCancellation(transactionContract.customerId === persistedContract.customerId,
        data.notes || 'لغو و ویرایش قرارداد با یک ذخیره ثبت شد.');
      return { ...persistedContract, ...cancelled };
    }
    return persistedContract;
  }, CONTRACT_SAVE_TRANSACTION_OPTIONS);

  try {
    return await saveEdit({ ...data });
  } catch (error) {
    // Separate contracts can still touch the same dashboard buckets in different
    // statements. The full edit can be retried after PostgreSQL rolls it back.
    if (!isOrdinaryCommercialFlow(contract) || !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      !(error.code === 'P2034' || error.code === 'P2010' && error.meta?.code === '40P01')) throw error;
    return saveEdit({ ...data });
  }
}

/**
 * Get contract by ID
 */
export async function getContract(contractId: string) {
  const contract = await prisma.salesContract.findUnique({
    where: { id: contractId },
    include: {
      customer: {
        include: {
          primaryContact: true,
          contacts: true
        }
      },
      department: true,
      template: true,
      createdByUser: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          username: true,
        }
      },
      responsibleSeller: {
        select: { id: true, firstName: true, lastName: true, username: true }
      },
      realizedSeller: {
        select: { id: true, firstName: true, lastName: true, username: true }
      },
      approvedByUser: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          username: true,
        }
      },
      signedByUser: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          username: true,
        }
      },
      items: { where: { retiredAt: null },
        include: {
          product: true
        }
      },
      productGraphState: true,
      deliveries: {
        include: {
          products: true
        }
      },
      payments: true
    }
  });

  if (!contract) return contract;

  const financiallyApprovedRecord = await prisma.accountingFinancialRecord.findFirst({
    where: {
      contractId,
      financiallyApprovedAt: { not: null }
    },
    select: { id: true, financiallyApprovedAt: true }
  });
  const approvedSalesCorrection = await getApprovedSalesCorrection(contractId);
  const correctionOpportunity = approvedSalesCorrection ? await prisma.crossWorkspaceDuty.findFirst({ where: {
    sourceType: 'SALES_CONTRACT_CORRECTION', sourceId: approvedSalesCorrection.id,
    sourceActionCode: 'SALES_EDIT_CONTRACT_CORRECTION', status: 'OPEN', dueAt: { gt: new Date() },
  }, select: { dueAt: true } }) : null;
  const existingFinancialRecord = await prisma.accountingFinancialRecord.findFirst({ where: { contractId }, select: { id: true } });
  const accountingSummaries = await buildAccountingSummaryForContracts([contract]);

  return {
    ...contract,
    contractData: sanitizeContractDataCustomerSnapshot(contract.contractData),
    productGraphProjection: contract.productGraphState
      ? projectCanonicalProductGraph(
          parseCanonicalProductGraph(contract.productGraphState.graph),
          'step5'
        )
      : null,
    accountingEditLocked: Boolean(existingFinancialRecord || contract.firstFinancialRecordAt) || (!isOrdinaryCommercialFlow(contract) && ['SIGNED', 'PRINTED'].includes(contract.status)),
    canOpenCorrectionEdit: Boolean(correctionOpportunity),
    activeCorrectionRequest: approvedSalesCorrection && correctionOpportunity ? {
      id: approvedSalesCorrection.id,
      category: approvedSalesCorrection.category,
      priority: approvedSalesCorrection.priority,
      status: approvedSalesCorrection.status,
      accountantNote: approvedSalesCorrection.accountantNote,
      resolutionNote: approvedSalesCorrection.resolutionNote,
      dueAt: correctionOpportunity.dueAt,
    } : null,
    accountingFinanciallyApprovedAt: financiallyApprovedRecord?.financiallyApprovedAt || null,
    accounting: accountingSummaries.get(contract.id) || null
  };
}

/**
 * Approve contract
 */
export async function approveContract(
  contractId: string,
  userId: string,
  note?: string,
  expectedRevision?: number
) {
  const contract = await prisma.salesContract.findUnique({
    where: { id: contractId }
  });

  if (!contract) {
    throw new Error('Contract not found');
  }

  if (contract.isInactive) {
    throw new Error('Contract cannot be approved in current status');
  }

  if (isOrdinaryCommercialFlow(contract)) {
    const actor = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, departmentId: true } });
    if (!actor || !validateContractAccess(contract, actor)) throw new Error('Access denied');
    return prisma.$transaction(async tx => {
      const updated = await approveOrdinarySales(tx, contractId, userId, note, expectedRevision);
      await provisionApprovedSalesContractCustomer(tx, { contractId, approvedAt: new Date(), actorId: userId });
      return updated;
    });
  }

  if (contract.status !== 'DRAFT' && contract.status !== 'PENDING_APPROVAL') {
    throw new Error('Contract cannot be approved in current status');
  }

  const approvedAt = new Date();
  const updatedContract = await prisma.$transaction(async (tx) => {
    const currentContract = await lockOrdinaryContract(tx, contractId);
    if (isOrdinaryCommercialFlow(currentContract)) throw new Error('Contract changed concurrently; reload before saving');
    if (currentContract.isInactive || !['DRAFT', 'PENDING_APPROVAL'].includes(currentContract.status)) throw new Error('Contract cannot be approved in current status');
    await assertContractOperationMinimums(tx, contractId);
    const updated = await tx.salesContract.update({
      where: { id: contractId },
      data: {
        status: 'APPROVED',
        approvedBy: userId,
        signatures: {
          ...(currentContract.signatures as any || {}),
          approve: {
            by: userId,
            at: approvedAt.toISOString(),
            note: note || null
          }
        }
      }
    });
    await provisionApprovedSalesContractCustomer(tx, { contractId, approvedAt, actorId: userId });
    return updated;
  });

  return updatedContract;
}

/**
 * Reject contract
 */
export async function rejectContract(
  contractId: string,
  userId: string,
  note?: string
) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "sales_contracts" WHERE "id" = ${contractId} FOR UPDATE`);
    const contract = await tx.salesContract.findUnique({ where: { id: contractId } });
    if (!contract) throw new Error('Contract not found');
    if (contract.isInactive || contract.status !== 'DRAFT' && contract.status !== 'PENDING_APPROVAL') {
      throw new Error('Contract cannot be rejected in current status');
    }
    const cancellationAt = new Date();
    const updatedContract = await tx.salesContract.update({
      where: { id: contractId },
      data: {
        status: 'CANCELLED',
        lostAt: cancellationAt,
        signatures: {
          ...(contract.signatures as Prisma.JsonObject || {}),
          reject: { by: userId, at: cancellationAt.toISOString(), note: note || null },
        }
      }
    });
    await releaseContractAdvanceWithin(tx, { contractId, actorId: userId, kind: 'CANCELLATION' });
    await enqueueContractCancellationNotice(tx, { contractId, eventKey: `ordinary-reject:${randomUUID()}`, at: cancellationAt });
    return updatedContract;
  });
}
import { assertContractOperationMinimums } from './operationMinimumGuard';
