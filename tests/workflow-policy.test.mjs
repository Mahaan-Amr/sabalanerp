import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const root = new URL('../.github/workflows/', import.meta.url);
const workflows = Object.fromEntries(readdirSync(root)
  .filter(name => /\.ya?ml$/.test(name))
  .map(name => [name, parse(readFileSync(new URL(name, root), 'utf8'))]));
const manual = "github.event_name == 'workflow_dispatch'";

test('static inventory skips page edits and detects route and action changes without a remote or QA output', t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'partner-policy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = 'scripts/check-partner-inventory.mjs';
  for (const file of [script, 'scripts/design-system-e2e-preflight.mjs',
    'tests/partner-sales/harness/inventory.mjs', 'tests/partner-sales/harness/safety.mjs']) {
    cpSync(new URL('../' + file, import.meta.url), path.join(cwd, file));
  }
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const check = base => spawnSync(process.execPath, [script, base], { cwd, encoding: 'utf8' });
  const save = (file, source) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), source);
  };
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  const page = 'frontend/src/app/page.tsx';
  const action = 'frontend/src/app/other file.js';
  save(page, 'export default 1');
  save('backend/src/middleware/featureCatalog.ts', "export const FEATURES = {\nTEST: 'test',\n} as const;\nexport const FEATURE_WORKSPACE_MAP: Map = {\n[FEATURES.TEST]: 'sales',\n};");
  save('backend/src/services/hrActionPermissionCatalog.ts', '');
  save('backend/prisma/schema.prisma', 'enum UserRole { ADMIN }');
  save('docs/qa/partner-sales/inventory.md', 'stale');
  const base = commit();
  save(page, 'export default 2');
  commit();
  assert.equal(check(base).status, 0);
  assert.match(check('0'.repeat(40)).stderr, /inventory drift/);
  save(action, "'use server';\nexport async function publish() {}");
  const added = commit();
  assert.match(check(base).stderr, /inventory drift/);
  save(action, 'export const content = 1');
  const removed = commit();
  assert.match(check(added).stderr, /inventory drift/);
  git('mv', page, 'frontend/src/app/route.ts');
  commit();
  assert.match(check(removed).stderr, /inventory drift/);
  assert.equal(existsSync(path.join(cwd, 'test-results')), false);
});

test('backend push and PR checks only inspect client ownership on relevant paths', () => {
  const { on, jobs } = workflows['backend-architecture-guardrails.yml'];
  for (const event of [on.push, on.pull_request]) {
    assert.ok(event.paths?.includes('backend/src/**'));
    assert.ok(event.paths.includes('docker-compose.prod.yml'));
  }
  assert.deepEqual(jobs['database-client-ownership'].steps.filter(step => step.run).map(step => step.run),
    ['npm run architecture:check']);
  assert.equal(jobs['backend-qa'].if, manual);
});

test('design baseline stays automatic while tool tests and reporting require dispatch', () => {
  const { on, jobs } = workflows['design-system-adoption.yml'];
  assert.ok(on.pull_request.paths.includes('frontend/src/**'));
  assert.ok(jobs.adoption.steps.some(step => step.run?.includes('check --changed --base')));
  for (const command of ['test:design-system-adoption', 'test:design-system-foundation', 'design-system:report']) {
    assert.equal(jobs.adoption.steps.find(step => step.run === 'npm run ' + command)?.if, manual);
  }
});

test('one static inventory gate checks arbitrary app sources on PRs and direct main pushes', () => {
  const { on, jobs } = workflows['partner-sales.yml'];
  assert.deepEqual(on.push.branches, ['main']);
  for (const { paths } of [on.pull_request, on.push]) {
    for (const path of ['frontend/src/app/**', 'scripts/check-partner-inventory.mjs',
      'backend/src/middleware/featureCatalog.ts',
      'backend/src/services/hrActionPermissionCatalog.ts', 'backend/prisma/schema.prisma',
      'docs/qa/partner-sales/inventory.md']) assert.ok(paths.includes(path), path);
  }
  const check = jobs.inventory.steps.find(step => step.run);
  assert.equal(check.env.BASE_SHA, '${{ github.event.pull_request.base.sha || github.event.before }}');
  assert.equal(check.run, 'node scripts/check-partner-inventory.mjs "$BASE_SHA"');
  assert.equal(jobs.contracts.if, manual);
  assert.equal(jobs['local-baseline'].if, manual + " && github.ref == 'refs/heads/main'");
});

test('automatic workflows only allow lightweight commands', () => {
  const commands = [];
  for (const [file, { on, jobs }] of Object.entries(workflows)) {
    if (file === 'decision-index.yml') {
      assert.deepEqual(Object.keys(jobs), ['index']);
      assert.deepEqual(jobs.index.steps, [{ uses: 'actions/checkout@v4' }, { run: 'node scripts/decision-index.mjs' }]);
      continue;
    }
    assert.ok(Object.hasOwn(on, 'workflow_dispatch'));
    if (Object.keys(on).length === 1) continue;
    for (const job of Object.values(jobs)) {
      if ([manual, manual + " && github.ref == 'refs/heads/main'"].includes(job.if)) continue;
      assert.equal(job['runs-on'], 'ubuntu-latest');
      for (const step of job.steps) {
        if (step.if === manual) continue;
        if (step.uses) assert.match(step.uses, /^actions\/(checkout|setup-node)@/);
        else commands.push(step.run);
      }
    }
  }
  assert.deepEqual(commands.sort(), [
    'npm run architecture:check',
    'node scripts/design-system-adoption.mjs check --changed --base "$BASE_SHA"',
    'node scripts/check-partner-inventory.mjs "$BASE_SHA"',
  ].sort());
});
