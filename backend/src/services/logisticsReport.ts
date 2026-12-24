import { Prisma } from '@prisma/client';
import { normalizePersianSearchTokens } from './crmCustomerSearch';
import { projectAccountingDispatchCandidateSummary } from './accountingDispatchCandidatePresentation';
import { formatExactQuantityAtoms as format, parseExactQuantityAtoms as atoms } from './exactQuantity';
import { isCommerciallyFinal } from './ordinaryContractLifecycle';
import { readLogisticsReportPartnerQuantities } from './partnerSales/fulfillment/quantityStore';
import { readLogisticsReportContractQuantities, resolveContractProductSnapshot } from './shipmentQuantityProjectionStore';
import type { ShipmentProjectionRow, ShipmentQuantityEvidence } from './shipmentQuantityProjection';
import { securityDateKeyFromInstant } from '../utils/securityBusinessDate';

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const records = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
const text = (...values: unknown[]): string => values.find(value => typeof value === 'string' && value.trim()) as string || '';
const person = (value: { firstName: string; lastName: string; companyName?: string | null }) =>
  value.companyName || [value.firstName, value.lastName].filter(Boolean).join(' ');
const productSelect = { code: true, namePersian: true, stoneTypeCode: true, stoneTypeNamePersian: true, mineCode: true, mineNamePersian: true } as const;
type CatalogProduct = Prisma.ProductGetPayload<{ select: typeof productSelect }>;
const personSelect = { firstName: true, lastName: true } as const;
const customerSelect = { ...personSelect, companyName: true } as const;
const contractSelect = {
  id: true, contractNumber: true, contractData: true, status: true, isInactive: true, commercialFlowVersion: true,
  commercialRevision: true, customerAcceptanceRevision: true, salesApprovalRevision: true, signedAt: true, createdAt: true,
  customer: { select: customerSelect }, wonCrmPotentialProject: { select: { title: true } },
  items: { select: { id: true, productId: true, productRowId: true, productType: true, retiredAt: true, retirementEvidence: true,
    product: { select: productSelect } } },
} satisfies Prisma.SalesContractSelect;

export type LogisticsReportFilters = {
  q?: string; stone?: string; stoneKey?: string; mine?: string; mineKey?: string; product?: string; contract?: string; customer?: string; project?: string; unit?: string;
  status?: 'remaining' | 'none' | 'partial' | 'complete' | 'review' | 'closed';
  sort?: 'remaining' | 'shipped' | 'date' | 'contract'; direction?: 'asc' | 'desc'; from?: string; to?: string;
};
type MovementFact = Pick<ShipmentQuantityEvidence, 'id' | 'kind' | 'quantity' | 'effectiveAt' | 'sourceId' | 'sourceType' | 'metadata' | 'dispatchEvidenceId'>;
type Quantities = Pick<ShipmentProjectionRow, 'health' | 'quantities' | 'lastVerifiedAt'>;
type Contract = { key: string; number: string; customer: string; project: string; partner: string; date: string;
  active: boolean; financialPending: boolean };
type Product = { productCode: string; productName: string; stoneCode: string; stoneName: string; mineCode: string; mineName: string };
type RowSource = Product & { id: string; unit: string; contract: Contract; projection?: Quantities; evidence: MovementFact[] };
type Movement = { id: string; kind: string; date: string; quantity: string; loading: string; waybill: string; driver: string };
export type LogisticsReportRow = Omit<RowSource, 'projection' | 'evidence'> & {
  health: 'current' | 'review'; verifiedAt: string | null; contracted: string | null; shipped: string | null; remaining: string | null;
  reserved: string | null; unallocated: string | null; excess: string | null; periodShipped: string | null; movements?: Movement[];
};
type Total = Product & { key: string; unit: string; contracted: string | null; shipped: string | null; remaining: string | null;
  excess: string | null; reviewCount: number };
