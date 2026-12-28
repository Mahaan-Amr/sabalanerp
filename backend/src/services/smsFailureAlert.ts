import type { PrismaClient } from '@prisma/client';

const guidance = new Map([
  ['TEMPLATE', 'شناسه و وضعیت تأیید الگو را بررسی کنید.'],
  ['PARAMETER', 'طول هر پارامتر پیامک باید حداکثر ۲۵ نویسه باشد. مقدارهای الگو را بررسی کنید.'],
  ['SERVICE', 'اتصال به سرویس پیامک را بررسی کنید.'],
  ['DELIVERY', 'علت عدم تحویل را در گزارش سرویس پیامک بررسی کنید.'],
  ['REPORT', 'دسترسی به گزارش تحویل پیامک را بررسی کنید.'],
  ['TRACKING', 'شناسه پیگیری پیامک در دسترس نیست. پیش از ارسال مجدد، وضعیت ارسال را بررسی کنید.'],
  ['CREDIT', 'اعتبار پنل پیامک را بررسی کنید.'],
  ['UNKNOWN', 'وضعیت ارسال نامشخص است. پیش از ارسال مجدد، گزارش سرویس پیامک را بررسی کنید.'],
]);

export async function alertSmsFailure(db: PrismaClient, templateId: number, reason: string): Promise<void> {
  // Notification authorization also loads SMS-dependent services.
  const { publishNotificationEvent } = await import('./notificationService');
  const code = guidance.has(reason) ? reason : 'UNKNOWN';
  const windowId = Math.floor(Date.now() / (15 * 60_000));
  await db.$transaction(async tx => {
    const admins = await tx.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    if (!admins.length) return;
    await publishNotificationEvent(tx, {
      type: 'SMS_FAILURE',
      deduplicationKey: `sms-failure:${templateId}:${code}:${windowId}`,
      recipientIds: [],
      recipientGroups: { ACTIVE_ADMINS: admins.map(admin => admin.id) },
      payload: { templateId, reason: guidance.get(code) },
    });
  });
}
