import { randomUUID } from 'node:crypto';

const phases = ['baseline', 'promotion', 'return'];
const validBuild = value => typeof value === 'string' && /^erp_[a-z0-9_-]{8,90}$/.test(value);
const ordered = (...values) => values.every((value, i) =>
  Number.isSafeInteger(value) && value > 0 && (!i || value > values[i - 1]));

// Check local event chronology only. A matching observer ID correlates
// snapshots but cannot authenticate their source or the server behind a route.
export function validateNotificationRecovery(snapshots) {
  const missing = [];
  const result = () => ({
    status: missing.length ? 'incomplete' : 'sequence-observed', missing,
    serverVerified: false, identityVerified: false, admission: false,
  });
  if (!Array.isArray(snapshots) || snapshots.length !== phases.length) {
    missing.push('three-snapshots');
    return result();
  }
  const first = snapshots[0];
  for (const [i, name] of phases.entries()) {
    const current = snapshots[i], previous = snapshots[i - 1];
    const requireEvidence = (ok, reason) => { if (!ok) missing.push(name + '.' + reason); };
    if (!current || current.name !== name) {
      requireEvidence(false, 'phase');
      continue;
    }
    const e = current.events ?? {};
    requireEvidence(validBuild(current.buildId) && current.buildId === first?.buildId, 'build');
    requireEvidence(typeof current.observerId === 'string'
      && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(current.observerId)
      && current.observerId === first?.observerId, 'observer');
    requireEvidence(current.invalid === false && current.navigated === true
      && current.admission === false, 'scope');
    requireEvidence(current.transport === 'websocket'
      && ordered(current.start, e.websocket, e.open, e.namespace, current.end), 'handshake');
    if (i === 0) {
      requireEvidence(current.previousClose === null && current.previousWebsocket === null, 'initial');
    } else {
      requireEvidence(current.previousWebsocket === previous?.events?.websocket
        && ordered(previous?.end, current.start, current.previousClose, e.websocket), 'disconnect');
      requireEvidence(current.hintReadsObserved === true
        && ordered(e.namespace, e.hint, current.end), 'notification');
    }
    requireEvidence(current.readsObserved === true, 'reads');
    const orders = i ? [e.hint] : [];
    for (const kind of ['badge', 'inbox']) {
      const read = e[kind], after = e[kind + 'AfterHint'];
      requireEvidence(ordered(e.namespace, read?.start, read?.finish, current.end), kind);
      orders.push(read?.start, read?.finish);
      if (i) {
        // A single read can satisfy both conditions when the hint arrived first.
        requireEvidence(ordered(e.hint, after?.start, after?.finish, current.end)
          && (read?.start === after?.start ? read?.finish === after?.finish
            : ordered(read?.start, e.hint) && ordered(read?.finish, after?.finish)), kind + 'AfterHint');
        if (read?.start !== after?.start) orders.push(after?.start, after?.finish);
      }
    }
    requireEvidence(new Set(orders).size === orders.length, 'distinct-events');
  }
  return result();
}

