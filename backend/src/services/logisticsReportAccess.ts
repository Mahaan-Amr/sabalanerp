import type { Prisma } from '@prisma/client';

export const logisticsReportAccessMessage = 'گزارش‌های لجستیک فقط در دسترس مدیریت مجموعه و ادمین سامانه است.';

export async function canReadLogisticsReport(db: Prisma.TransactionClient, actor: { id: string; role: string }, now = new Date()) {
  if (actor.role === 'ADMIN') return true;
  const effective = { effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] };
  // Only an explicit company-level assignment confers authority. Workspace
  // administration and the generic MANAGER role are shared by other managers.
  const [authority, responsibility, legacy] = await Promise.all([
    db.hrBusinessAuthorityGrant.findFirst({ where: { userId: actor.id, authorityCode: 'COMPANY_MANAGER', status: 'ACTIVE',
      authority: { isActive: true }, ...effective }, select: { id: true } }),
    db.hrNamedResponsibility.findFirst({ where: { assignedUserId: actor.id, responsibilityTypeCode: 'COMPANY_MANAGER',
      scopeType: 'GLOBAL', scopeId: null, assignmentKind: 'PRIMARY', ...effective }, select: { id: true } }),
    db.hrHiringAuthority.findFirst({ where: { userId: actor.id, authority: 'COMPANY_MANAGER', isActive: true,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true } }),
  ]);
  return Boolean(authority || responsibility || legacy);
}
