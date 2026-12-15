import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { SalesReportAccess, SalesReportDrilldown } from './salesReportingService';

type Scope = { departmentId: string | null; sellerId: string | null };
type Range = { from: Date; to: Date };
const historical = Prisma.sql`(c."partnerKind" IS NOT DISTINCT FROM 'PARTNER_CUSTOMER' AND c."commercialFlowVersion" <> 2)`;
export const LEGACY_DETAIL_BATCH_SIZE = 16;

// This predicate mirrors buildSalesReportContractWhere, including the personal
// cross-department assignment exception for ordinary contracts.
const owner = (id: string) => Prisma.sql`(c."responsibleSellerId" = ${id} OR c."realizedSellerId" = ${id} OR c."createdBy" = ${id})`;
export const salesReportContractPopulation = (access: SalesReportAccess, scope: Scope, includeHistorical = false) => {
  const dept = scope.departmentId ? Prisma.sql`c."departmentId" = ${scope.departmentId}` : Prisma.sql`TRUE`;
  const department = access.canManage ? dept : Prisma.sql`(${dept} AND ${owner(access.userId)})`;
  const personal = !access.canCompany && scope.departmentId && (!access.canManage || scope.sellerId === access.userId);
  const authorized = personal ? Prisma.sql`(${department} OR (c."responsibleSellerId" = ${access.userId}
    AND c."partnerKind" IS NULL AND c."partnerCaseId" IS NULL))` : department;
  return Prisma.sql`population AS NOT MATERIALIZED (
    SELECT c.* FROM sales_contracts c WHERE ${authorized} AND
      (c."partnerKind" IS DISTINCT FROM 'PARTNER_CUSTOMER'
       OR (c."commercialFlowVersion" = 2 AND c."realizedAt" IS NOT NULL)
       ${includeHistorical ? Prisma.sql`OR ${historical}` : Prisma.empty})
  )`;
};

const scopedContracts = (access: SalesReportAccess, scope: Scope, includeHistorical = false) => Prisma.sql`
  ${salesReportContractPopulation(access, scope, includeHistorical)}, events AS NOT MATERIALIZED (
    SELECT e."contractId", e."effectiveAt", e."sellerId" FROM sales_reporting_events e
    JOIN population p ON p.id = e."contractId"
    WHERE p."partnerKind" IS DISTINCT FROM 'PARTNER_CUSTOMER' OR p."commercialFlowVersion" = 2
  )`;

export async function earliestDetailDate(db: Prisma.TransactionClient, access: SalesReportAccess, scope: Scope) {
  const [row] = await db.$queryRaw<{ first: Date | null }[]>`WITH ${scopedContracts(access, scope)}
    SELECT least(min("createdAt"), min("realizedAt"), min("lostAt"), (SELECT min("effectiveAt") FROM events)) AS first FROM population`;
  return row.first;
}

const ordinary = Prisma.sql`(c."commercialFlowVersion" = 1 AND c."partnerCaseId" IS NULL AND c."partnerKind" IS NULL)`;
const pipeline = Prisma.sql`(CASE WHEN ${ordinary} THEN c."realizedAt" IS NULL AND c.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','SIGNED')
  ELSE c.status IN ('PENDING_APPROVAL','APPROVED') END)`;
const inRange = (field: Prisma.Sql, range: Range) => Prisma.sql`${field} BETWEEN ${range.from} AND ${range.to}`;
const hasEvent = (range: Range, seller: string | null) => Prisma.sql`EXISTS (SELECT 1 FROM events e WHERE e."contractId" = c.id
  AND ${inRange(Prisma.sql`e."effectiveAt"`, range)} ${seller ? Prisma.sql`AND e."sellerId" = ${seller}` : Prisma.empty})`;

