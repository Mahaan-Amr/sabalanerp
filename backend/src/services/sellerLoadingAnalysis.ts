import type { Prisma } from '@prisma/client';
import { guardPhysicalExitIntegrityHash } from './physicalGateExit';
import { formatExactQuantityAtoms as format, parseExactQuantityAtoms as atoms } from './exactQuantity';
import { normalizePersianSearchTokens } from './crmCustomerSearch';
import { tehranCivilDateKey, tehranDayBoundary } from './tehranBusinessCalendar';

export type LoadingAnalysisFilters = {
  from: string; to: string; mode: 'exit' | 'finalized'; state: 'valid' | 'cancelled';
  seller?: string; stone?: string; product?: string; unit?: string; source?: 'ordinary' | 'partner';
  sort: 'count' | 'quantity' | 'returns';
};
export type LoadingAnalysisScope = { departmentId?: string; sellerId?: string };
type BuyerOutcome = 'confirmed' | 'historical' | 'returned';
type FactKind = 'exit' | 'finalized' | 'return' | 'correction' | 'review';
export type LoadingAnalysisFact = {
  invoiceId?: string; waybillId?: string; contractKey?: string; visitKeys?: string[];
  kind: FactKind; key: string; loadingId: string; loadingNumber: string; date: Date;
  sellerId: string | null; source: 'ordinary' | 'partner'; stone: string; product: string; name: string;
  unit: string; quantity: string; buyerOutcome?: BuyerOutcome;
};

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const search = (value: string) => normalizePersianSearchTokens(value).join(' ');
const matches = (query: string | undefined, ...fields: string[]) => !query ||
  normalizePersianSearchTokens(query).every(token => fields.some(field => search(field).includes(token)));
const productFields = { id: true, code: true, namePersian: true, stoneTypeNamePersian: true } as const;
type Product = Prisma.ProductGetPayload<{ select: typeof productFields }>;
const canonicalUnit = (unit: string) => ({
  m: 'meter', 'متر طول': 'meter', متر: 'meter', 'm²': 'squareMeter', m2: 'squareMeter',
  مترمربع: 'squareMeter', 'متر مربع': 'squareMeter', piece: 'count', عدد: 'count', تن: 'ton',
}[unit] || unit);
const bounds = (filters: LoadingAnalysisFilters) => ({
  gte: tehranDayBoundary(new Date(filters.from + 'T00:00:00Z')),
  lt: tehranDayBoundary(new Date(Date.parse(filters.to) + 86_400_000)),
});
const dateMatches = (date: Date, filters: LoadingAnalysisFilters) => {
  const local = tehranCivilDateKey(date);
  return local >= filters.from && local <= filters.to;
};
const allocationLine = {
  id: true, productId: true, productRowId: true, sourceContractId: true, sourceContractItemId: true,
  partnerCaseId: true, partnerRevision: { select: { customerProjection: true } }, quantity: true, unit: true, snapshot: true,
} satisfies Prisma.LogisticsAllocationRevisionLineSelect;
const revisionFields = {
  id: true, loadingId: true, integrityHash: true,
  loading: { select: { loadingNumber: true, salesDispatchInvoices: { where: { voidedAt: null }, select: { id: true, queueTurnId: true } } } },
  lines: { select: allocationLine },
} satisfies Prisma.LogisticsAllocationRevisionSelect;
const exitFields = {
  id: true, allocationRevisionId: true, waybillId: true, queueTurnId: true, snapshot: true, integrityHash: true,
  allocationRevision: { select: revisionFields },
  waybill: { select: { integrityHash: true } },
  deliveryReceipt: { select: { status: true, historicalConfirmationCutoff: true } },
} as const;

type Identity = { contractId: string | null; partnerCaseId: string | null; itemId?: string | null; productId?: string | null;
  productRowId?: string | null; snapshot?: unknown; partnerProjection?: unknown };
type RawFact = Pick<LoadingAnalysisFact, 'invoiceId' | 'waybillId' | 'visitKeys' | 'kind' | 'key' | 'loadingId' | 'loadingNumber' | 'date' | 'quantity' | 'unit' | 'buyerOutcome'> & Identity;

