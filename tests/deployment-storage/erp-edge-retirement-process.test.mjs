import assert from 'node:assert/strict';
import test from 'node:test';
import {selectErpRetirementProcess} from '../../deploy/scripts/erp-protected-routing-owner.mjs';

const script = '/opt/sabalan-edge/erp-blue-green-edge-service.mjs';
const command = `node\0${script}\0`;
const stat = (pid,parent,start) => `${pid} (edge) S ${parent} ${'0 '.repeat(17)}${start} 0\n`;

function fixture(overrides={}) {
  const files = {
    '/proc/41/exe':'/sbin/docker-init',
    '/proc/41/cmdline':`/sbin/docker-init\0--\0${command}`,
    '/proc/41/stat':stat(41,1,100),
    '/proc/41/task/41/children':'42 ',
    '/proc/42/exe':'/usr/local/bin/node',
    '/proc/42/cmdline':command,
    '/proc/42/stat':stat(42,41,101),
    '/proc/42/task/42/children':'',
    ...overrides
  };
  const read = path => {
    assert.ok(Object.hasOwn(files,path),path);
    return files[path];
  };
  return {readlinkSync:read,readFileSync:read};
}

test('retirement selects the Node child when docker-init repeats the edge command',()=>{
  assert.equal(selectErpRetirementProcess(41,fixture()).pid,42);
});

test('a direct Node edge remains eligible without an init wrapper',()=>{
  assert.equal(selectErpRetirementProcess(42,fixture()).pid,42);
});

for (const [reason,changes] of Object.entries({
  'unrecognized wrapper':{'/proc/41/exe':'/bin/sh'},
  'different init arguments':{'/proc/41/cmdline':`/sbin/docker-init\0${command}`},
  'extra child':{'/proc/41/task/41/children':'42 43 ','/proc/43/cmdline':'sleep\0'},
  'spoofed node':{'/proc/42/exe':'/tmp/node'},
  'missing argument terminator':{'/proc/42/cmdline':command.slice(0,-1)},
  'extra argument':{'/proc/42/cmdline':command+'extra\0'},
  'wrong parent':{'/proc/42/stat':stat(42,40,101)},
  'nested process':{'/proc/42/task/42/children':'43 '}
})) {
  test(`retirement rejects ${reason}`,()=>{
    assert.throws(()=>selectErpRetirementProcess(41,fixture(changes)),/ERP_ROUTING_RETIREMENT_EDGE_PROCESS_CHANGED/);
  });
}

test('the process pair must survive listener enrollment without PID reuse',()=>{
  const peer = selectErpRetirementProcess(41,fixture());
  for (const changes of [{'/proc/41/stat':stat(41,1,99)},{'/proc/42/stat':stat(42,41,102)}]) {
    assert.throws(()=>selectErpRetirementProcess(41,fixture(changes),peer),/ERP_ROUTING_RETIREMENT_EDGE_PROCESS_CHANGED/);
  }
  assert.deepEqual(selectErpRetirementProcess(41,fixture(),peer),peer);
});
