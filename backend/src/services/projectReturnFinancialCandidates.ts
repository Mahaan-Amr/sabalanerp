import type { AccountingFinancialRecord, Prisma } from '@prisma/client';
import { canonicalJson, PartnerEventSchema } from '@sabalanerp/partner-sales-contracts';
import { pricingCurrencyKind } from './approvedPricing/domain';
import {
  persistedApprovedPricingInclude, persistedApprovedPricingRowIntegrityMatches, persistedApprovedPricingVersionIntegrityMatches,
} from './approvedPricing/prismaEvidence';
import { exactQuantityText, ExactQuantityDecimal, formatExactQuantityAtoms, parseExactQuantityAtoms } from './exactQuantity';
import { directProjectReturnDetails, partnerProjectReturnDetails, type ProjectReturnProductDetails } from './projectReturnProductDetails';
import { directProjectReturnServiceRates, partnerProjectReturnServiceRates, type ProjectReturnServiceRate } from './projectReturnServiceRates';
import { inferLogisticsContractUnit, resolveLogisticsContractRow } from './logisticsContractRow';
import { PartnerAccountingCommandError } from './partnerSales/accounting/errors';
import { validatePendingPartnerApproval } from './partnerSales/accounting/financialApproval';
import { readPartnerInvoiceSource } from './partnerSales/accounting/invoiceSource';
import { hasConflictingPartnerAccountingEvidence } from './partnerSales/accounting/provenance';
import { PartnerSabalanPlanIntegrityError } from './partnerSales/accounting/sabalanPlanEvidence';
import { PartnerOfficialAccountingIntegrityError, latestPartnerFinancialApproval, readPartnerOfficialPurchase } from './partnerSales/accounting/officialPurchase';
import { readCurrentPartnerCaseViews, readPartnerRevisionProjections } from './partnerSales/cases/lifecycle';
import { partnerContractWasDeleted } from './partnerSales/cases/operationalDeletion';
import { approvedWholesaleBreakdown } from './partnerSales/inquiries/ancillaryCharges';
import { stoneReturnEvidenceRecord as record, type ProjectReturnContractSource } from './projectReturnDispatch';
import type { StoneReturnCandidate } from './stoneReturnCandidates';
import { netMaterialRate } from './projectReturnPricing';
import { stoneReturnLineKey, type FinancialAllocationSource } from './stoneReturnAllocationRules';

type Tx = Prisma.TransactionClient;
export type PartnerProjectReturnSource = {
  projectId: string; contractId: string; partnerCaseId: string; partnerRevision: number; productRowId: string;
};
export type CapturedProjectReturnSource = ProjectReturnContractSource | PartnerProjectReturnSource;
type Party = { kind: 'CUSTOMER' | 'PARTNER'; id: string };
export type FinancialProjectReturnCandidate = FinancialAllocationSource & Pick<StoneReturnCandidate,
  'contractId' | 'contractNumber' | 'productRowId' | 'unit' | 'contractDate' | 'contractCreatedAt' | 'sellerName'
  | 'originalInvoicedQuantity' | 'lineRemainingQuantity' | 'remainingQuantity'> & {
  projectId: string; contractItemId: string | null; partnerCaseId: string | null; financialParty: Party;
  originalInvoiceNumber: string; originalNetRateRials: string | null; dispatchEvidenceId: null;
  linePriorReturnedQuantity: string | null;
  productDetails?: ProjectReturnProductDetails;
  mandatory?: ProjectReturnMandatory[];
  serviceRates?: ProjectReturnServiceRate[];
};
export type ProjectReturnMandatory = { percent: string; increaseRials: string | null; rateRials: string | null; unit: string };
type Scope = {
  customerId: string; productId: string; unit: string; projectIds: string[];
  effectiveWidthMeters?: string | null; before: Date; contractSources?: CapturedProjectReturnSource[];
};

const issued = (row: AccountingFinancialRecord, before: Date) =>
  ['ISSUED', 'POSTED'].includes(row.status) && !row.voidedAt && row.financiallyApprovedAt
  && row.financiallyApprovedAt <= before && !!row.financiallyApprovedBy && !!row.systemInvoiceNumber;