const eventLabels: Partial<Record<MovementFact['kind'], string>> = {
  PHYSICAL_EXIT: 'خروج واقعی', MANUAL_OUTAGE_EXIT: 'خروج ثبت‌شده در زمان قطعی',
  LEGACY_DISPATCHED: 'خروج ثبت‌شده در سابقه', DISPATCH_CORRECTION_POSTED: 'اصلاح قطعی ارسال',
  GUARD_RETURN_VERIFIED: 'ثبت برگشت در گیت', EXCESS_RETURN_FINALIZED: 'مرجوعی سنگ مازاد',
};
const exitKinds = new Set(['PHYSICAL_EXIT', 'MANUAL_OUTAGE_EXIT', 'LEGACY_DISPATCHED']);
const normalized = (value: string) => normalizePersianSearchTokens(value).join(' ');
const matches = (query: string | undefined, ...values: string[]) =>
  normalizePersianSearchTokens(query).every(token => values.some(value => normalized(value).includes(token)));
const zero = (value: string | null) => value == null ? 0n : atoms(value);
const positive = (value: bigint) => value > 0n ? value : 0n;
const canonicalUnit = (unit: string) => ({
  m: 'meter', 'متر طول': 'meter', متر: 'meter',
  'm²': 'squareMeter', m2: 'squareMeter', مترمربع: 'squareMeter', 'متر مربع': 'squareMeter',
  piece: 'count', عدد: 'count', تن: 'ton',
}[unit] || unit);
const inPeriod = (event: MovementFact, filters: LogisticsReportFilters) => {
  if (!filters.from && !filters.to) return true;
  const day = securityDateKeyFromInstant(new Date(event.effectiveAt));
  return (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
};
const evidenceFor = <T>(facts: readonly T[], key: (fact: T) => string) => {
  const map = new Map<string, T[]>();
  for (const fact of facts) {
    const id = key(fact);
    if (!map.has(id)) map.set(id, []);
    map.get(id)!.push(fact);
  }
  return map;
};

function reportRow({ projection, evidence, ...row }: RowSource, filters: LogisticsReportFilters): LogisticsReportRow {
  const q = projection?.health === 'CURRENT' || projection?.lastVerifiedAt ? projection.quantities : null;
  // Remaining includes reservations, but excludes explicitly closed quantities.
  const balance = q && row.contract.active ? atoms(q.availableToLoad) + atoms(q.finalizedReserved) : null;
  const reserved = q && balance !== null ? atoms(q.finalizedReserved) : null;
  const period = filters.from || filters.to ? evidence.filter(event => exitKinds.has(event.kind) && inPeriod(event, filters)) : [];
  return { ...row, unit: canonicalUnit(row.unit), health: projection?.health === 'CURRENT' && q ? 'current' : 'review',
    verifiedAt: projection?.lastVerifiedAt ?? null, contracted: row.contract.active ? q?.contracted ?? null : null,
    shipped: q?.physicallyDispatched ?? null, remaining: balance === null ? null : format(positive(balance)),
    reserved: reserved === null ? null : format(reserved), unallocated: balance === null || reserved === null ? null : format(positive(balance - reserved)),
    excess: balance === null ? null : format(positive(-balance)),
    periodShipped: filters.from || filters.to
      ? projection?.health === 'CURRENT' ? format(period.reduce((sum, event) => sum + atoms(event.quantity), 0n)) : null : null,
  };
}

const stoneIdentity = (row: Product) => row.stoneCode || row.stoneName;
const mineIdentity = (row: Product) => row.mineCode ? 'code:' + row.mineCode : 'name:' + row.mineName;

function identityMatches(row: Product & { contract: Contract }, f: LogisticsReportFilters) {
  const { contract } = row;
  return matches(f.q, row.stoneName, row.stoneCode, row.mineName, row.mineCode, row.productName,
      row.productCode, contract.number, contract.customer, contract.project, contract.partner)
    && matches(f.stone, row.stoneName, row.stoneCode) && (!f.stoneKey || f.stoneKey === stoneIdentity(row))
    && matches(f.mine, row.mineName, row.mineCode) && (!f.mineKey || f.mineKey === mineIdentity(row))
    && (!f.product || normalized(f.product) === normalized(row.productCode))
    && matches(f.contract, contract.number) && matches(f.customer, contract.customer, contract.partner) && matches(f.project, contract.project);
}

function rowMatches(row: LogisticsReportRow, f: LogisticsReportFilters) {
  const { contract } = row;
  if (!identityMatches(row, f) || (f.unit && f.unit !== row.unit)) return false;
  if (!f.status) return true;
  if (f.status === 'closed') return !contract.active;
  if (f.status === 'review') return row.health === 'review';
  if (!contract.active || row.health !== 'current') return false;
  const shipped = zero(row.shipped), remaining = zero(row.remaining);
  return f.status === 'remaining' ? remaining > 0n
    : f.status === 'none' ? shipped === 0n && remaining > 0n
    : f.status === 'partial' ? shipped > 0n && remaining > 0n
    : remaining === 0n && shipped > 0n;
}

function totals(rows: LogisticsReportRow[], byProduct: boolean): Total[] {
  const groups = evidenceFor(rows.filter(row => row.contract.active), row =>
    JSON.stringify([stoneIdentity(row), mineIdentity(row), byProduct ? row.productCode || row.productName : '', row.unit]));
  return [...groups].map(([key, group]) => {
    const known = group.filter(row => row.health === 'current');
    const { stoneCode, stoneName, mineCode, mineName, unit, productCode, productName } = group[0];
    const sum = (field: 'contracted' | 'shipped' | 'remaining' | 'excess') =>
      known.length ? format(known.reduce((value, row) => value + zero(row[field]), 0n)) : null;
    return { key, stoneCode, stoneName, mineCode, mineName, unit, productCode: byProduct ? productCode : '',
      productName: byProduct ? productName : '', contracted: sum('contracted'), shipped: sum('shipped'),
      remaining: sum('remaining'), excess: sum('excess'), reviewCount: group.length - known.length };
  }).sort((a, b) => a.stoneName.localeCompare(b.stoneName, 'fa') || a.mineName.localeCompare(b.mineName, 'fa') || a.productCode.localeCompare(b.productCode, 'fa', { numeric: true }));
}

const productIdentity = (snapshot: Record<string, unknown>, product?: CatalogProduct): Product => ({
  productCode: text(snapshot.productCode, snapshot.code, product?.code),
  productName: text(snapshot.namePersian, snapshot.name, snapshot.stoneName, snapshot.productName, snapshot.description, product?.namePersian),
  stoneCode: text(snapshot.stoneTypeCode, product?.stoneTypeCode),
  stoneName: text(snapshot.stoneTypeNamePersian, product?.stoneTypeNamePersian, snapshot.stoneTypeName, 'نوع سنگ ثبت نشده'),
  mineCode: text(snapshot.mineCode, product?.mineCode),
  mineName: text(snapshot.mineNamePersian, product?.mineNamePersian, snapshot.mineName),
});

async function sources(db: Prisma.TransactionClient, at: string, filters: LogisticsReportFilters, key?: string): Promise<RowSource[]> {
  const direct = key?.startsWith('sale:') ? key.slice(5) : undefined;
  const partner = key?.startsWith('partner:') ? key.slice(8) : undefined;
  const [sales, cases] = await Promise.all([
    partner ? [] : db.salesContract.findMany({
      where: { partnerCaseId: null, partnerCaseLink: null, ...(direct ? { id: direct } : {}),
        OR: [{ status: { in: ['SIGNED', 'PRINTED', 'APPROVED', 'CANCELLED', 'EXPIRED'] } }, { isInactive: true }] },
      select: contractSelect }),
    direct ? [] : db.partnerSaleCase.findMany({ where: { committedAt: { not: null }, ...(partner ? { id: partner } : {}) },
      select: { id: true, caseNumber: true, state: true, committedAt: true, internalRecordId: true, customer: { select: customerSelect },
        customerContract: { select: { contractNumber: true } }, profile: { select: { user: { select: personSelect } } } } }),
  ]);
  const salesWithItems = sales.flatMap(sale => {
    const active = isCommerciallyFinal(sale);
    if (!active && !sale.isInactive && !['CANCELLED', 'EXPIRED'].includes(sale.status)) return [];
    const project = object(object(sale.contractData).project);
    const contract: Contract = { key: 'sale:' + sale.id, number: sale.contractNumber, customer: person(sale.customer), partner: '',
      project: text(sale.wonCrmPotentialProject?.title, project.title, project.name, project.address),
      date: (sale.signedAt || sale.createdAt).toISOString(), active, financialPending: false };
    const items = sale.items.flatMap(item => {
      if (item.retiredAt && !key) return [];
      const snapshot = item.retiredAt ? object(object(item.retirementEvidence).productSnapshot)
        : object(resolveContractProductSnapshot(sale.contractData, item).snapshot);
      if (text(item.productType, snapshot.productType).toLowerCase() === 'service') return [];
      const product = productIdentity(snapshot, item.product);
      return key || identityMatches({ ...product, contract }, filters) ? [{ item, snapshot, product }] : [];
    });
    return items.length ? [{ id: sale.id, contract, items }] : [];
  });
  const output: RowSource[] = [];
  const batchSize = 250;
  for (let start = 0; start < salesWithItems.length; start += batchSize) {
    const batch = salesWithItems.slice(start, start + batchSize);
    const facts = await readLogisticsReportContractQuantities(db, batch.map(sale => sale.id), at);
    const projected = evidenceFor(facts.projection.rows, row => row.contractItemId);
    const movements = evidenceFor(facts.evidence.filter(event => eventLabels[event.kind]), event => event.contractItemId);
    for (const sale of batch) {
      const contract = { ...sale.contract, financialPending: sale.contract.active && !facts.approvedContracts.has(sale.id) };
      for (const { item, snapshot, product } of sale.items) {
        const evidence = movements.get(item.id) ?? [];
        if (item.retiredAt && (!key || !evidence.length)) continue;
        if (!contract.active && !key && !evidence.length && !projected.has(item.id)) continue;
        const rows = projected.get(item.id) ?? [];
        const units = new Set([...rows.map(row => row.unit), ...evidence.map(event => event.unit)]);
        if (!units.size) units.add(text(snapshot.unit, snapshot.measurementUnit));
        for (const unit of units) output.push({ id: item.id + ':' + unit, ...product, contract, unit,
          projection: rows.find(row => row.unit === unit), evidence: evidence.filter(event => event.unit === unit) });
      }
    }
  }
  const partnerFacts = await readLogisticsReportPartnerQuantities(db, cases.map(sale => sale.id), at);
  const catalogCodes = [...new Set([...partnerFacts.values()].flatMap(facts =>
    records(object(facts.revision?.customerProjection).products).map(product => text(product.productCode)).filter(Boolean)))];
  const internalIds = cases.flatMap(sale => sale.internalRecordId ? [sale.internalRecordId] : []);
  const [catalogRows, financeRows] = await Promise.all([
    catalogCodes.length ? db.product.findMany({ where: { code: { in: catalogCodes } }, select: productSelect }) : [],
    internalIds.length ? db.accountingFinancialRecord.findMany({
      where: { sourceKind: 'PARTNER_INTERNAL_RECORD', sourceId: { in: internalIds }, financiallyApprovedAt: { not: null },
        status: { not: 'VOIDED' } }, select: { sourceId: true }, distinct: ['sourceId'],
    }) : [],
  ]);
  const catalog = new Map<string, CatalogProduct>(catalogRows.map(product => [product.code, product] as const));
  const approvedPartners = new Set(financeRows.map(row => row.sourceId));
  for (const sale of cases) {
    const active = sale.state === 'COMMITTED';
    const facts = partnerFacts.get(sale.id);
    const revision = facts?.revision;
    if (!revision) continue;
    const metadata = object(revision.customerProjection);
    const products = records(metadata.products);
    const contract = { key: 'partner:' + sale.id, number: sale.customerContract?.contractNumber || sale.caseNumber,
      customer: text(object(object(revision.partySnapshots).customer).displayName, person(sale.customer)),
      partner: text(object(object(revision.partySnapshots).partner).displayName, person(sale.profile.user)),
      project: text(object(metadata.project).title, object(metadata.project).address),
      date: sale.committedAt!.toISOString(), active, financialPending: active && !approvedPartners.has(sale.internalRecordId) };
    const physical = records(object(object(revision.internalProjection).fulfillment).products);
    const productRows = new Set([...physical.map(item => text(item.productRowId)), ...(facts?.projection.rows.map(item => item.productRowId) ?? [])]);
    const movements = evidenceFor(facts?.evidence.filter(event => eventLabels[event.kind]) ?? [], event => event.productRowId);
    for (const binding of revision.rowBindings) {
      const product = products.find(item => item.productRowId === binding.productRowId) ?? {};
      if (!productRows.has(binding.productRowId) && (product.productType === 'service' || !products.length)) continue;
      output.push({ id: sale.id + ':' + binding.productRowId, contract, unit: binding.unit,
        ...productIdentity(product, catalog.get(text(product.productCode))),
        projection: facts?.projection.rows.find(row => row.productRowId === binding.productRowId && row.unit === binding.unit),
        evidence: (movements.get(binding.productRowId) ?? []).filter(event => event.unit === binding.unit),
      });
    }
  }
  return output;
}

async function history(db: Prisma.TransactionClient, rows: RowSource[], filters: LogisticsReportFilters) {
  const facts = rows.flatMap(row => row.evidence);
  const byId = new Map(facts.map(event => [event.id, event]));
  const metadata = (event: MovementFact) => ({ ...byId.get(event.dispatchEvidenceId ?? '')?.metadata, ...event.metadata });
  const waybillIds = [...new Set(facts.map(event => text(metadata(event).waybillId)).filter(Boolean))];
  const loadingIds = [...new Set(facts.map(event => text(metadata(event).loadingId)).filter(Boolean))];
  const legacyIds = [...new Set(facts.filter(event => event.sourceType === 'LEGACY_LOADING_LINE').map(event => event.sourceId))];
  const [waybills, loadings, legacy] = await Promise.all([
    db.accountingDispatchWaybill.findMany({ where: { id: { in: waybillIds } },
      select: { id: true, number: true, candidate: { select: { allocationRevision: { select: { snapshot: true } } } } } }),
    db.logisticsLoading.findMany({ where: { id: { in: loadingIds } }, select: { id: true, loadingNumber: true, driverSnapshot: true } }),
    db.logisticsLoadingLine.findMany({ where: { id: { in: legacyIds } }, select: { id: true, loading: { select: {
      loadingNumber: true, driverSnapshot: true, securityVehicleMovements: { where: { direction: 'OUTBOUND', status: 'EXITED' },
        select: { occurredAt: true, driverSnapshot: true, documentSnapshot: true } } } } } }),
  ]);
  const bills = new Map(waybills.map(bill => [bill.id, bill]));
  const loads = new Map(loadings.map(load => [load.id, load]));
  const legacyLoads = new Map(legacy.map(line => [line.id, line.loading]));
  return new Map(rows.map(row => [row.id, row.evidence.filter(event => inPeriod(event, filters))
    .sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt)).map((event): Movement => {
      const meta = metadata(event);
      const bill = bills.get(text(meta.waybillId));
      const frozen = projectAccountingDispatchCandidateSummary(bill?.candidate.allocationRevision.snapshot);
      const legacyLoad = legacyLoads.get(event.sourceId);
      const legacyExit = legacyLoad?.securityVehicleMovements.find(exit => exit.occurredAt.toISOString() === event.effectiveAt);
      const load = loads.get(text(meta.loadingId)) ?? legacyLoad;
      const driver = object(legacyExit?.driverSnapshot ?? load?.driverSnapshot);
      return { id: event.id, date: event.effectiveAt, kind: eventLabels[event.kind]!, quantity: event.quantity,
        loading: text(frozen.loadingNumber, load?.loadingNumber), waybill: bill?.number.toString() ?? text(object(legacyExit?.documentSnapshot).waybillNumber),
        driver: text(frozen.driverName, driver.fullName, driver.driverName, [text(driver.firstName), text(driver.lastName)].filter(Boolean).join(' ')) };
    })]));
}