// Passive Playwright Page observer. Never initiate traffic, mutate the page,
// retain packet bodies in receipts or grant release admission.
export function observeNotificationRecovery(page, { origin, buildId }) {
  const site = new URL(origin);
  if (site.origin !== origin || !['https:', 'http:'].includes(site.protocol)
    || !validBuild(buildId)) {
    throw Error('INVALID_RECOVERY_TARGET');
  }
  const wsOrigin = origin.replace(/^http/, 'ws');
  const observerId = randomUUID();
  const requests = new WeakMap();
  const cleanup = new Set();
  let index = -1, serial = 0, pending = Promise.resolve(), stopped = false;
  let phase, connection, lastAccepted, predecessor, owner, session, invalid = false, navigated = false;
  const record = (key, order) => { phase.events[key] ??= order; };
  // Serialize body decoding with request starts and frames, even if a polling
  // response takes longer to inspect than a subsequent inbox response.
  function enqueue(action) {
    const order = ++serial;
    pending = pending.then(() => action(order)).catch(() => { invalid = true; });
  }
  function listen(target, event, callback) {
    target.on(event, callback);
    const remove = () => { target.off(event, callback); cleanup.delete(remove); };
    cleanup.add(remove);
    return remove;
  }
  function transport(url, kind) {
    const q = url.searchParams;
    if (url.pathname !== '/socket.io/' || q.get('transport') !== kind) return false;
    if (q.get('EIO') !== '4' || q.getAll('__sabalan_build').length !== 1
      || q.get('__sabalan_build') !== buildId) {
      invalid = true;
      return false;
    }
    return true;
  }
  function closed(link, order) {
    link.closed ??= order;
    if (connection === link) connection = undefined;
  }
  function packet(link, data, order) {
    if (typeof data !== 'string' || link.closed) return;
    if (data === '1' || data === '41' || data.startsWith('44')) {
      closed(link, order);
      return;
    }
    if (link.phase !== phase) return;
    if (data.startsWith('0{')) {
      const { sid } = JSON.parse(data.slice(1));
      if (typeof sid !== 'string' || !sid || link.sid) return;
      link.sid = sid;
      connection = link;
      phase.transport = link.kind;
      phase.events = { websocket: link.websocket ?? null, open: order };
    } else if (connection === link && link.sid) {
      if (data.startsWith('40{')) {
        const { sid } = JSON.parse(data.slice(2));
        if (typeof sid === 'string' && sid) {
          record('namespace', order);
          lastAccepted = link;
        }
      } else if (phase.events.namespace && data.startsWith('42[')
        && JSON.parse(data.slice(2))[0] === 'notification.created') {
        record('hint', order);
      }
    }
  }
  listen(page, 'websocket', socket => {
    const url = new URL(socket.url());
    if (url.origin !== wsOrigin || !transport(url, 'websocket')) return;
    // An upgrade of an existing polling connection is not a new handshake.
    // Do not attribute its frames to a fresh WebSocket session.
    if (url.searchParams.has('sid')) return;
    const link = { kind: 'websocket' };
    enqueue(order => { link.phase = phase; link.websocket = order; });
    const offFrame = listen(socket, 'framereceived', ({ payload }) => {
      enqueue(order => packet(link, payload, order));
    });
    const offClose = listen(socket, 'close', () => {
      offFrame();
      offClose();
      enqueue(order => { link.socketClose = order; closed(link, order); });
    });
  });
  listen(page, 'request', request => {
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET') return;
    const polling = transport(url, 'polling');
    const kind = polling ? 'polling'
      : url.pathname === '/api/notifications/unread-count' ? 'badge'
      : url.pathname === '/api/notifications' && !url.searchParams.has('cursor')
        && url.searchParams.get('limit') === '25' ? 'inbox' : null;
    if (!kind) return;
    enqueue(order => {
      if (request.frame() !== page.mainFrame() || request.redirectedFrom()) return;
      if (polling) {
        const sid = url.searchParams.get('sid');
        const link = sid ? connection : { phase, kind };
        if (link && (!sid || link.sid === sid)) requests.set(request, { link, kind });
        return;
      }
      const headers = request.headers();
      const user = headers['x-sabalan-expected-user'], scope = headers['x-sabalan-expected-session'];
      if (!user || !scope || headers['x-deployment-id'] !== buildId
        || (owner && (owner !== user || session !== scope))) {
        invalid = true;
        return;
      }
      owner = user;
      session = scope;
      if (connection && phase.events.namespace) requests.set(request, { link: connection, kind, order });
    });
  });
  listen(page, 'requestfinished', request => {
    enqueue(async order => {
      const entry = requests.get(request);
      if (!entry) return;
      const { link, kind } = entry;
      const response = await request.response();
      if (!response || response.status() !== 200 || response.fromServiceWorker()) return;
      if (kind === 'polling') {
        for (const data of (await response.text()).split('\x1e')) packet(link, data, order);
        return;
      }
      if (link.phase !== phase || connection !== link) return;
      const body = await response.json();
      if (body.success !== true || (kind === 'inbox' ? !Array.isArray(body.data)
        : !Number.isSafeInteger(body.data?.count) || body.data.count < 0)) return;
      record(kind, { start: entry.order, finish: order });
      if (entry.order > phase.events.hint) record(kind + 'AfterHint', { start: entry.order, finish: order });
    });
  });
  listen(page, 'framenavigated', frame => {
    if (frame !== page.mainFrame()) return;
    const url = new URL(frame.url());
    enqueue(() => {
      if (navigated || phase.name !== 'baseline' || connection || url.origin !== origin
        || url.pathname !== '/dashboard/personal/notifications') invalid = true;
      navigated = true;
    });
  });
  listen(page, 'close', () => { invalid = true; });
  function begin(name) {
    if (stopped || index >= 2 || phases[index + 1] !== name) throw Error('INVALID_RECOVERY_PHASE');
    index++;
    enqueue(order => {
      predecessor = lastAccepted;
      lastAccepted = undefined;
      phase = { name, start: order, transport: null, events: {} };
      connection = undefined;
    });
  }
  begin('baseline');
  return {
    begin,
    snapshot() {
      if (stopped) throw Error('RECOVERY_OBSERVER_STOPPED');
      let result;
      enqueue(order => {
        const e = phase.events;
        const eligible = navigated && !invalid && connection;
        result = structuredClone({ buildId, observerId, ...phase, end: order, invalid, navigated,
          previousWebsocket: predecessor?.websocket ?? null,
          previousClose: predecessor?.socketClose ?? null,
          readsObserved: Boolean(eligible && e.badge && e.inbox),
          hintReadsObserved: Boolean(eligible && e.badgeAfterHint && e.inboxAfterHint),
          admission: false });
      });
      return pending.then(() => result);
    },
    async stop() {
      stopped = true;
      for (const remove of cleanup) remove();
      await pending;
      connection = lastAccepted = predecessor = owner = session = undefined;
    },
  };
}