const moneyRials = (amount: string, currency: string) => {
  try {
    const kind = currency === 'IRR' ? 'RIAL' : currency === 'IRT' ? 'TOMAN' : pricingCurrencyKind(currency);
    const factor = kind === 'TOMAN' ? 10 : 1;
    return new ExactQuantityDecimal(amount).mul(factor);
  } catch {
    return null;
  }
};

function sourceDecimal(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  try {
    const decimal = new ExactQuantityDecimal(value);
    return decimal.isFinite() && decimal.gte(0) ? decimal : null;
  } catch {
    return null;
  }
}

function directMandatory(snapshot: Record<string, unknown>, componentEvidence: unknown, currency: string | null, unit: string): ProjectReturnMandatory[] {
  const percent = sourceDecimal(snapshot.mandatoryPercentage);
  if (snapshot.isMandatory !== true || !percent?.gt(0)) return [];
  const components = record(componentEvidence);
  const component = Object.entries(components).find(([key]) => ['mandatory', 'mandatory:mandatory', 'legacy-mandatory:legacy-mandatory'].includes(key));
  const savedIncrease = sourceDecimal(component?.[1]);
  const baseAmount = sourceDecimal(snapshot.originalTotalPrice);
  const increase = savedIncrease ?? baseAmount?.mul(percent).div(100);
  const squareRate = sourceDecimal(snapshot.pricePerSquareMeter);
  const unitRate = squareRate ?? sourceDecimal(snapshot.pricePerMeter) ?? sourceDecimal(snapshot.unitPrice);
  const rate = unitRate?.mul(percent.div(100).plus(1));
  return [{ percent: percent.toFixed(), unit: squareRate ? 'squareMeter' : sourceDecimal(snapshot.pricePerMeter) ? 'meter' : unit,
    increaseRials: increase && currency ? moneyRials(increase.toFixed(), currency)?.toFixed() ?? null : null,
    rateRials: rate && currency ? moneyRials(rate.toFixed(), currency)?.toFixed() ?? null : null }];
}

const quantityAtoms = (value: string | Prisma.Decimal) => parseExactQuantityAtoms(exactQuantityText(value));
const saleRowKey = (row: { contractId: string; productRowId: string }) => stoneReturnLineKey(row.contractId, row.productRowId);

function capacity(quantity: string | Prisma.Decimal, returned: bigint, unit: string) {
  const approved = quantityAtoms(quantity);
  if (approved <= 0n || returned < 0n || (unit === 'count' && !exactQuantityText(quantity).endsWith('.000'))) return null;
  const remaining = returned < approved ? approved - returned : 0n;
  return {
    originalInvoicedQuantity: formatExactQuantityAtoms(approved), linePriorReturnedQuantity: formatExactQuantityAtoms(returned),
    lineRemainingQuantity: formatExactQuantityAtoms(remaining), remainingQuantity: formatExactQuantityAtoms(remaining),
  };
}

async function returnedQuantities(tx: Tx, contractIds: string[], customerId: string) {
  const commercial = await tx.accountingCommercialCustomerInvoice.findMany({
    where: { contractId: { in: contractIds }, referenceInvoiceId: null,
      profile: { partySourceKind: 'CUSTOMER', partySourceId: customerId } },
    select: { id: true, contractId: true },
  });
  const contractsByReference = new Map(commercial.map(row => [row.id, row.contractId]));
  if (!contractsByReference.size) return new Map<string, bigint>();
  const previous = await tx.accountingReturnEvidenceConsumption.groupBy({
    where: { originalInvoiceId: { in: [...contractsByReference.keys()] },
      creditInvoiceId: { notIn: (await tx.projectReturnCreditReversal.findMany()).map(row => row.creditInvoiceId) } },
    by: ['originalInvoiceId', 'productRowId'], _sum: { quantity: true },
  });
  const quantities = new Map<string, bigint>();
  for (const row of previous) {
    const contractId = contractsByReference.get(row.originalInvoiceId);
    if (!contractId || !row._sum.quantity) continue;
    const key = saleRowKey({ contractId, productRowId: row.productRowId });
    quantities.set(key, (quantities.get(key) ?? 0n) + quantityAtoms(row._sum.quantity));
  }
  return quantities;
}

