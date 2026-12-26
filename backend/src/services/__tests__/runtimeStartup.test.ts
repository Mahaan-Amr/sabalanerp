import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { privateRuntimePurpose, startRuntime, startScopedRuntime } from '../runtimeStartup';

test('protected application startup runs recovery and workers before listening', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sabalan-candidate-'));
  const marker = path.join(root, 'recovery.json');
  try {
    await fs.writeFile(marker, 'RECOVERY_IN_PROGRESS');
    const effects: string[] = [];
    await startRuntime('standalone', {
      assertControlOwnership: () => { effects.push('ownership'); },
      initializeRecovery: async () => { effects.push('recovery'); await fs.writeFile(marker, 'RESET'); },
      verifyCutover: async () => { effects.push('cutover'); },
      startWorkers: () => { effects.push('workers'); },
      listen: () => { effects.push('listen'); },
    });
    assert.deepEqual(effects, ['ownership', 'recovery', 'cutover', 'workers', 'listen']);
    assert.equal(await fs.readFile(marker, 'utf8'), 'RESET');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('an online candidate role cannot bypass protected startup', async () => {
  const { resolveRuntimeRole } = await import('../runtimeStartup');
  assert.throws(() => resolveRuntimeRole('candidate'), /BACKEND_RUNTIME_ROLE_INVALID/);
});

test('an unfenced owner cannot initialize recovery, activate workers or listen', async () => {
  const effects: string[] = [];
  await assert.rejects(startRuntime('standalone', {
    assertControlOwnership: () => { throw new Error('OWNERSHIP_UNAVAILABLE'); },
    initializeRecovery: async () => { effects.push('recovery'); },
    verifyCutover: async () => { effects.push('cutover'); },
    startWorkers: () => { effects.push('workers'); },
    listen: () => { effects.push('listen'); },
  }), /OWNERSHIP_UNAVAILABLE/);
  assert.deepEqual(effects, []);
});

test('two private API slots may listen alongside one jobs owner without starting extra schedulers', async () => {
  const effects: string[] = [];
  let workerOwner: string | undefined;
  const launch = (slot: string, purpose: 'http' | 'jobs') => startScopedRuntime(purpose, {
    assertOwnership: () => {
      if (purpose === 'jobs' && workerOwner && workerOwner !== slot) throw new Error('WORKER_LOCK_BUSY');
      if (purpose === 'jobs') workerOwner = slot;
    },
    verifyCutover: async () => { effects.push(slot + ':verified'); },
    startWorkers: async () => { effects.push(slot + ':workers'); },
    listen: async () => { effects.push(slot + ':listen'); },
  });
  await launch('blue', 'http');
  await launch('worker', 'jobs');
  await launch('green', 'http');
  await assert.rejects(launch('duplicate', 'jobs'), /WORKER_LOCK_BUSY/);
  assert.deepEqual(effects, ['blue:verified', 'blue:listen', 'worker:verified', 'worker:workers',
    'green:verified', 'green:listen']);
});

test('losing native authority while verifying cutover blocks both roles before activation', async () => {
  for (const purpose of ['http', 'jobs'] as const) {
    let owned = true;
    await assert.rejects(startScopedRuntime(purpose, {
      assertOwnership: () => { if (!owned) throw new Error('LOST_OWNER'); },
      verifyCutover: async () => { owned = false; },
      startWorkers: async () => assert.fail('workers started'),
      listen: async () => assert.fail('listener started'),
    }), /LOST_OWNER/);
  }
});

test('private split startup refuses production, missing grants and mismatched worker locks', () => {
  const grant = { format: 'sabalan-online-runtime-scope/v2', role: 'control', purpose: 'jobs', worker: {} };
  assert.equal(privateRuntimePurpose('test', grant), 'jobs');
  assert.equal(privateRuntimePurpose('test', { ...grant, role: 'serving', purpose: 'http', worker: null }), 'http');
  for (const invalid of [undefined, { ...grant, worker: null }, { ...grant, purpose: 'capture' },
    { ...grant, role: 'serving' }, { ...grant, role: 'serving', purpose: 'http' }]) {
    assert.throws(() => privateRuntimePurpose('test', invalid), /PRIVATE_RUNTIME_SCOPE_REQUIRED/);
  }
  assert.throws(() => privateRuntimePurpose('production', grant), /PRIVATE_RUNTIME_SCOPE_REQUIRED/);
});

test('private HTTP and jobs require sandbox providers even before native ownership is checked', async () => {
  const { assertPrivateRuntimeOwner } = await import('../privateRuntimeOwner');
  const saved = process.env;
  try {
    for (const purpose of ['http', 'jobs'] as const) {
      process.env = { SMS_IR_ENVIRONMENT: 'sandbox', HR_HIRING_SMS_ADAPTER: 'memory' };
      assert.throws(() => assertPrivateRuntimeOwner(purpose), /PRIVATE_RUNTIME_OWNER_UNPROVEN/);
      for (const key of ['SMS_IR_ENVIRONMENT', 'SMS_IR_API_KEY', 'SMS_IR_API_URL', 'HR_HIRING_SMS_ADAPTER',
        'WEB_PUSH_VAPID_PRIVATE_KEY', 'TAXPAYER_DELIVERY_BROKER_ENDPOINT', 'TAXPAYER_BROKER_URL',
        'TAXPAYER_BROKER_TOKEN', 'TAXPAYER_API_KEY', 'ACCOUNTING_RECONCILIATION_URL']) {
        process.env = { SMS_IR_ENVIRONMENT: 'sandbox', [key]: 'production' };
        assert.throws(() => assertPrivateRuntimeOwner(purpose), /PRIVATE_RUNTIME_UNSAFE_PROVIDER/, key);
      }
      process.env = {};
      assert.throws(() => assertPrivateRuntimeOwner(purpose), /PRIVATE_RUNTIME_UNSAFE_PROVIDER/);
    }
  } finally { process.env = saved; }
});

test('native ERP API requires independent ownership and starts no recovery or deliveries', async () => {
  const { resolveRuntimeRole } = await import('../runtimeStartup');
  const role = resolveRuntimeRole('erp-api');
  const effects: string[] = [];
  let owned = true;
  const launch = () => startRuntime(role, {
    assertApiOwnership: () => { if (!owned) throw Error('API_OWNER_LOST'); },
    assertControlOwnership: () => assert.fail('control'),
    initializeRecovery: async () => assert.fail('recovery'),
    verifyCutover: async () => { effects.push('cutover'); },
    startWorkers: () => assert.fail('workers'),
    listen: () => { effects.push('listen'); },
  });
  await launch();
  owned = false;
  await assert.rejects(launch(), /API_OWNER_LOST/);
  assert.deepEqual(effects,['cutover','listen']);
});

test('unpublished API accepts only local readiness and exact edge-selected producer traffic', async () => {
  const { allowErpApiRequest } = await import('../erpApiAdmission');
  const env = { ERP_API_BUILD_ID:'erp_green_v2', ERP_API_EDGE_IPV4:'172.18.0.6' };
  const request = { method:'POST', url:'/api/auth/login', headers:{'x-deployment-id':'erp_green_v2'},
    socket:{remoteAddress:'::ffff:172.18.0.6'} };
  assert.ok(allowErpApiRequest(request,env));
  assert.ok(!allowErpApiRequest({...request, headers:{}},env));
  assert.ok(!allowErpApiRequest({...request, headers:{'x-deployment-id':'erp_blue_v1'}},env));
  const local = {...request, socket:{remoteAddress:'127.0.0.1'}};
  assert.ok(!allowErpApiRequest(local,env));
  assert.ok(allowErpApiRequest({...local,method:'GET',url:'/api/ready'},env));
  assert.ok(!allowErpApiRequest({...request,socket:{remoteAddress:'172.18.0.8'}},env));
  assert.ok(!allowErpApiRequest(request,{}));
});

test('ERP API dashboard can read the sanitized marker without initializing recovery storage', async () => {
  const { erpRecoveryEnvironment } = await import('../erpApiAdmission');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'erp-dashboard-'));
  try {
    assert.deepEqual(erpRecoveryEnvironment(dir), {success:true,data:{sanitizedEnvironment:false}});
    assert.deepEqual(await fs.readdir(dir), []);
    await fs.writeFile(path.join(dir,'sanitized-environment.json'), '{}');
    assert.deepEqual(erpRecoveryEnvironment(dir), {success:true,data:{sanitizedEnvironment:true}});
  } finally { await fs.rm(dir, {recursive:true}); }
});