function revisionFact(line: Prisma.LogisticsAllocationRevisionLineGetPayload<{ select: typeof allocationLine }>): Identity {
  return { contractId: line.sourceContractId, partnerCaseId: line.partnerCaseId, productId: line.productId,
    itemId: line.sourceContractItemId, productRowId: line.productRowId, snapshot: line.snapshot,
    partnerProjection: line.partnerRevision?.customerProjection };
}

async function physicalFacts(db: Prisma.TransactionClient, filters: LoadingAnalysisFilters) {
  const window = bounds(filters);
  const [guard, paper, legacy] = await Promise.all([
    db.guardPhysicalExit.findMany({ where: { occurredAt: window }, select: { ...exitFields, occurredAt: true } }),
    db.manualOutageExit.findMany({ where: { actualOccurredAt: window, status: 'REGISTERED',
      allocationRevision: { physicalExit: null } }, select: { ...exitFields, actualOccurredAt: true } }),
    db.logisticsLoading.findMany({ where: { sourceKind: 'SALES_CONTRACT', canonicalAllocationRevisions: { none: {} },
      securityVehicleMovements: { some: { direction: 'OUTBOUND', status: 'EXITED', voidedAt: null, occurredAt: window } } },
    select: { id: true, loadingNumber: true, lines: { select: { sourceContractId: true, productId: true, productSnapshot: true,
      unit: true, quantity: true } }, securityVehicleMovements: { where: { direction: 'OUTBOUND',
      status: 'EXITED', voidedAt: null }, select: { id: true, occurredAt: true, historicalBuyerConfirmation: { select: { movementId: true } } } } } }),
  ]);
  const exits = [...guard.map(exit => ({ ...exit, date: exit.occurredAt, key: 'guard:' + exit.queueTurnId, dateField: 'occurredAt' })),
    ...paper.map(exit => ({ ...exit, date: exit.actualOccurredAt, key: 'paper:' + exit.queueTurnId, dateField: 'actualOccurredAt' }))];
  const facts: RawFact[] = [];
  for (const exit of exits) {
    if (!dateMatches(exit.date, filters)) continue;
    const saved = record(exit.snapshot);
    const valid = guardPhysicalExitIntegrityHash(saved) === exit.integrityHash &&
      saved.allocationRevisionId === exit.allocationRevisionId && saved.waybillId === exit.waybillId &&
      saved.queueTurnId === exit.queueTurnId && saved[exit.dateField] === exit.date.toISOString() &&
      saved.allocationIntegrityHash === exit.allocationRevision.integrityHash && saved.waybillIntegrityHash === exit.waybill.integrityHash;
    const buyerOutcome = exit.deliveryReceipt?.status === 'RETURNED' ? 'returned' as const
      : exit.deliveryReceipt?.status === 'CONFIRMED' ? exit.deliveryReceipt.historicalConfirmationCutoff ? 'historical' as const : 'confirmed' as const
        : undefined;
    for (const line of exit.allocationRevision.lines) facts.push({ ...revisionFact(line), kind: valid ? 'exit' : 'review',
      key: exit.key, waybillId: exit.waybillId, visitKeys: [exit.queueTurnId],
      invoiceId: exit.allocationRevision.loading.salesDispatchInvoices.find(i => i.queueTurnId === exit.queueTurnId)?.id,
      loadingId: exit.allocationRevision.loadingId, loadingNumber: exit.allocationRevision.loading.loadingNumber,
      date: exit.date, unit: line.unit, quantity: line.quantity.toFixed(), buyerOutcome });
  }
  for (const loading of legacy) {
    for (const move of loading.securityVehicleMovements.filter(move => dateMatches(move.occurredAt, filters))) {
      for (const line of loading.lines) facts.push({ kind: loading.securityVehicleMovements.length === 1 ? 'exit' : 'review',
        key: 'legacy:' + move.id, loadingId: loading.id, loadingNumber: loading.loadingNumber, date: move.occurredAt,
        contractId: line.sourceContractId, partnerCaseId: null, productId: line.productId, snapshot: line.productSnapshot,
        unit: line.unit, quantity: line.quantity.toFixed(), buyerOutcome: move.historicalBuyerConfirmation ? 'historical' : undefined });
    }
  }
  return facts;
}

