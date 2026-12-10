import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { SalesReportAccess } from '../salesReportingService';
import { tehranCivilDateKey } from '../tehranBusinessCalendar';
import { CommitmentDecimal } from '../sellerCommitments/money';
import { commitmentMonth } from '../sellerCommitments/month';
import { eligibleCommitmentSellers, provider, targetAmount } from '../sellerCommitments/service';
import { CommitmentError } from '../sellerCommitments/types';
import { findGoalIndicator, hasGoalManagement, lockGoalIndicator, requireGoalManagement } from './indicators';
import { evidenceRange, goalDates, goalTarget, idInput, isoDay, queryFlag, queryInt, record, requireOpenPeriod,
  revisionInput, tehranToday } from './inputs';
import { evaluateTeamGoalMetric, type GoalMetricDirection, type GoalMetricUnit } from './metrics';

const nameFields = {firstName: true, lastName: true} as const;
const revisions = {orderBy: {version: 'desc'}, include: {actor: {select: nameFields}}} as const;
const relations = {
  definition: true,
  members: {include: {seller: {select: nameFields}}, orderBy: {sellerId: 'asc'}},
  revisions: {...revisions, take: 1},
} as const;
type TeamGoal = Prisma.SalesTeamGoalGetPayload<{include: typeof relations}>;
type DraftPortion = {sellerId: string; target: unknown};
type Definition = {label: string; unit: GoalMetricUnit; direction: GoalMetricDirection; templateKey: string};
const missingGoal = () => new CommitmentError(404, 'هدف تیمی پیدا نشد.');
const goalConflict = () => new CommitmentError(409, 'هدف تیمی تغییر کرده است. دوباره بارگذاری کنید.');
const fullName = (person: {firstName: string; lastName: string}) => [person.firstName, person.lastName].filter(Boolean).join(' ');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const readOptions = {isolationLevel: 'RepeatableRead', timeout: 30000} as const;

function managerScope(access: SalesReportAccess): Prisma.SalesTeamGoalWhereInput {
  return access.canCompany ? {} : {departmentId: access.departmentId ?? '__no_department__'};
}

function readScope(access: SalesReportAccess, personal: boolean): Prisma.SalesTeamGoalWhereInput {
  const member = {members: {some: {sellerId: access.userId}}};
  return personal || !hasGoalManagement(access) ? member : {OR: [managerScope(access), member]};
}

function canManageGoal(access: SalesReportAccess, goal: TeamGoal) {
  return hasGoalManagement(access) && (access.canCompany || goal.departmentId === access.departmentId);
}

function monthlyDefinition(metric: unknown): Definition {
  const {label, metric: templateKey} = provider(metric);
  return {label, templateKey, unit: 'TOMAN', direction: 'AT_LEAST'};
}

function goalDefinition(goal: TeamGoal): Definition {
  return goal.definition ? {
    label: goal.definition.label, templateKey: goal.definition.templateKey,
    unit: goal.definition.unit as GoalMetricUnit, direction: goal.definition.direction as GoalMetricDirection,
  } : monthlyDefinition(goal.monthlyMetric);
}

function draftPortions(input: unknown, min: number): DraftPortion[] {
  if (!Array.isArray(input) || input.length < min || input.length > 100)
    throw new CommitmentError(400, 'بین ۲ تا ۱۰۰ فروشنده انتخاب کنید.');
  const entries = input.map(item => {
    const row = record(item, ['sellerId', 'target']);
    return {sellerId: idInput(row.sellerId), target: row.target ?? null};
  }).sort((a, b) => a.sellerId.localeCompare(b.sellerId));
  if (new Set(entries.map(row => row.sellerId)).size !== entries.length)
    throw new CommitmentError(400, 'هر فروشنده را فقط یک بار انتخاب کنید.');
  return entries;
}

function targets(input: unknown, members: DraftPortion[], definition: Definition, isMonthly: boolean) {
  const parse = (value: unknown) => isMonthly ? targetAmount(value) :
    goalTarget(value, definition.unit, definition.direction, definition.templateKey);
  const target = parse(input);
  const portions = Object.fromEntries(members.filter(member => member.target !== null)
    .map(member => [member.sellerId, parse(member.target)]));
  const assigned = Object.values(portions).reduce((sum, value) => sum.plus(value), new CommitmentDecimal(0));
  if (definition.unit !== 'PERCENT' && assigned.gt(target))
    throw new CommitmentError(400, 'مجموع هدف‌های فردی نباید از هدف تیم بیشتر باشد.');
  return {target, portions};
}

