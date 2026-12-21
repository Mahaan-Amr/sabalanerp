import { EXCHANGE, readProjectExchange } from './accountingOperationalEvidence';
import { Prisma, type PrismaClient } from '@prisma/client';
import { parseCanonicalDecimal } from '@sabalanerp/contract-product-graph';
import { ExactQuantityDecimal, formatExactQuantityAtoms, parseExactQuantityAtoms } from './exactQuantity';
import { listProjectReturnReceipts, projectReturnId, readProjectReturnReceipt } from './projectReturnReceipts';
import { includePriorProjectReturnCapacity, readCurrentProjectReturnLegacyBase, requireCurrentLegacyProjectReturnBase } from './projectReturnLegacyBase';
import { stoneReturnEvidenceRecord } from './projectReturnDispatch';
import { loadProjectReturnFinancialCandidates, type CapturedProjectReturnSource } from './projectReturnFinancialCandidates';
import { previewProjectReturnWithin } from './projectReturnSettlement';
import { projectReturnPricing, selectReturnServices } from './projectReturnPricing';
import { loadStoneReturnCandidates } from './stoneReturnCandidates';
import {
  StoneReturnAllocationError, stoneReturnDraftBalances, validateStoneReturnAllocations, type AllocationSource,
} from './stoneReturnAllocationRules';

import {
  lockProjectReturnCase, presentDraft, readLatestProjectReturnAllocationDraft, withProjectReturnCaseTransaction,
  type ProjectReturnRateBasis,
} from './projectReturnDraftState';
export { lockProjectReturnCase, readLatestProjectReturnAllocationDraft, projectReturnDraftHasAllocations } from './projectReturnDraftState';

type Tx = Prisma.TransactionClient;
type Draft = ReturnType<typeof presentDraft>;
type Receipt = Awaited<ReturnType<typeof readProjectReturnReceipt>>;
type LegacyBase = Awaited<ReturnType<typeof readCurrentProjectReturnLegacyBase>>;

function allocationStatus(receipt: Receipt, draft: Draft | null) {
  if (receipt.operationStatus !== 'ACTIVE') return receipt.operationStatus;
  if (receipt.legacyFinalizationId && !receipt.version.submittedAt) return 'CORRECTION_WITH_LOGISTICS';
  if (receipt.version.items.every(item => parseExactQuantityAtoms(item.healthyQuantity) === 0n)) return 'DAMAGED_ONLY';
  if (!draft) return 'RECEIVED';
  const allocated = new Map(draft.items.map(item => [
    item.itemId, item.rows.reduce((total, row) => total + parseExactQuantityAtoms(row.quantity), 0n),
  ]));
  return receipt.version.items.every(item => (allocated.get(item.id) ?? 0n) === parseExactQuantityAtoms(item.healthyQuantity))
    ? 'ALLOCATION_COMPLETE' : 'DRAFT';
}

export async function listProjectReturnAllocationReviews(tx: Tx, after?: string) {
  const page = await listProjectReturnReceipts(tx, after, 'latest');
  const versions = page.items.map(receipt => receipt.version.id);
  const versionDrafts = await tx.projectReturnVersion.findMany({
    where: { id: { in: versions } },
    select: { id: true, allocationDrafts: { orderBy: { number: 'desc' }, take: 1,
      include: { sepidarRevisions: { orderBy: { number: 'desc' }, take: 1, select: { invoices: true } } } } },
  });
  const exchanged = new Set((await tx.accountingOperationalEvidenceReceipt.findMany({
    where: { sourceType: EXCHANGE, sourceId: { in: page.items.map(row => row.id) } }, select: { sourceId: true },
  })).map(entry => entry.sourceId));
  const latestDrafts = new Map(versionDrafts.map(({ id, allocationDrafts: [draft] }) => [id, draft]));
  return { ...page, items: page.items.map(receipt => {
    const draft = latestDrafts.get(receipt.version.id);
    const status = exchanged.has(receipt.id) ? 'EXCHANGED' as const : allocationStatus(receipt, draft ? presentDraft(draft) : null);
    const invoices = draft?.sepidarRevisions[0]?.invoices;
    const completeDraftId = draft && status === 'ALLOCATION_COMPLETE' && receipt.version.submittedAt ? draft.id : null;
    return { ...receipt, allocationStatus: status, invoicePdfDraftId: completeDraftId,
      sepidarReference: completeDraftId ? { draftId: completeDraftId, registered: Array.isArray(invoices) && invoices.length > 0 } : null };
  }) };
}