test('shutdown during cutover prevents API listening and standalone worker activation', async () => {
  for (const role of ['erp-api', 'standalone'] as const) {
    let draining = false;
    await startRuntime(role, {
      isShuttingDown: () => draining,
      assertApiOwnership: () => {},
      assertControlOwnership: () => {},
      initializeRecovery: async () => {},
      verifyCutover: async () => { draining = true; },
      startWorkers: () => assert.fail('workers started during drain'),
      listen: () => assert.fail('listener opened during drain'),
    });
  }
});

test('shutdown waits for a late worker owner and drains it before disconnecting', async () => {
  const { drainRuntime } = await import('../runtimeStartup');
  let finish!: () => void;
  const starting = new Promise<void>(resolve => { finish = resolve; });
  const effects: string[] = [];
  let draining = false;
  const startup = startRuntime('standalone', {
    isShuttingDown: () => draining,
    assertControlOwnership: () => {},
    initializeRecovery: async () => {},
    verifyCutover: async () => {},
    startWorkers: async () => { await starting; effects.push('owner'); },
    listen: () => assert.fail('listener opened during drain'),
  });
  await new Promise(resolve => setImmediate(resolve));
  draining = true;
  const stopped = drainRuntime(startup, {
    drainProducers: async () => { effects.push('producers'); },
    stopRealtime: async () => { effects.push('realtime'); },
    closeSockets: async () => { effects.push('sockets'); },
    disconnect: async () => { effects.push('disconnect'); },
  }, 1000);
  assert.deepEqual(effects, []);
  finish();
  await stopped;
  assert.deepEqual(effects, ['owner', 'producers', 'realtime', 'sockets', 'disconnect']);
});