function sortTotals(items: Total[], filters: LogisticsReportFilters) {
  const field = filters.sort;
  if (field !== 'remaining' && field !== 'shipped') return items;
  const direction = filters.direction === 'asc' ? 1 : -1;
  return items.sort((a, b) => {
    const byUnit = a.unit.localeCompare(b.unit);
    if (byUnit) return byUnit;
    if (a[field] === null || b[field] === null) return Number(a[field] === null) - Number(b[field] === null);
    const difference = zero(a[field]) - zero(b[field]);
    return difference === 0n ? 0 : (difference > 0n ? 1 : -1) * direction;
  });
}

export type LogisticsReportView = 'stone' | 'product' | 'contracts' | 'items' | 'history';

export function groupLogisticsReportContracts(rows: LogisticsReportRow[], filters: LogisticsReportFilters) {
  const contracts = [...evidenceFor(rows, row => row.contract.key).values()].map(group => {
    const amounts = [...evidenceFor(group, row => row.unit)].map(([unit, entries]) => {
      const sum = (field: 'contracted' | 'shipped' | 'remaining' | 'periodShipped') =>
        entries.every(row => row.health === 'current' && row[field] !== null)
          ? format(entries.reduce((value, row) => value + zero(row[field]), 0n)) : null;
      return { unit, contracted: sum('contracted'), shipped: sum('shipped'), remaining: sum('remaining'), periodShipped: sum('periodShipped') };
    }).sort((a, b) => a.unit.localeCompare(b.unit));
    return { contract: group[0].contract, amounts };
  });
  const sort = filters.sort;
  if (sort === 'remaining' || sort === 'shipped') {
    const direction = filters.direction === 'asc' ? 1 : -1;
    contracts.sort((a, b) => {
      // Only compare compatible quantities. The first unit is stable and explicit.
      const left = a.amounts[0], right = b.amounts[0];
      const byUnit = left.unit.localeCompare(right.unit);
      if (byUnit) return byUnit;
      if (left[sort] === null || right[sort] === null) return Number(left[sort] === null) - Number(right[sort] === null);
      const delta = zero(left[sort]) - zero(right[sort]);
      return delta === 0n ? 0 : (delta > 0n ? 1 : -1) * direction;
    });
  }
  return contracts;
}

