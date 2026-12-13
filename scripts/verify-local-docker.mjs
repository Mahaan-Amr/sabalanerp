import { spawnSync } from 'node:child_process';
import { localCompose as compose, startStandardLocal } from './lib/standard-local-docker.mjs';

function runDocker(args) {
  const result = spawnSync('docker', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function publishedUrl(service, containerPort, path = '') {
  const result = spawnSync('docker', [...compose, 'port', service, String(containerPort)], {
    cwd: process.cwd(),
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);

  const publishedPort = result.stdout.trim().match(/:(\d+)$/)?.[1];
  if (!publishedPort) throw new Error(`Could not resolve the published port for ${service}:${containerPort}`);

  return `http://127.0.0.1:${publishedPort}${path}`;
}

async function expectJson(url, validate, label) {
  let lastError;

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'cache-control': 'no-cache' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const body = await response.json();
      if (!validate(body)) throw new Error(`unexpected response: ${JSON.stringify(body)}`);

      console.log(`✓ ${label}`);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  throw new Error(`${label} failed: ${lastError?.message ?? 'unknown error'}`);
}

async function expectPage(url, expectedText, label) {
  const response = await fetch(url, {
    headers: { 'cache-control': 'no-cache' },
  });
  const body = await response.text();

  if (!response.ok || !body.includes(expectedText)) {
    throw new Error(`${label} failed: HTTP ${response.status}`);
  }

  console.log(`✓ ${label}`);
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--running')) {
  throw new Error('Usage: npm run docker:verify -- [--running]');
}
if (args[0] === '--running') {
  console.log('Verifying the running sabalanerp-local Docker stack...');
  runDocker([...compose, 'ps']);
} else {
  console.log('Building and starting the production-like local Docker stack...');
  const startupStatus = startStandardLocal(compose, ['--build', '-d', '--wait']);
  if (startupStatus !== 0) process.exit(startupStatus);
}

const backendUrl = publishedUrl('backend', 5000);
const frontendUrl = publishedUrl('frontend', 3000);
const inquiryUrl = publishedUrl('inquiry', 3001);

await expectJson(
  `${backendUrl}/api/health`,
  (body) => body.status === 'OK' && body.database === 'OK',
  'backend and database health',
);
await expectJson(
  `${frontendUrl}/api/health`,
  (body) => body.status === 'OK' && body.database === 'OK',
  'frontend API proxy',
);
await expectPage(frontendUrl, 'Sabalan ERP', 'frontend page');
await expectPage(inquiryUrl, 'استعلام قیمت سبلان', 'inquiry page');

runDocker([...compose, 'ps']);
console.log('✓ Local Docker verification passed');
