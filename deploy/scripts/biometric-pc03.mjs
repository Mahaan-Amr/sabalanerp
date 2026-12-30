import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const safeId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

export function validateWorkstations(value, allowEmpty = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (!allowEmpty && !Object.keys(value).length)) throw new Error('Invalid workstation configuration.');
  const validateKey = key => {
    if (typeof key !== 'string' || Buffer.from(key, 'base64').length !== 32 || Buffer.from(key, 'base64').toString('base64') !== key) throw new Error('Invalid workstation key.');
  };
  for (const [id, config] of Object.entries(value)) {
    if (!safeId.test(id) || !config || Object.keys(config).sort().join(',') !== 'activeTransportKeyId,commandSecretBase64,transportKeysBase64') throw new Error('Invalid workstation fields.');
    validateKey(config.commandSecretBase64);
    if (!safeId.test(config.activeTransportKeyId) || !config.transportKeysBase64 || Array.isArray(config.transportKeysBase64) || !Object.hasOwn(config.transportKeysBase64, config.activeTransportKeyId)) throw new Error('Invalid transport configuration.');
    for (const [keyId, key] of Object.entries(config.transportKeysBase64)) {
      if (!safeId.test(keyId)) throw new Error('Invalid transport key identifier.');
      validateKey(key);
    }
  }
  return value;
}

function parseWorkstationDocument(text) {
  const invalid = () => new Error('Invalid biometric workstation document.');
  if (typeof text !== 'string' || Buffer.byteLength(text) > 256 * 1024) throw invalid();
  let document;
  try { document = JSON.parse(text); } catch { throw invalid(); }
  // Match the registry's plain ASCII format. JSON.parse alone drops duplicate
  // workstation IDs or secret fields before the uniqueness checks can see them.
  validateWorkstations(document);
  if (Object.values(document).some(station => typeof station.activeTransportKeyId !== 'string' ||
      typeof station.transportKeysBase64 !== 'object') ||
      text.replace(/[\t\r\n ]/g, '') !== JSON.stringify(document)) throw invalid();
  return document;
}

function verifyBaseReader(row, api, baseJson, registered = false) {
  const service = row.Config.Labels['com.docker.compose.service'];
  const entries = new Map();
  for (const line of row.Config.Env) {
    const split = line.indexOf('=');
    const name = line.slice(0, split);
    if (split < 1 || entries.has(name)) throw new Error('Ambiguous reader environment.');
    entries.set(name, line.slice(split + 1));
  }
  const role = entries.get('BACKEND_RUNTIME_ROLE') ?? 'standalone';
  if ((api ? !/^backend-api-[a-f0-9]{48}$/.test(service) || role !== 'erp-api'
           : service !== 'backend' || role !== 'standalone') ||
      entries.get('SABALAN_DATABASE_TRANSPORT') !== 'native-postgres-v1' ||
      entries.get('BIOMETRIC_WORKSTATIONS_JSON') !== baseJson) {
    throw new Error('Biometric reader does not match the protected base.');
  }
  const target = '/run/sabalan-biometric-registry';
  const mounts = row.Mounts.filter(mount => path.posix.resolve('/', mount.Destination) === target);
  const [mount] = mounts;
  if (registered ? entries.get('BIOMETRIC_WORKSTATION_REGISTRY_DIR') !== target ||
      mounts.length !== 1 || mount.Type !== 'bind' || mount.Source !== '/var/lib/sabalanerp/biometric-registry' ||
      mount.Destination !== target || mount.RW !== false || mount.Propagation !== 'rprivate' :
      entries.has('BIOMETRIC_WORKSTATION_REGISTRY_DIR') || mounts.length) {
    throw new Error('Biometric reader does not match the protected base.');
  }
  return entries;
}

// The protected caller owns the pinned reader inventory, custody and release
// gates. The resulting document is private and must never be logged.
export function validatePc03Addition({ baseJson, activeApi, worker, provisioningJson }) {
  verifyBaseReader(activeApi, true, baseJson);
  verifyBaseReader(worker, false, baseJson);
  return additiveCandidate(baseJson, provisioningJson);
}