async function finalizedFacts(db: Prisma.TransactionClient, filters: LoadingAnalysisFilters) {
  const window = bounds(filters);
  const rows = await db.logisticsLoading.findMany({ where: { finalizedAt: window,
    status: filters.state === 'cancelled' ? 'CANCELLED' : 'FINALIZED' },
    select: { id: true, loadingNumber: true, finalizedAt: true, sourceKind: true,
      lines: { select: { sourceContractId: true, productId: true, productSnapshot: true, quantity: true, unit: true } },
      canonicalAllocationRevisions: { where: { successorRevision: null, sealedAt: { not: null } },
        select: { queueTurnId: true, physicalExit: { select: { id: true } }, manualOutageExit: { select: { status: true } },
          candidate: { select: { status: true } }, lines: { select: allocationLine } } },
    } });
  const result: RawFact[] = [];
  for (const loading of rows) {
    if (!loading.finalizedAt || !dateMatches(loading.finalizedAt, filters)) continue;
    if (filters.state === 'cancelled' && loading.canonicalAllocationRevisions.some(row => row.physicalExit || row.manualOutageExit?.status === 'REGISTERED')) continue;
    const base = { kind: 'finalized' as const, visitKeys: loading.canonicalAllocationRevisions.map(r => r.queueTurnId), key: loading.id, loadingId: loading.id,
      loadingNumber: loading.loadingNumber, date: loading.finalizedAt };
    if (loading.sourceKind === 'SALES_CONTRACT') {
      result.push(...loading.lines.map(line => ({ ...base, contractId: line.sourceContractId, partnerCaseId: null,
        productId: line.productId, snapshot: line.productSnapshot, quantity: line.quantity.toFixed(), unit: line.unit })));
    } else {
      for (const revision of loading.canonicalAllocationRevisions) {
        if (filters.state === 'valid' && !revision.physicalExit && revision.manualOutageExit?.status !== 'REGISTERED' &&
          revision.candidate && !['PENDING', 'ACCEPTED'].includes(revision.candidate.status)) continue;
        result.push(...revision.lines.map(line => ({ ...base, ...revisionFact(line), quantity: line.quantity.toFixed(), unit: line.unit })));
      }
    }
  }
  return result;
}

