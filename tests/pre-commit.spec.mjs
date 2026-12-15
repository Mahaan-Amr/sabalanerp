import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function fixture(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'sabalan-hooks-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (command, ...args) => spawnSync(command, args, { cwd, encoding: 'utf8' });
  const git = (...args) => {
    const result = run('git', ...args);
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), content);
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Hook test');
  git('config', 'commit.gpgsign', 'false');
  for (const file of [
    '.githooks/pre-commit', 'scripts/setup-git-hooks.mjs', 'scripts/pre-commit.mjs',
    'scripts/staged-files.mjs', 'scripts/design-system-adoption.mjs',
    'scripts/check-database-client-ownership.mjs'
  ]) {
    cpSync(new URL('../' + file, import.meta.url), path.join(cwd, file));
  }
  write('docs/design-system/migration-manifest.json', '{"rules":[]}');
  write('docs/design-system/adoption-baseline.json', '{}');
  write('notes.md', 'text');
  git('add', '.');
  git('commit', '-qm', 'seed');
  const prepare = run(process.execPath, 'scripts/setup-git-hooks.mjs');
  assert.equal(prepare.status, 0, prepare.stderr);
  return { run, write, git, commit: () => run('git', 'commit', '-qm', 'change') };
}

test('prepared hooks skip unrelated commits despite unstaged violations', t => {
  const { write, git, commit } = fixture(t);
  write('notes.md', 'updated');
  git('add', 'notes.md');
  write('frontend/src/page.tsx', '<button />');
  const result = commit();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout + result.stderr, '');
});

test('UI checks read staged content including renamed files and manifest', t => {
  const { write, git, commit } = fixture(t);
  const page = 'frontend/src/صفحه جدید.tsx';
  write(page, '<button className="bg-red-500" />');
  git('add', page);
  write(page, '<ErpButton />');
  const rejected = commit();
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /hardcoded-semantic-color/);
  git('add', page);
  write(page, '<button className="bg-red-500" />');
  write('docs/design-system/migration-manifest.json', 'invalid');
  const accepted = commit();
  assert.equal(accepted.status, 0, accepted.stderr);
  git('mv', 'notes.md', 'frontend/src/note.tsx');
  const moved = commit();
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stderr, /No new Sabalan/);
});

test('ownership checks enforce staged Prisma sites, moves and pool settings', t => {
  const { write, git, commit } = fixture(t);
  const canonical = 'backend/src/lib/prisma.ts';
  const compose = 'docker-compose.local.yml';
  const config = 'DATABASE_URL: postgresql://db?connection_limit=1&pool_timeout=5';
  write(canonical, 'new PrismaClient()');
  write('backend/src/services/systemRecoveryEngine.ts', 'new PrismaClient().$disconnect();'.repeat(3));
  write(compose, config);
  write('docker-compose.prod.yml', config);
  const route = 'backend/src/routes/demo.ts';
  write(route, 'new PrismaClient()');
  git('add', '.');
  write(route, 'import prisma from "../lib/prisma"');
  assert.match(commit().stderr, /demo.ts constructs PrismaClient/);
  git('add', route);
  write(route, 'new PrismaClient()');
  const accepted = commit();
  assert.equal(accepted.status, 0, accepted.stderr);
  write(compose, 'DATABASE_URL: postgresql://db?connection_limit=1');
  git('add', compose);
  write(compose, config);
  assert.match(commit().stderr, /must set an explicit backend Prisma pool_timeout/);
  git('add', compose);
  git('mv', canonical, 'client.txt');
  assert.match(commit().stderr, /expected 1 PrismaClient/);
});

test('prepare preserves custom hooks and explains how to chain the repository gate', t => {
  const { run, git } = fixture(t);
  git('config', 'core.hooksPath', 'custom hooks');
  const prepared = run(process.execPath, 'scripts/setup-git-hooks.mjs');
  assert.equal(prepared.status, 0);
  assert.equal(run('git', 'config', '--get', 'core.hooksPath').stdout.trim(), 'custom hooks');
  assert.match(prepared.stderr, /\.githooks\/pre-commit/);
});
