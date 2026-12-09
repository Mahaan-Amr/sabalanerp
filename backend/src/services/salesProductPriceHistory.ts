import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { salesReportContractPopulation } from './salesReportDetailQuery';
import { resolveSalesReportPeriod, validateSalesReportScope, type SalesReportAccess, type SalesReportQuery } from './salesReportingService';

type Query = SalesReportQuery & { productId?: unknown; search?: unknown; minRate?: unknown; maxRate?: unknown };
type PriceRow = {
  id: string; contractId: string; contractNumber: string; customer: string; sellerName: string;
  soldAt: string; baseRateToman: string;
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
    JOIN contract_items i ON i."contractId" = c.id AND i."retiredAt" IS NULL AND i."productRowId" IS NOT NULL
    JOIN products p ON p.id = i."productId"
    JOIN sales_contract_product_graph_states g ON g."contractId" = c.id
    CROSS JOIN LATERAL (
      SELECT max(r->>'productType') AS product_type,
        max(r #>> '{commercial,baseRateToman}') AS canonical_rate,
        max(r #>> '{commercial,calculationSnapshot,materialPricing,reason}') AS material_pricing_reason,
        max(r #>> '{commercial,calculationSnapshot,baseMaterialPricing}') AS material_pricing_policy,
        max(r #>> '{commercial,legacySnapshot,pricePerSquareMeter}') AS legacy_rate,
        max(coalesce(nullif(r #>> '{commercial,legacySnapshot,currency}', ''), c.currency)) AS legacy_currency,
        max(coalesce(r #>> '{commercial,calculationSnapshot,unit}', r #>> '{commercial,legacySnapshot,preparedUnit}',
          r #>> '{commercial,legacySnapshot,unit}')) AS unit
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(g.graph->'rows') = 'array' THEN g.graph->'rows' ELSE '[]'::jsonb END) r
      WHERE r->>'productRowId' = i."productRowId"
      HAVING count(*) = 1 AND max(r->>'catalogProductId') = i."productId"
    ) evidence
    WHERE c."partnerKind" IS NULL AND c."partnerCaseId" IS NULL AND c."commercialFlowVersion" <> 2
      AND c.status IN ('SIGNED', 'PRINTED') AND NOT c."isInactive"
      AND c."realizedAt" <= ${to} ${start}
      ${scope.sellerId ? Prisma.sql`AND c."realizedSellerId" = ${scope.sellerId}` : Prisma.empty}
      AND evidence.material_pricing_reason IS DISTINCT FROM 'paid-in-source-product'
      AND evidence.material_pricing_policy IS DISTINCT FROM 'paid-source-zero'
      AND (evidence.product_type IN ('longitudinal', 'stair', 'slab') OR
        (evidence.product_type IN ('prepared', 'volumetric') AND
          lower(regexp_replace(evidence.unit, '[[:space:]‌]', '', 'g')) IN ('squaremeter', 'm²', 'm2', 'مترمربع')))
      AND ${productFilter}
  )`;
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
      SELECT id, contract_id, contract_number, customer_id, seller_id, sold_at, rate FROM saved_rates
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
    SELECT total, grouped, current_page AS page, last_page AS "totalPages",
      coalesce((SELECT jsonb_agg(jsonb_build_object('minRate', trim_scale(lo)::text,
        'maxRate', trim_scale(hi)::text, 'count', line_count) ORDER BY lo) FROM bands), '[]'::jsonb) AS distribution,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'contractId', d.contract_id,
        'contractNumber', d.contract_number, 'soldAt', d.sold_at AT TIME ZONE 'UTC',
        'customer', coalesce(nullif(trim(concat_ws(' ', c."firstName", c."lastName")), ''), c."companyName", 'نامشخص'),
        'sellerName', coalesce(nullif(trim(concat_ws(' ', s."firstName", s."lastName")), ''), s.username, 'تخصیص‌نیافته'),
        'baseRateToman', trim_scale(d.rate)::text) ORDER BY d.sold_at DESC, d.contract_id, d.id)
        FROM details d JOIN crm_customers c ON c.id = d.customer_id LEFT JOIN users s ON s.id = d.seller_id), '[]'::jsonb) AS rows
    FROM stats CROSS JOIN pagination`;
  return { ...result, pageSize, rows: result.rows.map(row => ({ ...row, canOpenSource: Boolean(access.canOpenSalesSource) })) };
}
