// Operator browser snippet. Run in one authorized HTTPS tab. No exported
// credentials, event payloads, notification IDs, storage or telemetry.
const observeErpReturn = (() => {
  const valid = value => { if (!value) throw Error('ERP_INBOX_OBSERVATION_INCONCLUSIVE'); };
  const buildId = id => typeof id === 'string' && /^erp_[a-z0-9_-]{8,90}$/.test(id);
  const engines = new Set(), namespaces = new Set();
  let confirmedCloses = 0;
  function remember(set, id) {
    valid(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && !set.has(id));
    set.add(id);
  }
  function reset() {
    engines.clear();
    namespaces.clear();
    confirmedCloses = 0;
    started = greenAt = reconnectedAt = scope = blue = green = cutoff = baseline = sample = undefined;
  }
  let started, greenAt, reconnectedAt, scope, blue, green, cutoff, baseline, sample, busy = false;
  const read = async (build, path) => {
    const response = await fetch('/api/' + path, {
      headers: {'x-deployment-id':build, ...scope},
      credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store',
      signal:AbortSignal.timeout(8000),
    });
    valid(response.status === 200);
    const body = await response.json();
    valid(body.success === true);
    return {body, server:Date.parse(response.headers.get('date'))};
  };
  const session = async build => {
    const {body} = await read(build,'auth/me');
    const user = body.data.id, id = body.session.id;
    valid([user,id].every(v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v)));
    scope ??= {'x-sabalan-expected-user':user, 'x-sabalan-expected-session':id};
    valid(scope['x-sabalan-expected-user'] === user && scope['x-sabalan-expected-session'] === id);
    return user;
  };
  const inbox = async build => {
    const {body,server} = await read(build,'notifications?limit=100');
    valid(Number.isFinite(server) && Array.isArray(body.data) && body.data.length <= 100);
    const rows = new Map();
    for (const {id,createdAt} of body.data) {
      const time = Date.parse(createdAt);
      valid(typeof id === 'string' && id.length && !rows.has(id) && Number.isFinite(time));
      rows.set(id,time);
    }
    const {hasMore,nextCursor} = body.pagination;
    valid(hasMore === false && nextCursor === null || hasMore === true && body.data.length === 100
      && nextCursor === body.data.at(-1).id);
    return {rows,server,hasMore};
  };
  async function connectedRead(build) {
    const user = await session(build);
    const client = new WebSocket('wss://' + location.host +
      '/socket.io/?EIO=4&transport=websocket&__sabalan_build=' + build);
    let joined = false, opened = false, failed = false;
    try {
      await new Promise((resolve,reject) => {
        const timer = setTimeout(fail,12000);
        function fail() {
          failed = true;
          clearTimeout(timer);
          reject(Error('ERP_SOCKET_OBSERVATION_INCONCLUSIVE'));
        }
        client.onerror = client.onclose = fail;
        client.onmessage = ({data}) => {
          try {
            valid(typeof data === 'string');
            if (data === '2') return client.send('3');
            if (joined && data.startsWith('42')) return;
            if (!opened) {
              valid(data.startsWith('0{'));
              remember(engines,JSON.parse(data.slice(1)).sid);
              opened = true;
              client.send('40' + JSON.stringify({expectedUserId:user}));
              return;
            }
            valid(!joined && data.startsWith('40{'));
            remember(namespaces,JSON.parse(data.slice(2)).sid);
            joined = true;
            clearTimeout(timer);
            resolve();
          } catch { fail(); }
        };
      });
      const result = await inbox(build);
      await session(build);
      valid(!failed && client.readyState === WebSocket.OPEN);
      return result;
    } finally {
      client.onclose = client.onerror = client.onmessage = null;
      if (!failed && joined && client.readyState === WebSocket.OPEN) {
        await new Promise((resolve,reject) => {
          const timer = setTimeout(()=>reject(Error('ERP_CLOSE_TIMEOUT')),5000);
          client.onclose = event => {
            clearTimeout(timer);
            if (!event.wasClean || event.code !== 1000) return reject(Error('ERP_CLOSE_FAILED'));
            confirmedCloses++;
            resolve();
          };
          client.close(1000);
        });
      } else client.close(1000);
    }
  }
  return async (phase, build) => {
    valid(!busy && location.origin === 'https://sabalanerp.com' && buildId(build));
    busy = true;
    try {
      if (phase === 'blue' && !blue) {
        started = (await connectedRead(build)).server;
        blue = build;
      } else if (phase === 'green' && blue && !green && build !== blue) {
        await connectedRead(build);
        // No diagnostic socket during the gap. Allow for HTTP Date rounding.
        const {rows,server} = await inbox(build);
        greenAt = server;
        baseline = rows;
        cutoff = server + 2000;
        green = build;
      } else if (phase === 'reconnect' && green === build && !sample) {
        const gap = await inbox(build);
        valid(!gap.hasMore || Math.min(...gap.rows.values()) <= cutoff);
        const fresh = [...gap.rows].filter(([id,time]) =>
          !baseline.has(id) && time > cutoff && time < gap.server);
        if (!fresh.length) return {phase,build,observed:false,reason:'no-new-visible-notification'};
        const after = await connectedRead(build);
        valid(fresh.every(([id,time])=>after.rows.get(id) === time));
        reconnectedAt = after.server;
        sample = fresh;
      } else if (phase === 'return' && build === blue && sample) {
        const after = await connectedRead(build);
        valid(sample.every(([id,time])=>after.rows.get(id) === time));
        valid(confirmedCloses === 4 && engines.size === 4 && namespaces.size === 4);
        const result = {phase,confirmedCloses,distinctConnections:engines.size,gapRows:sample.length,blue,green,started,greenAt,reconnectedAt,finished:after.server,sameSession:true,sameNotification:true,productionAdmission:false};
        reset();
        return result;
      } else valid(false);
      return {phase,build,observed:true,productionAdmission:false};
    } catch {
      reset();
      throw Error('ERP_INBOX_OBSERVATION_INCONCLUSIVE');
    } finally { busy = false; }
  };
})();
