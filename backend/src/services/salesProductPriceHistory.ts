import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { FEATURES } from '../middleware/featureCatalog';
import { getEffectiveUserAccess } from './effectiveAccessService';
import { readPartnerProfileId } from './partnerSales/contractVisibility';
import { validateContractAccess } from './salesContractAccess';
import { salesReportContractPopulation } from './salesReportDetailQuery';
import { resolveSalesReportPeriod, validateSalesReportScope, type SalesReportAccess, type SalesReportQuery } from './salesReportingService';

type Query = SalesReportQuery & { productId?: unknown; search?: unknown; minRate?: unknown; maxRate?: unknown };
type PriceRow = {
  id: string; contractId: string; contractNumber: string; customer: string; sellerName: string;
  soldAt: string; baseRateToman: string;
  departmentId: string | null; responsibleSellerId: string | null;
};
type PriceBand = { minRate: string; maxRate: string; count: number };
type ProductOption = { id: string; code: string; name: string };
// Return exact frequencies while they fit the chart and roll up every line for wider distributions.
const exactChartLimit = 24;
const chartBandCount = 12;
const optionLimit = 30;
const plainDecimal = '^[0-9]{1,40}([.][0-9]{1,30})?$';

const priceBound = (value: unknown) => {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !new RegExp(plainDecimal).test(value)) throw new Error('Invalid price bound');
  return new Prisma.Decimal(value);
};

