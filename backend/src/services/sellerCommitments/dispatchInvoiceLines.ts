import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readDispatchCommercialPricing } from '../dispatchCommercialPricing';
import { authorizePartnerSalesCaseRead } from '../partnerSales/cases/contractDetail';
import { readPersistedPartnerEvents } from '../partnerSales/events/persisted';
import type { IssuedInvoiceSnapshot } from '../salesDispatchInvoice/render';
import { invoiceSourceHash, type InvoiceLine, type InvoiceSource } from '../salesDispatchInvoice/source';
import { buildSalesReportContractWhere } from '../salesReportingService';
import type { CommitmentEvidenceContext } from './types';

type FrozenInvoice = {loadingId: string; snapshot: Prisma.JsonValue; sourceHash: string};
type DispatchLine = Pick<InvoiceLine, 'key' | 'unit' | 'driverId' | 'productRowId' | 'contractNumber' | 'label' | 'netAmount'>;
export type SellerInvoiceLine = {contractId: string; contractItemId: string | null; partnerCaseNumber?: string; line: DispatchLine; binding: InvoiceSource['evidence'][number]; currency: string; amountToman: Prisma.Decimal};
type SourceContract = {id: string; contractNumber: string; sellerId: string | null; partnerCaseNumber?: string};
const Decimal = Prisma.Decimal.clone({precision: 100});

export function dispatchAmountToman(amount: string, currency: string) {
  const net = new Decimal(amount);
  if (['RIAL', 'IRR', 'ریال'].includes(currency)) return net.div(10);
  if (['TOMAN', 'IRT', 'تومان'].includes(currency)) return net;
  return null;
}

/** Resolve the issued allocation line identities against the original revision, independent of today's prices or loading status. */
export async function readSellerInvoiceLines(context: CommitmentEvidenceContext, invoice: FrozenInvoice): Promise<SellerInvoiceLine[]> {
  const snapshot = invoice.snapshot as unknown as IssuedInvoiceSnapshot;
  if (!snapshot || snapshot.loadingId !== invoice.loadingId || !Array.isArray(snapshot.lines) || !Array.isArray(snapshot.evidence)) return [];
  const {number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, ...source} = snapshot;
  if (invoiceSourceHash(source) !== invoice.sourceHash) return [];
  return readSellerDispatchLines(context, source);
}

