import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {privateGreenIdentity} from './erp-preview-carriers.mjs';
import {inspectBlueGreenCandidate} from './erp-blue-green-candidate.mjs';

const repository = '/opt/sabalanerp';
const docker = args => execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args],{
  cwd:repository,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:12000,
  encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:8*1024*1024,
});
assert.equal(process.getuid(),0);
assert.equal(process.argv.length,3);
const baseline = JSON.parse(process.argv[2]);
const evidence = privateGreenIdentity(repository,docker,baseline);
assert.equal(inspectBlueGreenCandidate(repository,baseline.commit,evidence.commit).route,'blue-green-qualification');
console.log(JSON.stringify(evidence));