async function savedRates(db: Prisma.TransactionClient, access: SalesReportAccess, query: Query, productFilter: Prisma.Sql) {
  const scope = await validateSalesReportScope(access, query, db);
  const { from, to } = resolveSalesReportPeriod(query);
  const start = query.period === 'all' && query.from === undefined ? Prisma.empty : Prisma.sql`AND c."realizedAt" >= ${from}`;
  return Prisma.sql`WITH ${salesReportContractPopulation(access, scope)}, saved_rates AS NOT MATERIALIZED (
    SELECT i.id, c.id AS contract_id, c."contractNumber" AS contract_number, c."customerId" AS customer_id,
      c."departmentId" AS department_id, c."responsibleSellerId" AS responsible_seller_id,
      c."realizedSellerId" AS seller_id, c."realizedAt" AS sold_at, p.id AS product_id, p.code, p."namePersian" AS product_name,
      CASE
        WHEN evidence.canonical_rate ~ ${plainDecimal} THEN evidence.canonical_rate::numeric
        WHEN evidence.canonical_rate IS NULL AND evidence.legacy_rate ~ ${plainDecimal} THEN
          CASE
            WHEN lower(btrim(evidence.legacy_currency)) IN ('irr', 'rial', 'rials', 'ریال') THEN evidence.legacy_rate::numeric * 0.1
            WHEN lower(btrim(evidence.legacy_currency)) IN ('irt', 'toman', 'تومان') THEN evidence.legacy_rate::numeric
          END
      END AS rate,
      evidence.canonical_rate IS NOT NULL AS canonical
    FROM population c
    JOIN contract_items i ON i."contractId" = c.id AND i."retiredAt" IS NULL
    JOIN products p ON p.id = i."productId"
    LEFT JOIN sales_contract_product_graph_states g ON g."contractId" = c.id
    -- Keep related graph evidence so an ambiguous graph row cannot fall back to a legacy price.
    LEFT JOIN LATERAL (
      SELECT r AS saved_row, exact, count(*) OVER (PARTITION BY exact) AS matches
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(g.graph->'rows') = 'array' THEN g.graph->'rows' ELSE '[]'::jsonb END) r
      CROSS JOIN LATERAL (SELECT coalesce(r->>'productRowId' = i."productRowId", false) AS exact) identity
      WHERE exact OR r->>'catalogProductId' = i."productId"
      ORDER BY exact DESC LIMIT 1
    ) graph ON true
    -- Older snapshots may lack a stable row identity. In that case the catalog product must be unique on both sides.
    LEFT JOIN LATERAL (
      WITH snapshots AS (
        SELECT r,
          nullif(r->>'productId', '') AS product_id,
          nullif(r->>'catalogProductId', '') AS catalog_id,
          nullif(r->>'productRowId', '') AS product_row_id,
          nullif(r->>'rowId', '') AS row_id,
          nullif(r->>'id', '') AS old_id
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c."contractData"->'products') = 'array'
          THEN c."contractData"->'products' ELSE '[]'::jsonb END) r
        WHERE graph.saved_row #>> '{commercial,baseRateToman}' IS NULL
          AND graph.saved_row #>> '{commercial,legacySnapshot,pricePerSquareMeter}' IS NULL
      ), candidates AS (
        SELECT *, coalesce(product_id, catalog_id, old_id) AS saved_product_id,
          coalesce(product_row_id, row_id, nullif(old_id, i."productId")) AS saved_row_id,
          coalesce(i."productRowId" IN (product_row_id, row_id, CASE WHEN product_row_id IS NULL AND row_id IS NULL
            THEN nullif(old_id, i."productId") END), false) AS exact
        FROM snapshots
      ), ranked AS (
        SELECT *, count(*) OVER (PARTITION BY exact) AS matches
        FROM candidates WHERE exact OR coalesce(saved_product_id = i."productId", false)
          OR catalog_id = i."productId"
        ORDER BY exact DESC LIMIT 1
      )
      SELECT r AS saved_row FROM ranked
      WHERE matches = 1 AND saved_product_id = i."productId"
        AND (catalog_id IS NULL OR catalog_id = i."productId")
        AND (product_row_id IS NULL OR row_id IS NULL OR product_row_id = row_id)
        AND (exact OR (
          (i."productRowId" IS NULL OR saved_row_id IS NULL)
          AND NOT EXISTS (SELECT 1 FROM contract_items other
            WHERE other."contractId" = c.id AND other."retiredAt" IS NULL AND other.id <> i.id
              AND (other."productId" = i."productId" OR other."productRowId" = saved_row_id))
          AND NOT EXISTS (SELECT 1 FROM candidates other
            WHERE other.saved_product_id IS DISTINCT FROM i."productId"
              AND ranked.saved_row_id IN (other.product_row_id, other.row_id, other.saved_row_id))
        ))
    ) legacy ON true
    CROSS JOIN LATERAL (
      SELECT CASE WHEN legacy.saved_row IS NOT NULL
        THEN coalesce(graph.saved_row->>'productType', legacy.saved_row->>'productType', i."productType")
        ELSE graph.saved_row->>'productType' END AS product_type,
        graph.saved_row #>> '{commercial,baseRateToman}' AS canonical_rate,
        graph.saved_row #>> '{commercial,calculationSnapshot,materialPricing,reason}' AS material_pricing_reason,
        graph.saved_row #>> '{commercial,calculationSnapshot,baseMaterialPricing}' AS material_pricing_policy,
        coalesce(graph.saved_row #>> '{commercial,legacySnapshot,pricePerSquareMeter}',
          legacy.saved_row->>'pricePerSquareMeter') AS legacy_rate,
        coalesce(nullif(CASE WHEN graph.saved_row #>> '{commercial,legacySnapshot,pricePerSquareMeter}' IS NOT NULL
          THEN graph.saved_row #>> '{commercial,legacySnapshot,currency}' ELSE legacy.saved_row->>'currency' END, ''),
          c.currency) AS legacy_currency,
        coalesce(graph.saved_row #>> '{commercial,calculationSnapshot,unit}',
          graph.saved_row #>> '{commercial,legacySnapshot,preparedUnit}', graph.saved_row #>> '{commercial,legacySnapshot,unit}',
          legacy.saved_row->>'preparedUnit', legacy.saved_row->>'unit') AS unit
    ) evidence
    WHERE c."partnerKind" IS NULL AND c."partnerCaseId" IS NULL AND c."commercialFlowVersion" <> 2
      AND c.status IN ('SIGNED', 'PRINTED') AND NOT c."isInactive"
      AND c."realizedAt" <= ${to} ${start}
      ${scope.sellerId ? Prisma.sql`AND c."realizedSellerId" = ${scope.sellerId}` : Prisma.empty}
      AND (graph.saved_row IS NULL OR (graph.matches = 1 AND graph.saved_row->>'catalogProductId' = i."productId"
        AND (graph.exact OR (i."productRowId" IS NULL AND NOT EXISTS (SELECT 1 FROM contract_items other
          WHERE other."contractId" = c.id AND other."retiredAt" IS NULL AND other.id <> i.id
            AND (other."productId" = i."productId" OR other."productRowId" = graph.saved_row->>'productRowId'))
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(g.graph->'rows') = 'array'
            THEN g.graph->'rows' ELSE '[]'::jsonb END) other
            WHERE other->>'productRowId' = graph.saved_row->>'productRowId'
              AND other->>'catalogProductId' IS DISTINCT FROM i."productId")))))
      AND evidence.material_pricing_reason IS DISTINCT FROM 'paid-in-source-product'
      AND evidence.material_pricing_policy IS DISTINCT FROM 'paid-source-zero'
      AND legacy.saved_row #>> '{longitudinalPolicyInput,baseMaterialPricing}' IS DISTINCT FROM 'paid-source-zero'
      AND (nullif(legacy.saved_row->>'parentProductRowId', '') IS NULL OR legacy.saved_row #>> '{meta,isLayer}' = 'true')
      AND (evidence.product_type IN ('longitudinal', 'stair', 'slab') OR
        ((evidence.product_type IN ('prepared', 'volumetric') OR (evidence.product_type IS NULL AND legacy.saved_row IS NOT NULL)) AND
          lower(regexp_replace(evidence.unit, '[[:space:]‌]', '', 'g')) IN ('squaremeter', 'm²', 'm2', 'مترمربع')))
      AND ${productFilter}
  )`;
}