export async function readLogisticsReport(db: Prisma.TransactionClient, filters: LogisticsReportFilters, key?: string, view?: LogisticsReportView) {
  const at = new Date().toISOString();
  const source = await sources(db, at, filters, key);
  const rows = source.map(item => reportRow(item, filters)).filter(row => key || rowMatches(row, filters));
  const collator = new Intl.Collator('fa', { numeric: true });
  const sort = filters.sort ?? 'date';
  const multiplier = filters.direction === 'asc' ? 1 : -1;
  if (!view || view === 'contracts') rows.sort((a, b) => {
    if (sort === 'remaining' || sort === 'shipped') {
      const byUnit = collator.compare(a.unit, b.unit);
      if (byUnit) return byUnit;
      const left = a.health === 'current' && a[sort] !== null, right = b.health === 'current' && b[sort] !== null;
      if (left !== right) return left ? -1 : 1;
      const difference = zero(a[sort]) - zero(b[sort]);
      if (difference) return difference > 0n ? multiplier : -multiplier;
    }
    const value = sort === 'date' ? a.contract.date.localeCompare(b.contract.date)
      : collator.compare(a.contract.number, b.contract.number);
    return value * multiplier || collator.compare(a.id, b.id);
  });
  const movements = key && (!view || view === 'history') ? await history(db, source, filters) : null;
  return { at, filters, rows: movements ? rows.map(row => ({ ...row, movements: movements.get(row.id) })) : rows,
    byStone: !view ? totals(rows, false) : view === 'stone' ? sortTotals(totals(rows, false), filters) : [],
    byProduct: !view ? totals(rows, true) : view === 'product' ? sortTotals(totals(rows, true), filters) : [], contractCount: new Set(rows.map(row => row.contract.key)).size,
    reviewCount: rows.filter(row => row.health === 'review').length };
}

export type LogisticsReport = Awaited<ReturnType<typeof readLogisticsReport>>;