function salesSelection(selection: SalesReportDrilldown, scope: Scope, period: Range, trend: Range | null, event = hasEvent) {
  const detail = Prisma.sql`(${pipeline} OR ${inRange(Prisma.sql`c."createdAt"`, period)} OR ${inRange(Prisma.sql`c."lostAt"`, period)}
    OR ${event(period, scope.sellerId)})`;
  switch (selection.kind) {
    case 'trend': return trend ? Prisma.sql`(${event(trend, scope.sellerId)} OR (${pipeline}
      AND ${inRange(Prisma.sql`c."createdAt"`, trend)} ${scope.sellerId ? Prisma.sql`AND c."responsibleSellerId" = ${scope.sellerId}` : Prisma.empty}))` : Prisma.sql`FALSE`;
    case 'customer': return Prisma.sql`c."customerId" = ${selection.key} AND ${detail}`;
    case 'product': return Prisma.sql`EXISTS (SELECT 1 FROM contract_items i WHERE i."contractId" = c.id
      AND i."retiredAt" IS NULL AND i."productId" = ${selection.key}) AND ${detail}`;
    case 'seller': return Prisma.sql`${detail} AND (c."realizedSellerId" = ${selection.key} OR c."responsibleSellerId" = ${selection.key}
      OR ${(!scope.sellerId || scope.sellerId === selection.key) ? event(period, selection.key) : Prisma.sql`FALSE`})`;
    case 'status': {
      const date = Prisma.sql`CASE WHEN NOT ${ordinary} AND c.status IN ('SIGNED','PRINTED') THEN COALESCE(c."realizedAt", c."signedAt", c."createdAt")
        WHEN c.status IN ('CANCELLED','EXPIRED') THEN COALESCE(c."lostAt", c."updatedAt") ELSE c."createdAt" END`;
      return Prisma.sql`c.status::text = ${selection.key} AND ${ordinary} = ${selection.commercialFlowVersion === 1} AND ${inRange(date, period)}`;
    }
    default: return detail;
  }
}

function accountingSelection(selection: SalesReportDrilldown, scope: Scope, period: Range) {
  const filter = selection.kind === 'accountingSeller' ? Prisma.sql`c."realizedSellerId" = ${selection.key}`
    : selection.kind === 'accountingUnassigned' ? Prisma.sql`c."realizedSellerId" IS NULL` : Prisma.sql`winner.candidates > 1`;
  // Rank unsuperseded valid records first. If replacements form a cycle, all
  // valid records are candidates, as in selectAccountingRegisteredRecord.
  return Prisma.sql`SELECT c.id, ${historical} AS historical, TRUE AS "withoutEvent", NULL::text AS "eventSeller", winner."financiallyApprovedAt" AS stamp, c."contractNumber" AS tie,
      winner.id AS "invoiceId", winner.amount, winner.candidates::int AS "validLeafCount"
    FROM population c CROSS JOIN LATERAL (
      WITH valid AS (SELECT id, amount, "financiallyApprovedAt", metadata FROM accounting_financial_records
        WHERE "contractId" = c.id AND kind = 'INVOICE_CANDIDATE' AND status IN ('ISSUED','POSTED') AND "financiallyApprovedAt" IS NOT NULL),
      leaves AS (SELECT v.*, EXISTS(SELECT 1 FROM valid r WHERE r.metadata->>'replacesRecordId' = v.id
        AND jsonb_typeof(r.metadata->'replacesRecordId') = 'string') AS superseded FROM valid v)
      SELECT id, amount, "financiallyApprovedAt", count(*) OVER(PARTITION BY superseded) AS candidates FROM leaves
      ORDER BY superseded, "financiallyApprovedAt" DESC, id COLLATE "en-US-x-icu" DESC LIMIT 1
    ) winner WHERE ${filter} AND ${inRange(Prisma.sql`winner."financiallyApprovedAt"`, period)}
    ${scope.sellerId ? Prisma.sql`AND c."realizedSellerId" = ${scope.sellerId}` : Prisma.empty}`;
}

type Match = { id: string; stamp: Date; invoiceId: string | null; amount: Prisma.Decimal | null; validLeafCount: number | null };
type LegacyCandidate = Match & { ordinaryBefore: number; withoutEvent: boolean; eventSeller: string | null };
type Ledger = { events: { effectiveDate: string; sellerId: string | null }[] };
type ReadLedgers = (ids: string[]) => Promise<Map<string, Ledger>>;

