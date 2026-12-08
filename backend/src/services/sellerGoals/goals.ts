import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { SalesReportAccess } from '../salesReportingService';
import { CommitmentDecimal } from '../sellerCommitments/money';
import { eligibleCommitmentSellers } from '../sellerCommitments/service';
import { CommitmentError } from '../sellerCommitments/types';
import { findGoalIndicator, goalIndicatorScope, hasGoalManagement, lockGoalIndicator, requireGoalManagement, requireMetricProduct, validatedMetric } from './indicators';
import { evidenceRange, goalDates, goalTarget, idInput, isoDay, queryFlag, queryInt, record, requireOpenPeriod, revisionInput, tehranToday } from './inputs';
import { evaluateGoalMetric, validateGoalFilters } from './metrics';

const personName = { firstName: true, lastName: true };
const goalRelations = {
  seller: { select: personName },
  definition: { include: { indicator: { select: { departmentId: true } } } },
  revisions: { orderBy: { version: 'desc' }, take: 1 },
} as const;
type GoalRow = Prisma.SellerGoalGetPayload<{ include: typeof goalRelations }>;
type GoalMetricResult = Awaited<ReturnType<typeof evaluateGoalMetric>>;
const readOptions = { isolationLevel: 'RepeatableRead', timeout: 30000 } as const;

const personDisplayName = ({ firstName, lastName }: { firstName: string; lastName: string }) =>
  [firstName, lastName].filter(Boolean).join(' ');

const missingGoal = () => new CommitmentError(404, 'تعهد فروش پیدا نشد.');
const sellerForbidden = () => new CommitmentError(403, 'به تعهدهای این فروشنده دسترسی ندارید.');
const goalConflict = () => new CommitmentError(409, 'تعهد فروش تغییر کرده است. مقدار فعلی را دوباره بررسی کنید.');

function scopeGoals(access: SalesReportAccess, personal = false): Prisma.SellerGoalWhereInput {
  if (personal || !hasGoalManagement(access)) return { sellerId: access.userId };
  if (access.canCompany) return {};
  return {
    seller: { departmentId: access.departmentId },
    definition: { indicator: goalIndicatorScope(access) },
  };
}

function displayGoal(row: GoalRow, access: SalesReportAccess, actual: string | null, today: Date, ownedScope: boolean) {
  const { label, unit, direction, templateKey } = row.definition;
  const target = new CommitmentDecimal(row.revisions[0].target);
  const measured = actual === null ? null : new CommitmentDecimal(actual);
  const atMost = direction === 'AT_MOST';
  let percentage: number | null = null;
  let remaining: string | null = null;
  if (measured !== null) {
    if (atMost) {
      percentage = measured.lte(target) ? 100 : target.times(100).div(measured).toDecimalPlaces(2).toNumber();
      remaining = CommitmentDecimal.max(0, measured.minus(target)).toFixed();
    } else {
      percentage = measured.times(100).div(target).toDecimalPlaces(2).toNumber();
      remaining = CommitmentDecimal.max(0, target.minus(measured)).toFixed();
    }
    if (!Number.isFinite(percentage)) percentage = null;
  }
  const archived = row.archivedAt !== null;
  return {
    id: row.id, sellerId: row.sellerId, sellerName: personDisplayName(row.seller), indicatorId: row.indicatorId,
    indicatorVersion: row.indicatorVersion, label, unit, direction, templateKey, startsOn: isoDay(row.startsOn), endsOn: isoDay(row.endsOn),
    version: row.version, target: target.toFixed(), actual, percentage, remaining, archived,
    editable: ownedScope && hasGoalManagement(access) && !archived && row.endsOn >= today,
  };
}

async function measure(database: PrismaClient, access: SalesReportAccess, row: GoalRow): Promise<GoalMetricResult> {
  const { templateKey, filters } = row.definition;
  try {
    const storedFilters = validateGoalFilters(templateKey, filters);
    const range = evidenceRange(row.startsOn, row.endsOn);
    return await database.$transaction(db => evaluateGoalMetric(templateKey, storedFilters, {
      db, access, sellerId: row.sellerId, ...range,
    }), readOptions);
  } catch (error) {
    console.error('Seller goal evidence unavailable', { goalId: row.id, error });
    return { actual: null, evidence: [] };
  }
}

