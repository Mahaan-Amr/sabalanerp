import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { scripts } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)));

test('documented root setup and compatibility aliases use the guarded local lifecycle', () => {
  // Resolve the public npm command chain without starting or stopping a developer's stack.
  function record(command) {
    const calls = [];
    for (const step of scripts[command].split(/\s*&&\s*/)) {
      const alias = /^npm run ([\w:-]+)$/.exec(step);
      if (alias && !['docker:local:up', 'docker:local:down'].includes(alias[1])) calls.push(...record(alias[1]));
      else calls.push(step);
    }
    return calls;
  }
  assert.deepEqual(record('setup'), ['git submodule update --init --recursive', 'npm run docker:local:up']);
  assert.deepEqual(record('docker:up'), ['npm run docker:local:up']);
  assert.deepEqual(record('docker:down'), ['npm run docker:local:down']);
});
