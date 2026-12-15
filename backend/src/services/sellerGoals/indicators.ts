import type { Prisma, PrismaClient } from '@prisma/client';
import { FEATURES } from '../../middleware/featureCatalog';
import { getEffectiveUserAccess } from '../effectiveAccessService';
import type { SalesReportAccess } from '../salesReportingService';
import { eligibleCommitmentSellers } from '../sellerCommitments/service';
import { CommitmentError } from '../sellerCommitments/types';
import { idInput, record, revisionInput } from './inputs';
import { goalTemplates, validateGoalFilters } from './metrics';

type Indicator = Prisma.SellerGoalIndicatorGetPayload<{ include: typeof indicatorDefinition }>;
const indicatorDefinition = { versions: { orderBy: { version: 'desc' }, take: 1 } } as const;

export const hasGoalManagement = (access: SalesReportAccess) => access.canManage
  && (access.canCompany || Boolean(access.departmentId));

export function requireGoalManagement(access: SalesReportAccess) {
  if (!hasGoalManagement(access)) throw new CommitmentError(403, 'به مدیریت تعهدهای فروش دسترسی ندارید.');
}

export const goalIndicatorScope = (access: SalesReportAccess): Prisma.SellerGoalIndicatorWhereInput =>
  access.canCompany ? {} : { OR: [{ departmentId: null }, { departmentId: access.departmentId ?? '__no_department__' }] };

export async function lockGoalIndicator(db: Prisma.TransactionClient, indicatorId: string) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['seller-goal-indicator', indicatorId])}, 0))`;
}

export async function findGoalIndicator(db: Prisma.TransactionClient, access: SalesReportAccess, id: string) {
  const indicator = await db.sellerGoalIndicator.findFirst({
    where: { id, ...goalIndicatorScope(access) },
    include: indicatorDefinition,
  });
  if (!indicator) throw new CommitmentError(404, 'شاخص فروش پیدا نشد.');
  return indicator;
}

function canChangeIndicator(access: SalesReportAccess, indicator: Indicator) {
  return hasGoalManagement(access) && !indicator.archivedAt
    && (access.canCompany || indicator.departmentId === access.departmentId);
}

function publicIndicator(access: SalesReportAccess, indicator: Indicator) {
  const { label, templateKey, filters, unit, direction } = indicator.versions[0];
  return {
    id: indicator.id, departmentId: indicator.departmentId, label, templateKey, filters, unit, direction, version: indicator.version,
    archived: indicator.archivedAt !== null, editable: canChangeIndicator(access, indicator),
  };
}

export function validatedMetric(templateKey: unknown, filters: unknown) {
  const template = goalTemplates.find(row => row.key === templateKey);
  if (!template) throw new CommitmentError(400, 'مبنای سنجش معتبری انتخاب کنید.');
  return { template, filters: validateGoalFilters(template.key, filters) };
}

export async function requireMetricProduct(db: Prisma.TransactionClient, access: SalesReportAccess, filters: Record<string, string>) {
  if (!filters.productId) return;
  const permissions = await getEffectiveUserAccess(db, { userId: access.userId, userRole: access.role });
  if (permissions.disabledFeatures?.includes(FEATURES.SALES_PRODUCTS_VIEW) ||
      !permissions.features.some(feature => feature.feature === FEATURES.SALES_PRODUCTS_VIEW &&
        ['view', 'edit', 'admin'].includes(feature.permission)))
    throw new CommitmentError(403, 'به فهرست محصولات فروش دسترسی ندارید.');
  if (!await db.product.findUnique({ where: { id: filters.productId }, select: { id: true } }))
    throw new CommitmentError(400, 'محصول انتخاب‌شده پیدا نشد.');
}

async function definitionInput(db: Prisma.TransactionClient, input: Record<string, unknown>, access: SalesReportAccess) {
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  if (!label || label.length > 120 || /[\u0000-\u001f]/.test(label))
    throw new CommitmentError(400, 'عنوان شاخص را بررسی کنید.');
  const { template, filters } = validatedMetric(input.templateKey, input.filters);
  await requireMetricProduct(db, access, filters);
  return { label, templateKey: template.key, filters, actorId: access.userId, unit: template.unit, direction: template.direction };
}

export async function readGoalCatalog(database: PrismaClient, access: SalesReportAccess) {
  if (!hasGoalManagement(access)) return { canManage: false, templates: [], indicators: [], sellers: [] };
  return database.$transaction(async db => {
    const sellers = await eligibleCommitmentSellers(db, access, { requireDepartmentMembership: true, includeDepartment: true });
    const rows = await db.sellerGoalIndicator.findMany({
      where: goalIndicatorScope(access), include: indicatorDefinition, orderBy: { id: 'asc' },
    });
    const indicators = rows.map(row => publicIndicator(access, row));
    indicators.sort((first, second) => first.label.localeCompare(second.label, 'fa'));
    return { canManage: true, templates: goalTemplates, indicators, sellers };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function createGoalIndicator(database: PrismaClient, access: SalesReportAccess, input: unknown) {
  requireGoalManagement(access);
  const command = record(input, ['label', 'templateKey', 'filters']);
  return database.$transaction(async db => {
    const definition = await definitionInput(db, command, access);
    const indicator = await db.sellerGoalIndicator.create({
      data: {
        departmentId: access.canCompany ? null : access.departmentId,
        versions: { create: { version: 1, ...definition } },
      },
      include: indicatorDefinition,
    });
    return publicIndicator(access, indicator);
  });
}

export async function changeGoalIndicator(database: PrismaClient, access: SalesReportAccess, value: string,
  input: unknown, archive: boolean) {
  requireGoalManagement(access);
  const id = idInput(value);
  const command = record(input, archive ? ['expectedVersion'] : ['expectedVersion', 'label', 'templateKey', 'filters']);
  const expectedVersion = revisionInput(command.expectedVersion);
  return database.$transaction(async db => {
    await lockGoalIndicator(db, id);
    const indicator = await findGoalIndicator(db, access, id);
    if (!access.canCompany && indicator.departmentId !== access.departmentId)
      throw new CommitmentError(403, 'به تغییر این شاخص دسترسی ندارید.');
    if (indicator.archivedAt || indicator.version !== expectedVersion)
      throw new CommitmentError(409, 'تعریف شاخص تغییر کرده است. شاخص را دوباره بررسی کنید.');
    const data = archive
      ? { archivedAt: new Date(), archivedById: access.userId }
      : { version: expectedVersion + 1, versions: { create: {
        version: expectedVersion + 1, ...await definitionInput(db, command, access),
      } } };
    const changed = await db.sellerGoalIndicator.update({ where: { id }, data, include: indicatorDefinition });
    return publicIndicator(access, changed);
  });
}
