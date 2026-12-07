import { Prisma, UserRole, type PrismaClient } from '@prisma/client';
import { salesReportSellerWhere, type SalesReportAccess } from '../salesReportingService';
import { visibleEvidence } from './detailAccess';
import { CommitmentDecimal } from './money';
import { commitmentMonth } from './month';
import { commitmentProviders } from './providers';
import { CommitmentError, type CommitmentEvidence, type CommitmentEvidenceContext } from './types';

type Query = { month?: unknown; sellerId?: unknown; metric?: unknown };
type TargetCommand = Query & {targetToman?: unknown; expectedRevision?: unknown; requestId?: unknown};

export async function eligibleCommitmentSellers(db: Prisma.TransactionClient, access: SalesReportAccess,
  options: { requireDepartmentMembership?: boolean; sellerIds?: string[]; includeDepartment?: boolean } = {}) {
  if (!access.canManage) return [];
  const departmentId = access.canCompany ? null : access.departmentId || '__no_department__';
  const sellerScope = options.requireDepartmentMembership && departmentId
    ? {isActive: true, erasedAt: null, departmentId}
    : salesReportSellerWhere(departmentId);
  const now = new Date();
  const valid = {workspace: 'sales', isActive: true, OR: [{expiresAt: null}, {expiresAt: {gt: now}}]};
  const levels = ['view', 'edit', 'admin'];
  const roles = await db.roleWorkspacePermission.findMany({
    where: {workspace: 'sales', isActive: true, permissionLevel: {in: levels}}, select: {role: true},
  });
  const allowedRoles = Object.values(UserRole).filter(role => roles.some(grant => grant.role === role));
  return db.user.findMany({
    where: {id: options.sellerIds ? {in: options.sellerIds} : undefined, AND: [sellerScope, {OR: [
      {role: 'ADMIN'}, {workspacePermissions: {some: {...valid, permissionLevel: {in: levels}}}},
      {role: {in: allowedRoles}, workspacePermissions: {none: valid}},
    ]}]},
    select: {id: true, firstName: true, lastName: true, username: true, departmentId: options.includeDepartment ?? false},
    orderBy: [{firstName: 'asc'}, {lastName: 'asc'}, {id: 'asc'}],
  });
}

async function scope(db: Prisma.TransactionClient, access: SalesReportAccess, query: Query) {
  const month = commitmentMonth(query.month);
  const sellers = await eligibleCommitmentSellers(db, access);
  const defaultSeller = sellers.find(row => row.id === access.userId) ?? sellers[0];
  const sellerId = query.sellerId ?? defaultSeller?.id ?? access.userId;
  if (typeof sellerId !== 'string' || (access.canManage
    ? query.sellerId !== undefined && !sellers.some(row => row.id === sellerId)
    : sellerId !== access.userId))
    throw new CommitmentError(403, 'به تعهدهای این فروشنده دسترسی ندارید.');
  return {month, sellerId, sellers, access, db};
}

export function provider(metric: unknown) {
  if (typeof metric !== 'string' || !Object.prototype.hasOwnProperty.call(commitmentProviders, metric))
    throw new CommitmentError(400, 'شاخص فروش معتبر انتخاب کنید.');
  return {metric, ...commitmentProviders[metric]};
}

export function commitmentProgress(sellerId: string, metric: string, evidence: CommitmentEvidence[],
  target?: {targetToman: Prisma.Decimal; revision: number}) {
  const actual = evidence.reduce((sum, item) => sum.plus(item.amountToman), new CommitmentDecimal(0));
  return {sellerId, metric, actualToman: actual.toFixed(), targetToman: target?.targetToman.toFixed() ?? null,
    percentage: target ? actual.times(100).div(target.targetToman).toDecimalPlaces(2).toNumber() : null,
    revision: target?.revision ?? 0};
}

async function readAssignedCommitments(context: CommitmentEvidenceContext) {
  const revisions = await context.db.sellerCommitmentRevision.findMany({
    where: {sellerId: context.sellerId, month: context.month.key}, orderBy: {revision: 'desc'}, distinct: ['metric'],
  });
  return Promise.all(revisions.map(async row => {
    const definition = provider(row.metric);
    const evidence = await definition.evidence(context);
    return {
      label: definition.label,
      progress: commitmentProgress(row.sellerId, row.metric, evidence, row),
      target: row.targetToman,
    };
  }));
}

export async function readCommitments(database: PrismaClient, access: SalesReportAccess, query: Query) {
  return database.$transaction(async db => {
    const context = await scope(db, access, query);
    const commitments = (await readAssignedCommitments(context)).map(row => row.progress);
    return {refreshedAt: new Date(), month: context.month.key, sellerId: context.sellerId, locked: new Date() >= context.month.end, canManage: access.canManage && context.sellers.length > 0,
      sellers: context.sellers, metrics: Object.entries(commitmentProviders).map(([key, {label}]) => ({key, label})), commitments};
  }, {isolationLevel: 'RepeatableRead', timeout: 30000});
}