async function directCandidates(tx: Tx, scope: Scope) {
  const items = await tx.contractItem.findMany({
    where: {
      productId: scope.productId, retiredAt: null, productRowId: { not: null },
      contract: { customerId: scope.customerId, partnerCaseId: null, partnerKind: null,
        OR: scope.projectIds.map(projectId => ({ contractData: { path: ['projectId'], equals: projectId } })) },
    },
    include: { contract: { select: { id: true, contractNumber: true, contractData: true, createdAt: true,
      realizedSeller: { select: { firstName: true, lastName: true } },
      responsibleSeller: { select: { firstName: true, lastName: true } },
    } } },
  });
  const eligible = items.filter(item => {
    const projectId = record(item.contract.contractData).projectId;
    return item.productRowId
      && (scope.contractSources === undefined || scope.contractSources.some(source =>
        'contractItemId' in source && source.contractItemId === item.id
        && source.contractId === item.contractId && source.projectId === projectId && source.productRowId === item.productRowId));
  });
  if (!eligible.length) return [];

  const contractIds = [...new Set(eligible.map(item => item.contractId))];
  const financial = await tx.accountingFinancialRecord.findMany({
    where: { contractId: { in: contractIds }, customerId: scope.customerId, sourceKind: 'SALES_CONTRACT', kind: 'INVOICE_CANDIDATE' },
    include: { invoiceItems: true, approvedPricingVersions: { include: persistedApprovedPricingInclude } },
    orderBy: [{ financiallyApprovedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
  });
  const ownedFinancial = financial.filter(row => row.sourceId === row.contractId
    && !hasConflictingPartnerAccountingEvidence(row));
  const [returned, approvals] = await Promise.all([
    returnedQuantities(tx, contractIds, scope.customerId),
    tx.accountingAuditLog.findMany({
      where: { action: 'APPROVE_FINANCIAL_INVOICE', entityType: 'AccountingFinancialRecord',
        recordId: { in: ownedFinancial.map(row => row.id) } },
      select: { actorId: true, contractId: true, recordId: true, entityId: true, afterState: true },
    }),
  ]);
  const candidates: FinancialProjectReturnCandidate[] = [];
  for (const item of eligible) {
    const { contract, productRowId, id: contractItemId } = item;
    const projectId = record(contract.contractData).projectId;
    if (!productRowId || typeof projectId !== 'string') continue;
    for (const invoice of ownedFinancial) {
      if (invoice.contractId !== contract.id || !issued(invoice, scope.before)) continue;
      const snapshot = record(invoice.sourceSnapshot);
      const frozen = record(snapshot.contractData);
      const approval = invoice.financiallyApprovedAt!.toISOString();
      const audited = approvals.some(event => {
        const after = record(event.afterState);
        return event.recordId === invoice.id && event.entityId === invoice.id && event.contractId === contract.id
          && event.actorId === invoice.financiallyApprovedBy && after.id === invoice.id && after.contractId === contract.id
          && after.customerId === scope.customerId && after.sourceKind === 'SALES_CONTRACT' && after.sourceId === contract.id
          && ['ISSUED', 'POSTED'].includes(String(after.status)) && after.systemInvoiceNumber === invoice.systemInvoiceNumber
          && after.financiallyApprovedBy === invoice.financiallyApprovedBy && after.financiallyApprovedAt === approval;
      });
      const exactLines = invoice.invoiceItems.filter(line => line.contractItemId === contractItemId);
      if (exactLines.length > 1 || (exactLines[0] && exactLines[0].productId !== scope.productId)) continue;
      const [line] = exactLines;
      const seal = invoice.approvedPricingVersions.find(version => {
        const evidence = record(version.sourceEvidence);
        const fromLegacySeal = version.origin === 'LEGACY_SEAL' && evidence.origin === 'LEGACY_SEAL';
        const mode = record(evidence.financialApproval).mode;
        const wholeContract = mode === 'FROM_CONTRACT_TOTAL' || mode === 'REPLACEMENT_AFTER_CORRECTION';
        return version.contractId === contract.id && version.sourceFinancialRecordId === invoice.id
          && version.approvedBy === invoice.financiallyApprovedBy && version.approvedAt.toISOString() === approval
          && (fromLegacySeal
            ? evidence.customerId === scope.customerId && evidence.projectId === projectId
            : wholeContract && record(evidence.customer).id === scope.customerId && record(evidence.destination).projectId === projectId)
          && persistedApprovedPricingVersionIntegrityMatches(version)
          && version.rows.every(row => persistedApprovedPricingRowIntegrityMatches(version, row));
      });
      const sealedRow = seal?.rows.find(row => row.contractItemId === contractItemId && row.productRowId === productRowId
        && row.unit === scope.unit && (!row.linkedContractItemId || row.linkedContractItemId === contractItemId));
      const frozenItem = (Array.isArray(snapshot.items) ? snapshot.items.map(record) : []).find(row => row.id === contractItemId);
      let frozenRow: ReturnType<typeof resolveLogisticsContractRow>;
      try {
        frozenRow = resolveLogisticsContractRow(frozen, { id: contractItemId, productId: scope.productId, productRowId });
      } catch {
        // Sealed historical snapshots also used productRowId as the frozen row key.
        if (!sealedRow || !Array.isArray(frozen.products)) continue;
        const legacyRows = frozen.products.map(record).filter(row => (row.rowId ?? row.productRowId) === productRowId);
        if (legacyRows.length !== 1 || legacyRows[0].productId !== scope.productId) continue;
        [frozenRow] = legacyRows;
      }
      const frozenCatalogId = frozenRow.productId ?? frozenItem?.productId;
      if (frozenCatalogId != null && frozenCatalogId !== scope.productId) continue;
      const productType = typeof frozenItem?.productType === 'string' ? frozenItem.productType : null;
      const exactApprovalLine = audited && line && snapshot.id === contract.id
        && snapshot.customerId === scope.customerId && frozen.projectId === projectId
        && inferLogisticsContractUnit({ productType }, frozenRow) === scope.unit ? line : null;
      // A quantity captured retrospectively from a live ContractItem cannot prove the original sale.
      const approvedQuantityRow = sealedRow && frozenCatalogId === scope.productId
        && (snapshot.id == null || snapshot.id === contract.id)
        && (snapshot.customerId ?? frozen.customerId) === scope.customerId && frozen.projectId === projectId ? sealedRow : null;
      const proof = approvedQuantityRow ?? exactApprovalLine;
      if (!proof) continue;
      const quantity = 'contractedQuantity' in proof ? proof.contractedQuantity : proof.quantity;
      const limits = capacity(quantity, returned.get(saleRowKey({ contractId: contract.id, productRowId })) ?? 0n, scope.unit);
      if (!limits) continue;
      const details = directProjectReturnDetails(frozenRow, scope.unit);
      const width = scope.unit === 'meter' ? details.motherWidthMeters ?? scope.effectiveWidthMeters : '1';
      const components = record(approvedQuantityRow?.componentEvidence);
      const eligible = seal?.rows.filter(row => row.discountEligible).sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id)) ?? [];
      const material = sourceDecimal(components.base ?? components.material ?? components['base-material:base-material']
        ?? components['slab-material:slab-material']);
      const mandatory = sourceDecimal(components.mandatory ?? components['mandatory:mandatory']
        ?? components['legacy-mandatory:legacy-mandatory']) ?? new ExactQuantityDecimal(0);
      const services = await directProjectReturnServiceRates(tx, frozenRow,
        typeof snapshot.currency === 'string' ? snapshot.currency : typeof frozenRow.currency === 'string' ? frozenRow.currency : seal?.currency ?? invoice.currency);
      const bases = eligible.map(row => sourceDecimal(record(row.componentEvidence).discountBasis));
      const sealedRate = approvedQuantityRow && seal && width && material && bases.every(base => base?.gt(0))
        ? netMaterialRate({ material: material.toFixed(), mandatory: mandatory.toFixed(), sold: quantity.toFixed(), width,
          discount: seal.discountAmount.toFixed(), eligibleBases: bases.map(base => base!.toFixed()),
          index: eligible.findIndex(row => row.id === approvedQuantityRow.id) }) : null;
      // Before component seals, the audited line is usable only if it represents stone alone.
      const squareRate = sourceDecimal(frozenRow.pricePerSquareMeter);
      const rate = seal ? sealedRate && moneyRials(sealedRate, seal.currency)
        : invoice.approvedPricingVersions.length || record(frozen.discount).enabled === true ? null
        : exactApprovalLine && scope.unit === 'meter' && squareRate
          ? moneyRials(squareRate.toFixed(),
              typeof snapshot.currency === 'string' ? snapshot.currency : invoice.currency)
        : exactApprovalLine && width && !services.length
          ? moneyRials(exactApprovalLine.unitPrice.toFixed(), invoice.currency)?.div(width)
          : null;
      const seller = contract.realizedSeller ?? contract.responsibleSeller;
      // Preserve existing drafts' allocation key even when the approved quantity comes from another record.
      const financialLineId = exactApprovalLine?.quantity.gt(0) ? exactApprovalLine.id : proof.id;
      candidates.push({
        financialRecordId: invoice.id, financialLineId,
        financialParty: { kind: 'CUSTOMER', id: scope.customerId }, originalInvoiceNumber: invoice.systemInvoiceNumber!,
        contractId: contract.id, contractItemId, contractNumber: contract.contractNumber, productRowId, projectId,
        partnerCaseId: null, dispatchEvidenceId: null, unit: scope.unit, ...limits,
        originalNetRateRials: rate && rate.gte(0) ? rate.toFixed() : null,
        productDetails: details, serviceRates: services,
        mandatory: directMandatory(frozenRow, approvedQuantityRow?.componentEvidence,
          typeof snapshot.currency === 'string' ? snapshot.currency : typeof frozenRow.currency === 'string' ? frozenRow.currency : seal?.currency ?? null,
          scope.unit),
        contractDate: typeof frozen.contractDate === 'string' ? frozen.contractDate : null,
        contractCreatedAt: contract.createdAt.toISOString(),
        sellerName: seller ? [seller.firstName, seller.lastName].filter(Boolean).join(' ').trim() || null : null,
      });
      // Reissues are alternate evidence for one sale row, never cumulative capacity.
      break;
    }
  }
  return candidates;
}

