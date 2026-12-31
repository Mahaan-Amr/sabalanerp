import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { preflightNativePc03, validatePc03Addition } from './deployment-biometric-configuration.mjs';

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

const sha = value => createHash('sha256').update(value).digest('hex');
function observation(document = baseJson, offset = 0) {
  const buildId = 'erp_release_12';
  const service = 'backend-api-' + sha(buildId).slice(0, 48);
  const rows = [true, false].map(api => {
    const row = reader(api);
    const name = api ? service : 'backend';
    const number = offset + (api ? 1 : 2);
    row.Id = sha('container' + number);
    row.Image = 'sha256:' + sha('image' + number);
    row.Name = '/sabalanerp-' + name + '-1';
    row.RestartCount = 0;
    row.State = { Pid: 300 + number, StartedAt: '2026-12-30T12:00:00Z', Running: true,
      Status: 'running', Health: { Status: 'healthy' }, Restarting: false, Paused: false,
      Dead: false, OOMKilled: false, Error: '' };
    row.Config.Labels = { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': name,
      'com.docker.compose.oneoff': 'False' };
    row.Config.Env[1] = 'BIOMETRIC_WORKSTATIONS_JSON=' + document;
    if (api) {
      row.Config.Labels['io.sabalan.browser.build-id'] = buildId;
      row.Config.Env.push('ERP_API_BUILD_ID=' + buildId, 'ERP_API_IMAGE=' + row.Image);
    }
    return row;
  });
  const carriers = rows.map(row => ({ service: row.Config.Labels['com.docker.compose.service'],
    id: row.Id, image: row.Image, instanceSha256: sha(JSON.stringify([row.State.Pid, row.State.StartedAt, 0])) }));
  return { rows, inventory: { carriers, readers: [{ service, buildId, image: rows[0].Image }] } };
}
const preflight = () => ({ ...observation(), baseJson, provisioningJson: request().provisioningJson });

test('native preflight keeps the original healthy pair pinned across a fresh census without disclosing keys', () => {
  const input = preflight();
  const result = preflightNativePc03(input);
  assert.equal(JSON.stringify(result), '{}');
  assert.equal(result.verifyOriginal(observation().rows.reverse()), undefined);
  input.rows[1].Id = input.inventory.carriers[1].id = sha('replacement');
  assert.throws(() => result.verifyOriginal(input.rows));
});

test('both effective readers must have the exact addition or exact restored bytes against fresh pins', () => {
  const result = preflightNativePc03(preflight());
  const candidate = baseJson.slice(0, -1) + ',"SABALAN-ACCOUNTING-PC03":' + JSON.stringify(station(6)) + '}';
  for (const [verify, expected, wrong] of [
    [result.verifyCandidate, candidate, baseJson],
    [result.verifyPrevious, baseJson, candidate],
  ]) {
    assert.equal(verify(observation(expected, 10)), undefined);
    for (const index of [0, 1]) {
      for (const drift of [wrong, expected + ' ', expected.replace(key(5), key(9)), expected.replace(key(3), key(9))]) {
        const input = observation(expected, 10);
        input.rows[index].Config.Env[1] = 'BIOMETRIC_WORKSTATIONS_JSON=' + drift;
        assert.throws(() => verify(input), { message: 'Native PC03 comparison failed.' });
      }
      const changed = observation(expected, 10);
      changed.rows[index].RestartCount++;
      assert.throws(() => verify(changed));
    }
  }
});