async function adjustmentFacts(db: Prisma.TransactionClient, filters: LoadingAnalysisFilters) {
  const window = bounds(filters);
  const facts: RawFact[] = [];
  const [finalizations, corrections] = await Promise.all([
    db.stoneReturnFinalization.findMany({ where: { finalizedAt: window }, select: {
      id: true, finalizedAt: true, receipt: { select: { productId: true, unit: true, productCode: true, productName: true } },
      draft: { select: { rows: { select: { dispatchEvidenceId: true, contractId: true, quantity: true, contractItemId: true } } } },
    } }),
    db.dispatchCorrection.findMany({ where: { status: 'POSTED', postedAt: window }, select: {
      id: true, postedAt: true,
      waybill: { select: { candidate: { select: { allocationRevision: { select: revisionFields } } } } },
      lines: { select: { contractId: true, contractItemId: true, productRowId: true, quantity: true, unit: true, returnEvidenceId: true } },
    } }),
  ]);
  const shares = finalizations.flatMap(row => row.draft.rows.map(line => line.dispatchEvidenceId));
  const guardIds = corrections.flatMap(row => row.lines.flatMap(line => line.returnEvidenceId ? [line.returnEvidenceId] : []));
  const [dispatch, guards] = await Promise.all([
    shares.length ? db.shipmentQuantityEvidence.findMany({ where: { id: { in: shares }, kind: { in: ['PHYSICAL_EXIT', 'MANUAL_OUTAGE_EXIT', 'LEGACY_DISPATCHED'] } },
      select: { id: true, metadata: true, contractId: true, partnerCaseId: true, productRowId: true } }) : [],
    guardIds.length ? db.shipmentQuantityEvidence.findMany({ where: { id: { in: guardIds }, kind: 'GUARD_RETURN_VERIFIED' },
      select: { id: true, guardReturnMovementId: true } }) : [],
  ]);
  const dispatchById = new Map(dispatch.map(row => [row.id, row] as const));
  const guardById = new Map(guards.map(row => [row.id, row.guardReturnMovementId] as const));
  const loadingIds = [...new Set(dispatch.map(row => text(record(row.metadata).loadingId)).filter(Boolean))];
  const loadings = loadingIds.length ? await db.logisticsLoading.findMany({ where: { id: { in: loadingIds } },
    select: { id: true, loadingNumber: true } }) : [];
  const numbers = new Map(loadings.map(row => [row.id, row.loadingNumber] as const));
  for (const entry of finalizations) {
    if (!dateMatches(entry.finalizedAt, filters)) continue;
    for (const line of entry.draft.rows) {
      const source = dispatchById.get(line.dispatchEvidenceId);
      const loadingId = text(record(source?.metadata).loadingId);
      facts.push({ kind: source ? 'return' : 'review', key: 'return:' + entry.id, loadingId, loadingNumber: numbers.get(loadingId) ?? '',
        date: entry.finalizedAt, contractId: source?.contractId ?? line.contractId, partnerCaseId: source?.partnerCaseId ?? null,
        itemId: line.contractItemId, productRowId: source?.productRowId, productId: entry.receipt.productId,
        snapshot: entry.receipt, unit: entry.receipt.unit, quantity: line.quantity.toFixed() });
    }
  }
  for (const change of corrections) {
    if (!change.postedAt || !dateMatches(change.postedAt, filters)) continue;
    const revision = change.waybill.candidate.allocationRevision;
    for (const line of change.lines) {
      const original = revision.lines.find(row => row.sourceContractItemId === line.contractItemId && row.productRowId === line.productRowId);
      const isReturn = Boolean(line.returnEvidenceId) && line.quantity.lt(0);
      // A linked return is included once as a return, rather than as both a delta and a return.
      facts.push({ ...(original ? revisionFact(original) : { contractId: line.contractId, partnerCaseId: null, itemId: line.contractItemId }),
        kind: isReturn ? guardById.get(line.returnEvidenceId!) ? 'return' : 'review' : 'correction',
        key: isReturn ? 'guard-return:' + (guardById.get(line.returnEvidenceId!) ?? change.id) : 'correction:' + change.id,
        loadingId: revision.loadingId, loadingNumber: revision.loading.loadingNumber, date: change.postedAt,
        unit: line.unit, quantity: (isReturn ? line.quantity.negated() : line.quantity).toFixed() });
    }
  }
  return facts;
}

export function summarizeLoadingFacts(facts: LoadingAnalysisFact[]) {
  const visits = new Set<string>(), invoices = new Set<string>(), waybills = new Set<string>(), contracts = new Set<string>();
  const loadings = new Set<string>(), exits = new Set<string>(), returns = new Set<string>();
  const units = new Map<string, { loaded: bigint; returned: bigint; corrections: bigint }>();
  let reviewCount = 0;
  for (const row of facts) {
    if (row.kind === 'review') { reviewCount++; continue; }
    if (row.kind === 'exit' || row.kind === 'finalized') loadings.add(row.loadingId);
    if (row.kind === 'exit') exits.add(row.key);
    if (row.kind === 'exit' || row.kind === 'finalized') {
      for (const id of row.visitKeys ?? []) visits.add(id);
      if (row.invoiceId) invoices.add(row.invoiceId);
      if (row.waybillId) waybills.add(row.waybillId);
      if (row.contractKey) contracts.add(row.contractKey);
    }
    if (row.kind === 'return') returns.add(row.key);
    const totals = units.get(row.unit) ?? { loaded: 0n, returned: 0n, corrections: 0n };
    const field = row.kind === 'return' ? 'returned' : row.kind === 'correction' ? 'corrections' : 'loaded';
    totals[field] += atoms(row.quantity);
    units.set(row.unit, totals);
  }
  return { visitCount: visits.size, invoiceCount: invoices.size, waybillCount: waybills.size, contractCount: contracts.size,
    loadingCount: loadings.size, exitCount: exits.size, returnCount: returns.size, reviewCount,
    amounts: [...units].sort(([a], [b]) => a.localeCompare(b)).map(([unit, row]) => ({
      unit, loaded: format(row.loaded), returned: format(row.returned), corrections: format(row.corrections),
      net: format(row.loaded - row.returned + row.corrections),
    })) };
}