export async function createTeamGoal(database: PrismaClient, access: SalesReportAccess, input: unknown) {
  requireGoalManagement(access);
  const command = record(input, ['requestId', 'name', 'month', 'metric', 'startsOn', 'endsOn', 'indicatorId',
    'expectedIndicatorVersion', 'target', 'members']);
  const name = typeof command.name === 'string' ? command.name.trim() : '';
  if (!name || name.length > 120 || /[\u0000-\u001f]/.test(name))
    throw new CommitmentError(400, 'عنوان هدف تیمی را بررسی کنید.');
  const requestId = idInput(command.requestId);
  const id = hash([access.userId, requestId]);
  const members = draftPortions(command.members, 2);
  const sellerIds = members.map(row => row.sellerId);
  const month = command.month === undefined ? null : commitmentMonth(command.month);
  const indicatorId = month ? null : idInput(command.indicatorId);
  const indicatorVersion = indicatorId ? revisionInput(command.expectedIndicatorVersion) : null;
  const monthlyMetric = month ? provider(command.metric).metric : null;
  const period = month ? goalDates(tehranCivilDateKey(month.start), tehranCivilDateKey(new Date(month.end.getTime() - 1)))
    : goalDates(command.startsOn, command.endsOn);
  const requestHash = hash([name, month?.key, monthlyMetric, indicatorId, indicatorVersion, isoDay(period.startsOn),
    isoDay(period.endsOn), command.target, members]);

  return database.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'sales-team-goal:' + id}, 0))`;
    const prior = await db.salesTeamGoal.findFirst({where: {id, ...managerScope(access)}, select: {requestHash: true}});
    if (prior) {
      if (prior.requestHash !== requestHash) throw goalConflict();
      return {id};
    }
    requireOpenPeriod(period.endsOn);
    if (indicatorId) await lockGoalIndicator(db, indicatorId);
    const indicator = indicatorId ? await findGoalIndicator(db, access, indicatorId) : null;
    if (indicator && (indicator.archivedAt || indicator.version !== indicatorVersion))
      throw new CommitmentError(409, 'تعریف شاخص تغییر کرده است. شاخص را دوباره بررسی کنید.');
    const departmentId = indicator?.departmentId ?? (access.canCompany ? null : access.departmentId!);
    const scoped = departmentId ? {...access, canCompany: false, departmentId} : access;
    const eligible = await eligibleCommitmentSellers(db, scoped, {sellerIds, requireDepartmentMembership: !month});
    if (eligible.length !== sellerIds.length) throw new CommitmentError(403, 'به تعیین هدف برای همه فروشندگان انتخاب‌شده دسترسی ندارید.');
    const definition = (indicator?.versions[0] as Definition | undefined) ?? monthlyDefinition(monthlyMetric);
    await db.salesTeamGoal.create({
      data: {id, name, createdById: access.userId, requestHash, departmentId,
        month: month?.key, monthlyMetric, indicatorId, indicatorVersion, ...period,
        members: {create: sellerIds.map(sellerId => ({sellerId}))},
        revisions: {create: {version: 1, actorId: access.userId, ...targets(command.target, members, definition, Boolean(month))}},
      },
    });
    return {id};
  });
}

export async function changeTeamGoal(database: PrismaClient, access: SalesReportAccess, value: string, input: unknown, archive: boolean) {
  requireGoalManagement(access);
  const id = idInput(value);
  const command = record(input, archive ? ['expectedVersion'] : ['expectedVersion', 'target', 'members']);
  const expectedVersion = revisionInput(command.expectedVersion);
  return database.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'sales-team-goal:' + id}, 0))`;
    const goal = await db.salesTeamGoal.findFirst({where: {id, ...managerScope(access)}, include: relations});
    if (!goal) throw missingGoal();
    requireOpenPeriod(goal.endsOn);
    if (goal.version !== expectedVersion || goal.archivedAt) throw goalConflict();
    const members = archive ? [] : draftPortions(command.members, 2);
    if (!archive && (members.length !== goal.members.length ||
      members.some(member => !goal.members.some(row => row.sellerId === member.sellerId))))
      throw new CommitmentError(400, 'فهرست اعضای هدف تیمی ثابت است.');
    const previous = goal.revisions[0];
    const amounts = archive ? {target: previous.target, portions: record(previous.portions) as Prisma.InputJsonObject}
      : targets(command.target, members, goalDefinition(goal), Boolean(goal.month));
    const version = expectedVersion + 1;
    await db.salesTeamGoal.update({where: {id}, data: {version, archivedAt: archive ? new Date() : undefined,
      revisions: {create: {version, archived: archive, actorId: access.userId, ...amounts}},
    }});
    return {id, version};
  });
}

function progress(actual: string | null, target: string | null, direction: GoalMetricDirection) {
  if (actual === null || target === null) return {percentage: null, remaining: null};
  const measured = new CommitmentDecimal(actual);
  const expected = new CommitmentDecimal(target);
  const atMost = direction === 'AT_MOST';
  return {
    percentage: atMost && measured.lte(expected) ? 100 :
      (atMost ? expected.div(measured) : measured.div(expected)).times(100).toDecimalPlaces(2).toNumber(),
    remaining: CommitmentDecimal.max(0, atMost ? measured.minus(expected) : expected.minus(measured)).toFixed(),
  };
}

