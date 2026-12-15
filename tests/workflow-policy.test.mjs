import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';

const root = new URL('../.github/workflows/', import.meta.url);
const workflows = Object.fromEntries(readdirSync(root)
  .filter(name => /\.ya?ml$/.test(name))
  .map(name => [name, parse(readFileSync(new URL(name, root), 'utf8'))]));
const manual = "github.event_name == 'workflow_dispatch'";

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

test('partner inventory tracks pages, handlers, actions and permission inputs without a general app trigger', () => {
  const { on, jobs } = workflows['partner-sales.yml'];
  for (const { paths } of [on.pull_request, on.push]) {
    assert.ok(!paths.includes('frontend/src/app/**'));
    for (const path of ['frontend/src/app/**/page.*', 'frontend/src/app/**/route.*',
      'frontend/src/app/**/*[Aa]ction*.*', 'backend/src/middleware/featureCatalog.ts',
      'backend/src/services/hrActionPermissionCatalog.ts', 'backend/prisma/schema.prisma',
      'docs/qa/partner-sales/inventory.md']) assert.ok(paths.includes(path), path);
  }
  assert.ok(jobs.inventory.steps.some(step => step.run?.endsWith(' check-inventory')));
  assert.equal(jobs.contracts.if, manual);
  assert.equal(jobs['local-baseline'].if, manual + " && github.ref == 'refs/heads/main'");
});

test('PRs catch server actions outside conventional filenames and only allow lightweight automatic commands', () => {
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
    'node scripts/run-partner-sales-tests.mjs check-inventory',
    'node scripts/check-server-action-inventory.mjs "$BASE_SHA"',
  ].sort());
});