const partition = <T>(rows: T[], key: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(row);
  }
  return [...groups];
};

export async function readSellerLoadingAnalysis(db: Prisma.TransactionClient, filters: LoadingAnalysisFilters, scope: LoadingAnalysisScope) {
  const primary = filters.mode === 'exit' ? await physicalFacts(db, filters) : await finalizedFacts(db, filters);
  const source = filters.mode === 'exit' ? [...primary, ...await adjustmentFacts(db, filters)] : primary;
  const ids = (key: 'contractId' | 'partnerCaseId' | 'productId' | 'itemId') =>
    [...new Set(source.flatMap(row => row[key] ? [row[key]!] : []))];
  const saleFields = { id: true, departmentId: true, realizedSellerId: true,
    reportingEvents: { where: { eventType: 'REALIZED' }, select: { sellerId: true, sourceKey: true } } } as const;
  const [ordinary, partners, items] = await Promise.all([
    ids('contractId').length ? db.salesContract.findMany({ where: { id: { in: ids('contractId') } }, select: saleFields }) : [],
    ids('partnerCaseId').length ? db.partnerSaleCase.findMany({ where: { id: { in: ids('partnerCaseId') } },
      select: { id: true, profile: { select: { userId: true } }, customerContract: { select: { departmentId: true } },
        commitmentRevision: { select: { customerProjection: true } } } }) : [],
    ids('itemId').length ? db.contractItem.findMany({ where: { id: { in: ids('itemId') } }, select: { id: true, productId: true } }) : [],
  ]);
  const contractById = new Map(ordinary.map(item => [item.id, item] as const));
  const partnerById = new Map(partners.map(item => [item.id, item] as const));
  const itemById = new Map(items.map(item => [item.id, item.productId] as const));
  const identified = source.flatMap(row => {
    const partner = partnerById.get(row.partnerCaseId ?? '');
    const contract = contractById.get(row.contractId ?? '');
    if (row.partnerCaseId ? !partner : !contract) return [];
    const department = partner?.customerContract?.departmentId ?? contract?.departmentId;
    const sellerId = partner?.profile.userId ?? contract?.realizedSellerId ??
      contract?.reportingEvents.find(event => event.sourceKey === 'realized:' + contract.id)?.sellerId ?? null;
    if ((scope.departmentId && scope.departmentId !== department) || (scope.sellerId && scope.sellerId !== sellerId)) return [];
    const channel = partner ? 'partner' as const : 'ordinary' as const;
    if (filters.source && filters.source !== channel) return [];
    const projection = record(row.partnerProjection ?? partner?.commitmentRevision?.customerProjection);
    const partnerProducts = Array.isArray(projection.products) ? projection.products : [];
    const partnerProduct = partnerProducts.map(record).find(product => product.productRowId === row.productRowId) ?? {};
    const saved = { ...partnerProduct, ...record(row.snapshot) };
    const code = text(saved.productCode) || text(saved.code);
    const productId = row.productId || itemById.get(row.itemId ?? '');
    return [{ row, sellerId, channel, saved, code, productId }];
  });
  const productIds = [...new Set(identified.flatMap(row => row.productId ? [row.productId] : []))];
  const productCodes = [...new Set(identified.flatMap(row => row.code ? [row.code] : []))];
  const sellerIds = [...new Set(identified.flatMap(row => row.sellerId ? [row.sellerId] : []))];
  const [catalog, sellers] = await Promise.all([
    db.product.findMany({ where: { OR: [{ id: { in: productIds } }, { code: { in: productCodes } }] }, select: productFields }),
    db.user.findMany({ where: { id: { in: sellerIds } }, select: { id: true, firstName: true, lastName: true, username: true } }),
  ]);
  const byProductId = new Map<string, Product>(catalog.map(item => [item.id, item]));
  const byCode = new Map<string, Product>(catalog.map(item => [item.code, item]));
  const sellerNames = new Map(sellers.map(seller => [seller.id, [seller.firstName, seller.lastName].filter(Boolean).join(' ') || seller.username]));
  const facts: LoadingAnalysisFact[] = identified.map(({ row, sellerId, channel, saved, productId, code }) => {
    const catalogRow = byProductId.get(productId ?? '') ?? byCode.get(code);
    const { kind, key, date, loadingId, loadingNumber, quantity, unit, buyerOutcome } = row;
    return { invoiceId: row.invoiceId, waybillId: row.waybillId, visitKeys: row.visitKeys,
      contractKey: row.contractId || row.partnerCaseId || undefined, kind, key, date, loadingId, loadingNumber, quantity, unit: canonicalUnit(unit), sellerId, source: channel, buyerOutcome,
      stone: text(saved.stoneTypeNamePersian) || catalogRow?.stoneTypeNamePersian || 'نوع سنگ ثبت‌نشده',
      product: code || catalogRow?.code || '', name: catalogRow?.namePersian || text(saved.description) || text(saved.productName) };
  });
  const sellerLabel = (id: string | null) => id ? sellerNames.get(id) || 'فروشندهٔ بایگانی‌شده' : 'فروشندهٔ نامشخص';
  const options = [...new Map(facts.map(row => [row.sellerId ?? 'unknown', sellerLabel(row.sellerId)] as const))]
    .map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'fa'));
  const selected = facts.filter(row => (!filters.seller || filters.seller === (row.sellerId ?? 'unknown')) &&
    matches(filters.stone, row.stone) && matches(filters.product, row.product, row.name) && (!filters.unit || filters.unit === row.unit));
  const rows = partition(selected, row => row.sellerId ?? 'unknown').map(([id, sellerFacts]) => ({
    id, name: sellerLabel(sellerFacts[0].sellerId), partner: sellerFacts.every(row => row.source === 'partner'), ...summarizeLoadingFacts(sellerFacts),
    stones: partition(sellerFacts, row => row.stone).map(([name, stoneFacts]) => ({
      name, ...summarizeLoadingFacts(stoneFacts),
      products: partition(stoneFacts, row => JSON.stringify([row.product, row.name, row.unit])).map(([key, productFacts]) => ({
        key, code: productFacts[0].product, name: productFacts[0].name, ...summarizeLoadingFacts(productFacts),
        events: partition(productFacts, row => row.kind + ':' + row.key + ':' + row.loadingId).map(([id, events]) => ({
          id, kind: events[0].kind, loading: events[0].loadingNumber, date: events[0].date.toISOString(), buyerOutcome: events[0].buyerOutcome,
          ...summarizeLoadingFacts(events),
        })).sort((a, b) => b.date.localeCompare(a.date)),
      })),
    })),
  }));
  rows.sort((a, b) => {
    if (filters.sort === 'quantity') {
      const unit = (row: typeof a) => row.amounts[0]?.unit ?? '';
      const difference = atoms(b.amounts[0]?.loaded ?? '0') - atoms(a.amounts[0]?.loaded ?? '0');
      return unit(a).localeCompare(unit(b)) || (difference === 0n ? 0 : difference > 0n ? 1 : -1) || a.name.localeCompare(b.name, 'fa');
    }
    return (filters.sort === 'returns' ? b.returnCount - a.returnCount : b.loadingCount - a.loadingCount) || a.name.localeCompare(b.name, 'fa');
  });
  return { filters, generatedAt: new Date().toISOString(), totals: summarizeLoadingFacts(selected), sellers: rows, options };
}
export type SellerLoadingAnalysis = Awaited<ReturnType<typeof readSellerLoadingAnalysis>>;
