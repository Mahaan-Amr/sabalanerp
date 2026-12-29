import type { PrismaClient } from '@prisma/client';
import { startBackgroundJob } from './backgroundJobLifecycle';
import { assertSmsWorkerOwner, getRecoveryRuntimeState } from './recoveryRuntime';
import { alertSmsFailure } from './smsFailureAlert';
import smsService from './smsService';
import { checkSmsReports } from './smsTracking';

export function startSmsReportPolling(db: PrismaClient) {
  return startBackgroundJob({
    name: 'startSmsReportPolling',
    intervalMs: 60_000,
    run: async () => {
      if (getRecoveryRuntimeState().mode !== 'NORMAL' || process.env.NODE_ENV !== 'production') return;
      assertSmsWorkerOwner();
      await checkSmsReports(db, id => {
        assertSmsWorkerOwner();
        return smsService.getDeliveryReport(id);
      }, alertSmsFailure);
    },
  });
}
