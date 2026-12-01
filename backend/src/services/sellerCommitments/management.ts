import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { SalesReportAccess } from '../salesReportingService';
import { commitmentMonth } from './month';
import { commitmentProgress, eligibleCommitmentSellers, provider, saveTargetInTransaction, targetAmount } from './service';
import { CommitmentError } from './types';

function requireManager(access: SalesReportAccess) {
  if (!access.canManage) throw new CommitmentError(403, 'به مدیریت هدف فروشندگان دسترسی ندارید.');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidSelection();
  return value as Record<string, unknown>;
}

function invalidSelection() {
  return new CommitmentError(400, 'فروشندگان و شاخص‌های انتخاب‌شده را بررسی کنید.');
}

export async function saveBulkTargets(database: PrismaClient, access: SalesReportAccess, input: unknown) {
  requireManager(access);
  const {month, requestId, metrics} = record(input);
  if (typeof month !== 'string' || typeof requestId !== 'string' || !/^[\w-]{1,100}$/.test(requestId) ||
      !Array.isArray(metrics) || !metrics.length) throw invalidSelection();
  const commands: Array<{month: string; metric: string; sellerId: string; targetToman: unknown; expectedRevision: unknown; requestId: string}> = [];
  const metricKeys = new Set<string>();
  for (const entry of metrics) {
    const {metric, targetToman, sellers} = record(entry);
    if (typeof metric !== 'string' || metricKeys.has(metric) || !Array.isArray(sellers) || !sellers.length) throw invalidSelection();
    const amount = targetAmount(targetToman);
    metricKeys.add(metric);
    const sellerIds = new Set<string>();
    for (const selection of sellers) {
      const {sellerId, expectedRevision} = record(selection);
      if (typeof sellerId !== 'string' || sellerIds.has(sellerId)) throw invalidSelection();
      sellerIds.add(sellerId);
      const cellId = createHash('sha256').update(JSON.stringify([requestId, sellerId, metric])).digest('hex');
      commands.push({month, metric, sellerId, targetToman: amount, expectedRevision, requestId: cellId});
    }
  }
  // Acquire the same sequence of commitment locks even when two managers selected rows in different orders.
  commands.sort((a,b) => a.sellerId.localeCompare(b.sellerId) || a.metric.localeCompare(b.metric));
  return database.$transaction(async db => {
    const allowed = await eligibleCommitmentSellers(db, access);
    const authorized = {sellerIds: new Set(allowed.map(row => row.id)), month: commitmentMonth(month)};
    if (commands.some(command => !authorized.sellerIds.has(command.sellerId)))
      throw new CommitmentError(403, 'به تعهدهای این فروشنده دسترسی ندارید.');
    const payloadHash = createHash('sha256').update(JSON.stringify(commands)).digest('hex');
    const identity = {actorId: access.userId, requestId};
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['commitment-bulk', access.userId, requestId])}, 0))`;
    const replay = await db.sellerCommitmentBulkRequest.findUnique({where: {actorId_requestId: identity}});
    if (replay && replay.payloadHash !== payloadHash) throw new CommitmentError(409, 'این درخواست قبلاً با مشخصات دیگری ثبت شده است.');
    if (replay) return {saved: commands.length};
    await db.sellerCommitmentBulkRequest.create({data: {...identity, payloadHash}});
    for (const command of commands) await saveTargetInTransaction(db, access, command, authorized);
    return {saved: commands.length};
  }, {timeout: 30000});
}

export async function readAssignmentTargets(database: PrismaClient, access: SalesReportAccess, query: {month?: unknown}) {
  requireManager(access);
  const month = commitmentMonth(query.month);
  return database.$transaction(async db => {
    const sellers = await eligibleCommitmentSellers(db, access);
    const rows = await db.sellerCommitmentRevision.findMany({
      where: {month: month.key, sellerId: {in: sellers.map(row => row.id)}}, orderBy: {revision: 'desc'},
      distinct: ['sellerId','metric'], select: {sellerId: true, metric: true, revision: true, targetToman: true},
    });
    return rows.map(row => ({...row, targetToman: row.targetToman.toFixed()}));
  }, {isolationLevel: 'RepeatableRead'});
}

export async function compareCommitments(database: PrismaClient, access: SalesReportAccess,
  query: {month?: unknown; metric?: unknown; page?: unknown}) {
  requireManager(access);
  const month = commitmentMonth(query.month);
  const definition = provider(query.metric);
  const requested = Number(query.page ?? 1);
  if (!Number.isSafeInteger(requested) || requested < 1) throw invalidSelection();
  return database.$transaction(async db => {
    const sellers = await eligibleCommitmentSellers(db, access);
    const pageSize = 12;
    const pages = Math.max(1, Math.ceil(sellers.length / pageSize));
    const page = Math.min(requested, pages);
    const visible = sellers.slice((page - 1) * pageSize, page * pageSize);
    const ids = visible.map(row => row.id);
    const revisions = await db.sellerCommitmentRevision.findMany({
      where: {month: month.key, metric: definition.metric, sellerId: {in: ids}},
      orderBy: {revision: 'desc'}, distinct: ['sellerId'],
      select: {sellerId: true, targetToman: true, revision: true},
    });
    const targets = new Map(revisions.map(row => [row.sellerId, row]));
    const batch = await definition.batch?.({db, month, sellerIds: ids, access});
    const rows = await Promise.all(ids.map(async sellerId => {
      const evidence = batch ? (batch.get(sellerId) ?? []) : await definition.evidence({db, month, sellerId, access});
      return commitmentProgress(sellerId, definition.metric, evidence, targets.get(sellerId));
    }));
    return {refreshedAt: new Date(), rows, page, pages};
  }, {isolationLevel: 'RepeatableRead', timeout: 30000});
}
