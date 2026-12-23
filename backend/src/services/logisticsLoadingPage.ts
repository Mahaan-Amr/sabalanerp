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
      OR CASE
        WHEN EXISTS (SELECT FROM logistics_allocation_revisions r WHERE r."loadingId" = l.id)
          THEN EXISTS (SELECT FROM logistics_allocation_revisions r JOIN guard_driver_queue_turns t ON t.id = r."queueTurnId"
            WHERE r."loadingId" = l.id AND ${admitted})
        WHEN EXISTS (SELECT FROM guard_driver_queue_turns t WHERE t."loadingId" = l.id)
          THEN EXISTS (SELECT FROM guard_driver_queue_turns t WHERE t."loadingId" = l.id AND ${admitted})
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
  const status = input.status ?? 'ALL';
  const totalColumn = {
    ALL: Prisma.sql`"ALL"`, DRAFT: Prisma.sql`"DRAFT"`,
    FINALIZED: Prisma.sql`"FINALIZED"`, CANCELLED: Prisma.sql`"CANCELLED"`,
  }[status];
  const statusFilter = input.status ? Prisma.sql`WHERE status::text = ${input.status}` : Prisma.empty;
  const [result] = await database.$queryRaw<Array<Counts & { ids: string[]; page: number }>>(Prisma.sql`
    WITH matches AS (
      SELECT l.id, l.status, l."updatedAt" FROM logistics_loadings l
      ${input.search ? Prisma.sql`JOIN crm_customers c ON c.id = l."customerId"
        LEFT JOIN project_addresses p ON p.id = l."projectId"` : Prisma.empty}
      WHERE (${access})
      ${input.projectId ? Prisma.sql`AND l."projectId" = ${input.projectId}` : Prisma.empty}
      ${searchPredicate(input.search)}
    ), counts AS (
      SELECT count(*)::int AS "ALL",
        (count(*) FILTER (WHERE status = 'DRAFT'))::int AS "DRAFT",
        (count(*) FILTER (WHERE status = 'FINALIZED'))::int AS "FINALIZED",
        (count(*) FILTER (WHERE status = 'CANCELLED'))::int AS "CANCELLED"
      FROM matches
    ), bounds AS (
      SELECT *, least(${input.page ?? 1}, greatest(1, ceil(${totalColumn}::numeric / ${pageSize})))::int AS page
      FROM counts
    )
    SELECT bounds.*, ARRAY(
      SELECT id FROM matches ${statusFilter}
      ORDER BY "updatedAt" DESC, id DESC LIMIT ${pageSize} OFFSET (bounds.page - 1) * ${pageSize}
    ) AS ids FROM bounds
  `);
  const { ids, page, ...counts } = result;
  const total = counts[status];
  return { ids, pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)), counts } };
}