test('preflight rejects incomplete, substituted or unhealthy readers and never forwards diagnostics', () => {
  for (const change of [
    input => input.rows.pop(),
    input => input.rows.push(input.rows[0]),
    input => input.inventory.carriers.reverse().pop(),
    input => input.inventory.carriers.push(input.inventory.carriers[1]),
    input => input.inventory.readers.push(input.inventory.readers[0]),
    input => { input.inventory.readers[0].buildId = 'erp_changed'; },
    input => { input.provisioningJson = 'private-invalid-json'; },
    input => { input.rows[0].Config.Env.push('ERP_API_IMAGE=private-value'); },
    input => { input.rows[0].Config.Labels['io.sabalan.browser.build-id'] = 'erp_changed'; },
    ...[0, 1].flatMap(index => [
      row => { row.Id = sha('changed'); },
      row => { row.Image = 'sha256:' + sha('changed'); },
      row => { row.State.Pid++; },
      row => { row.State.StartedAt = '2026-12-30T12:01:00Z'; },
      row => { row.State.Health.Status = 'starting'; },
      row => { row.State.Paused = true; },
      row => { row.Config.Labels['com.docker.compose.project'] = 'another'; },
      row => { row.Config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR='); },
      row => { row.Mounts.push({ Destination: '/run/sabalan-biometric-registry/' }); },
    ].map(mutate => input => mutate(input.rows[index]))),
  ]) {
    const input = preflight();
    change(input);
    assert.throws(() => preflightNativePc03(input), { message: 'Native PC03 comparison failed.' });
  }
});

test('the private preflight pin binds the exact original base and installer bytes', () => {
  const input = preflight();
  const pin = preflightNativePc03(input).bindingSha256();
  assert.match(pin, /^[a-f0-9]{64}$/);
  assert.equal(preflightNativePc03(preflight()).bindingSha256(), pin);
  for (const change of [
    {provisioningJson: input.provisioningJson + '\n'},
    {provisioningJson: request({[pc03]: station(8)}).provisioningJson},
    {baseJson: baseJson + ' ', ...observation(baseJson + ' ')},
  ]) assert.notEqual(preflightNativePc03({...input, ...change}).bindingSha256(), pin);
});

function registeredPair() {
  const pair = observation(baseJson, 10);
  for (const row of pair.rows) {
    row.Config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR=/run/sabalan-biometric-registry');
    row.Mounts.push({Destination:'/run/sabalan-biometric-registry', Type:'bind', RW:false,
      Source:'/var/lib/sabalanerp/biometric-registry', Propagation:'rprivate'});
    row.HostConfig = {Privileged:false};
  }
  return pair;
}

test('live registration keeps both approved bases intact and requires only the original PC03 in the registry', async () => {
  const { bindPc03Registration } = await import('../deploy/scripts/biometric-pc03.mjs');
  const input = {baseJson, provisioningJson:request().provisioningJson, inventory:registeredPair().inventory,
    bindingSha256:preflightNativePc03(preflight()).bindingSha256()};
  const bound = bindPc03Registration(input);
  const check = {rows:registeredPair().rows, entries:{[pc03]:station(6)}};
  assert.equal(bound.verifyEmpty({...check, entries:{}}), undefined);
  assert.throws(() => bound.verifyEmpty(check));
  assert.equal(bound.verifyPublished(check), undefined);
  assert.equal(JSON.stringify(bound), '{}');
  const failed = {message:'Native PC03 comparison failed.'};
  for (const entries of [{}, {[pc03]:station(8)}, {...check.entries, OTHER:station(8)}])
    assert.throws(() => bound.verifyPublished({...check, entries}), failed);
  for (const change of [{baseJson:baseJson + ' '}, {provisioningJson:input.provisioningJson + ' '}, {bindingSha256:sha('other')}])
    assert.throws(() => bindPc03Registration({...input, ...change}), failed);
  for (const index of [0,1]) {
    for (const change of [
      row => { row.Config.Env[1] += ' '; },
      row => { row.Config.Env.pop(); },
      row => { row.State.Pid++; },
      row => { row.State.Health.Status = 'starting'; },
      row => { row.Mounts[0].RW = true; },
    ]) {
      const pair = registeredPair();
      change(pair.rows[index]);
      assert.throws(() => bound.verifyPublished({...check, rows:pair.rows}), failed);
    }
  }
});

test('registration review must authorize this input and the measured recovery member for this exact step', async () => {
  const {verifyPc03Decision} = await import('../deploy/scripts/biometric-pc03.mjs');
  const binding = {action:'add', bindingSha256:sha('approved'), recoveryReference:sha('original'),
    currentMemberSha256:sha('legacy'), proposedMemberSha256:sha('addition')};
  const proposed = {generation:2, previous:binding.recoveryReference, reference:sha('proposed'),
    journalAnchor:sha('prepared'), operationId:sha('operation')};
  for (const preparation of [null, proposed]) {
    const proof = {registration:binding, preparation, validFrom:100, expiresAt:32000,
      encryptedBackup:preparation?.reference ?? binding.recoveryReference,
      registryMemberSha256:preparation ? binding.proposedMemberSha256 : binding.currentMemberSha256};
    const check = changes => verifyPc03Decision({...proof, ...changes}, binding, preparation, 1000);
    assert.equal(check({}), undefined);
    for (const change of [{registration:{...binding, bindingSha256:sha('another')}},
      {registration:undefined}, {preparation:preparation ? null : proposed},
      {encryptedBackup:sha('other')}, {registryMemberSha256:sha('other')},
      {validFrom:1001}, {expiresAt:31000}]) assert.throws(() => check(change));
  }
});

test('generation two must journal the preserved current member before the proposed PC03 addition', async () => {
  const {verifyPc03Journal} = await import('../deploy/scripts/biometric-pc03.mjs');
  const scope = {actor:'owner', deploymentId:'registration', releaseId:'release', operationId:sha('operation'),
    recoveryReference:sha('previous'), journalAnchor:sha('checkpoint')};
  const {actor, operationId, releaseId, deploymentId, recoveryReference:previous} = scope;
  const details = {actor, operationId, releaseId, previous, action:'add', workstationId:pc03};
  const current = sha('current');
  const reference = sha('proposed');
  const preparation = {generation:2, previous, reference, operationId, journalAnchor:sha('4')};
  const suffix = ['started','stored','protected','stored','prepared','completed'].map((event,i) => ({
    event, deploymentId, phase:'BIOMETRIC_REGISTRY', hash:sha(String(i)),
    previousHash:i ? sha(String(i-1)) : scope.journalAnchor,
    details:{...details, ...(i ? {reference:i < 3 ? current : reference} : {}),
      ...(event === 'stored' ? {phase:i === 1 ? 'current' : 'proposed'} : {})},
  }));
  const evidence = {generation:2, recoveryReference:reference, journalAnchor:suffix.at(-1).hash};
  assert.equal(verifyPc03Journal(scope, suffix.slice(0,5), preparation), current);
  assert.equal(verifyPc03Journal(scope, suffix, preparation, evidence), current);
  for (const change of [
    rows => rows.splice(2,1),
    rows => { rows[0].previousHash = sha('another'); },
    rows => { rows[2].details.reference = reference; },
    rows => { rows[3].details.phase = 'current'; },
    rows => { rows[4].details.workstationId = 'OTHER'; },
    rows => { rows[5].details.reference = previous; },
  ]) {
    const changed = structuredClone(suffix);
    change(changed);
    assert.throws(() => verifyPc03Journal(scope, changed, preparation, evidence));
  }
});

test('independent PC03 review binds both actual recovery members and the proposed addition', async () => {
  const {checkPc03Members} = await import('../deploy/scripts/biometric-pc03.mjs');
  const current = 'a'.repeat(64), proposed = 'b'.repeat(64), prior = 'c'.repeat(64);
  const old = 'd'.repeat(64), next = 'e'.repeat(64);
  const request = {kind:'registration-prepared', recoveryReference:prior, currentBackup:current,
    preparation:{reference:proposed}, currentMemberSha256:old, proposedMemberSha256:next};
  const members = {[prior]:{registryMemberSha256:old}, [current]:{registryMemberSha256:old},
    [proposed]:{registryMemberSha256:next}};
  checkPc03Members(request, members);
  for (const id of Object.keys(members)) {
    assert.throws(() => checkPc03Members(request, {...members, [id]:{registryMemberSha256:'0'.repeat(64)}}));
  }
  assert.throws(() => checkPc03Members({...request, currentBackup:prior}, members));
  assert.throws(() => checkPc03Members({...request, proposedMemberSha256:old}, members));
});

test('PC03 signed response cannot authorize another stage or an expired lease', async () => {
  const {generateKeyPairSync, sign} = await import('node:crypto');
  const {verifyIndependentResponse} = await import('../deploy/scripts/biometric-independent-response.mjs');
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const file = value => Buffer.from(JSON.stringify(value)+'\n');
  const hash = value => createHash('sha256').update(value).digest('hex');
  const now = Date.now(), operationId = hash('operation'), kind = 'registration';
  const binding = {command:'register-pc03', action:'add', phase:'LEASE_ACQUIRED', workstationId:pc03,
    leaseExpiresAt:now+120000, bindingSha256:hash('input'), releaseId:'release',
    images:[hash('worker'),hash('api')], currentMemberSha256:hash('old'), recoveryReference:hash('original')};
  const request = file({format:'sabalan-biometric-review/v1',kind,operationId,...binding});
  const proof = {target:'production',format:'sabalan-biometric-carriers/v1',operationId,
    recoveryReference:binding.recoveryReference,releaseId:binding.releaseId,images:binding.images,
    registration:binding,preparation:null,encryptedBackup:binding.recoveryReference,
    registryMemberSha256:binding.currentMemberSha256,independentReadback:hash('source'),
    independentAdmission:hash('admit'),restore:hash('restore'),validFrom:now-1,expiresAt:now+60000};
  const proposal = Object.freeze({operationId,kind,binding,proof,requestSha256:hash(request),
    policySha256:hash('policy'),sourceSha256:hash('source')});
  const format = 'sabalan-biometric-independent/v1';
  const payload = file({format,kind,approved:true,requestSha256:hash(request),proof});
  const signature = sign(null,Buffer.concat([Buffer.from(format+'\n'),payload]),privateKey);
  const response = file({payload:payload.toString('base64'),signature:signature.toString('base64')});
  const args = {proposal,request,response,publicKey,now};
  verifyIndependentResponse(args);
  assert.throws(()=>verifyIndependentResponse({...args,now:now+30000}));
  assert.throws(()=>verifyIndependentResponse({...args,proposal:Object.freeze({...proposal,kind:'registration-prepared'})}));
  assert.throws(()=>verifyIndependentResponse({...args,response:Buffer.from('{}')}));
});

test('PC03 mixed publication binds the direct Worker and exactly one retained API', () => {
  const input = preflight();
  const worker = input.rows.find(row => row.Config.Labels['com.docker.compose.service'] === 'backend');
  const direct = { service:'backend', buildId:'erp_current_42', image:worker.Image };
  input.inventory.readers.unshift(direct);
  preflightNativePc03(input).verifyOriginal(input.rows);
  const [api] = input.inventory.readers.slice(1);
  for (const readers of [[direct], [direct,api,api], [direct,direct,api],
    [{...direct,image:api.image},api], [{...direct,buildId:api.buildId},api]]) {
    assert.throws(() => preflightNativePc03({...input,inventory:{...input.inventory,readers}}),
      {message:'Native PC03 comparison failed.'});
  }
});

test('PC03 readback commits to each observed journal while the two live reader identities stay fixed', async () => {
  const {pc03SourceRecord} = await import('../deploy/scripts/biometric-pc03-review.mjs');
  const source = {journalAnchor:sha('generation one'), fleet:registeredPair().inventory.carriers};
  const initial = JSON.stringify({hash:source.journalAnchor}) + '\n';
  const prepared = initial + JSON.stringify({hash:sha('prepared'), previousHash:source.journalAnchor}) + '\n';
  const first = pc03SourceRecord(source,initial);
  const second = pc03SourceRecord(source,prepared);
  assert.deepEqual(JSON.parse(first), {...source,registryJournalSha256:sha(initial)});
  assert.deepEqual(JSON.parse(second), {...source,registryJournalSha256:sha(prepared)});
  assert.notEqual(sha(first),sha(second));
  assert.deepEqual(pc03SourceRecord(source,prepared),second);
  assert.throws(()=>pc03SourceRecord(JSON.parse(first),prepared));
});
