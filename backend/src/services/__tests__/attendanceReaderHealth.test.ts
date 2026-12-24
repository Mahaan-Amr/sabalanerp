import test from 'node:test';
import assert from 'node:assert/strict';
import { readerHealth, readerObservations } from '../attendanceReaderHealth';

const now = new Date('2026-12-23T07:00:00Z');
const sample = { offsetMs: 8252, uncertaintyMs: 1100, measuredAt: now.toISOString() };
const live = {
  ...readerObservations({ pendingCount: 0, clockSample: sample }, 0, now),
  lastSeenAt: now, lastReadAt: now, lastError: null,
};
test('reader heartbeat and latest device read are independent, with ten-second expiry', () => {
  assert.deepEqual(readerHealth(live, +now + 9999), {
    online: true, reading: true, connectFailed: false, pendingCount: 0, offsetMs: 8252, clockWarning: false,
  });
  assert.equal(readerHealth({ ...live, lastError: 'read failed' }, +now).reading, false);
  assert.equal(readerHealth({ ...live, lastReadAt: null }, +now).reading, false);
  assert.deepEqual(readerHealth(live, +now + 10000), {
    online: false, reading: false, connectFailed: false, pendingCount: 0, offsetMs: null, clockWarning: false,
  });
});
test('queue is a snapshot, never inferred from batch length or legacy heartbeat', () => {
  for (const pendingCount of [undefined, -1, 1.5, '2', 2147483648, 19]) {
    assert.equal(readerObservations({ pendingCount }, 20, now).readerPendingCount, null);
  }
  assert.equal(readerObservations({ pendingCount: 33 }, 20, now).readerPendingCount, 33);
});
test('detect large calendar jumps in either direction without treating stale or uncertain data as current', () => {
  for (const offsetMs of [-66 * 86400000, -60000, 59999, 60000, 71 * 86400000]) {
    const obs = readerObservations({ clockCheck: { ...sample, offsetMs } }, 0, now);
    assert.equal(readerHealth({ ...live, ...obs }, +now).clockWarning, Math.abs(offsetMs) >= 60000);
  }
  for (const bad of [{ measuredAt: 'bad' }, { measuredAt: new Date(+now - 120001).toISOString() },
    { uncertaintyMs: 15001 }, { offsetMs: Infinity }]) {
    assert.equal(readerObservations({ clockCheck: { ...sample, ...bad } }, 0, now).readerClockOffsetMs, null);
  }
});