function readCapturedContractSources(value: Prisma.JsonValue): CapturedProjectReturnSource[] | undefined {
  // Earlier versions stored no source snapshot; preserve readback of those receipts.
  if (value === null) return undefined;
  if (!Array.isArray(value)) return [];
  return value.flatMap<CapturedProjectReturnSource>(entry => {
    const { projectId, contractId, contractItemId, productRowId, dispatchEvidenceId, partnerCaseId, partnerRevision } = stoneReturnEvidenceRecord(entry);
    if (typeof projectId !== 'string' || typeof contractId !== 'string') return [];
    if (typeof partnerCaseId === 'string' && typeof partnerRevision === 'number' && typeof productRowId === 'string') {
      return [{ projectId, contractId, productRowId, partnerCaseId, partnerRevision }];
    }
    if (typeof contractItemId !== 'string' || (productRowId !== null && typeof productRowId !== 'string')
      || (dispatchEvidenceId !== undefined && typeof dispatchEvidenceId !== 'string')) return [];
    return [{ projectId, contractId, contractItemId, productRowId, dispatchEvidenceId }];
  });
}

async function sourcesForReceipt(tx: Tx, receipt: Receipt, base: LegacyBase | null) {
  const projectIds = receipt.version.submittedAt ? receipt.version.projects.map(project => project.projectId) : [];
  const snapshots = await tx.projectReturnVersionItem.findMany({
    where: { versionId: receipt.version.id }, select: { id: true, contractSources: true },
  });
  const sourcesByItem = new Map(snapshots.map(item => [item.id, readCapturedContractSources(item.contractSources)]));
  // Only the latest successful command consumes a financial-only source. A correction
  // may reuse its own previous capacity while that posting still protects it from other cases.
  const posted = await tx.$queryRaw<Array<{ plan: Prisma.JsonValue }>>`
    SELECT current_post.plan FROM (
      SELECT DISTINCT ON (p."caseId") p.plan, p.kind
      FROM project_return_postings p JOIN project_return_cases c ON c.id = p."caseId"
      WHERE c."customerId" = ${receipt.customerId} AND c.id <> ${receipt.id}
      ORDER BY p."caseId", p.number DESC
    ) current_post WHERE current_post.kind <> 'CANCEL'`;
  const used = new Map<string, bigint>();
  const rowKey = (row: { contractId: string; productRowId: string }) => JSON.stringify([row.contractId, row.productRowId]);
  for (const entry of posted) {
    for (const group of entry.plan as unknown as Array<{ rows: Draft['items'][number]['rows'] }>) {
      for (const row of group.rows) {
        if ('financialRecordId' in row) used.set(rowKey(row), (used.get(rowKey(row)) ?? 0n) + parseExactQuantityAtoms(row.quantity));
      }
    }
  }
  const latest = await tx.projectReturnPosting.findFirst({ where: { caseId: receipt.id }, orderBy: { number: 'desc' } });
  const ownRows = (latest?.plan as unknown as Array<{ rows: Draft['items'][number]['rows'] }> | undefined)
    ?.flatMap(group => group.rows).filter(row => 'originalInvoiceId' in row);
  const own = ownRows ? { rows: ownRows.map(row => ({ ...row, projectId: row.projectId ?? null })), sourceChanged: false } : base;
  const reviewedAt = new Date();
  return Promise.all(receipt.version.items.map(async item => {
    const contractSources = sourcesByItem.get(item.id);
    const createdAt = base?.receipt.createdAt ?? receipt.createdAt;
    const deliveredBefore = base?.deliveredBefore ?? receipt.visit?.admittedAt ?? createdAt;
    const sources = await loadStoneReturnCandidates(tx, {
      customerId: receipt.customerId, productId: item.productId, unit: item.unit,
      acceptedQuantity: item.healthyQuantity, createdAt, guardReturnMovementId: null,
    }, { projectIds, deliveredBefore, requireCapturedSource: Boolean(item.configurationKey), contractSources: contractSources?.filter(source => 'contractItemId' in source) });
    const financial = parseExactQuantityAtoms(item.healthyQuantity) > 0n
      ? await loadProjectReturnFinancialCandidates(tx, {
        customerId: receipt.customerId, productId: item.productId, unit: item.unit,
        projectIds, before: reviewedAt, contractSources, effectiveWidthMeters: item.effectiveWidthMeters,
      })
      : [];
    for (const row of financial) {
      const previous = used.get(rowKey(row));
      if (!previous) continue;
      const left = parseExactQuantityAtoms(row.lineRemainingQuantity) - previous;
      row.lineRemainingQuantity = row.remainingQuantity = formatExactQuantityAtoms(left > 0n ? left : 0n);
    }
    const physical = own ? includePriorProjectReturnCapacity(sources.candidates, own) : sources.candidates;
    const key = (row: { contractId: string; productRowId: string }) => JSON.stringify([row.contractId, row.productRowId]);
    const physicalKeys = new Set(physical.map(key));
    const financialByRow = new Map(financial.map(row => [key(row), row]));
    const evidencedPhysical = physical.map(candidate => {
      const match = financialByRow.get(key(candidate));
      const width = item.unit === 'meter' ? item.effectiveWidthMeters : '1';
      const fallback = width ? new ExactQuantityDecimal(candidate.originalNetRateRials).div(width).toFixed() : null;
      return { ...candidate, netAreaRate: match ? match.originalNetRateRials : fallback,
        soldQuantity: match?.originalInvoicedQuantity ?? candidate.originalInvoicedQuantity, productDetails: match?.productDetails, mandatory: match?.mandatory, serviceRates: match?.serviceRates };
    });
    return { ...item, ...sources, candidates: [...evidencedPhysical, ...financial.filter(row => !physicalKeys.has(key(row)) &&
      (!contractSources || contractSources.some(source => !('dispatchEvidenceId' in source && source.dispatchEvidenceId)
        && source.contractId === row.contractId && source.productRowId === row.productRowId)))
      .map(row => ({ ...row, netAreaRate: row.originalNetRateRials, soldQuantity: row.originalInvoicedQuantity }))] };
  }));
}

