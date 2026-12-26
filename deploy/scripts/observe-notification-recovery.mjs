// Passive Playwright Page observer. Never initiate traffic, mutate the page,
// retain packet bodies in receipts or grant release admission.
export function observeNotificationRecovery(page, { origin, buildId }) {
  const site = new URL(origin);
  if (site.origin !== origin || !['https:', 'http:'].includes(site.protocol)
    || typeof buildId !== 'string' || !/^erp_[a-z0-9_-]{8,90}$/.test(buildId)) {
    throw Error('INVALID_RECOVERY_TARGET');
  }
  const wsOrigin = origin.replace(/^http/, 'ws');
  const phases = ['baseline', 'promotion', 'return'];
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
      phase.events = { open: order };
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
    enqueue(() => { link.phase = phase; });
    const offFrame = listen(socket, 'framereceived', ({ payload }) => {
      enqueue(order => packet(link, payload, order));
    });
    const offClose = listen(socket, 'close', () => {
      offFrame();
      offClose();
      enqueue(order => closed(link, order));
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
        result = structuredClone({ buildId, ...phase, end: order, invalid, navigated,
          previousClose: predecessor?.closed ?? null,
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
