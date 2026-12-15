import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  localBackendReadinessUrl,
  parseComposeStatus,
  validateRequiredServices
} from '../../scripts/design-system-e2e-preflight.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('the design-system runner only targets the existing sabalanerp-local project', () => {
  const runner = read('scripts/run-design-system-e2e.mjs');
  const preflight = read('scripts/design-system-e2e-preflight.mjs');
  const config = read('playwright.design-system.config.ts');

  assert.match(preflight, /docker-compose\.local\.yml/);
  assert.match(`${runner}\n${preflight}`, /sabalanerp-local/);
  assert.doesNotMatch(`${runner}\n${preflight}`, /embedded-postgres|initdb|pg_ctl|DROP DATABASE|CREATE DATABASE/);
  assert.doesNotMatch(config, /webServer/);
  assert.match(config, /localhost:3000/);
  assert.match(config, /trace: 'retain-on-failure'/);
  assert.match(config, /screenshot: 'only-on-failure'/);
  assert.match(config, /updateSnapshots: 'none'/);
});

test('Compose preflight accepts healthy required services and rejects missing or unhealthy services actionably', () => {
  const healthy = parseComposeStatus([
    JSON.stringify({ Service: 'postgres', State: 'running', Health: 'healthy' }),
    JSON.stringify({ Service: 'redis', State: 'running', Health: 'healthy' }),
    JSON.stringify({ Service: 'backend', State: 'running', Health: 'healthy' }),
    JSON.stringify({ Service: 'frontend', State: 'running', Health: 'healthy' })
  ].join('\n'));
  assert.doesNotThrow(() => validateRequiredServices(healthy));

  const missing = healthy.filter(({ Service }) => Service !== 'frontend');
  assert.throws(
    () => validateRequiredServices(missing),
    /sabalanerp-local.*frontend.*npm run docker:local:up/s
  );

  const unhealthy = healthy.map((service) => service.Service === 'backend'
    ? { ...service, Health: 'unhealthy' }
    : service);
  assert.throws(
    () => validateRequiredServices(unhealthy),
    /sabalanerp-local.*backend.*unhealthy/s
  );
});

test('backend readiness follows the Compose loopback binding on hosts where port 5000 is occupied', () => {
  const binding = { URL: '127.0.0.1', TargetPort: 5000, PublishedPort: 5001, Protocol: 'tcp' };
  const services = (publisher) => [{ Service: 'backend', Publishers: [publisher] }];
  assert.equal(localBackendReadinessUrl(services(binding)), 'http://127.0.0.1:5001/api/ready');
  assert.throws(() => localBackendReadinessUrl(services({ ...binding, URL: '0.0.0.0' })), /loopback/);
});

test('shared browser helpers cover the required acceptance dimensions', () => {
  const helpers = read('tests/design-system-e2e/support/design-system.ts');
  const config = read('playwright.design-system.config.ts');
  for (const publicHelper of [
    'loginAsAdmin',
    'isolatedTestNamespace',
    'waitForStableState',
    'setTheme',
    'setViewportAndZoom',
    'assertNoSeriousAxeViolations',
    'assertMinimumTargetSize',
    'assertNoHorizontalOverflow',
    'assertVisibleFocus',
    'assertSemanticSurfaceVisuals',
    'deterministicScreenshotMasks'
  ]) {
    assert.match(helpers, new RegExp(`export (?:const|function) ${publicHelper}`));
  }
  assert.match(config, /reducedMotion: 'reduce'/);
  assert.match(helpers, /critical.*serious|serious.*critical/s);
});

test('on-demand browser QA uses the approved local-project runner and retains failure evidence', () => {
  const workflow = read('.github/workflows/design-system-e2e.yml');
  assert.match(workflow, /self-hosted, sabalanerp-local/);
  assert.match(workflow, /^on:\r?\n  workflow_dispatch:\r?\n\r?\njobs:/m);
  const hiringWorkflow = read('.github/workflows/hr-hiring-e2e.yml');
  assert.match(hiringWorkflow, /^on:\r?\n  workflow_dispatch:\r?\n\r?\njobs:/m);
  assert.match(workflow, /environment: design-system-e2e/);
  assert.match(workflow, /permissions:\s+contents: read/s);
  assert.match(workflow, /npm run test:design-system:e2e/);
  assert.match(workflow, /npm run docker:local:ps/);
  assert.match(workflow, /npm run docker:local:acceptance:build/);
  assert.match(workflow, /npm run docker:local:acceptance:up/);
  assert.match(workflow, /SABALAN_BROWSER_BUILD_ID: erp_ci_\$\{\{ github\.sha \}\}/);
  assert.ok(workflow.indexOf('npm run docker:local:acceptance:build') < workflow.indexOf('npm run docker:local:acceptance:up'));
  assert.ok(workflow.indexOf('npm run docker:local:acceptance:up') < workflow.indexOf('npm run test:design-system:e2e'));
  const acceptance = read('docker-compose.performance-acceptance.yml');
  assert.match(acceptance, /target: runner/);
  assert.equal((acceptance.match(/SABALAN_BROWSER_BUILD_ID: \$\{SABALAN_BROWSER_BUILD_ID:-\}/g) || []).length, 2);

  assert.match(workflow, /sabalanerp-local-design-system-browser/);
  assert.match(workflow, /if: failure\(\)/);
  assert.match(workflow, /test-results\/design-system\//);
  assert.match(workflow, /test-results\/design-system-report\//);
});
