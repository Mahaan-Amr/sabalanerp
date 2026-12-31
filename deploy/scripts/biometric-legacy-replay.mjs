import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same, types } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { verifyLegacyCreated } from './biometric-legacy-created.mjs';
import { assertServingContext, retainedWorkerBinding } from './erp-api-carrier.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_LEGACY_REPLAY_HOLD');
function check(ok) { if (!ok) throw failure(); }

// Only inside the sealed rollback borrow. The owner supplies the original
// facts, verified journal prefix and full readerCensus, never a filtered
// selection of the returned IDs. No result authorizes a retry or a start.
export function verifyLegacyReplay({plan, inventory, prior, createdIds, census, metadata}, worker, api) {
  try {
    const {carriers} = inventory;
    const {readers} = plan;
    check(Object.isFrozen(plan) && Array.isArray(readers) && Object.isFrozen(readers) &&
      [1, 2].includes(readers.length) && plan.decision === prior.decision &&
      plan.reference === prior.reference && plan.inventorySha256 === prior.inventorySha256 &&
      plan.inventorySha256 === hash(inventory) && digest(prior.definitionSha256) &&
      Array.isArray(carriers) && carriers.length === 2 && carriers[0].service === 'backend' &&
      /^backend-api-[a-f0-9]{48}$/.test(carriers[1].service) && carriers[0].id !== carriers[1].id &&
      Array.isArray(prior.facts) && [1, 2].includes(prior.facts.length) &&
      types.isMap(metadata) && metadata.size === carriers.length &&
      types.isMap(createdIds) && createdIds.size > 0 && createdIds.size <= readers.length &&
      same([...createdIds.keys()], readers.slice(0, createdIds.size).map(item => item.service)) &&
      Array.isArray(census) && census.length === carriers.length - readers.length + createdIds.size &&
      Buffer.isBuffer(worker) && Buffer.isBuffer(api));

    const facts = new Map();
    const excluded = new Set(carriers.map(old => old.id));
    for (const fact of prior.facts) {
      const [service, id, created, finished] = fact;
      const old = carriers.find(item => item.service === service);
      check(Array.isArray(fact) && fact.length === 4 && old && !facts.has(service) &&
        digest(id) && created === (old.id !== id));
      if (created) {
        check(!excluded.has(id) && finished === '0001-01-01T00:00:00Z');
        excluded.add(id);
      } else check(typeof finished === 'string' && Number.isFinite(Date.parse(finished)));
      facts.set(service, {id, created, finished});
    }

    const targets = carriers.filter(old => facts.get(old.service)?.created !== false);
    check(same(targets.map(old => old.service), readers.map(item => item.service)) &&
      (facts.size === 1 || targets.length === 1 || targets.length === 2));
    const missing = carriers.find(old => !facts.has(old.service));
    const role = (missing ?? targets[0]).service === 'backend' ? 'WORKER' : 'API';
    check(prior.reason === (!missing && targets.length === 2 ? 'BIOMETRIC_ENROLLMENT_PAIR_CREATED_HOLD' :
      'BIOMETRIC_ENROLLMENT_' + role + (missing ? '_CENSUS_GAP_HOLD' : '_CREATED_PEER_EXITED_HOLD')));

    const current = new Map(census.map(row => [row.Id, row]));
    check(current.size === census.length);
    const rows = [];
    for (const old of carriers) {
      const {service} = old;
      const fact = facts.get(service);
      const {previousVersion, mounts} = metadata.get(service);
      check(digest(old.id) && Array.isArray(mounts) && hash(mounts.map(hash).sort()) === old.mountsSha256 &&
        typeof previousVersion === 'string' && /^[0-9][0-9A-Za-z.+_-]*$/.test(previousVersion));
      const exited = fact?.created === false;
      if (!exited) {
        const item = readers.find(reader => reader.service === service);
        check(Object.isFrozen(item) && item.previousId === old.id && item.image === old.image &&
          item.mountsSha256 === old.mountsSha256 && digest(item.configHash) &&
          (fact ? item.state === 'created' && item.observedId === fact.id :
            item.state === 'census-gap' && item.observedId === null));
        // An unrecorded service has no corresponding row. Any such row
        // remains unmatched and rejects the entire observation.
        if (!createdIds.has(service)) continue;
      }
      const id = exited ? old.id : createdIds.get(service);
      const row = current.get(id);
      check(digest(id) && (exited || !excluded.has(id)) && current.delete(id) &&
        row.Config.Labels['com.docker.compose.service'] === service &&
        row.Config.Labels['com.docker.compose.version'] === previousVersion);
      if (!exited) {
        rows.push(row);
        continue;
      }

      // This peer never left its original container. Its original restart
      // policy and config hash need not match a newly rendered cold create.
      const {State:state, Config:config, HostConfig:host} = row;
      const labels = config.Labels;
      const backend = service === 'backend';
      const spec = JSON.parse((backend ? worker : api).toString('utf8')).services[service];
      check(row.Name === '/sabalanerp-' + service + '-1' && row.Image === old.image &&
        config.Image === old.image && spec.image === old.image &&
        labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.oneoff'] === 'False' &&
        labels['io.sabalan.performance.source-commit'] === spec.environment.APP_COMMIT &&
        (backend ? old.image === inventory.previousBackend :
          labels['io.sabalan.browser.build-id'] === spec.environment.ERP_API_BUILD_ID &&
          spec.environment.ERP_API_WORKER_SHA256 === inventory.priorWorker) &&
        state.Status === 'exited' && state.FinishedAt === fact.finished && state.Error === '' &&
        state.Pid === 0 && state.ExitCode === 0 && hash([state.StartedAt, row.RestartCount]) === old.lifetimeSha256 &&
        [state.Running, state.Restarting, state.Dead, state.Paused, state.OOMKilled, host.AutoRemove,
          host.Privileged, host.PublishAllPorts].every(flag => flag === false) &&
        !host.PidMode && !host.Init && !host.CapAdd?.length && !Object.keys(host.PortBindings ?? {}).length &&
        ['no','unless-stopped'].includes(host.RestartPolicy.Name) && host.RestartPolicy.MaximumRetryCount === 0 &&
        (host.NetworkMode === 'sabalanerp_app_network' || (backend && host.NetworkMode === 'none')) &&
        same(config.Cmd, ['sh','scripts/with-backend-control-ownership.sh','sh','scripts/start-backend.sh']) &&
        (config.Entrypoint === null || same(config.Entrypoint, ['docker-entrypoint.sh'])) &&
        same(host.GroupAdd ?? [], spec.group_add) && config.StopTimeout === 300);
      assertServingContext(row);
      const environment = Object.create(null);
      for (const line of config.Env) {
        const split = line.indexOf('=');
        const key = line.slice(0, split);
        check(split > 0 && !Object.hasOwn(environment, key) && key !== 'BIOMETRIC_WORKSTATION_REGISTRY_DIR');
        environment[key] = line.slice(split + 1).replaceAll('$', () => '$$');
      }
      if (!backend) {
        environment.ERP_API_WORKER_SHA256 = retainedWorkerBinding(old, environment.ERP_API_WORKER_SHA256, inventory.priorWorker);
      }
      check(same({...environment}, spec.environment));
      const tuples = row.Mounts.map(m => [m.Type, m.Name ?? null, m.Source ?? null,
        m.Destination, m.RW, m.Mode ?? null, m.Propagation ?? null]);
      check(new Set(tuples.map(m => m[3])).size === tuples.length &&
        hash(tuples.map(hash).sort()) === old.mountsSha256);
    }
    check(current.size === 0);
    const prefix = Object.freeze({...plan, readers:Object.freeze(readers.slice(0, createdIds.size))});
    verifyLegacyCreated({plan:prefix, inventory, rows}, worker, api);
  } catch {
    throw failure();
  }
}