export async function readPersonalCommitments(database: PrismaClient, access: SalesReportAccess) {
  const month = commitmentMonth(undefined);
  return database.$transaction(async db => {
    const assigned = await readAssignedCommitments({db, month, sellerId: access.userId, access});
    const byMetric = new Map(assigned.map(row => [row.progress.metric, row]));
    const commitments = Object.keys(commitmentProviders).flatMap(metric => {
      const row = byMetric.get(metric);
      if (!row) return [];
      const remaining = new CommitmentDecimal(row.target).minus(row.progress.actualToman);
      return [{...row.progress, label: row.label, remainingToman: CommitmentDecimal.max(0, remaining).toFixed()}];
    });
    return {month: month.key, commitments};
  }, {isolationLevel: 'RepeatableRead', timeout: 30000});
}

export async function readCommitmentDetails(database: PrismaClient, access: SalesReportAccess, query: Query) {
  return database.$transaction(async db => {
    const context = await scope(db, access, query);
    const definition = provider(query.metric);
    const revisions = await db.sellerCommitmentRevision.findMany({
      where: {month: context.month.key, sellerId: context.sellerId, metric: definition.metric},
      orderBy: {revision: 'desc'},
      select: {revision: true, targetToman: true, createdAt: true, actor: {select: {firstName: true, lastName: true}}},
    });
    if (!revisions.length) throw new CommitmentError(404, 'تعهد فروشنده پیدا نشد.');
    const history = revisions.map(row => ({revision: row.revision, targetToman: row.targetToman.toFixed(),
      createdAt: row.createdAt, actorName: row.actor.firstName + ' ' + row.actor.lastName}));
    const rows = (await definition.evidence(context)).sort((a,b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id));
    const evidence = await visibleEvidence(context, rows, definition.label);
    return {evidence, history};
  }, {isolationLevel: 'RepeatableRead', timeout: 30000});
}

export function targetAmount(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,16}(?:\.\d{1,2})?$/.test(value) || new Prisma.Decimal(value).lte(0))
    throw new CommitmentError(400, 'مبلغ هدف باید مثبت و معتبر باشد.');
  return new Prisma.Decimal(value).toFixed();
}

export async function saveTargetInTransaction(db: Prisma.TransactionClient, access: SalesReportAccess, command: TargetCommand,
  authorized?: {sellerIds: Set<string>; month: ReturnType<typeof commitmentMonth>}) {
  if (!access.canManage) throw new CommitmentError(403, 'تعیین هدف به دسترسی مدیریت فروش نیاز دارد.');
  const {metric} = provider(command.metric);
  const {requestId, expectedRevision} = command;
  const targetToman = targetAmount(command.targetToman);
  if (typeof command.sellerId !== 'string' || typeof command.month !== 'string' ||
      typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      typeof requestId !== 'string' || !/^[\w-]{1,100}$/.test(requestId))
    throw new CommitmentError(400, 'مبلغ هدف و نسخه فعلی را بررسی کنید.');
  const month = authorized?.month ?? (await scope(db, access, command)).month;
  if (authorized && (!authorized.sellerIds.has(command.sellerId) || month.key !== command.month))
    throw new CommitmentError(403, 'به تعهدهای این فروشنده دسترسی ندارید.');
  const key = {sellerId: command.sellerId, month: month.key, metric};
  const revision = expectedRevision + 1;
  // Serialize replays across keys as well as different managers editing the same commitment.
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['commitment-request', access.userId, requestId])}, 0))`;
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['commitment', key.sellerId, key.month, metric])}, 0))`;
  const replay = await db.sellerCommitmentRevision.findUnique({where: {actorId_requestId: {actorId: access.userId, requestId}}});
  if (replay) {
    if (replay.month !== key.month || replay.sellerId !== key.sellerId || replay.metric !== metric ||
        replay.revision !== revision || !replay.targetToman.eq(targetToman))
      throw new CommitmentError(409, 'این درخواست قبلاً با مشخصات دیگری ثبت شده است.');
    return {revision: replay.revision, targetToman: replay.targetToman.toFixed()};
  }
  if (new Date() >= month.end) throw new CommitmentError(409, 'مهلت تغییر هدف این ماه پایان یافته است.');
  const current = await db.sellerCommitmentRevision.findFirst({where: key, orderBy: {revision: 'desc'}, select: {revision: true}});
  if ((current?.revision ?? 0) !== expectedRevision) throw new CommitmentError(409, 'هدف تغییر کرده است. مقدار فعلی را دوباره بررسی کنید.');
  const row = await db.sellerCommitmentRevision.create({data: {...key, revision, requestId, targetToman, actorId: access.userId}});
  return {revision: row.revision, targetToman: row.targetToman.toFixed()};
}

export function saveTarget(database: PrismaClient, access: SalesReportAccess, command: TargetCommand) {
  return database.$transaction(db => saveTargetInTransaction(db, access, command));
}