type ItemsWithSources = Awaited<ReturnType<typeof sourcesForReceipt>>;

function expectedRateBasis(unit: string): ProjectReturnRateBasis {
  return unit === 'meter' ? 'HEALTHY_SQUARE_METER' : 'RECEIPT_UNIT';
}

function priceDraftAllocation(
  item: ItemsWithSources[number],
  entry: Draft['items'][number] | undefined,
  allocated: bigint,
  allocationError: string | null,
  legacy: boolean,
) {
  const expected = expectedRateBasis(item.unit);
  const savedRate = entry?.agreedUnitRateRials ?? null;
  const savedBasis = entry?.agreedRateBasis ?? 'RECEIPT_UNIT';
  const agreedRateBasis = savedRate !== null && savedBasis === expected ? expected : null;
  const agreedUnitRateRials = agreedRateBasis === null ? null : savedRate;
  const legacyRateNeedsReview = item.unit === 'meter' && savedRate !== null && agreedUnitRateRials === null;
  const width = item.unit === 'meter' ? item.effectiveWidthMeters : '1';
  const details = stoneReturnEvidenceRecord(item.productDetails);
  const receivedServices = [details.tools, details.finishings].flatMap(value =>
    Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : []);
  const pricing = (agreedUnitRateRials !== null || entry?.rows.every(row => row.selectedServices)) && width && allocated > 0n && !allocationError && entry
    ? projectReturnPricing({ ...item, rate: agreedUnitRateRials, rows: entry.rows,
      allocatedQuantity: formatExactQuantityAtoms(allocated),
      complete: allocated === parseExactQuantityAtoms(item.healthyQuantity), legacy,
      receivedServices })
    : null;
  return { agreedRateBasis, agreedUnitRateRials, legacyRateNeedsReview,
    draftAmountRials: pricing?.amount ?? null, priceLines: pricing?.lines ?? [], missingServiceRates: pricing?.missingRates ?? [] };
}

