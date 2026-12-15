import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const root = path.resolve(import.meta.dirname, '../..');
const run = promisify(execFile);

// This acceptance test uses the same local runner as a hiring browser test.
// A small Playwright fixture exercises the database lifecycle without launching a browser.
test('overlapping hiring runs own their fixtures and clean up after success and failure', async () => {
  const parent = path.join(root, '.scratch/hr-hiring-e2e');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(path.join(parent, 'acceptance-'));
  try {
    await writeFile(path.join(dir, 'config.cjs'), 'module.exports = { timeout: 30000 };');
    await writeFile(path.join(dir, 'isolation.spec.cjs'), `
      const { test, expect } = require('@playwright/test');
      const { Client } = require('pg');
      const fs = require('node:fs/promises');
      const path = require('node:path');
      test('isolated fixture', async () => {
        const name = process.env.HIRING_PROBE;
        const db = new Client({ connectionString: process.env.DATABASE_URL });
        await db.connect();
        try {
          const { rows } = await db.query('SELECT current_database() AS name');
          await db.query('CREATE TABLE hiring_probe (name text)');
          await db.query('INSERT INTO hiring_probe VALUES ($1)', [name]);
          await fs.writeFile(path.join(__dirname, name), rows[0].name);
          await expect.poll(async () => (await fs.readdir(__dirname)).includes(name === 'success' ? 'failure' : 'success'), {timeout: 20000}).toBe(true);
          expect((await db.query('SELECT name FROM hiring_probe')).rows).toEqual([{ name }]);
          if (name === 'failure') throw Error('intentional hiring probe failure');
        } finally { await db.end(); }
      });
    `);
    const invoke = name => run(process.execPath, [
      'scripts/run-hr-hiring-e2e.mjs', '--config', path.join(dir, 'config.cjs'),
      '--output', path.join(dir, name + '-results'),
    ], {
      cwd: root,
      // Local routing must come from the verified Compose service.
      env: { ...process.env, DATABASE_URL: 'postgresql://unused.invalid/unused', HIRING_PROBE: name },
    });
    const [success, failure] = await Promise.allSettled([invoke('success'), invoke('failure')]);
    assert.equal(success.status, 'fulfilled', success.reason?.message);
    assert.equal(failure.status, 'rejected');
    assert.match(failure.reason.stdout, /intentional hiring probe failure/);
    const names = await Promise.all(['success', 'failure'].map(n => readFile(path.join(dir, n), 'utf8')));
    assert.notEqual(names[0], names[1]);
    const compose = ['compose', '-p', 'sabalanerp-local', '-f', 'docker-compose.local.yml'];
    execFileSync('docker', [...compose, 'ps'], { cwd: root });
    const remaining = execFileSync('docker', [...compose, 'exec', '-T', 'postgres', 'psql',
      '-U', 'postgres', '-d', 'postgres', '-Atc', 'SELECT datname FROM pg_database'], { cwd: root, encoding: 'utf8' }).trim().split(/\s+/);
    assert.ok(remaining.includes('sabalanerp'));
    for (const name of names) assert.ok(!remaining.includes(name));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
