import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { NotificationCatchup, subscribeNotificationHints } from './notificationCatchup';

test('a burst of hints during a read produces one trailing authoritative read', async () => {
  let finish!: () => void, enter!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let calls = 0;
  const catchup = new NotificationCatchup(async () => { if (++calls === 1) { enter(); await pending; } });
  const first = catchup.refresh();
  await entered;
  for (let i = 0; i < 100; i++) void catchup.refresh();
  finish(); await first;
  assert.equal(calls, 2);
  catchup.stop(); await catchup.refresh();
  assert.equal(calls, 2);
});

test('a failed read can retry on a later hint', async () => {
  let calls = 0;
  const catchup = new NotificationCatchup(async () => { if (++calls === 1) throw new Error('disconnected'); });
  await assert.rejects(catchup.refresh(), /disconnected/);
  await catchup.refresh();
  assert.equal(calls, 2);
  catchup.stop();
});

test('disposal during a pending read suppresses the queued trailing read', async () => {
  let finish!: () => void, enter!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let calls = 0;
  const catchup = new NotificationCatchup(async () => { calls++; enter(); await pending; });
  const active = catchup.refresh(); await entered;
  void catchup.refresh(); catchup.stop(); finish(); await active;
  assert.equal(calls, 1);
});

test('a visible inbox catches up when the browser returns online without a socket', async t => {
  const browser = new EventTarget();
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  let calls = 0;
  const catchup = new NotificationCatchup(async () => { calls++; });
  const unsubscribe = subscribeNotificationHints(null, () => { void catchup.refresh(); }, browser, page);
  t.after(unsubscribe);
  browser.dispatchEvent(new Event('online'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
  page.visibilityState = 'visible';
  browser.dispatchEvent(new Event('online'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  unsubscribe();
  browser.dispatchEvent(new Event('online'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
});

test('restoring a visible cached page recovers missed hints without refreshing on ordinary pageshow', t => {
  const browser = new EventTarget();
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  let calls = 0;
  t.after(subscribeNotificationHints(null, () => { calls++; }, browser, page));
  browser.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
  assert.equal(calls, 0);
  browser.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  assert.equal(calls, 1);
});

test('an already connected replacement socket recovers a failed read and coalesces queued hints', async t => {
  let fail!: (reason: Error) => void;
  const pending = new Promise<void>((_, reject) => { fail = reject; });
  let calls = 0;
  const catchup = new NotificationCatchup(async () => { if (++calls === 1) await pending; });
  const active = catchup.refresh();
  await new Promise(resolve => setImmediate(resolve));

  const browser = new EventTarget();
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const socket = Object.assign(new EventEmitter(), { connected: true });
  const unsubscribe = subscribeNotificationHints(socket, () => { void catchup.refresh(); }, browser, page);
  t.after(unsubscribe);
  fail(new Error('old connection lost'));
  await active;
  assert.equal(calls, 2);

  socket.emit('connect');
  socket.emit('notification.created', { unread: 123 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 3);
  unsubscribe();
  socket.emit('connect');
  socket.emit('notification.created');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 3);
});
