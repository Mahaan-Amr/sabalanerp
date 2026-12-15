import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localCompose } from './lib/standard-local-docker.mjs';
import { startManagedLocal, watchEnvironment } from './lib/local-resources.mjs';

const compose = [
  ...localCompose,
  '-f',
  resolve('docker-compose.dev.yml'),
];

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

function waitFor(url, label, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const result = spawnSync(
      'curl',
      ['--fail', '--silent', '--show-error', '--max-time', '3', url],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        stdio: 'ignore',
        shell: process.platform === 'win32',
      },
    );

    if (result.status === 0) {
      console.log(`✓ ${label}`);
      return;
    }

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
  }

  throw new Error(`${label} failed: timed out after ${timeoutMs / 1_000}s`);
}

console.log('Starting development containers...');
const startupStatus = startManagedLocal(compose, process.argv.includes('--build') ? ['--build', '-d'] : ['-d'], { development: true });
if (startupStatus !== 0) process.exit(startupStatus);

waitFor('http://127.0.0.1:5000/api/ready', 'backend development server');
waitFor(publishedUrl('frontend', 3000), 'frontend development server');

console.log('Watching for changes. Press Ctrl+C to stop watching; containers stay running.');
let activeWatcher;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => activeWatcher?.kill(signal));
}

async function watchChanges() {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const code = await new Promise((resolveExit, reject) => {
      activeWatcher = spawn('docker', [...compose, 'watch', '--no-up'], {
        cwd: process.cwd(),
        stdio: 'inherit',
        env: watchEnvironment(process.env),
        shell: process.platform === 'win32',
      });
      activeWatcher.once('error', reject);
      activeWatcher.once('exit', (exitCode) => resolveExit(exitCode ?? 0));
    });

    if (code === 0) return;
    if (attempt === 3) throw new Error(`Docker Compose Watch exited with code ${code}`);

    console.warn(`Watch exited with code ${code}; retrying (${attempt}/3)...`);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
  }
}

watchChanges().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
