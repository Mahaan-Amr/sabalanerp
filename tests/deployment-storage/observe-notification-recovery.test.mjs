import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { observeNotificationRecovery } from '../../deploy/scripts/observe-notification-recovery.mjs';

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
  assert.equal((await observer.snapshot()).readsObserved, true);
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
  second.socket.emit('close');
  start(base + '&transport=polling', '0{"sid":"private-poll"}')();
  start(base + '&transport=polling&sid=private-poll', '40{"sid":"private-namespace"}')();
  badge()();
  inbox()();
  assert.equal((await observer.snapshot()).readsObserved, true);
  start('/api/notifications?limit=25', { success: true, data: [] }, 'another-session')();
  assert.equal((await observer.snapshot()).readsObserved, false);
  await observer.stop();
  assert.deepEqual(page.eventNames(), []);
});
