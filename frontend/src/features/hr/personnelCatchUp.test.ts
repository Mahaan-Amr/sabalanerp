import assert from 'node:assert/strict';
import test from 'node:test';
import { personnelHintAction, watchPersonnelCatchUp } from './personnelCatchUp';

test('personnel catch-up refreshes only visible disconnected views and stops on cleanup', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const tab = Object.assign(new EventTarget(), { hidden: false });
  const browser = new EventTarget();
  const socket = { connected: false };
  let reads = 0;
  const stop = watchPersonnelCatchUp(socket, async () => { reads++; }, browser, tab);

  t.mock.timers.tick(29_999);
  assert.equal(reads, 0);
  t.mock.timers.tick(1);
  browser.dispatchEvent(new Event('focus'));
  assert.equal(reads, 1, 'focus cannot overlap a pending read');
  await Promise.resolve();

  tab.hidden = true;
  tab.dispatchEvent(new Event('visibilitychange'));
  browser.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(30_000);
  assert.equal(reads, 1);
  tab.hidden = false;
  tab.dispatchEvent(new Event('visibilitychange'));
  assert.equal(reads, 2);
  await Promise.resolve();
  browser.dispatchEvent(new Event('focus'));
  assert.equal(reads, 3);
  await Promise.resolve();

  socket.connected = true;
  t.mock.timers.tick(30_000);
  browser.dispatchEvent(new Event('focus'));
  assert.equal(reads, 3);
  stop();
  socket.connected = false;
  tab.dispatchEvent(new Event('visibilitychange'));
  browser.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(30_000);
  assert.equal(reads, 3);
});

test('dirty personnel edits defer the reload but allow a permission check per hint', () => {
  assert.equal(personnelHintAction('pending', true), 'check-access');
  assert.equal(personnelHintAction('deferred', true), 'wait');
  assert.equal(personnelHintAction('deferred', false), 'reload');
  assert.equal(personnelHintAction('pending', false), 'reload');
  assert.equal(personnelHintAction('idle', false), 'wait');
});
