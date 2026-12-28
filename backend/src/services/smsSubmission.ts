/** Only explicit pre-connection failures prove a network retry is safe.
 * A gateway timeout or upstream failure can follow provider acceptance. */
export function smsSubmissionIsUnknown(result: {
  success: boolean; failureKind?: string; errorCode?: string; httpStatus?: number; error?: string; submissionSkipped?: boolean;
}) {
  if (result.success || result.submissionSkipped) return false;
  if (/timeout|socket hang up/i.test(result.error ?? '')) return true;
  if (result.failureKind === 'NETWORK') {
    return !['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']
      .includes(String(result.errorCode ?? '').toUpperCase());
  }
  if (result.failureKind === 'HTTP') {
    const status = result.httpStatus;
    return !status || status === 408 || status < 400 || status >= 500;
  }
  return result.failureKind !== 'PROVIDER_REJECTION';
}

export const MAX_SMS_ATTEMPTS = 5;

/** attemptCount includes the first submission. */
export function nextSmsRetryAt(completedAt: Date, attemptCount: number) {
  return attemptCount >= MAX_SMS_ATTEMPTS ? null
    : new Date(completedAt.getTime() + 60_000 * 2 ** (attemptCount - 1));
}
