// Reader observations are not attendance evidence. Unknown counts must not look like zero.
export function readerObservations(body: {
  pendingCount?: unknown; clockCheck?: unknown; clockSample?: unknown;
}, batchSize: number, now: Date) {
  const count = body.pendingCount;
  const sample = (body.clockCheck ?? body.clockSample) as Record<string, unknown> | undefined;
  const measured = typeof sample?.measuredAt === 'string' ? Date.parse(sample.measuredAt) : NaN;
  const offset = sample?.offsetMs;
  const uncertainty = sample?.uncertaintyMs;
  const reliable = typeof offset === 'number' && Number.isSafeInteger(offset)
    && typeof uncertainty === 'number' && uncertainty >= 0 && uncertainty <= 15000
    && Math.abs(measured - now.getTime()) <= 120000;
  return {
    readerPendingCount: typeof count === 'number' && Number.isInteger(count)
      && count >= batchSize && count <= 2147483647 ? count : null,
    readerClockOffsetMs: reliable ? offset : null,
    readerClockMeasuredAt: reliable ? new Date(measured) : null,
  };
}

export const connectionFailure = 'اتصال شبکه به دستگاه برقرار نشد';

type Observation = ReturnType<typeof readerObservations> & {
  lastSeenAt: Date | null; lastReadAt: Date | null; lastError: string | null;
};

export function readerHealth(t: Observation, now = Date.now()) {
  const online = !!t.lastSeenAt && now - t.lastSeenAt.getTime() < 10000;
  const reading = online && !t.lastError && !!t.lastReadAt && now - t.lastReadAt.getTime() < 10000;
  const offset = reading && t.readerClockMeasuredAt && Math.abs(now - t.readerClockMeasuredAt.getTime()) <= 120000
    ? t.readerClockOffsetMs : null;
  return {
    online, reading, connectFailed: online && t.lastError === connectionFailure,
    pendingCount: t.readerPendingCount,
    offsetMs: offset,
    clockWarning: offset !== null && Math.abs(offset) >= 60000,
  };
}