function revisionPortion(portions: Prisma.JsonValue, sellerId: string) {
  const values = record(portions);
  return Object.prototype.hasOwnProperty.call(values, sellerId) && typeof values[sellerId] === 'string' ? values[sellerId] : null;
}

async function summarize(db: Prisma.TransactionClient, access: SalesReportAccess, goal: TeamGoal, personal: boolean) {
  const definition = goalDefinition(goal);
  const sellerIds = goal.members.map(row => row.sellerId);
  const evidenceAccess = {teamDepartmentId: goal.departmentId, teamSellerIds: new Set(sellerIds)};
  let actual: string | null = null;
  let actuals = new Map<string, string | null>();
  let additive = Boolean(goal.month);
  if (goal.month) {
    const month = commitmentMonth(goal.month);
    const metric = provider(goal.monthlyMetric);
    const batch = metric.batch ? await metric.batch({db, month, sellerIds, access: evidenceAccess}) : null;
    let total = new CommitmentDecimal(0);
    for (const sellerId of sellerIds) {
      const evidence = batch?.get(sellerId) ?? await metric.evidence({db, month, sellerId, access: evidenceAccess});
      const value = evidence.reduce((sum, row) => sum.plus(row.amountToman), new CommitmentDecimal(0));
      actuals.set(sellerId, value.toFixed());
      total = total.plus(value);
    }
    actual = total.toFixed();
  } else if (goal.definition) {
    ({actual, actuals, additive} = await evaluateTeamGoalMetric(definition.templateKey, goal.definition.filters,
      {db, access: evidenceAccess, ...evidenceRange(goal.startsOn, goal.endsOn)}, sellerIds));
  }
  const manager = !personal && canManageGoal(access, goal);
  const revision = goal.revisions[0];
  const target = revision.target.toFixed();
  const members = goal.members.filter(row => manager || row.sellerId === access.userId).map(row => {
    const contributed = actuals.get(row.sellerId) ?? null;
    const target = revisionPortion(revision.portions, row.sellerId);
    const share = additive && actual !== null && contributed !== null && new CommitmentDecimal(actual).gt(0)
      ? new CommitmentDecimal(contributed).times(100).div(actual).toDecimalPlaces(2).toNumber() : null;
    return {sellerId: row.sellerId, sellerName: fullName(row.seller), actual: contributed, target, share,
      ...progress(contributed, target, definition.direction)};
  }).sort((a, b) => a.sellerName.localeCompare(b.sellerName, 'fa'));
  return {id: goal.id, name: goal.name, ...definition, target, actual, ...progress(actual, target, definition.direction),
    month: goal.month, startsOn: isoDay(goal.startsOn), endsOn: isoDay(goal.endsOn), version: goal.version,
    archived: goal.archivedAt !== null, editable: manager && !goal.archivedAt && goal.endsOn >= tehranToday(), members};
}

export async function listTeamGoals(database: PrismaClient, access: SalesReportAccess, query: Record<string, unknown>) {
  const personal = queryFlag(query.personal);
  const active = queryFlag(query.active);
  const includeArchived = queryFlag(query.includeArchived);
  const month = active ? undefined : query.kind === 'ranged' ? null : commitmentMonth(query.month).key;
  const today = tehranToday();
  const page = query.page === undefined ? 1 : queryInt(query.page);
  const size = active ? 12 : 6;
  const where: Prisma.SalesTeamGoalWhereInput = {
    AND: [readScope(access, personal), {month}, active ? {startsOn: {lte: today}, endsOn: {gte: today}, archivedAt: null}
      : includeArchived ? {} : {archivedAt: null}],
  };
  const result = await database.$transaction(async db => {
    const pages = Math.max(1, Math.ceil(await db.salesTeamGoal.count({where}) / size));
    const currentPage = Math.min(page, pages);
    const rows = await db.salesTeamGoal.findMany({where, include: relations, take: size, skip: (currentPage - 1) * size,
      orderBy: [{startsOn: 'desc'}, {id: 'asc'}]});
    return {rows, page: currentPage, pages};
  }, readOptions);
  const goals: Array<Awaited<ReturnType<typeof summarize>>> = [];
  for (const row of result.rows) {
    goals.push(await database.$transaction(db => summarize(db, access, row, personal), readOptions));
  }
  return {goals, page: result.page, pages: result.pages};
}

export async function readTeamGoalHistory(database: PrismaClient, access: SalesReportAccess, value: string) {
  const goal = await database.salesTeamGoal.findFirst({where: {id: idInput(value), ...readScope(access, false)},
    include: {...relations, revisions}});
  if (!goal) throw missingGoal();
  const manager = canManageGoal(access, goal);
  return goal.revisions.map(revision => ({
    version: revision.version, target: revision.target.toFixed(), archived: revision.archived,
    createdAt: revision.createdAt, actorName: manager ? fullName(revision.actor) : null,
    members: goal.members.filter(row => manager || row.sellerId === access.userId).map(row => ({
      sellerId: row.sellerId, sellerName: fullName(row.seller), target: revisionPortion(revision.portions, row.sellerId),
    })),
  }));
}
