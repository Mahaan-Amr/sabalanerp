import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyPackages, reviewSimulation, reviewHost} from './docker-engine-preflight.mjs';

test('rejects a substituted rollback package before inspecting host state', t => {
  const directory = mkdtempSync(join(tmpdir(), 'engine-'));
  t.after(() => rmSync(directory, {recursive:true, force:true}));
  writeFileSync(join(directory, 'docker-ce_29.2.1-1~ubuntu.24.04~noble_amd64.deb'), 'wrong');
  assert.throws(() => verifyPackages(directory), /PACKAGE_INVALID:docker-ce_29\.2\.1/);
});

const names = ['docker-ce', 'docker-ce-cli', 'docker-ce-rootless-extras'];
const old = '5:29.2.1-1~ubuntu.24.04~noble';
const next = '5:29.10.2-1~ubuntu.24.04~noble';
const plan = [
  ...names.map(name => `Inst ${name} [${old}] (${next} local-deb [amd64])`),
  ...names.map(name => `Conf ${name} (${next} local-deb [amd64])`),
].join('\n');

test('only an exact three-package simulation is eligible for review and never for mutation', () => {
  assert.equal(reviewSimulation(plan).mutationAllowed, false);
  for (const invalid of ['', plan.replace(old, '5:29.1.0'), plan.replace(next, old),
    plan + '\nInst containerd.io (2.1.5 local [amd64])', plan + '\nRemv postgres',
    plan + '\nConf docker-ce (other)', plan.replace('Inst docker-ce-cli', 'Inst docker-ce')]) {
    assert.throws(() => reviewSimulation(invalid), /ENGINE_TRANSACTION/);
  }
});

test('host review requires Noble amd64 with the exact installed baseline and a sufficient containerd', () => {
  const inventory = [
    ...names.map(name => `${name}\tamd64\tinstall ok installed\t${old}`),
    'containerd.io\tamd64\tinstall ok installed\t2.1.5-1',
  ].join('\n');
  const host = {release:'ID=ubuntu\nVERSION_CODENAME=noble', architecture:'amd64', inventory};
  const execute = (command, args) => {
    if (command === '/usr/bin/dpkg' && args.join(' ') === '--compare-versions 2.1.5-1 ge 2.1.5') return '';
    if (command === '/usr/bin/apt-get' && args.includes('--simulate') && args.includes('--no-download')
      && args.includes('--no-remove') && args.filter(arg => arg.endsWith('.deb')).length === 3) return plan;
    throw Error('ENGINE_HOST_UNEXPECTED');
  };
  assert.equal(reviewHost(host, '/private', execute).mutationAllowed, false);
  for (const change of [{architecture:'arm64'}, {release:'ID=ubuntu\nVERSION_CODENAME=jammy'},
    {inventory:inventory.replace(old, next)}, {inventory:inventory.replace('install ok', 'hold ok')},
    {inventory:inventory.replace('2.1.5-1', '1.7.27')}, {inventory:''}]) {
    assert.throws(() => reviewHost({...host, ...change}, '/private', execute), /ENGINE_HOST/);
  }
});