function partnerGraphRow(graph: unknown, productRowId: string, productId: string) {
  const rows = record(graph).rows;
  return Array.isArray(rows) ? rows.map(record).find(row => row.productRowId === productRowId && row.catalogProductId === productId) : undefined;
}

async function readApprovedPartnerReturnInvoice(tx: Tx, caseId: string, internalRecordId: string, before: Date) {
  const [events, financial] = await Promise.all([
    tx.partnerCaseEvent.findMany({ where: { caseId, type: 'SABALAN_FINANCIAL_APPROVED' }, select: { evidence: true } }),
    tx.accountingFinancialRecord.findMany({
      where: { sourceKind: 'PARTNER_INTERNAL_RECORD', sourceId: internalRecordId, kind: 'INVOICE_CANDIDATE',
        contractId: null, customerId: null, metadata: { path: ['partnerCaseId'], equals: caseId } },
      include: { _count: { select: { receivables: true } } },
    }),
  ]);
  const approval = latestPartnerFinancialApproval(events.flatMap(event => {
    const parsed = PartnerEventSchema.safeParse(record(event.evidence).publicEvent);
    return parsed.success ? [parsed.data] : [];
  }));
  try {
    if (approval && new Date(approval.recordedAt) <= before) {
      const now = new Date();
      const result = await readPartnerOfficialPurchase(tx, { internalRecordId, approval, cutoff: now, asOf: now, voided: false });
      const proof = result.official?.invoice;
      const invoice = financial.find(row => row.id === proof?.invoiceRecordId);
      if (result.covered && proof && invoice && issued(invoice, before)) return { invoice, preparation: proof.preparation };
    }

    // Financial approval and creating a receivable are separate Partner actions.
    // A sealed approved invoice can back a draft before a payable is published.
    const pending = financial.filter(row => issued(row, before) && record(row.metadata).partnerReceivablePending === true
      && row._count.receivables === 0);
    if (pending.length !== 1) return null;
    const [invoice] = pending;
    await validatePendingPartnerApproval(invoice);
    const { preparation } = await readPartnerInvoiceSource(tx, invoice, caseId);
    return { invoice, preparation };
  } catch (error) {
    if (!(error instanceof PartnerOfficialAccountingIntegrityError) && !(error instanceof PartnerAccountingCommandError)
      && !(error instanceof PartnerSabalanPlanIntegrityError)) throw error;
    return null;
  }
}

