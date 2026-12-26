// Operator browser snippet. Run in one authorized HTTPS tab. No exported
// credentials, event payloads, notification IDs, storage or telemetry.
const observeErpReturn = (() => {
  const valid = value => { if (!value) throw Error('ERP_INBOX_OBSERVATION_INCONCLUSIVE'); };
  const buildId = id => typeof id === 'string' && /^erp_[a-z0-9_-]{8,90}$/.test(id);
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
    return {rows,server};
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
              valid(data.startsWith('0{') && JSON.parse(data.slice(1)).sid);
              opened = true;
              client.send('40' + JSON.stringify({expectedUserId:user}));
              return;
            }
            valid(!joined && data.startsWith('40{') && JSON.parse(data.slice(2)).sid);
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
      client.close(1000);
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
        const fresh = [...gap.rows].find(([id,time]) =>
          !baseline.has(id) && time > cutoff && time < gap.server);
        if (!fresh) return {phase,build,observed:false,reason:'no-new-visible-notification'};
        const after = await connectedRead(build);
        valid(after.rows.get(fresh[0]) === fresh[1]);
        reconnectedAt = after.server;
        sample = fresh;
      } else if (phase === 'return' && build === blue && sample) {
        const after = await connectedRead(build);
        valid(after.rows.get(sample[0]) === sample[1]);
        const result = {phase,blue,green,started,greenAt,reconnectedAt,finished:after.server,sameSession:true,sameNotification:true,productionAdmission:false};
        started = greenAt = reconnectedAt = scope = blue = green = cutoff = baseline = sample = undefined;
        return result;
      } else valid(false);
      return {phase,build,observed:true,productionAdmission:false};
    } catch {
      started = greenAt = reconnectedAt = scope = blue = green = cutoff = baseline = sample = undefined;
      throw Error('ERP_INBOX_OBSERVATION_INCONCLUSIVE');
    } finally { busy = false; }
  };
})();
