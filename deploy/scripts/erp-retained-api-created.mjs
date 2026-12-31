import {nativeApiSlotBind, legacyApiHealthTest, retainedMaintenanceTest, retainedWorkerBinding} from './erp-api-carrier.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {registrySource, registryTarget} from './biometric-registry-binding.mjs';

const setting = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_RETAINED_API_CREATED_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function environment(lines) {
  const values = new Map();
  for (const line of lines) {
    const split = line.indexOf('=');
    const key = line.slice(0,split);
    check(typeof line === 'string' && split > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
      !values.has(key) && !key.startsWith('DEPLOYMENT_SMS_') &&
      !['ERP_API_QA_SHA256','DEPLOYMENT_LEASE_TOKEN','SABALAN_DIRECT_TARGET','DEPLOYMENT_ACCOUNTING_GRANT_SHA256'].includes(key));
    values.set(key,line.slice(split+1));
  }
  return values;
}

function configuration(row, api) {
  const {Hostname, Labels, Env, ...rest} = row.Config;
  check(Hostname === row.Id.slice(0,12) && rest.Image === api.image && same(rest.Cmd,api.command) &&
    Array.isArray(rest.Healthcheck.Test) && rest.Healthcheck.Test[0] === 'CMD' &&
    Labels['com.docker.compose.image'] === api.image && Labels['com.docker.compose.container-number'] === '1');
  for (const [key,value] of Object.entries(api.requiredLabels)) check(Labels[key] === value);
  const labels = Object.fromEntries(Object.entries(Labels).filter(([k]) => !k.startsWith('com.docker.compose.')));
  // Replace only the role-only probe on the exact archived predecessor.
  // Compare all timing, retry, mount and launch fields without normalization.
  if (row.Id === '54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c') {
    check(row.Image === 'sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13' &&
      api.service === 'backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54' &&
      same(rest.Healthcheck.Test,legacyApiHealthTest));
    rest.Healthcheck = {...rest.Healthcheck, Test:retainedMaintenanceTest};
  }
  return {labels,rest};
}

function indexed(list, key) {
  const result = new Map();
  for (const item of list) {
    const target = item[key];
    check(typeof target === 'string' && target.startsWith('/') && !result.has(target));
    result.set(target,item);
  }
  return result;
}

function mounts(row, created, pin) {
  const entries = indexed(row.Mounts,'Destination');
  if (created) {
    const bind = entries.get(registryTarget);
    check(bind.Type === 'bind' && bind.Source === registrySource && bind.RW === false &&
      bind.Propagation === 'rprivate' && ['', 'ro', 'ro,rprivate', 'rprivate,ro'].includes(bind.Mode));
    entries.delete(registryTarget);
  }
  const hashes = [];
  for (const m of entries.values()) {
    // Docker can report Mode "z" on a named volume. It is not a write
    // grant. Preserve the exact pinned mode and compare RW independently.
    check(m.Destination !== registryTarget && m.Source !== registrySource && typeof m.RW === 'boolean' &&
      typeof m.Mode === 'string' && (m.Type === 'volume' ? typeof m.Name === 'string' && m.Driver === 'local' :
        m.Type === 'bind' && (m.Propagation === 'rprivate' || nativeApiSlotBind(m,row.Config.Labels['com.docker.compose.service'])) && !/(^|,)[zZ](,|$)/.test(m.Mode)));
    hashes.push(sha([m.Type,m.Name ?? null,m.Source ?? null,m.Destination,m.RW,m.Mode,m.Propagation ?? null]));
  }
  check(sha(hashes.sort()) === pin);
  return entries;
}