function presentReview(receipt: Receipt, sources: ItemsWithSources, draft: Draft | null, base: LegacyBase | null, legacyPricing = false) {
  const draftByItem = new Map(draft?.items.map(item => [item.itemId, item]));
  const items = sources.map(item => {
    const { candidates, hasUnlinkedOriginals, ...details } = item;
    const entry = draftByItem.get(item.id);
    const rows = entry?.rows ?? [];
    const allocated = rows.reduce((total, row) => total + parseExactQuantityAtoms(row.quantity), 0n);
    const unallocated = parseExactQuantityAtoms(item.healthyQuantity) - allocated;
    let allocationError: string | null = null;
    try {
      if (rows.length) validateStoneReturnAllocations({ acceptedQuantity: item.healthyQuantity, unit: item.unit }, item, rows, null, false, 'receipt');
    } catch (error) {
      if (!(error instanceof StoneReturnAllocationError)) throw error;
      allocationError = error.message;
    }
    return {
      ...details, sellerConsultation: entry?.sellerConsultation ?? '', candidates: stoneReturnDraftBalances(candidates, rows), hasUnlinkedOriginals, rows, ...priceDraftAllocation(item, entry, allocated, allocationError, legacyPricing), allocationError,
      allocatedQuantity: formatExactQuantityAtoms(allocated), unallocatedQuantity: formatExactQuantityAtoms(unallocated),
    };
  });
  const status = allocationStatus(receipt, draft);
  const allocationBlock = receipt.operationStatus !== 'ACTIVE'
    ? { code: 'OPERATIONAL_REWORK', message: 'وضعیت عملیاتی پرونده اجازهٔ ثبت قطعی نمی‌دهد.' }
    : status === 'DAMAGED_ONLY'
    ? { code: 'NO_HEALTHY_QUANTITY', message: 'این پرونده مقدار سالمی برای تخصیص و ثبت مالی ندارد.' }
    : items.some(item => item.allocationError)
      ? { code: 'ALLOCATION_STALE', message: 'مانده فروش تغییر کرده است. تخصیص‌های پرونده را دوباره بررسی کنید.' }
      : items.some(item => parseExactQuantityAtoms(item.unallocatedQuantity) !== 0n)
        ? { code: 'ALLOCATION_INCOMPLETE', message: 'برای ثبت قطعی باید تمام مقدار سالم به ردیف‌های معتبر فروش تخصیص یابد.' }
        : items.some(item => item.rows.some(row => !row.netRateRials) && item.agreedUnitRateRials === null)
          ? { code: 'RATE_REQUIRED', message: 'نرخ خالص مرجع فروش تأیید نشده است.' }
          : items.some(item => item.missingServiceRates.length)
            ? { code: 'SERVICE_RATE_REQUIRED', message: 'نرخ یا مبنای محاسبهٔ ابزار و پرداخت در مرجع فروش تأییدشده کامل نیست.' }
          : items.some(item => item.rows.length && item.unit === 'meter' && item.draftAmountRials === null)
            ? { code: 'WIDTH_REQUIRED', message: 'برای محاسبهٔ مبلغ سنگ طولی، عرض مؤثر باید در رسید ثبت شود.' }
            : null;
  const correctionBlocks: Array<{ code: string; message: string }> = [];
  if (base?.sourceChanged) correctionBlocks.push({ code: 'LEGACY_SOURCE_CHANGED', message: 'در مسیر قبلی مرجوعی اصلاح ثبت شده یا سند مرجع تغییر کرده است.' });
  if (status === 'CORRECTION_WITH_LOGISTICS') correctionBlocks.push({ code: 'CORRECTION_WITH_LOGISTICS', message: 'نسخهٔ اصلاحی برای تکمیل نزد لجستیک است.' });
  if (base && !base.projectAttributionKnown) correctionBlocks.push({ code: 'HISTORICAL_PROJECT_UNKNOWN', message: 'پروژهٔ ثبت قطعی تاریخی قابل احراز نیست. انتخاب پروژه در نسخهٔ پیشنهادی این مسدودی را رفع نمی‌کند.' });
  if (base && base.rows.some(row => row.projectId && !receipt.version.projects.some(project => project.projectId === row.projectId))) {
    correctionBlocks.push({ code: 'HISTORICAL_PROJECT_MISMATCH', message: 'نسخهٔ پیشنهادی همهٔ پروژه‌های احرازشدهٔ مرجوعی قطعی را پوشش نمی‌دهد.' });
  }
  if (base?.credits.some(credit => credit.usedRials !== '0')) correctionBlocks.push({ code: 'CREDIT_SETTLED', message: 'بخشی از بستانکاری قبلی مصرف یا تسویه شده است.' });
  if (base?.reservations.length) correctionBlocks.push({ code: 'STOCK_RESERVED', message: 'موجودی مرجوعی اصلی رزرو فعال دارد.' });
  if (base?.inventoryEvents.length) correctionBlocks.push({ code: 'STOCK_MOVED', message: 'پس از دریافت اصلی روی موجودی گردش ثبت شده است.' });
  return {
    receipt, items, prior: base, correctionBlocks, draft: draft ? { id: draft.id, number: draft.number, createdAt: draft.createdAt } : null,
    allocationStatus: status, postingBlock: correctionBlocks.length ? correctionBlocks[0] : allocationBlock,
  };
}