function additiveCandidate(baseJson, provisioningJson) {
  const pc03 = 'SABALAN-ACCOUNTING-PC03';
  const base = parseWorkstationDocument(baseJson);
  const addition = parseWorkstationDocument(provisioningJson);
  if (!Object.hasOwn(base, 'SABALAN-ACCOUNTING-PC02') || !Object.hasOwn(base, 'SABALAN-LAPTOP-BIOMINI')) {
    throw new Error('Incomplete protected workstation inventory.');
  }
  if (Object.keys(addition).length !== 1 || addition[pc03]?.activeTransportKeyId !== 'transport-v1' ||
      Object.keys(addition[pc03].transportKeysBase64).length !== 1 || Object.hasOwn(base, pc03)) {
    throw new Error('Invalid PC03 addition.');
  }
  const ids = new Set();
  const credentials = new Set();
  for (const [id, station] of Object.entries({ ...base, ...addition })) {
    if (ids.has(id.toUpperCase())) throw new Error('Duplicate workstation identity.');
    ids.add(id.toUpperCase());
    for (const key of [station.commandSecretBase64, ...Object.values(station.transportKeysBase64)]) {
      if (credentials.has(key)) throw new Error('Duplicate workstation credential.');
      credentials.add(key);
    }
  }
  const candidate = baseJson.trimEnd().slice(0, -1) + ',' + JSON.stringify(addition).slice(1);
  parseWorkstationDocument(candidate);
  return candidate;
}

function privateComparison(compare) {
  try { return compare(); } catch {
    // Neither parser diagnostics nor malformed inspect values may cross this boundary.
    throw new Error('Native PC03 comparison failed.');
  }
}

