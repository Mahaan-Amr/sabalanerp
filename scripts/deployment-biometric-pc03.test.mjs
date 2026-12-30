import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePc03Addition } from './deployment-biometric-configuration.mjs';

const pc03 = 'SABALAN-ACCOUNTING-PC03';
const key = n => Buffer.alloc(32, n).toString('base64');
const station = n => ({
  commandSecretBase64: key(n),
  activeTransportKeyId: 'transport-v1',
  transportKeysBase64: { 'transport-v1': key(n + 1) },
});
const previous = {
  'SABALAN-ACCOUNTING-PC02': station(1),
  'SABALAN-LAPTOP-BIOMINI': station(3),
};
previous['SABALAN-ACCOUNTING-PC02'].transportKeysBase64.retired = key(5);
const baseJson = JSON.stringify(previous, null, 2);
function reader(api) {
  return {
    Config: {
      Labels: { 'com.docker.compose.service': api ? 'backend-api-' + 'a'.repeat(48) : 'backend' },
      Env: ['SABALAN_DATABASE_TRANSPORT=native-postgres-v1', 'BIOMETRIC_WORKSTATIONS_JSON=' + baseJson,
        'BACKEND_RUNTIME_ROLE=' + (api ? 'erp-api' : 'standalone')],
    },
    Mounts: [],
  };
}
const request = (addition = { [pc03]: station(6) }) => ({
  baseJson, activeApi: reader(true), worker: reader(false), provisioningJson: JSON.stringify(addition),
});

test('one PC03 addition preserves all existing workstation entries and retired keys', () => {
  const candidate = validatePc03Addition(request());
  assert.deepEqual(JSON.parse(candidate), { ...previous, [pc03]: station(6) });
  assert.ok(candidate.startsWith(baseJson.slice(0, -1)));
  for (const addition of [{}, { PC04: station(6) }, { [pc03]: station(6), PC04: station(8) },
    { [pc03]: { ...station(6), activeTransportKeyId: 'other', transportKeysBase64: { other: key(7) } } },
    { [pc03]: { ...station(6), transportKeysBase64: { 'transport-v1': key(7), extra: key(8) } } }]) {
    assert.throws(() => validatePc03Addition(request(addition)));
  }
});

function withBase(document) {
  const input = request();
  input.baseJson = document;
  for (const row of [input.activeApi, input.worker]) row.Config.Env[1] = 'BIOMETRIC_WORKSTATIONS_JSON=' + document;
  return input;
}

test('matching readers cannot omit either protected workstation from the PC03 base', () => {
  for (const id of Object.keys(previous)) {
    const incomplete = { ...previous, OTHER: station(8) };
    delete incomplete[id];
    assert.throws(() => validatePc03Addition(withBase(JSON.stringify(incomplete))));
  }
});

test('rejects aliases and credential reuse across stations, purposes and key history', () => {
  for (const n of [1, 2, 3, 4, 5, 7]) {
    const addition = { [pc03]: { ...station(6), commandSecretBase64: key(n) } };
    assert.throws(() => validatePc03Addition(request(addition)));
  }
  assert.throws(() => validatePc03Addition(request({ [pc03]: station(0) })));
  for (const id of [pc03, pc03.toLowerCase(), 'sabalan-accounting-pc02']) {
    assert.throws(() => validatePc03Addition(withBase(JSON.stringify({ ...previous, [id]: station(9) }))));
  }
  assert.throws(() => validatePc03Addition(withBase(JSON.stringify({ ...previous, OTHER: station(1) }))));
});

test('requires a single matching native base in the active API, Worker and protected configuration', () => {
  for (const role of ['activeApi', 'worker']) {
    for (const mutate of [
      row => row.Config.Env.splice(1, 1),
      row => row.Config.Env.push(row.Config.Env[1]),
      row => { row.Config.Env[1] = 'BIOMETRIC_WORKSTATIONS_JSON=' + JSON.stringify({ OTHER: station(8) }); },
      row => row.Config.Env.shift(),
      row => row.Config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR=/private'),
      row => row.Mounts.push({ Destination: '/run/sabalan-biometric-registry' }),
      row => { row.Config.Labels = reader(role !== 'activeApi').Config.Labels; },
    ]) {
      const input = request();
      mutate(input[role]);
      assert.throws(() => validatePc03Addition(input));
    }
  }
  assert.throws(() => validatePc03Addition({ ...request(), worker: reader(true) }));
  assert.throws(() => validatePc03Addition({ ...request(), baseJson: JSON.stringify({ OTHER: station(8) }) }));
});

test('rejects duplicate JSON members, coerced IDs and malformed private input without parser excerpts', () => {
  const valid = request().provisioningJson;
  for (const input of [
    withBase('{"OTHER":' + JSON.stringify(station(8)) + ',"OTHER":' + JSON.stringify(station(9)) + '}'),
    withBase(JSON.stringify({ OTHER: { ...station(8), activeTransportKeyId: ['transport-v1'] } })),
    { ...request(), provisioningJson: valid.slice(0, -1) + ',' + valid.slice(1) },
    { ...request(), provisioningJson: valid.replace('"transport-v1":', '"transport-v1":"bad","transport-v1":') },
    { ...request(), provisioningJson: 'private-input-must-stay-secret' },
    withBase('private-input-must-stay-secret'),
  ]) {
    assert.throws(() => validatePc03Addition(input), { message: 'Invalid biometric workstation document.' });
  }
});

test('refuses an addition that would exceed the registry document limit', () => {
  const full = baseJson.padStart(256 * 1024);
  assert.throws(() => validatePc03Addition(withBase(full)));
});