function hostConfiguration(row, created, api) {
  const {RestartPolicy, Binds, Mounts, ...host} = row.HostConfig;
  check(RestartPolicy.MaximumRetryCount === 0 &&
    (created ? RestartPolicy.Name === 'no' : ['unless-stopped','no'].includes(RestartPolicy.Name)) &&
    host.Privileged === false && host.AutoRemove === false && !host.Init && !host.PidMode &&
    !host.CapAdd?.length && host.PublishAllPorts === false && !Object.keys(host.PortBindings ?? {}).length &&
    host.NetworkMode === api.networkMode && host.NetworkMode === 'sabalanerp_app_network');
  const specs = indexed(Mounts ?? [],'Target');
  if (created) {
    // The registry must be a structured bind. Short syntax may create a
    // missing directory and cannot attest the required create_host_path:false.
    const bind = specs.get(registryTarget);
    check(bind.Type === 'bind' && bind.Source === registrySource && bind.ReadOnly === true &&
      bind.BindOptions?.Propagation === 'rprivate' && !bind.BindOptions.CreateMountpoint &&
      !bind.BindOptions.NonRecursive && !bind.BindOptions.ReadOnlyNonRecursive);
    specs.delete(registryTarget);
  }
  check(!specs.has(registryTarget));
  return {host, specs, binds:[...(Binds ?? [])].sort()};
}

function network(row, api) {
  const {Networks,Ports} = row.NetworkSettings;
  check(!Object.keys(Ports ?? {}).length && same(Object.keys(Networks),[api.networkMode]));
  const endpoint = Networks[api.networkMode];
  // Runtime endpoint addresses disappear on stop. Compare the configured
  // endpoint, including explicit IP requests, rather than a former lease.
  const aliases = [...(endpoint.Aliases ?? [])].sort();
  check(aliases.includes(api.service));
  const {IPAMConfig, Links, DriverOpts, GwPriority} = endpoint;
  return {aliases, IPAMConfig, Links, DriverOpts, GwPriority};
}

// Private, synchronous comparison at inspectCreatedReaders. The installation
// owner supplies its authenticated createdErpApiCarrierPlan and both full
// inspect rows under the live gate. Never expose them through readerView.
// This supplements verifyCreatedErpApiCarrier and verifyBiometricFleet.
export function verifyRetainedApiCreated(input) {
  try {
    const {api, previous, created} = input;
    check(api.format === 'sabalan-created-erp-api-plan/v1' &&
      api.requiredEnvironment.APP_COMMIT === '0607764cfee13baed3ee7638acd966e5e711daaf' &&
      api.requiredEnvironment[setting] === registryTarget &&
      digest(previous.Id) && previous.Id === api.predecessor.id &&
      digest(created.Id) && created.Id !== previous.Id &&
      [previous,created].every(row => row.Name === api.name && row.Image === api.image &&
        row.State.Running === false && row.State.Pid === 0 && row.State.ExitCode === 0 && row.State.Error === '' &&
        !row.State.Restarting && !row.State.Paused && !row.State.Dead && !row.State.OOMKilled) &&
      previous.State.Status === 'exited' && created.State.Status === 'created' && created.RestartCount === 0 &&
      created.State.StartedAt === '0001-01-01T00:00:00Z' && created.State.FinishedAt === created.State.StartedAt);
    const oldNetwork = previous.NetworkSettings.Networks[api.networkMode];
    const newNetwork = created.NetworkSettings.Networks[api.networkMode];
    if (oldNetwork.NetworkID && newNetwork.NetworkID) check(oldNetwork.NetworkID === newNetwork.NetworkID);
    const expected = environment(previous.Config.Env);
    check(!expected.has(setting) && expected.has('BIOMETRIC_WORKSTATIONS_JSON'));
    const key = 'ERP_API_WORKER_SHA256';
    expected.set(key,retainedWorkerBinding(api.predecessor,expected.get(key),api.requiredEnvironment[key]));
    expected.set(setting,registryTarget);
    for (const [key,value] of Object.entries(api.requiredEnvironment)) check(expected.get(key) === value);
    check(same(expected,environment(created.Config.Env)) &&
      same(configuration(previous,api),configuration(created,api)) &&
      same(hostConfiguration(previous,false,api),hostConfiguration(created,true,api)) &&
      same(network(previous,api),network(created,api)) &&
      same(mounts(previous,false,api.predecessor.mountsSha256),mounts(created,true,api.predecessor.mountsSha256)));
  } catch {
    // No assertion diff, Docker metadata or environment material may escape.
    throw failure();
  }
}