export async function selectSalesDetailPage(db: Prisma.TransactionClient, access: SalesReportAccess, scope: Scope,
  period: Range, trend: Range | null, selection: SalesReportDrilldown, page: number, pageSize: number, readLedgers: ReadLedgers) {
  const accounting = selection.kind.startsWith('accounting');
  const order = accounting ? Prisma.sql`stamp DESC, tie COLLATE "en-US-x-icu" DESC` : Prisma.sql`stamp DESC, tie COLLATE "en-US-x-icu"`;
  const eventSeller = selection.kind === 'seller'
    ? Prisma.sql`CASE WHEN c."responsibleSellerId" = ${selection.key} OR c."realizedSellerId" = ${selection.key}
        THEN ${scope.sellerId}::text ELSE ${selection.key}::text END` : Prisma.sql`${scope.sellerId}::text`;
  const matches = (includeHistorical: boolean) => {
    const event = (range: Range, seller: string | null) => includeHistorical
      ? Prisma.sql`(${historical} OR ${hasEvent(range, seller)})` : hasEvent(range, seller);
    return accounting ? accountingSelection(selection, scope, period)
      : Prisma.sql`SELECT c.id, COALESCE(c."realizedAt", c."lostAt", c."createdAt") AS stamp, c.id AS tie,
          ${historical} AS historical, (${salesSelection(selection, scope, period, trend, () => Prisma.sql`FALSE`)}) AS "withoutEvent",
          ${eventSeller} AS "eventSeller", NULL::text AS "invoiceId", NULL::numeric AS amount, NULL::int AS "validLeafCount"
        FROM population c WHERE ${scope.sellerId ? owner(scope.sellerId) : Prisma.sql`TRUE`} AND ${salesSelection(selection, scope, period, trend, event)}`;
  };

  const ordinary = Prisma.sql`WITH ${scopedContracts(access, scope)}, matches AS NOT MATERIALIZED (${matches(false)})`;
  const [size] = await db.$queryRaw<{ total: number }[]>`${ordinary} SELECT count(*)::int AS total FROM matches`;
  // The SQL window gives each historical candidate its position among all
  // *known* matches. An accepted historical candidate advances later positions
  // by one. Fetch only candidate metadata through a read-only server cursor.
  const cursor = Prisma.raw('sales_detail_' + randomUUID().replace(/-/g, ''));
  await db.$executeRaw`DECLARE ${cursor} NO SCROLL CURSOR FOR
    WITH ${scopedContracts(access, scope, true)}, matches AS (${matches(true)}),
    ranked AS (SELECT *, (count(*) FILTER (WHERE NOT historical) OVER (ORDER BY ${order} ROWS UNBOUNDED PRECEDING))::int AS "ordinaryBefore" FROM matches)
    SELECT id, stamp, "invoiceId", amount, "validLeafCount", "withoutEvent", "eventSeller", "ordinaryBefore" FROM ranked
    WHERE historical AND EXISTS (SELECT 1 FROM population c WHERE ${historical}) ORDER BY ${order}`;
  const requestedStart = (page - 1) * pageSize;
  const requested: { position: number; row: Match }[] = [];
  const tail: typeof requested = [];
  let accepted = 0;
  let beforeRequested = 0;
  const range = trend ?? period;
  try {
    while (true) {
      // FETCH requires a literal count; use the validated module constant.
      const candidates = await db.$queryRaw<LegacyCandidate[]>(Prisma.sql`FETCH FORWARD ${Prisma.raw(String(LEGACY_DETAIL_BATCH_SIZE))} FROM ${cursor}`);
      if (candidates.length === 0) break;
      const ledgers = await readLedgers(candidates.map(row => row.id));
      for (const candidate of candidates) {
        const ledger = ledgers.get(candidate.id);
        if (!ledger || (!candidate.withoutEvent && !ledger.events.some(event => {
          const time = Date.parse(event.effectiveDate);
          return time >= range.from.getTime() && time <= range.to.getTime() && (!candidate.eventSeller || event.sellerId === candidate.eventSeller);
        }))) continue;
        const position = candidate.ordinaryBefore + accepted++;
        if (position < requestedStart) beforeRequested++;
        else if (position < requestedStart + pageSize) requested.push({ position, row: candidate });
        tail.push({ position, row: candidate });
        if (tail.length > pageSize) tail.shift();
      }
      if (candidates.length < LEGACY_DETAIL_BATCH_SIZE) break;
    }
  } finally {
    await db.$executeRaw`CLOSE ${cursor}`;
  }
  const total = size.total + accepted;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  // A clamped request can recover its final page from the tail. Historical
  // rows before that page each displace exactly one ordinary row at its offset.
  const historicalPage = currentPage === page ? requested : tail.filter(row => row.position >= start);
  const before = currentPage === page ? beforeRequested : accepted - historicalPage.length;
  const count = Math.min(pageSize, total - start) - historicalPage.length;
  const regular = count > 0 ? await db.$queryRaw<Match[]>`${ordinary}
    SELECT id, stamp, "invoiceId", amount, "validLeafCount" FROM matches ORDER BY ${order} OFFSET ${start - before} LIMIT ${count}` : [];
  for (const { position, row } of historicalPage) regular.splice(position - start, 0, row);
  return { matches: regular, total, totalPages, pageSize, page: currentPage };
}
