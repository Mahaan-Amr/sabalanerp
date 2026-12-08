import { Prisma } from '@prisma/client';
import type { SalesReportAccess, SalesReportDrilldown } from './salesReportingService';

type Scope = { departmentId: string | null; sellerId: string | null };
type Range = { from: Date; to: Date };
export type LegacySalesFact = { id: string; effectiveAt: string; sellerId: string | null; eventType: string; amount: string };

// This predicate mirrors buildSalesReportContractWhere, including the personal
// cross-department assignment exception for ordinary contracts.
const owner = (id: string) => Prisma.sql`(c."responsibleSellerId" = ${id} OR c."realizedSellerId" = ${id} OR c."createdBy" = ${id})`;
const scopedContracts = (access: SalesReportAccess, scope: Scope, facts: LegacySalesFact[]) => {
  const dept = scope.departmentId ? Prisma.sql`c."departmentId" = ${scope.departmentId}` : Prisma.sql`TRUE`;
  const department = access.canManage ? dept : Prisma.sql`(${dept} AND ${owner(access.userId)})`;
  const personal = !access.canCompany && scope.departmentId && (!access.canManage || scope.sellerId === access.userId);
  const authorized = personal ? Prisma.sql`(${department} OR (c."responsibleSellerId" = ${access.userId}
    AND c."partnerKind" IS NULL AND c."partnerCaseId" IS NULL))` : department;
  return Prisma.sql`legacy AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(${JSON.stringify(facts)}::jsonb) AS f(id text, "effectiveAt" timestamp, "sellerId" text)
  ), population AS NOT MATERIALIZED (
    SELECT c.* FROM sales_contracts c WHERE ${authorized} AND
      (c."partnerKind" IS DISTINCT FROM 'PARTNER_CUSTOMER'
       OR (c."commercialFlowVersion" = 2 AND c."realizedAt" IS NOT NULL)
       OR EXISTS (SELECT 1 FROM legacy l WHERE l.id = c.id))
  ), events AS NOT MATERIALIZED (
    SELECT e."contractId", e."effectiveAt", e."sellerId" FROM sales_reporting_events e
    JOIN population p ON p.id = e."contractId"
    WHERE p."partnerKind" IS DISTINCT FROM 'PARTNER_CUSTOMER' OR p."commercialFlowVersion" = 2
    UNION ALL SELECT id, "effectiveAt", "sellerId" FROM legacy
  )`;
};

export async function earliestDetailDate(db: Prisma.TransactionClient, access: SalesReportAccess, scope: Scope, facts: LegacySalesFact[]) {
  const [row] = await db.$queryRaw<{ first: Date | null }[]>`WITH ${scopedContracts(access, scope, facts)}
    SELECT least(min("createdAt"), min("realizedAt"), min("lostAt"), (SELECT min("effectiveAt") FROM events)) AS first FROM population`;
  return row.first;
}

const ordinary = Prisma.sql`(c."commercialFlowVersion" = 1 AND c."partnerCaseId" IS NULL AND c."partnerKind" IS NULL)`;
const pipeline = Prisma.sql`(CASE WHEN ${ordinary} THEN c."realizedAt" IS NULL AND c.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','SIGNED')
  ELSE c.status IN ('PENDING_APPROVAL','APPROVED') END)`;
const inRange = (field: Prisma.Sql, range: Range) => Prisma.sql`${field} BETWEEN ${range.from} AND ${range.to}`;
const hasEvent = (range: Range, seller: string | null) => Prisma.sql`EXISTS (SELECT 1 FROM events e WHERE e."contractId" = c.id
  AND ${inRange(Prisma.sql`e."effectiveAt"`, range)} ${seller ? Prisma.sql`AND e."sellerId" = ${seller}` : Prisma.empty})`;

function salesSelection(selection: SalesReportDrilldown, scope: Scope, period: Range, trend: Range | null) {
  const detail = Prisma.sql`(${pipeline} OR ${inRange(Prisma.sql`c."createdAt"`, period)} OR ${inRange(Prisma.sql`c."lostAt"`, period)}
    OR ${hasEvent(period, scope.sellerId)})`;
  switch (selection.kind) {
    case 'trend': return trend ? Prisma.sql`(${hasEvent(trend, scope.sellerId)} OR (${pipeline}
      AND ${inRange(Prisma.sql`c."createdAt"`, trend)} ${scope.sellerId ? Prisma.sql`AND c."responsibleSellerId" = ${scope.sellerId}` : Prisma.empty}))` : Prisma.sql`FALSE`;
    case 'customer': return Prisma.sql`c."customerId" = ${selection.key} AND ${detail}`;
    case 'product': return Prisma.sql`EXISTS (SELECT 1 FROM contract_items i WHERE i."contractId" = c.id
      AND i."retiredAt" IS NULL AND i."productId" = ${selection.key}) AND ${detail}`;
    case 'seller': return Prisma.sql`${detail} AND (c."realizedSellerId" = ${selection.key} OR c."responsibleSellerId" = ${selection.key}
      OR ${(!scope.sellerId || scope.sellerId === selection.key) ? hasEvent(period, selection.key) : Prisma.sql`FALSE`})`;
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
  return Prisma.sql`SELECT c.id, winner."financiallyApprovedAt" AS stamp, c."contractNumber" AS tie,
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

export async function selectSalesDetailPage(db: Prisma.TransactionClient, access: SalesReportAccess, scope: Scope,
  facts: LegacySalesFact[], period: Range, trend: Range | null, selection: SalesReportDrilldown, page: number, pageSize: number) {
  const accounting = selection.kind.startsWith('accounting');
  const matches = accounting ? accountingSelection(selection, scope, period)
    : Prisma.sql`SELECT c.id, COALESCE(c."realizedAt", c."lostAt", c."createdAt") AS stamp, c.id AS tie,
        NULL::text AS "invoiceId", NULL::numeric AS amount, NULL::int AS "validLeafCount" FROM population c
        WHERE ${scope.sellerId ? owner(scope.sellerId) : Prisma.sql`TRUE`} AND ${salesSelection(selection, scope, period, trend)}`;
  const order = accounting ? Prisma.sql`stamp DESC, tie COLLATE "en-US-x-icu" DESC` : Prisma.sql`stamp DESC, tie COLLATE "en-US-x-icu"`;
  const rows = await db.$queryRaw<{ id: string | null; total: number; stamp: Date; invoiceId: string | null; amount: Prisma.Decimal | null; validLeafCount: number | null }[]>`WITH ${scopedContracts(access, scope, facts)},
    matches AS MATERIALIZED (${matches}), size AS (SELECT count(*)::int AS total FROM matches)
    SELECT picked.id, picked.stamp, picked."invoiceId", picked.amount, picked."validLeafCount", size.total FROM size LEFT JOIN LATERAL (
      SELECT * FROM matches ORDER BY ${order} LIMIT ${pageSize}
      OFFSET LEAST(${page - 1}::bigint, greatest(0, (size.total - 1) / ${pageSize})) * ${pageSize}
    ) picked ON TRUE ORDER BY ${order}`;
  const total = rows[0].total;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return { matches: rows.flatMap(row => row.id ? [{ ...row, id: row.id }] : []), total, totalPages, pageSize, page: Math.min(page, totalPages) };
}

