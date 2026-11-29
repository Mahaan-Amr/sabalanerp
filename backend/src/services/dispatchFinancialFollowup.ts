import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { DispatchCommercialPricingError, readDispatchCommercialPricing } from './dispatchCommercialPricing';
import { createAuditedPartnerAuthorization } from './partnerSales/authorization/audited';
import { dispatchAccountingHref } from './contractDispatchTarget';
import { pricingCurrencyKind } from './approvedPricing/domain';
import { ApprovedPricingEvidenceError } from './approvedPricing/evidenceError';
import { approvedPricingJsonRecord, persistedApprovedPricingInclude, persistedApprovedPricingVersionIntegrityMatches,
  persistedApprovedPricingRowIntegrityMatches } from './approvedPricing/prismaEvidence';

type Tx = Prisma.TransactionClient;
const Decimal = Prisma.Decimal.clone({ precision: 50 });

function inRials(amount: string | Prisma.Decimal, currency: string) {
  const code = currency.trim().toUpperCase();
  try {
    const kind = code === 'IRT' ? 'TOMAN' : code === 'IRR' ? 'RIAL' : pricingCurrencyKind(currency);
    return new Decimal(amount).mul(kind === 'TOMAN' ? 10 : 1);
  } catch (error) {
    if (error instanceof ApprovedPricingEvidenceError) return null;
    throw error;
  }
}

async function readApprovedInvoiceNormalization(tx: Tx, contractId: string, financialRecordId: string) {
  const version = await tx.contractApprovedPricingVersion.findUnique({
    where: { sourceFinancialRecordId_contractId: { sourceFinancialRecordId: financialRecordId, contractId } },
    include: persistedApprovedPricingInclude,
  });
  if (!version || !persistedApprovedPricingVersionIntegrityMatches(version) ||
      version.rows.some(row => !persistedApprovedPricingRowIntegrityMatches(version, row))) return null;
  const evidence = approvedPricingJsonRecord(version.sourceEvidence);
  const approval = approvedPricingJsonRecord(evidence.financialApproval);
  if (approval.mode !== 'FROM_CONTRACT_TOTAL' || approval.financialRecordId !== financialRecordId ||
      typeof approval.currency !== 'string' || typeof approval.amount !== 'string' ||
      !Array.isArray(evidence.financialAmountNormalizations)) return null;
  const normalization = evidence.financialAmountNormalizations.map(approvedPricingJsonRecord)
    .find(entry => entry.scope === 'invoice');
  if (typeof normalization?.rawInvoiceAmount !== 'string' || typeof normalization.sealedInvoiceAmount !== 'string') return null;
  const raw = inRials(normalization.rawInvoiceAmount, approval.currency);
  const sealed = inRials(normalization.sealedInvoiceAmount, approval.currency);
  const approved = inRials(approval.amount, approval.currency);
  return raw && sealed && approved && raw.eq(approved) ? { raw, sealed } : null;
}

export async function hasCommercialDispatchObligation(tx: Tx, contractId: string) {
  if (await tx.dispatchFinancialFollowupSource.findFirst({ where: { contractId }, select: { contractId: true } })) return true;
  return Boolean(await tx.logisticsAllocationRevision.findFirst({ where: {
    commercialPricing: { isNot: null },
    OR: [{ lines: { some: { sourceContractId: contractId } } }, { loading: { partnerCase: { customerContractId: contractId } } }],
    candidate: { waybills: { some: { status: 'ISSUED',
      exitAuthorizations: { some: { status: 'ACTIVE', validUntil: { gt: new Date() } } } } } },
  }, select: { id: true } }));
}

export async function registerDispatchFinancialFollowup(tx: Tx, revisionId: string, loadingId: string, at: Date) {
  const evidence = await readDispatchCommercialPricing(tx, revisionId);
  if (!evidence) return;
  const contractIds = [...new Set(evidence.content.lines.map(line => line.contractId))];
  await tx.dispatchFinancialFollowupSource.createMany({ skipDuplicates: true,
    data: contractIds.map(contractId => ({ contractId, loadingId, firstExitedAt: at })) });
  await tx.salesContract.updateMany({ where: { id: { in: contractIds }, firstFinancialRecordAt: null },
    data: { dispatchExpiryExempt: true } });
}