export type ProjectReturnReview = ReturnType<typeof presentReview>;

export async function readProjectReturnAllocationReview(tx: Tx, caseId: string) {
  const receipt = await readProjectReturnReceipt(tx, caseId, 'latest');
  const base = receipt.legacyFinalizationId ? await readCurrentProjectReturnLegacyBase(tx, receipt.legacyFinalizationId) : null;
  const draft = await readLatestProjectReturnAllocationDraft(tx, receipt.version.id);
  const [sources, issued, reference] = await Promise.all([
    sourcesForReceipt(tx, receipt, base),
    draft ? tx.projectReturnInvoicePdf.findUnique({ where: { draftId: draft.id }, select: { totalRials: true } }) : null,
    draft ? tx.projectReturnSepidarRevision.findFirst({ where: { draftId: draft.id }, select: { totalRial: true },
      orderBy: { number: 'desc' } }) : null,
  ]);
  const legacyDocument = issued !== null && issued.totalRials === null;
  let review = presentReview(receipt, sources, draft, base, legacyDocument);
  if (!legacyDocument && reference) {
    const priced = review.items.filter(item => item.rows.length > 0);
    const total = priced.every(item => item.draftAmountRials !== null)
      ? priced.reduce((sum, item) => sum + BigInt(item.draftAmountRials!), 0n).toString() : null;
    if (total !== reference.totalRial) review = presentReview(receipt, sources, draft, base, true);
  }
  const exchange = await readProjectExchange(tx, caseId);
  if (exchange) review.postingBlock = { code: 'EXCHANGED', message: 'تعویض هم‌ارزش در همین مراجعه ثبت شده است.' };
  return { ...review, exchange: exchange?.result, settlementPreview: exchange ? null : await previewProjectReturnWithin(tx, review), issuedTotalRials: issued?.totalRials ?? null, referencedTotalRials: reference?.totalRial ?? null };
}

function asRecord(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StoneReturnAllocationError(400, 'پیش‌نویس تخصیص معتبر نیست.');
  return value as Record<string, unknown>;
}

function parseUnsignedDecimal(value: unknown, message: string) {
  if (typeof value !== 'string' || value.length > 100 || !/^[0-9۰-۹٠-٩]+(?:[.٫][0-9۰-۹٠-٩]+)?$/.test(value.trim())) {
    throw new StoneReturnAllocationError(400, message);
  }
  return parseCanonicalDecimal(value);
}