test('API startup owns the outstanding listener bind until it settles', async () => {
  let finish!: () => void;
  const binding = new Promise<void>(resolve => { finish = resolve; });
  let started = false;
  const startup = startRuntime('erp-api', {
    assertApiOwnership: () => {},
    assertControlOwnership: () => assert.fail('control'),
    initializeRecovery: async () => assert.fail('recovery'),
    verifyCutover: async () => {},
    startWorkers: () => assert.fail('workers'),
    listen: () => binding,
  }).then(() => { started = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started, false);
  finish();
  await startup;
  assert.equal(started, true);
});

test('readiness cannot report success when admission closes during the database probe', async () => {
  const { probeRuntimeReadiness } = await import('../erpApiAdmission');
  let open = true;
  const ready = await probeRuntimeReadiness(() => open, async () => { open = false; });
  assert.equal(ready, false);
  assert.equal(await probeRuntimeReadiness(() => open, async () => assert.fail('closed probe')), false);
  open = true;
  assert.equal(await probeRuntimeReadiness(() => open, async () => 1), true);
});

test('each socket poll and upgrade needs current admission and the selected API build', async () => {
  const { erpSocketAdmission } = await import('../erpApiAdmission');
  const env = { ERP_API_BUILD_ID: 'erp_green_v2', ERP_API_EDGE_IPV4: '172.18.0.6' };
  let open = true;
  const admit = erpSocketAdmission(() => open, env);
  const poll = (build: string, transport: string) => {
    const outcomes: boolean[] = [];
    admit({ socket: { remoteAddress: '172.18.0.6' }, headers: { 'x-deployment-id': build },
      method: 'GET', url: '/socket.io/?sid=existing&transport=' + transport },
      undefined, error => { outcomes.push(!error); });
    return outcomes;
  };
  assert.deepEqual(poll('erp_green_v2', 'polling'), [true]);
  assert.deepEqual(poll('erp_blue_v1', 'websocket'), [false]);
  open = false;
  assert.deepEqual(poll('erp_green_v2', 'polling'), [false]);
  assert.deepEqual(poll('erp_green_v2', 'websocket'), [false]);
});

test('late startup completion after drain timeout never resumes teardown', async () => {
  const { drainRuntime } = await import('../runtimeStartup');
  let finish!: () => void;
  const startup = new Promise<void>(resolve => { finish = resolve; });
  const effects: string[] = [];
  await assert.rejects(drainRuntime(startup, {
    drainProducers: async () => { effects.push('producers'); },
    stopRealtime: async () => { effects.push('realtime'); },
    closeSockets: async () => { effects.push('sockets'); },
    disconnect: async () => { effects.push('disconnect'); },
  }, 10), /RUNTIME_STARTUP_DRAIN_TIMEOUT/);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(effects, []);
});

test('a late worker owner stops scheduling even if shutdown already timed out', async () => {
  let stopping = false;
  const effects: string[] = [];
  await startRuntime('standalone', {
    isShuttingDown: () => stopping,
    assertControlOwnership: () => {},
    initializeRecovery: async () => {},
    verifyCutover: async () => {},
    startWorkers: async () => {
      stopping = true;
      return { stopNewTicks: () => { effects.push('stopped'); } };
    },
    listen: () => assert.fail('listener opened during drain'),
  });
  assert.deepEqual(effects, ['stopped']);
});
