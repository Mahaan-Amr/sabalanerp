import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../../apps/attendance-connector-windows/Read-Attendance.ps1', import.meta.url), 'utf8');
test('terminal SDK surface is restricted to session authentication, connect, read and disconnect', () => {
  const methods = [...new Set([...source.matchAll(/\$sdk\.([A-Za-z_][A-Za-z_0-9]*)\s*\(/g)].map(m => m[1]))].sort();
  assert.deepEqual(methods, ['Connect_Net', 'Disconnect', 'GetDeviceTime', 'ReadGeneralLogData', 'SSR_GetGeneralLogData', 'SetCommPassword']);
});

test('Windows reader has no browser build pin and reports durable queue and diagnostic-only clock drift', () => {
  assert.doesNotMatch(source, /x-deployment-id|__sabalan_build/i);
  assert.match(source, /pendingCount = \$pending\.Count/);
  assert.match(source, /\$clockSample\.offsetMs\) -le 300000\) \{ \$body\.clockSample/);
  assert.match(source, /else \{ \$body\.clockCheck = \$clockSample/);
  assert.match(source, /if \(\$probeFirst -and \$sent -eq 0\) \{ \$batchSize = 0 \}/);
  assert.match(source, /Batch not fully acknowledged[\s\S]*\$pending\.RemoveRange\(0,\$batch\.Count\); Save-Queue/);
});