function parseCommand(body: unknown) {
  const { expectedVersionId, expectedDraftNumber, items } = asRecord(body);
  if (typeof expectedDraftNumber !== 'number' || !Number.isSafeInteger(expectedDraftNumber) || expectedDraftNumber < 0
    || !Array.isArray(items) || items.length > 100) {
    throw new StoneReturnAllocationError(400, 'نسخه و ردیف‌های پیش‌نویس را بررسی کنید.');
  }
  const seen = new Set<string>();
  return {
    expectedVersionId: projectReturnId(expectedVersionId, 'نسخه'),
    expectedDraftNumber,
    items: items.map(rawItem => {
      const item = asRecord(rawItem);
      const itemId = projectReturnId(item.itemId, 'ردیف محصول');
      if (seen.has(itemId) || !Array.isArray(item.rows) || item.rows.length > 500) {
        throw new StoneReturnAllocationError(400, 'ردیف‌های تخصیص محصول را بررسی کنید.');
      }
      seen.add(itemId);
      const rows: Array<AllocationSource & { quantity: string; redeliveryQuantity: string; serviceIndexes: number[];
        redeliveryAgreement?: import('./projectReturnRedelivery').Agreement }> = item.rows.map(rawRow => {
        const row = asRecord(rawRow);
        const redeliveryQuantity = parseUnsignedDecimal(row.redeliveryQuantity ?? '0', 'مقدار ارسال مجدد معتبر نیست.');
        let agreement = {};
        if (row.redeliveryAgreement !== undefined) {
          const { reference, rateRials } = asRecord(row.redeliveryAgreement);
          if (!parseExactQuantityAtoms(redeliveryQuantity) || typeof reference !== 'string' ||
              reference.trim().length < 4 || reference.length > 200 ||
              typeof rateRials !== 'string' || !/^[1-9][0-9]{0,19}$/.test(rateRials))
            throw new StoneReturnAllocationError(400, 'مرجع توافق و نرخ جدید ارسال مجدد را بررسی کنید.');
          agreement = { redeliveryAgreement: { reference: reference.trim(), rateRials } };
        }
        const serviceIndexes = row.serviceIndexes === undefined ? [] : row.serviceIndexes;
        if (!Array.isArray(serviceIndexes)) throw new StoneReturnAllocationError(400, 'فهرست خدمات معتبر نیست.');
        const quantity = parseUnsignedDecimal(row.quantity, 'مقدار تخصیص معتبر نیست.');
        if (row.financialRecordId !== undefined || row.financialLineId !== undefined) {
          if (row.originalInvoiceId != null || row.originalLineId != null || row.dispatchEvidenceId != null) {
            throw new StoneReturnAllocationError(400, 'برای هر سهم یک مرجع فروش انتخاب کنید.');
          }
          return { financialRecordId: projectReturnId(row.financialRecordId, 'رکورد مالی'),
            financialLineId: projectReturnId(row.financialLineId, 'ردیف مالی'), quantity, redeliveryQuantity, serviceIndexes, ...agreement };
        }
        return {
          originalInvoiceId: projectReturnId(row.originalInvoiceId, 'صورتحساب'),
          originalLineId: projectReturnId(row.originalLineId, 'ردیف فروش'),
          dispatchEvidenceId: projectReturnId(row.dispatchEvidenceId, 'ارسال'), quantity, redeliveryQuantity, serviceIndexes, ...agreement,
        };
      });
      if (item.agreedUnitRateRials != null) throw new StoneReturnAllocationError(400, 'نرخ هر سهم از فروش اصلی محاسبه می‌شود.');
      const sellerConsultation = typeof item.sellerConsultation === 'string' ? item.sellerConsultation.trim() : '';
      if (sellerConsultation.length > 500) throw new StoneReturnAllocationError(400, 'شرح هماهنگی با فروشنده بیش از حد طولانی است.');
      return { itemId, sellerConsultation, rows };
    }),
  };
}