// Use the protected reader inventory's carrier and binding fields. The caller
// authenticates the publication, claims and complete census under its lease.
function nativePair({ carriers, readers }, rows, document, registered = false) {
  const requireMatch = condition => { if (!condition) throw new Error(); };
  requireMatch([carriers, rows].every(list => Array.isArray(list) && list.length === 2) &&
    Array.isArray(readers) && carriers[0].id !== carriers[1].id);
  // Before enrollment, the publication can also bind a browser build
  // directly to the Worker. Only registration receives the API-only view.
  const workerBindings = readers.filter(item => item.service === 'backend');
  const apiBindings = readers.filter(item => item.service !== 'backend');
  requireMatch(apiBindings.length === 1 && workerBindings.length <= (registered ? 0 : 1));
  const [{ service, buildId, image }] = apiBindings;
  if (workerBindings.length) {
    const direct = workerBindings[0];
    requireMatch(typeof direct.buildId === 'string' && /^[a-z][a-z0-9_-]{7,95}$/.test(direct.buildId) &&
      direct.buildId !== buildId && direct.image === carriers.find(item => item.service === 'backend').image);
  }
  requireMatch(typeof buildId === 'string' && /^[a-z][a-z0-9_-]{7,95}$/.test(buildId) &&
    service === 'backend-api-' + hash(buildId).slice(0, 48));
  function pinned(name) {
    const pin = carriers.find(item => item.service === name);
    const row = rows.find(item => item.Id === pin.id);
    const { State: state, RestartCount: count, Config: { Labels: labels } } = row;
    requireMatch(typeof row.Id === 'string' && /^[a-f0-9]{64}$/.test(row.Id) &&
      typeof row.Image === 'string' && /^sha256:[a-f0-9]{64}$/.test(row.Image) && row.Image === pin.image &&
      row.Name === '/sabalanerp-' + name + '-1' && labels['com.docker.compose.service'] === name &&
      labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.oneoff'] === 'False');
    requireMatch(state.Status === 'running' && state.Running === true && state.Health.Status === 'healthy' &&
      state.Paused === false && state.Restarting === false && state.OOMKilled === false &&
      state.Dead === false && state.Error === '' && Number.isSafeInteger(state.Pid) && state.Pid > 1 &&
      typeof state.StartedAt === 'string' && Number.isFinite(Date.parse(state.StartedAt)) &&
      Number.isSafeInteger(count) && count >= 0 &&
      hash(JSON.stringify([state.Pid, state.StartedAt, count])) === pin.instanceSha256);
    const env = verifyBaseReader(row, name === service, document, registered);
    if (name === service) requireMatch(image === row.Image && labels['io.sabalan.browser.build-id'] === buildId &&
      env.get('ERP_API_BUILD_ID') === buildId && env.get('ERP_API_IMAGE') === image);
    return row;
  }
  return { activeApi: pinned(service), worker: pinned('backend') };
}

function binding(baseJson, provisioningJson, candidate) {
  return hash(JSON.stringify(['sabalan-pc03-addition/v1', baseJson, provisioningJson, candidate]));
}

export function preflightNativePc03(input) {
  return privateComparison(() => {
    const { baseJson, provisioningJson, rows } = input;
    const inventory = structuredClone(input.inventory);
    const pair = nativePair(inventory, rows, baseJson);
    const candidate = validatePc03Addition({ ...pair, baseJson, provisioningJson });
    // Replacement and rollback may recreate both containers. Require fresh
    // authenticated pins for each readback, retaining the original documents.
    const readback = document => fresh => privateComparison(() => {
      nativePair(fresh.inventory, fresh.rows, document);
    });
    return Object.freeze({
      bindingSha256: () => binding(baseJson, provisioningJson, candidate),
      verifyOriginal: fresh => privateComparison(() => { nativePair(inventory, fresh, baseJson); }),
      verifyCandidate: readback(candidate),
      verifyPrevious: readback(baseJson),
    });
  });
}

// Generation one is the unchanged base with an empty registry. Only the
// protected writer may publish the separate generation-two addition.
export function bindPc03Registration({baseJson, provisioningJson, bindingSha256, inventory}) {
  return privateComparison(() => {
    const candidate = additiveCandidate(baseJson, provisioningJson);
    if (binding(baseJson, provisioningJson, candidate) !== bindingSha256) throw new Error();
    const pins = structuredClone(inventory);
    const check = expected => observed => privateComparison(() => {
      nativePair(pins, observed.rows, baseJson, true);
      if (!isDeepStrictEqual(observed.entries, expected)) throw new Error();
    });
    return Object.freeze({verifyEmpty:check({}), verifyPublished:check(JSON.parse(provisioningJson))});
  });
}

// The protected reader owns the pipe. Never propagate callback output or
// diagnostics, and clear the caller's mutable frame on every exit.
export function consumePc03Frame(frame, consume) {
  privateComparison(() => {
    try {
      if (!Buffer.isBuffer(frame) || !frame.length || frame.length > 4096 ||
          frame.some(byte => byte > 127)) throw new Error();
      consume(frame.toString('utf8'));
    } finally { frame.fill(0); }
  });
}

// Additional semantic checks only. The host authenticates the signature,
// operation, request bytes, issuer, lease and carrier claims before this cut.
export function verifyPc03Decision(proof, binding, preparation, now) {
  privateComparison(() => {
    if (!isDeepStrictEqual(proof.registration, binding) || !isDeepStrictEqual(proof.preparation, preparation) ||
        !Number.isSafeInteger(proof.validFrom) || proof.validFrom > now ||
        !Number.isSafeInteger(proof.expiresAt) || proof.expiresAt <= now + 30000 ||
        proof.encryptedBackup !== (preparation ? preparation.reference : binding.recoveryReference) ||
        proof.registryMemberSha256 !== (preparation ? binding.proposedMemberSha256 : binding.currentMemberSha256)) {
      throw new Error();
    }
  });
}

// The authenticated registry prefix ends with generation one's checkpoint.
// Return only the distinct backup reference for the issuer's current-member check.
export function verifyPc03Journal(scope, suffix, preparation, evidence) {
  return privateComparison(() => {
    const {actor, operationId, releaseId, deploymentId, recoveryReference:previous} = scope;
    const common = {actor, operationId, releaseId, previous, action:'add', workstationId:'SABALAN-ACCOUNTING-PC03'};
    const current = suffix[1].details.reference;
    const reference = suffix[3].details.reference;
    const events = ['started','stored','protected','stored','prepared'];
    if (evidence !== undefined) events.push('completed');
    if (!isDeepStrictEqual(suffix.map(row => row.event), events) ||
        ![current, reference, previous].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ||
        new Set([current, reference, previous]).size !== 3 ||
        !isDeepStrictEqual(preparation, {generation:2, previous, reference, operationId, journalAnchor:suffix[4].hash}) ||
        (evidence !== undefined && !isDeepStrictEqual(evidence,
          {generation:2, recoveryReference:reference, journalAnchor:suffix[5].hash}))) throw new Error();
    let prior = scope.journalAnchor;
    for (const [i,row] of suffix.entries()) {
      if (row.deploymentId !== deploymentId || row.phase !== 'BIOMETRIC_REGISTRY' || row.previousHash !== prior ||
          !isDeepStrictEqual(row.details, {...common, ...(i ? {reference:i < 3 ? current : reference} : {}),
            ...(row.event === 'stored' ? {phase:i === 1 ? 'current' : 'proposed'} : {})})) throw new Error();
      prior = row.hash;
    }
    return current;
  });
}

export function checkPc03Members(request, members) {
  return privateComparison(() => {
    const {kind, currentMemberSha256:current, proposedMemberSha256:next, recoveryReference:prior} = request;
    if (![current, next, prior].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ||
        current === next || members[prior].registryMemberSha256 !== current) throw new Error();
    if (kind === 'registration' && isDeepStrictEqual(Object.keys(members), [prior])) return;
    const {currentBackup, preparation:{reference}} = request;
    const refs = [prior, currentBackup, reference];
    if (kind !== 'registration-prepared' || new Set(refs).size !== 3 ||
        !isDeepStrictEqual(Object.keys(members).sort(), refs.sort()) ||
        members[currentBackup].registryMemberSha256 !== current ||
        members[reference].registryMemberSha256 !== next) throw new Error();
  });
}
