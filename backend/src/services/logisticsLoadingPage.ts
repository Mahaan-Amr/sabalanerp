import { LogisticsLoadingStatus, Prisma } from '@prisma/client';

type Counts = Record<LogisticsLoadingStatus | 'ALL', number>;

const compact = (value: Prisma.Sql) => Prisma.sql`regexp_replace(
  translate(lower(${value}), '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩يىك', '01234567890123456789ییک'),
  '[[:space:]\u200c-\u200f-]', '', 'g')`;

// Use the same precedence as loadingDriverSnapshots. A revision and its queue
// turn share the frozen admission, so corrections cannot add duplicate rows.
function searchPredicate(search: string) {
  if (!search) return Prisma.empty;
  const needle = compact(Prisma.sql`${search}::text`);
  const contains = (field: Prisma.Sql) => Prisma.sql`strpos(${compact(field)}, q.term) > 0`;
  const matchesDriver = (driver: Prisma.Sql, plate: Prisma.Sql) => Prisma.sql`(
    ${contains(Prisma.sql`coalesce(nullif(trim(concat_ws(' ', ${driver}->>'firstName', ${driver}->>'lastName')), ''), 'بدون راننده')`)}
    OR (q.plate <> '' AND (
      strpos(replace(${compact(plate)}, 'ایران', ''), q.plate) > 0
      OR (q.plate ~ '^[0-9]+$' AND strpos(regexp_replace(${compact(plate)}, '[^0-9]', '', 'g'), q.plate) > 0)
    ))
  )`;
  const admitted = matchesDriver(Prisma.sql`t."admissionSnapshot"->'driver'`,
    Prisma.sql`coalesce(nullif(trim(t."admissionSnapshot"#>>'{plate,plate}'), ''), t."admissionSnapshot"#>>'{vehicle,plate}')`);
  const legacy = (snapshot: Prisma.Sql) => matchesDriver(snapshot, Prisma.sql`${snapshot}->>'vehiclePlate'`);
  return Prisma.sql`AND EXISTS (
    SELECT 1 FROM (SELECT ${needle} AS term, replace(${needle}, 'ایران', '') AS plate) q
    WHERE q.term <> '' AND (
      ${contains(Prisma.sql`l."loadingNumber"`)} OR ${contains(Prisma.sql`l.status::text`)}
      OR ${contains(Prisma.sql`CASE l.status WHEN 'DRAFT' THEN 'پیش‌نویس'
        WHEN 'FINALIZED' THEN 'نهایی‌شده' WHEN 'CANCELLED' THEN 'لغوشده' END`)}
      OR ${contains(Prisma.sql`concat_ws(' ', c."firstName", c."lastName")`)}
      OR ${contains(Prisma.sql`coalesce(nullif(p."projectName", ''), p.address)`)}
      OR EXISTS (SELECT FROM logistics_loading_lines ll JOIN sales_contracts sc ON sc.id = ll."sourceContractId"
        WHERE ll."loadingId" = l.id AND ${contains(Prisma.sql`sc."contractNumber"`)})
      OR CASE
        WHEN EXISTS (SELECT FROM logistics_allocation_revisions r WHERE r."loadingId" = l.id)
          THEN EXISTS (SELECT FROM logistics_allocation_revisions r JOIN guard_driver_queue_turns t ON t.id = r."queueTurnId"
            WHERE r."loadingId" = l.id AND ${admitted})
        WHEN EXISTS (SELECT FROM guard_driver_queue_turns t WHERE (t."loadingId" = l.id OR t.id = l."visitTurnId"))
          THEN EXISTS (SELECT FROM guard_driver_queue_turns t WHERE (t."loadingId" = l.id OR t.id = l."visitTurnId") AND ${admitted})
        WHEN EXISTS (SELECT FROM logistics_loading_driver_assignments a WHERE a."loadingId" = l.id)
          THEN EXISTS (SELECT FROM logistics_loading_driver_assignments a WHERE a."loadingId" = l.id AND ${legacy(Prisma.sql`a."driverSnapshot"`)})
        ELSE ${legacy(Prisma.sql`l."driverSnapshot"`)}
      END
    )
  )`;
}

export async function loadingPage(database: Prisma.TransactionClient, access: Prisma.Sql,
  input: { page?: number; status?: LogisticsLoadingStatus; projectId?: string; search: string }) {
  // Supported earlier browsers filter the latest 100 locally and omit page.
  const pageSize = input.page === undefined ? 100 : 40;
  const statusFilter = input.status ? Prisma.sql`AND status::text = ${input.status}` : Prisma.empty;
  const [result] = await database.$queryRaw<Array<Counts & { ids: string[]; hits: string[]; page: number; total: number }>>(Prisma.sql`
    WITH authorized AS (
      SELECT l.id, l.status, l."updatedAt", l."createdAt",
        EXISTS (SELECT FROM guard_driver_queue_turns t WHERE (t.id = l."visitTurnId" OR t."loadingId" = l.id)
          AND t.status IN ('RESERVED_FOR_LOADING','LOADING_FINALIZED') AND l.status <> 'CANCELLED'
          AND (t."admittedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tehran')::date < (now() AT TIME ZONE 'Asia/Tehran')::date) AS prior,
        CASE WHEN l."visitTurnId" IS NULL OR l.status = 'CANCELLED' THEN 'row:' || l.id ELSE 'turn:' || l."visitTurnId" END AS bucket,
        (TRUE ${searchPredicate(input.search)}) AS hit
      FROM logistics_loadings l
      ${input.search ? Prisma.sql`JOIN crm_customers c ON c.id = l."customerId"
        LEFT JOIN project_addresses p ON p.id = l."projectId"` : Prisma.empty}
      WHERE (${access})
      ${input.projectId ? Prisma.sql`AND l."projectId" = ${input.projectId}` : Prisma.empty}
    ), matching AS (
      SELECT bucket, bool_or(prior) AS carryover, max("updatedAt") AS latest FROM authorized WHERE hit ${statusFilter} GROUP BY bucket
    ), bounds AS (
      SELECT count(*)::int AS total,
        least(${input.page ?? 1}, greatest(1, ceil(count(*)::numeric / ${pageSize})))::int AS page FROM matching
    ), chosen AS (
      SELECT * FROM matching ORDER BY carryover DESC, latest DESC, bucket DESC LIMIT ${pageSize}
      OFFSET ((SELECT page FROM bounds) - 1) * ${pageSize}
    )
    SELECT bounds.*,
      (SELECT count(*)::int FROM authorized WHERE hit) AS "ALL",
      (SELECT count(*)::int FROM authorized WHERE hit AND status='DRAFT') AS "DRAFT",
      (SELECT count(*)::int FROM authorized WHERE hit AND status='FINALIZED') AS "FINALIZED",
      (SELECT count(*)::int FROM authorized WHERE hit AND status='CANCELLED') AS "CANCELLED",
      ARRAY(SELECT id FROM authorized JOIN chosen USING (bucket) WHERE hit) AS hits,
      ARRAY(SELECT id FROM authorized JOIN chosen USING (bucket) ORDER BY carryover DESC, latest DESC, bucket DESC, "createdAt",id) AS ids
    FROM bounds
  `);
  const { ids, hits, page, total, ...counts } = result;
  return { ids, hits, pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)), counts } };
}