export async function saveProjectReturnAllocationDraft(db: PrismaClient, caseId: string, actorId: string, body: unknown) {
  const command = parseCommand(body);
  // The original source is immutable. Proposals use the same post-lock read semantics
  // as their Accounting and Logistics transitions; operational stock keeps Serializable.
  const source = await db.projectReturnCase.findUnique({ where: { id: caseId }, select: { legacyFinalizationId: true } });
  const isolationLevel = source?.legacyFinalizationId ? Prisma.TransactionIsolationLevel.ReadCommitted : undefined;
  const result = await withProjectReturnCaseTransaction(db, async tx => {
    await lockProjectReturnCase(tx, caseId);
    const receipt = await readProjectReturnReceipt(tx, caseId, 'latest');
    if (await readProjectExchange(tx, caseId)) throw new StoneReturnAllocationError(409, 'تعویض قبلاً ثبت شده است.');
    const posted = await tx.projectReturnPosting.findFirst({ where: { caseId }, orderBy: { number: 'desc' } });
    if (posted && (posted.kind === 'CANCEL' || asRecord(body).previousId !== posted.id)) throw new StoneReturnAllocationError(409, 'برای تغییر ثبت قطعی، نسخهٔ اصلاحی باز کنید.');
    const prior = await readLatestProjectReturnAllocationDraft(tx, receipt.version.id);
    if (receipt.version.id !== command.expectedVersionId || (prior?.number ?? 0) !== command.expectedDraftNumber) {
      throw new StoneReturnAllocationError(409, 'نسخهٔ پرونده یا پیش‌نویس تغییر کرده است. پرونده را دوباره باز کنید.');
    }
    if (!receipt.version.submittedAt) {
      throw new StoneReturnAllocationError(409, 'ابتدا لجستیک باید نسخهٔ اصلاحی را ارسال کند.');
    }
    const base = receipt.legacyFinalizationId ? await readCurrentProjectReturnLegacyBase(tx, receipt.legacyFinalizationId, true) : null;
    if (base) requireCurrentLegacyProjectReturnBase(base);
    if (receipt.operationStatus !== 'ACTIVE') {
      throw new StoneReturnAllocationError(409, 'این پرونده برای اصلاح در لجستیک یا بررسی وابستگی‌ها متوقف است.');
    }
    if (allocationStatus(receipt, prior) === 'DAMAGED_ONLY') {
      throw new StoneReturnAllocationError(409, 'این پرونده مقدار سالمی برای تخصیص ندارد.');
    }
    // Drafts do not consume invoice or dispatch balances. Revalidate against posted evidence on each save.
    const sources = await sourcesForReceipt(tx, receipt, base);
    const byItemId = new Map(sources.map(item => [item.id, item]));
    const items = command.items.map(({ itemId, rows, sellerConsultation }) => {
      const item = byItemId.get(itemId);
      if (!item || parseExactQuantityAtoms(item.healthyQuantity) === 0n) {
        throw new StoneReturnAllocationError(409, 'یکی از ردیف‌ها مقدار سالم قابل تخصیص در این نسخه ندارد.');
      }
      const validated = validateStoneReturnAllocations({ acceptedQuantity: item.healthyQuantity, unit: item.unit }, item, rows, null, false, 'receipt');
      return {
        itemId, sellerConsultation, agreedUnitRateRials: null, agreedRateBasis: null,
        rows: validated.rows.map(({ candidate, quantity }, index) => {
          const { serviceIndexes, redeliveryQuantity, redeliveryAgreement } = rows[index];
          const again = parseExactQuantityAtoms(redeliveryQuantity);
          if (again > parseExactQuantityAtoms(quantity) || (item.unit === 'count' && !formatExactQuantityAtoms(again).endsWith('.000'))) {
            throw new StoneReturnAllocationError(400, 'مقدار ارسال مجدد را در محدودهٔ تخصیص و با واحد همان ردیف وارد کنید.');
          }
          const selectedServices = selectReturnServices(candidate.serviceRates ?? [], serviceIndexes);
          const common = {
            ...(redeliveryAgreement && { redeliveryAgreement }),
            redeliveryQuantity: formatExactQuantityAtoms(again), serviceIndexes, selectedServices, netRateRials: candidate.netAreaRate, soldQuantity: candidate.soldQuantity,
            originalInvoiceNumber: candidate.originalInvoiceNumber, contractId: candidate.contractId,
            contractNumber: candidate.contractNumber, productRowId: candidate.productRowId, projectId: candidate.projectId!, quantity,
          };
          if ('financialRecordId' in candidate) {
            return { ...common, financialRecordId: candidate.financialRecordId, financialLineId: candidate.financialLineId,
              financialParty: candidate.financialParty, dispatchEvidenceId: null,
              contractItemId: candidate.contractItemId, partnerCaseId: candidate.partnerCaseId };
          }
          return { ...common, originalInvoiceId: candidate.originalInvoiceId, originalLineId: candidate.originalLineId,
            originalTaxInvoiceId: candidate.originalTaxInvoiceId, originalTaxLineId: candidate.originalTaxLineId,
            dispatchEvidenceId: candidate.dispatchEvidenceId, contractItemId: candidate.contractItemId };
        }),
      };
    });
    const saved = await tx.projectReturnAllocationDraft.create({
      data: { versionId: receipt.version.id, number: command.expectedDraftNumber + 1, items, createdBy: actorId },
    });
    const review = presentReview(receipt, sources, presentDraft(saved), base);
    return { ...review, settlementPreview: await previewProjectReturnWithin(tx, review) };
  }, isolationLevel);
  if (!result) throw new StoneReturnAllocationError(409, 'وضعیت پرونده تغییر کرده است. پرونده را دوباره باز کنید.');
  return result;
}