async function partnerCandidates(tx: Tx, scope: Scope) {
  const captured = scope.contractSources?.filter((source): source is PartnerProjectReturnSource => 'partnerCaseId' in source);
  if (captured && !captured.length) return [];
  const cases = await tx.partnerSaleCase.findMany({
    where: { state: 'COMMITTED', customerId: scope.customerId, customerContract: { is: { isInactive: false } },
      ...(captured && { id: { in: [...new Set(captured.map(source => source.partnerCaseId))] } }),
      OR: scope.projectIds.map(projectId => ({ head: { customerContent: { path: ['projectId'], equals: projectId } } })),
    },
    select: { id: true, customerContractId: true, internalRecordId: true, createdAt: true,
      profile: { select: { user: { select: { firstName: true, lastName: true } } } } },
  });
  const candidates: FinancialProjectReturnCandidate[] = [];
  for (const source of cases) {
    const { id: caseId, customerContractId: contractId, internalRecordId } = source;
    if (!contractId || !internalRecordId || await partnerContractWasDeleted(tx, contractId)) continue;
    const view = await readCurrentPartnerCaseViews(tx, caseId);
    const projectId = record(view?.row.head.customerContent).projectId;
    const contractNumber = view?.partner.customerContractNumber;
    if (!view?.accounting || !contractNumber || view.row.customerContractId !== contractId || view.row.internalRecordId !== internalRecordId
      || typeof projectId !== 'string' || !scope.projectIds.includes(projectId)) continue;
    const approved = await readApprovedPartnerReturnInvoice(tx, caseId, internalRecordId, scope.before);
    if (!approved || approved.preparation.debtor.commercialAccountId !== view.accounting.commercialAccountId) continue;
    const { invoice, preparation } = approved;
    // The wholesale invoice belongs to Sabalan's relationship with the Partner.
    // The retail customer contract establishes receipt scope and catalog identity.
    const { owner } = preparation;
    const approvalRevision = await tx.partnerCaseRevision.findUnique({ where: { caseId_revision: {
      caseId, revision: owner.revision,
    } }, select: { graph: true, customerContent: true, integrityHash: true } });
    if (!approvalRevision || approvalRevision.integrityHash !== owner.integrityHash || owner.caseId !== caseId
      || owner.revision > view.row.headRevision || record(approvalRevision.customerContent).projectId !== projectId) continue;
    const scopeEntries = captured?.filter(entry => entry.contractId === contractId && entry.partnerCaseId === caseId && entry.projectId === projectId);
    const capturedRevisions = new Map(await Promise.all([...new Set(scopeEntries?.map(entry => entry.partnerRevision))].map(async revision => {
      if (revision === view.row.headRevision || revision === owner.revision || revision > view.row.headRevision) return [revision, null] as const;
      const saved = await tx.partnerCaseRevision.findUnique({ where: { caseId_revision: { caseId, revision } },
        select: { integrityHash: true, graph: true, customerContent: true } });
      if (!saved || record(saved.customerContent).projectId !== projectId) return [revision, null] as const;
      const projected = await readPartnerRevisionProjections(tx, { caseId, revision, integrityHash: saved.integrityHash });
      return [revision, projected?.accounting?.commercialAccountId === preparation.debtor.commercialAccountId
        ? { graph: saved.graph, products: projected.accounting.products } : null] as const;
    })));
    const breakdown = approvedWholesaleBreakdown(approvalRevision.graph);
    for (const row of preparation.products) {
      const unit = row.unit === 'm' ? 'meter' : row.unit;
      const sameOwnedRow = (graph: unknown, products: typeof preparation.products) => {
        const graphRow = partnerGraphRow(graph, row.productRowId, scope.productId);
        const approvedGraphRow = partnerGraphRow(approvalRevision.graph, row.productRowId, scope.productId);
        const currentRow = products.find(product => product.productRowId === row.productRowId);
        return graphRow && approvedGraphRow && currentRow
          && record(graphRow.commercial).requestedWidthMeters === record(approvedGraphRow.commercial).requestedWidthMeters
          && canonicalJson(currentRow) === canonicalJson(row);
      };
      if (unit !== scope.unit || !sameOwnedRow(view.row.head.graph, view.accounting.products)) continue;
      if (scopeEntries && !scopeEntries.some(entry => {
        if (entry.productRowId !== row.productRowId) return false;
        if (entry.partnerRevision === owner.revision || entry.partnerRevision === view.row.headRevision) return true;
        const capturedView = capturedRevisions.get(entry.partnerRevision);
        return capturedView && sameOwnedRow(capturedView.graph, capturedView.products);
      })) continue;
      const limits = capacity(row.quantity, 0n, unit);
      if (!limits) continue;
      const details = partnerProjectReturnDetails(row.productRowId, approvalRevision.graph, unit);
      const width = unit === 'meter' ? details.motherWidthMeters ?? scope.effectiveWidthMeters : '1';
      const material = row.wholesalePricing
        ? row.wholesalePricing.mandatoryCharges.filter(charge => charge.subjectId === row.productRowId)
          .reduce((sum, charge) => sum.plus(charge.amount), new ExactQuantityDecimal(row.wholesalePricing.materialAmount)).div(row.quantity)
        : new ExactQuantityDecimal(row.wholesaleUnitPrice);
      candidates.push({
        financialRecordId: invoice.id, financialLineId: row.productRowId, financialParty: { kind: 'PARTNER', id: preparation.debtor.commercialAccountId },
        originalInvoiceNumber: invoice.systemInvoiceNumber!, originalNetRateRials: width ? moneyRials(material.div(width).toFixed(), invoice.currency)?.toFixed() ?? null : null,
        contractId, contractItemId: null, contractNumber, projectId, productRowId: row.productRowId, partnerCaseId: caseId,
        dispatchEvidenceId: null, unit, ...limits, linePriorReturnedQuantity: null, contractCreatedAt: source.createdAt.toISOString(),
        sellerName: [source.profile.user.firstName, source.profile.user.lastName].filter(Boolean).join(' ').trim() || null,
        productDetails: details,
        serviceRates: partnerProjectReturnServiceRates(approvalRevision.graph, row.productRowId, row.quantity,
          invoice.currency === 'IRT' ? breakdown(row.productRowId, row.wholesalePricing) : row.wholesalePricing)
          .map(service => ({ ...service, rate: service.rate === null ? null : moneyRials(service.rate, invoice.currency)?.toFixed() ?? null })),
        mandatory: row.wholesalePricing?.mandatoryCharges.map(charge => ({
          percent: charge.percentage, unit, increaseRials: moneyRials(charge.amount, invoice.currency)?.toFixed() ?? null,
          rateRials: charge.subjectId === row.productRowId
            ? moneyRials(new ExactQuantityDecimal(charge.basisAmount).plus(charge.amount).div(row.quantity).toFixed(), invoice.currency)?.toFixed() ?? null : null,
        })) ?? [],
      });
    }
  }
  return candidates;
}

export async function loadProjectReturnFinancialCandidates(tx: Tx, scope: Scope, _existing?: StoneReturnCandidate[]) {
  if (!scope.projectIds.length) return [];
  const [direct, partner] = await Promise.all([directCandidates(tx, scope), partnerCandidates(tx, scope)]);
  return [...direct, ...partner];
}