export async function readSellerDispatchLines(context: CommitmentEvidenceContext,
  source: Pick<InvoiceSource, 'loadingId' | 'currency' | 'evidence'> & {lines: DispatchLine[]}): Promise<SellerInvoiceLine[]> {
  const {db, access, sellerId} = context;
  const currency = source.currency.trim().toUpperCase();

  const revisions = await db.logisticsAllocationRevision.findMany({
    where: {id: {in: source.evidence.map(binding => binding.revisionId)}, loadingId: source.loadingId},
    select: {id: true, integrityHash: true, queueTurnId: true, partnerCaseId: true, sourceKind: true,
      commercialPricing: {select: {sellerId: true}},
      lines: {select: {id: true, productRowId: true, sourceContractId: true, sourceContractItemId: true, sourceKind: true, partnerCaseId: true}},
      candidate: {select: {waybills: {select: {id: true, integrityHash: true}}}}},
  });
  const contractIds = revisions.flatMap(revision => revision.lines.flatMap(line => line.sourceContractId ?? []));
  const actorPartner = await db.partnerProfile.findUnique({where: {userId: access.userId}, select: {id: true}});
  const reportScope = buildSalesReportContractWhere(access, {sellerId});
  const contracts = actorPartner || !contractIds.length ? [] : await db.salesContract.findMany({
    where: {AND: [reportScope, {id: {in: contractIds}, partnerKind: null, partnerCaseId: null}]},
    select: {id: true, contractNumber: true, realizedSellerId: true, reportingEvents: {where: {eventType: 'REALIZED'}, select: {sellerId: true, sourceKey: true}}},
  });
  const ordinaryContracts = new Map<string, SourceContract>(contracts.map(contract => [contract.id, {id: contract.id, contractNumber: contract.contractNumber, sellerId: contract.realizedSellerId ??
    contract.reportingEvents.find(event => event.sourceKey === 'realized:' + contract.id)?.sellerId ?? null}]));
  const caseIds = revisions.flatMap(revision => revision.partnerCaseId ?? []);
  const cases = caseIds.length ? await db.partnerSaleCase.findMany({
    where: {id: {in: caseIds}, customerContract: {is: reportScope}},
    select: {id: true, caseNumber: true, internalRecordId: true, customerContract: {select: {id: true, contractNumber: true, realizedSellerId: true}},
      commitmentEvent: {select: {id: true, type: true, caseRevision: true, integrityHash: true, evidence: true}}},
  }) : [];
  const partnerContracts = new Map<string, SourceContract>();
  for (const root of cases) {
    if (!root.customerContract) continue;
    const [event] = root.commitmentEvent && root.internalRecordId ? readPersistedPartnerEvents(
      {id: root.id, internalRecordId: root.internalRecordId}, [root.commitmentEvent]) : [];
    const owner = root.customerContract.realizedSellerId ?? (event?.type === 'CASE_COMMITTED' ? event.salesCreditOwnerId : null);
    if (owner !== sellerId && !revisions.some(row => row.partnerCaseId === root.id && row.commercialPricing?.sellerId === sellerId)) continue;
    const permission = await authorizePartnerSalesCaseRead(db, {actorId: access.userId, caseId: root.id, correlationId: randomUUID()});
    if (permission.ok) partnerContracts.set(root.id, {id: root.customerContract.id, contractNumber: root.customerContract.contractNumber, sellerId: owner, partnerCaseNumber: root.caseNumber});
  }

  const lines = new Map(source.lines.map(line => [line.key, line]));
  const results: SellerInvoiceLine[] = [];
  for (const revision of revisions) {
    const binding = source.evidence.find(entry => entry.revisionId === revision.id && entry.allocationHash === revision.integrityHash &&
      revision.candidate?.waybills.some(waybill => waybill.id === entry.waybillId && waybill.integrityHash === entry.waybillHash));
    if (!binding) continue;
    // Accounting absence freezes seller credit before realization. Only the exact commercial proof on the numbered invoice can supply it.
    const commercial = revision.commercialPricing && await readDispatchCommercialPricing(db, revision.id);
    if (commercial && (commercial.sellerId !== sellerId || !Array.isArray(binding.pricing) ||
        !binding.pricing.some(version => version?.integrityHash === commercial.integrityHash && version.readinessEvidenceHash === commercial.integrityHash))) continue;
    for (const allocation of revision.lines) {
      const line = lines.get(allocation.id);
      if (!line || line.driverId !== revision.queueTurnId || line.productRowId !== allocation.productRowId ||
          allocation.sourceKind !== revision.sourceKind) continue;
      const contract = revision.sourceKind === 'PARTNER_CASE'
        ? allocation.partnerCaseId === revision.partnerCaseId && allocation.partnerCaseId && partnerContracts.get(allocation.partnerCaseId)
        : allocation.sourceContractId && ordinaryContracts.get(allocation.sourceContractId);
      if (!contract) continue;
      if (commercial ? !commercial.content.lines.some(row => row.contractId === contract.id && row.allocationRevisionLineId === line.key)
          : contract.sellerId !== sellerId) continue;
      const amountToman = dispatchAmountToman(line.netAmount, currency);
      if (amountToman) results.push({contractId: contract.id, partnerCaseNumber: contract.partnerCaseNumber, contractItemId: allocation.sourceContractItemId,
        binding, line: {...line, contractNumber: line.contractNumber || contract.contractNumber}, currency, amountToman});
    }
  }
  return results;
}

export async function sellerDispatchLoadings(context: CommitmentEvidenceContext): Promise<Prisma.LogisticsLoadingWhereInput> {
  const {db, access, sellerId} = context;
  const reportScope = buildSalesReportContractWhere(access, {sellerId});
  const ordinary = await db.salesContract.findMany({
    where: {AND: [reportScope, {partnerCaseId: null, partnerKind: null, OR: [
      {realizedSellerId: sellerId}, {reportingEvents: {some: {eventType: 'REALIZED', sellerId}}},
    ]}]}, select: {id: true},
  });
  // Restrict the large frozen snapshots fetched for a comparison row. Exact attribution and case access are checked per line below.
  return {OR: [
    {canonicalAllocationRevisions: {some: {OR: [
      {lines: {some: {sourceContractId: {in: ordinary.map(contract => contract.id)}}}},
      {commercialPricing: {is: {sellerId}}},
    ]}}},
    {partnerCase: {is: {customerContract: {is: reportScope}, OR: [
      {customerContract: {is: {realizedSellerId: sellerId}}},
      {commitmentEvent: {is: {type: 'CASE_COMMITTED', evidence: {path: ['publicEvent','salesCreditOwnerId'], equals: sellerId}}}},
    ]}}},
  ]};
}