export async function listSellerGoals(database: PrismaClient, access: SalesReportAccess, query: Record<string, unknown>) {
  const personal = queryFlag(query.personal);
  const active = queryFlag(query.active);
  const includeArchived = queryFlag(query.includeArchived);
  const today = tehranToday();
  const period = query.startsOn === undefined && query.endsOn === undefined ? {} : goalDates(query.startsOn, query.endsOn);
  const indicatorId = query.indicatorId === undefined ? undefined : idInput(query.indicatorId);
  const indicatorVersion = query.indicatorVersion === undefined ? undefined : queryInt(query.indicatorVersion);
  const sellerId = query.sellerId === undefined ? undefined : idInput(query.sellerId);
  const requestedPage = query.page === undefined ? 1 : queryInt(query.page);
  const pageSize = query.pageSize === undefined ? 12 : Math.min(queryInt(query.pageSize), 100);
  const where: Prisma.SellerGoalWhereInput = {
    AND: [
      scopeGoals(access, personal), period, { indicatorId, indicatorVersion, sellerId },
      active ? { archivedAt: null, startsOn: { lte: today }, endsOn: { gte: today } }
        : includeArchived ? {} : { archivedAt: null },
    ],
  };
  const { rows, page, pages } = await database.$transaction(async db => {
    const count = await db.sellerGoal.count({ where });
    const pages = Math.max(1, Math.ceil(count / pageSize));
    const page = Math.min(requestedPage, pages);
    const rows = await db.sellerGoal.findMany({
      where, skip: (page - 1) * pageSize, take: pageSize, include: goalRelations,
      orderBy: [{ startsOn: 'desc' }, { endsOn: 'asc' }, { sellerId: 'asc' }, { id: 'asc' }],
    });
    return { rows, page, pages };
  }, readOptions);
  const measurements = new Map<string, Promise<GoalMetricResult>>();
  function cachedMeasure(row: GoalRow) {
    const { templateKey, filters } = row.definition;
    const key = JSON.stringify([row.sellerId, isoDay(row.startsOn), isoDay(row.endsOn), templateKey, filters]);
    const cached = measurements.get(key);
    if (cached) return cached;
    const result = measure(database, access, row);
    measurements.set(key, result);
    return result;
  }
  const goals: Array<ReturnType<typeof displayGoal>> = [];
  for (let index = 0; index < rows.length; index += 4) {
    const group = await Promise.all(rows.slice(index, index + 4).map(async row => {
      const { actual } = await cachedMeasure(row);
      const departmentId = row.definition.indicator.departmentId;
      const ownedScope = !personal || access.canCompany || departmentId === null || departmentId === access.departmentId;
      return displayGoal(row, access, actual, today, ownedScope);
    }));
    goals.push(...group);
  }
  return { goals, page, pages };
}

export async function readSellerGoal(database: PrismaClient, access: SalesReportAccess, id: string) {
  const { row, history, ownedScope } = await database.$transaction(async db => {
    const row = await db.sellerGoal.findFirst({
      where: { id: idInput(id), OR: [scopeGoals(access), { sellerId: access.userId }] },
      include: goalRelations,
    });
    if (!row) throw missingGoal();
    const ownedScope = row.sellerId !== access.userId || access.canCompany
      || row.definition.indicator.departmentId === null || row.definition.indicator.departmentId === access.departmentId;
    const history = await db.sellerGoalRevision.findMany({
      where: { goalId: row.id }, orderBy: { version: 'desc' },
      include: { actor: { select: personName } },
    });
    return { row, history, ownedScope };
  }, readOptions);
  const { actual, evidence } = await measure(database, access, row);
  return {
    goal: displayGoal(row, access, actual, tehranToday(), ownedScope),
    evidence,
    history: history.map(({ target, actor, version, createdAt, archived }) => ({
      target: target.toFixed(), actorName: personDisplayName(actor), version, createdAt, archived,
    })),
  };
}