export async function listDispatchFinancialFollowups(tx: Tx, actorId: string) {
  const references = await tx.dispatchFinancialFollowupSource.findMany({ orderBy: [{ firstExitedAt: 'desc' }, { contractId: 'asc' }] });
  if (!references.length) return [];
  const ids = [...new Set(references.map(source => source.contractId))];
  const loadings = await tx.logisticsLoading.findMany({ where: { id: { in: [...new Set(references.map(row => row.loadingId))] } },
    select: { id: true, loadingNumber: true, canonicalAllocationRevisions: { select: { id: true } } } });
  const loadingById = new Map(loadings.map(loading => [loading.id, loading]));
  const contracts = await tx.salesContract.findMany({ where: { id: { in: ids } }, select: {
    id: true, contractNumber: true, partnerCaseId: true, partnerCase: { select: { internalRecordId: true } },
  } });
  const official = await tx.accountingFinancialRecord.findMany({ where: { kind: 'INVOICE_CANDIDATE',
    status: { in: ['ISSUED', 'POSTED'] }, financiallyApprovedAt: { not: null },
    OR: [{ contractId: { in: ids }, sourceKind: 'SALES_CONTRACT' },
      { sourceKind: 'PARTNER_INTERNAL_RECORD', sourceId: { in: contracts.flatMap(row => row.partnerCase?.internalRecordId ? [row.partnerCase.internalRecordId] : []) } }],
  }, select: { id: true, contractId: true, sourceId: true, sourceKind: true, amount: true, currency: true } });
  const authority = createAuditedPartnerAuthorization(tx, { actorId, purpose: 'ACCOUNTING', channel: 'LIST' },
    { correlationId: randomUUID(), reason: 'فهرست ثبت مالی ارسال‌های دوره نبود حسابدار' });
  const visible: Array<{ contractId: string; contractNumber: string; href: string; loadings: Array<{ id: string; number: string }>; firstExitedAt?: Date; discrepancy: boolean }> = [];
  for (const contract of contracts.sort((left, right) => left.id.localeCompare(right.id))) {
    if (contract.partnerCaseId && !(await authority.authorize('ACCOUNTING_READ', { kind: 'CASE', id: contract.partnerCaseId })).ok) continue;
    const records = official.filter(record => contract.partnerCaseId
      ? record.sourceKind === 'PARTNER_INTERNAL_RECORD' && record.sourceId === contract.partnerCase?.internalRecordId
      : record.sourceKind === 'SALES_CONTRACT' && record.contractId === contract.id);
    const sources = references.filter(row => row.contractId === contract.id);
    let discrepancy = false;
    if (records.length) {
      const amounts = records.map(record => inRials(record.amount, record.currency));
      const total = amounts.every(amount => amount !== null)
        ? amounts.reduce((sum, amount) => sum.plus(amount), new Decimal(0))
        : null;
      try {
        const expectedByLoading = await Promise.all(sources.map(async source => {
          const revisions = loadingById.get(source.loadingId)?.canonicalAllocationRevisions ?? [];
          const proofs = await Promise.all(revisions.map(revision => readDispatchCommercialPricing(tx, revision.id)));
          return proofs.flatMap(proof => {
            const expected = proof?.content.contracts.find(item => item.id === contract.id);
            return proof && expected ? [expected.payable === undefined ? null : inRials(expected.payable, proof.content.currency)] : [];
          });
        }));
        const needsNormalization = total && expectedByLoading.some(expected => expected.some(amount => amount && !total.eq(amount)));
        // A whole-contract approval can seal a different amount through recorded pricing normalization.
        const normalized = needsNormalization && !contract.partnerCaseId && records.length === 1
          ? await readApprovedInvoiceNormalization(tx, contract.id, records[0].id)
          : null;
        discrepancy = !total || expectedByLoading.some(expected => !expected.length || expected.some(amount =>
          !amount || (!total.eq(amount) && !(normalized?.raw.eq(amount) && normalized.sealed.eq(total)))));
      } catch (error) {
        if (!(error instanceof DispatchCommercialPricingError)) throw error;
        discrepancy = true;
      }
      if (!discrepancy) continue;
    }
    visible.push({ contractId: contract.id, contractNumber: contract.contractNumber, href: dispatchAccountingHref(contract),
      loadings: sources.map(source => ({ id: source.loadingId, number: loadingById.get(source.loadingId)?.loadingNumber ?? source.loadingId })),
      firstExitedAt: sources.at(-1)?.firstExitedAt, discrepancy });
  }
  return visible;
}
