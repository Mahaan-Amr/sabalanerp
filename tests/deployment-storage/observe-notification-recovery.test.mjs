import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { observeNotificationRecovery, validateNotificationRecovery } from '../../deploy/scripts/observe-notification-recovery.mjs';

// Synthetic event streams only. No browser, application, credentials or network.
test('only fresh scoped reads follow namespace admission in each observation window', async () => {
  const origin = 'https://example.invalid', buildId = 'erp_synthetic';
  const page = new EventEmitter();
  const frame = { url: () => origin + '/dashboard/personal/notifications' };
  page.mainFrame = () => frame;
  const observer = observeNotificationRecovery(page, { origin, buildId });
  page.emit('framenavigated', frame);
  const start = (path, body, session = 'private-session') => {
    const request = {
      frame: () => frame, method: () => 'GET', redirectedFrom: () => null,
      url: () => origin + path,
      headers: () => ({ 'x-deployment-id': buildId, 'x-sabalan-expected-user': 'private-user',
        'x-sabalan-expected-session': session }),
      response: async () => ({ status: () => 200, fromServiceWorker: () => false,
        json: async () => body, text: async () => body }),
    };
    page.emit('request', request);
    return () => page.emit('requestfinished', request);
  };
  const badge = () => start('/api/notifications/unread-count', { success: true, data: { count: 0 } });
  const inbox = () => start('/api/notifications?limit=25', { success: true, data: [] });
  const base = '/socket.io/?EIO=4&__sabalan_build=' + buildId;
  function connect() {
    const socket = new EventEmitter();
    socket.url = () => 'wss://example.invalid' + base + '&transport=websocket';
    page.emit('websocket', socket);
    const send = payload => socket.emit('framereceived', { payload });
    send('0{"sid":"private-engine"}');
    const stale = badge();
    send('40{"sid":"private-namespace"}');
    stale();
    return { socket, send };
  }
  const first = connect();
  inbox()();
  assert.equal((await observer.snapshot()).readsObserved, false);
  badge()();
  const baseline = await observer.snapshot();
  assert.equal(baseline.readsObserved, true);
  const late = inbox();
  observer.begin('promotion');
  first.socket.emit('close');
  const second = connect();
  late();
  badge()();
  assert.equal((await observer.snapshot()).readsObserved, false);
  inbox()();
  assert.equal((await observer.snapshot()).hintReadsObserved, false);
  second.send('42["notification.created",{"text":"private-text"}]');
  badge()();
  inbox()();
  const receipt = await observer.snapshot();
  assert.ok(receipt.previousClose > receipt.start && receipt.previousClose < receipt.events.open);
  assert.equal(receipt.hintReadsObserved, true);
  assert.equal(receipt.admission, false);
  assert.doesNotMatch(JSON.stringify(receipt), /private/);
  observer.begin('return');
  second.send('41');
  assert.equal((await observer.snapshot()).previousClose, null);
  second.socket.emit('close');
  start(base + '&transport=polling', '0{"sid":"private-poll"}')();
  start(base + '&transport=polling&sid=private-poll', '40{"sid":"private-namespace"}')();
  badge()();
  inbox()();
  const polling = await observer.snapshot();
  assert.equal(polling.readsObserved, true);
  assert.equal(validateNotificationRecovery([baseline, receipt, polling]).status, 'incomplete');
  const third = connect();
  third.send('42["notification.created",{}]');
  badge()();
  inbox()();
  const snapshots = [baseline, receipt, await observer.snapshot()];
  assert.deepEqual(validateNotificationRecovery(JSON.parse(JSON.stringify(snapshots))), {
    status: 'sequence-observed', missing: [], serverVerified: false, identityVerified: false, admission: false,
  });
  for (const change of [
    rows => rows.pop(),
    rows => rows.reverse(),
    rows => { rows[0] = null; },
    rows => { rows[1].buildId = 'erp_different'; },
    rows => { rows[2].observerId = '9101e837-dd02-4c64-b6d8-b31713057956'; },
    rows => { rows[0].invalid = true; },
    rows => { rows[1].transport = 'polling'; },
    rows => { rows[2].previousWebsocket = rows[0].events.websocket; },
    rows => { rows[1].previousClose = null; },
    rows => { rows[1].previousClose = rows[1].events.websocket; },
    rows => { rows[2].start = rows[1].end; },
    rows => { delete rows[0].events.namespace; },
    rows => { rows[1].events.badge.start = rows[1].events.open; },
    rows => { rows[0].events.inbox.finish = rows[0].end; },
    rows => { rows[0].events.inbox = rows[0].events.badge; },
    rows => { delete rows[1].events.hint; },
    rows => { rows[2].events.hint = '10'; },
    rows => { rows[1].events.inboxAfterHint = rows[1].events.inbox; },
    rows => { delete rows[2].events.badgeAfterHint; },
    rows => { rows[2].admission = true; },
  ]) {
    const altered = structuredClone(snapshots);
    change(altered);
    const result = validateNotificationRecovery(altered);
    assert.equal(result.status, 'incomplete', String(change));
    assert.ok(result.missing.length);
    assert.equal(result.admission, false);
  }
  start('/api/notifications?limit=25', { success: true, data: [] }, 'another-session')();
  assert.equal((await observer.snapshot()).readsObserved, false);
  await observer.stop();
  assert.deepEqual(page.eventNames(), []);
});