async function canReadOrdinarySalesContracts(db: Prisma.TransactionClient, access: SalesReportAccess) {
  if (!access.canOpenSalesSource) return false;
  const [partnerProfileId, effective] = await Promise.all([
    readPartnerProfileId(db, access.userId, access.role),
    getEffectiveUserAccess(db, { userId: access.userId, userRole: access.role }),
  ]);
  const viewLevels = ['view', 'edit', 'admin'];
  return !partnerProfileId
    && effective.workspaces.some(grant => grant.workspace === 'sales' && viewLevels.includes(grant.permission))
    && effective.features.some(grant => grant.feature === FEATURES.SALES_CONTRACTS_VIEW && viewLevels.includes(grant.permission));
}

export async function searchSalesProductPriceHistoryProducts(access: SalesReportAccess, query: Query, db: Prisma.TransactionClient = prisma) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
  const match = search.replace(/[یي]/g, 'ی').replace(/[کك]/g, 'ک');
  const cte = await savedRates(db, access, query, match ? Prisma.sql`
    (strpos(lower(translate(p."namePersian", 'يك', 'یک')), lower(${match})) > 0 OR strpos(lower(p.code), lower(${match})) > 0)
  ` : Prisma.sql`TRUE`);
  const products = await db.$queryRaw<ProductOption[]>`${cte}
    SELECT DISTINCT product_id AS id, code, product_name AS name FROM saved_rates
    WHERE (canonical AND rate >= 0) OR rate > 0
    ORDER BY name, code LIMIT ${optionLimit + 1}`;
  return { products: products.slice(0, optionLimit), hasMore: products.length > optionLimit };
}

