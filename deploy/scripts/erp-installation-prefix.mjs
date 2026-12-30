import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { registrySource, registryTarget, verifyBiometricFleet } from './biometric-registry-binding.mjs';

function check(ok) {
  if (!ok) throw new Error('ERP_INSTALLATION_PREFIX_UNPROVEN');
}

// The legacy response consumer requires a rollback plan and clears its
// buffer. Here the owner lends the original ordered responses read-only.
// Check the wire keys before JSON.parse could discard a duplicate.
export function returnedId(response, service) {
  const {status, body} = response;
  check(response.service === service && status === 201 && Buffer.isBuffer(body) &&
    body.length > 0 && body.length <= 4096);
  const wire = body.toString('latin1');
  // Exactly three unescaped strings: two field names and the returned ID.
  check(/^[\x20-\x7e\t\r\n]+$/.test(wire) && !wire.includes('\\') &&
    wire.match(/"/g)?.length === 6);
  const result = JSON.parse(wire);
  check(same(Object.keys(result).sort(), ['Id', 'Warnings']) && digest(result.Id) &&
    (result.Warnings === null || same(result.Warnings, [])));
  return result.Id;
}

function identity(row, definition, id) {
  const {Config: config, State: state, HostConfig: host} = row;
  const labels = config.Labels;
  check(row.Id === id && row.Name === definition.name && row.Image === definition.prior.image &&
    labels['com.docker.compose.project'] === 'sabalanerp' &&
    labels['com.docker.compose.service'] === definition.service &&
    labels['com.docker.compose.oneoff'] === 'False' && host.NetworkMode === definition.network &&
    same(config.Cmd, definition.cmd) && same(config.Entrypoint, definition.entrypoint) &&
    state.Pid === 0 && state.ExitCode === 0 && state.Error === '' && state.Running === false &&
    state.Restarting === false && state.Paused === false && state.Dead === false && state.OOMKilled === false &&
    host.Privileged === false && host.AutoRemove === false && host.PublishAllPorts === false &&
    !host.PidMode && !host.Init && host.RestartPolicy.MaximumRetryCount === 0);
}

// A snapshot classification only. The caller owns the live stage comparisons,
// full readerCensus() and request/response association for this exact cut.
export function installationPrefix({plan, inputs, comparisons, census, responses, registry, base}) {
  try {
    check(plan.apiPlans.length === 1 && plan.predecessors.length === 2 && plan.definitions.length === 2 &&
      plan.enrolledWorker.image === plan.previousBackend && inputs.size === 2 && comparisons.size === 2 &&
      Array.isArray(census) && Array.isArray(responses) && responses.length <= 2 &&
      (census.length === 2 || (census.length === 1 && responses.length < 2)));
    const api = plan.apiPlans[0];
    check(/^backend-api-[a-f0-9]{48}$/.test(api.service) &&
      api.service === 'backend-api-' + createHash('sha256').update(api.buildId).digest('hex').slice(0, 48));
    const order = [api.service, 'backend'];
    const ids = new Set(plan.predecessors.map(old => old.id));
    check(ids.size === 2 && [...ids].every(digest));
    const rows = new Map(census.map(row => [row.Config.Labels['com.docker.compose.service'], row]));
    check(rows.size === census.length);
    const gap = census.length === 1 ? order[responses.length] : null;
    const created = [];
    for (const [index, service] of order.entries()) {
      const old = plan.predecessors.find(item => item.service === service);
      const definition = plan.definitions.find(item => item.service === service);
      const {previous, configHash} = inputs.get(service);
      const comparison = comparisons.get(service);
      check(definition.name === '/sabalanerp-' + service + '-1' &&
        (index === 0 ? api.name === definition.name && api.predecessor.id === old.id &&
          api.buildId === definition.buildId : plan.worker.predecessor.id === old.id) &&
        definition.prior.id === old.id && definition.prior.image === old.image &&
        definition.prior.mountsSha256 === old.mountsSha256 && definition.staged.image === old.image &&
        old.image === (index === 0 ? api.image : plan.previousBackend) &&
        definition.staged.status === 'created' && definition.staged.restart === 'no' &&
        same(definition.staged.registry, {type:'bind', source:registrySource, target:registryTarget,
          read_only:true, bind:{create_host_path:false, propagation:'rprivate'}}) &&
        comparison.id === old.id && digest(configHash) &&
        comparison.labels['com.docker.compose.config-hash'] === configHash &&
        comparison.labels['com.docker.compose.image'] === old.image);
      identity(previous, definition, old.id);
      check(previous.State.Status === 'exited' && previous.HostConfig.RestartPolicy.Name === definition.prior.restart &&
        createHash('sha256').update(JSON.stringify([previous.State.StartedAt, previous.RestartCount]))
          .digest('hex') === old.lifetimeSha256);
      if (service === gap) {
        check(!rows.has(service));
        continue;
      }
      const row = rows.get(service);
      check(rows.delete(service));
      if (index >= responses.length) {
        check(same(row, previous));
        continue;
      }
      const id = returnedId(responses[index], service);
      check(!ids.has(id));
      ids.add(id);
      identity(row, definition, id);
      const {State: state, HostConfig: host} = row;
      check(state.Status === 'created' && state.StartedAt === '0001-01-01T00:00:00Z' &&
        state.FinishedAt === state.StartedAt && row.RestartCount === 0 && host.RestartPolicy.Name === 'no' &&
        [host.PortBindings, row.NetworkSettings.Ports].every(value => value === null || same(value, {})) &&
        same(Object.fromEntries(Object.entries(row.Config.Labels).filter(([key]) =>
          key.startsWith('com.docker.compose.'))), comparison.labels));
      check(comparison.compare(row) === undefined);
      created.push(row);
    }
    check(rows.size === 0 && created.length === responses.length);
    if (created.length) verifyBiometricFleet(registry, base, created.map(row => row.Id), created);
    return Object.freeze({prefix: 2 * created.length + Number(gap !== null), vacant: gap});
  } catch {
    throw new Error('ERP_INSTALLATION_PREFIX_UNPROVEN');
  }
}