export async function assignSellerGoals(database: PrismaClient, access: SalesReportAccess, input: unknown) {
  requireGoalManagement(access);
  const command = record(input, ['indicatorId', 'expectedIndicatorVersion', 'startsOn', 'endsOn', 'targets']);
  const indicatorId = idInput(command.indicatorId);
  const expectedIndicatorVersion = command.expectedIndicatorVersion === undefined
    ? undefined : revisionInput(command.expectedIndicatorVersion);
  const period = goalDates(command.startsOn, command.endsOn);
  if (!Array.isArray(command.targets) || !command.targets.length || command.targets.length > 100)
    throw new CommitmentError(400, 'بین یک تا صد فروشنده انتخاب کنید.');
  const targets = command.targets.map(entry => {
    const row = record(entry, ['sellerId', 'target']);
    return { sellerId: idInput(row.sellerId), value: row.target };
  });
  const sellerIds = targets.map(row => row.sellerId);
  if (new Set(sellerIds).size !== targets.length)
    throw new CommitmentError(400, 'برای هر فروشنده فقط یک مقدار هدف وارد کنید.');
  try {
    return await database.$transaction(async db => {
      await lockGoalIndicator(db, indicatorId);
      requireOpenPeriod(period.endsOn);
      const indicator = await findGoalIndicator(db, access, indicatorId);
      if (indicator.archivedAt) throw new CommitmentError(409, 'شاخص فروش بایگانی شده است.');
      if (expectedIndicatorVersion !== undefined && expectedIndicatorVersion !== indicator.version)
        throw new CommitmentError(409, 'تعریف شاخص تغییر کرده است. شاخص را دوباره بررسی کنید.');
      const sellerScope = indicator.departmentId && access.canCompany
        ? { ...access, canCompany: false, departmentId: indicator.departmentId }
        : access;
      const allowed = await eligibleCommitmentSellers(db, sellerScope, { requireDepartmentMembership: true, sellerIds });
      const eligible = new Set(allowed.map(row => row.id));
      if (sellerIds.some(sellerId => !eligible.has(sellerId))) throw sellerForbidden();
      const { unit, direction, templateKey } = indicator.versions[0];
      const rows = targets.map(({ sellerId, value }) => ({
        id: randomUUID(), sellerId, indicatorId, indicatorVersion: indicator.version, ...period,
        target: goalTarget(value, unit, direction, templateKey),
      }));
      await db.sellerGoal.createMany({ data: rows.map(({ target, ...row }) => row) });
      await db.sellerGoalRevision.createMany({ data: rows.map(({ id, target }) => ({
        goalId: id, target, version: 1, actorId: access.userId,
      })) });
      return { goals: rows.map(({ id }) => ({ id })) };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      throw new CommitmentError(409, 'برای این فروشنده، شاخص و بازه قبلاً تعهد ثبت شده است.');
    throw error;
  }
}

export async function changeSellerGoal(database: PrismaClient, access: SalesReportAccess, value: string, input: unknown, archive: boolean) {
  requireGoalManagement(access);
  const id = idInput(value);
  const command = record(input, archive ? ['expectedVersion'] : ['target', 'expectedVersion']);
  const expectedVersion = revisionInput(command.expectedVersion);
  const changed = await database.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['seller-goal', id])}, 0))`;
    const goal = await db.sellerGoal.findFirst({ where: { id, ...scopeGoals(access) }, include: goalRelations });
    if (!goal) throw missingGoal();
    requireOpenPeriod(goal.endsOn);
    if (goal.archivedAt || goal.version !== expectedVersion) throw goalConflict();
    const target = archive
      ? goal.revisions[0].target
      : goalTarget(command.target, goal.definition.unit, goal.definition.direction, goal.definition.templateKey);
    const version = expectedVersion + 1;
    return db.sellerGoal.update({
      where: { id },
      data: {
        version, archivedAt: archive ? new Date() : undefined,
        revisions: { create: { version, target, archived: archive, actorId: access.userId } },
      },
      include: goalRelations,
    });
  });
  if (archive) return { id, archived: true };
  const { actual } = await measure(database, access, changed);
  return displayGoal(changed, access, actual, tehranToday(), true);
}

export async function previewSellerGoal(database: PrismaClient, access: SalesReportAccess, input: unknown) {
  requireGoalManagement(access);
  const { sellerId, templateKey, filters, startsOn, endsOn } = record(input, ['sellerId', 'templateKey', 'filters', 'startsOn', 'endsOn']);
  const selectedSellerId = idInput(sellerId);
  const definition = validatedMetric(templateKey, filters);
  const period = goalDates(startsOn, endsOn);
  const range = evidenceRange(period.startsOn, period.endsOn);
  try {
    return await database.$transaction(async db => {
      const sellers = await eligibleCommitmentSellers(db, access, {
        requireDepartmentMembership: true, sellerIds: [selectedSellerId],
      });
      if (!sellers.length) throw sellerForbidden();
      await requireMetricProduct(db, access, definition.filters);
      return evaluateGoalMetric(definition.template.key, definition.filters, {
        db, access, sellerId: selectedSellerId, ...range,
      });
    }, readOptions);
  } catch (error) {
    if (error instanceof CommitmentError) throw error;
    console.error('Seller goal preview evidence unavailable', error);
    return { actual: null, evidence: [] };
  }
}