export async function readSalesProductPriceHistory(access: SalesReportAccess, query: Query,
  { page, pageSize }: { page: number; pageSize: number }, db: Prisma.TransactionClient = prisma) {
  if (typeof query.productId !== 'string' || !query.productId || query.productId.length > 200) throw new Error('Invalid product');
  const minRate = priceBound(query.minRate);
  const maxRate = priceBound(query.maxRate);
  if (minRate && maxRate && minRate.gt(maxRate)) throw new Error('Invalid price range');

  const cte = await savedRates(db, access, query, Prisma.sql`p.id = ${query.productId}`);
  const [result] = await db.$queryRaw<{ rows: PriceRow[]; distribution: PriceBand[]; grouped: boolean; total: number; page: number; totalPages: number }[]>`
    ${cte}, matches AS MATERIALIZED (
      SELECT id, contract_id, contract_number, customer_id, department_id, responsible_seller_id, seller_id, sold_at, rate FROM saved_rates
      WHERE ((canonical AND rate >= 0) OR rate > 0)
        ${minRate ? Prisma.sql`AND rate >= ${minRate}` : Prisma.empty}
        ${maxRate ? Prisma.sql`AND rate <= ${maxRate}` : Prisma.empty}
    ), frequencies AS (
      SELECT rate, count(*)::int AS line_count FROM matches GROUP BY rate
    ), stats AS (
      SELECT coalesce(sum(line_count), 0)::int AS total, count(*) > ${exactChartLimit} AS grouped,
        min(rate) AS lo, max(rate) AS hi FROM frequencies
    ), bands AS (
      SELECT min(rate) AS lo, max(rate) AS hi, sum(line_count)::int AS line_count
      FROM frequencies CROSS JOIN stats
      GROUP BY CASE WHEN grouped THEN least(${chartBandCount}, width_bucket(rate, lo, hi, ${chartBandCount}::int))::numeric ELSE rate END
    ), pages AS (
      SELECT greatest(1, ceil(total::numeric / ${pageSize})::int) AS last_page FROM stats
    ), pagination AS (
      SELECT least(last_page, ${page}) AS current_page, last_page FROM pages
    ), details AS (
      SELECT * FROM matches ORDER BY sold_at DESC, contract_id, id
      OFFSET (SELECT (current_page::bigint - 1) * ${pageSize} FROM pagination) LIMIT ${pageSize}
    )
    SELECT total, grouped, current_page::int AS page, last_page AS "totalPages",
      coalesce((SELECT jsonb_agg(jsonb_build_object('minRate', trim_scale(lo)::text,
        'maxRate', trim_scale(hi)::text, 'count', line_count) ORDER BY lo) FROM bands), '[]'::jsonb) AS distribution,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'contractId', d.contract_id,
        'contractNumber', d.contract_number, 'soldAt', d.sold_at AT TIME ZONE 'UTC',
        'departmentId', d.department_id, 'responsibleSellerId', d.responsible_seller_id,
        'customer', coalesce(nullif(trim(concat_ws(' ', c."firstName", c."lastName")), ''), c."companyName", 'نامشخص'),
        'sellerName', coalesce(nullif(trim(concat_ws(' ', s."firstName", s."lastName")), ''), s.username, 'تخصیص‌نیافته'),
        'baseRateToman', trim_scale(d.rate)::text) ORDER BY d.sold_at DESC, d.contract_id, d.id)
        FROM details d JOIN crm_customers c ON c.id = d.customer_id LEFT JOIN users s ON s.id = d.seller_id), '[]'::jsonb) AS rows
    FROM stats CROSS JOIN pagination`;
  const canReadContracts = result.rows.length > 0 && await canReadOrdinarySalesContracts(db, access);
  const actor = { id: access.userId, role: access.role, departmentId: access.departmentId };
  const rows = result.rows.map(({ departmentId, responsibleSellerId, ...row }) => ({
    ...row,
    canOpenSource: canReadContracts && validateContractAccess({ departmentId, responsibleSellerId }, actor),
  }));
  return { ...result, pageSize, rows };
}
