import { companyManagementAuthority } from './companyManagementAuthority';
import type { Prisma } from '@prisma/client';

export const logisticsReportAccessMessage = 'گزارش‌های لجستیک فقط در دسترس مدیریت مجموعه و ادمین سامانه است.';

export async function canReadLogisticsReport(db: Prisma.TransactionClient, actor: { id: string; role: string }, now = new Date()) {
  return Boolean(await companyManagementAuthority(db, actor, now));
}
