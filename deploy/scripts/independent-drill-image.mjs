// Standalone Node 18+ verifier installed by the independent host administrator.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function localDocker(args) {
  return execFileSync('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', ...args], {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 60_000,
  });
}

export function verifyDrillImage(args, docker = localDocker) {
  const [, image, commit, sourceHash] = args;
  assert.ok(args.length === 4 && args[0] === '--compatibility' && /^sha256:[a-f0-9]{64}$/.test(image)
    && /^[a-f0-9]{40}$/.test(commit) && /^[a-f0-9]{64}$/.test(sourceHash), 'DRILL_IMAGE_ARGUMENTS');
  const observed = JSON.parse(docker(['image', 'inspect', image]));
  const installed = observed[0];
  const labels = installed?.Config?.Labels;
  assert.ok(Array.isArray(observed) && observed.length === 1 && installed?.Id === image
    && installed.Os === 'linux' && installed.Architecture === 'amd64'
    && labels?.['io.sabalan.performance.source-commit'] === commit
    && labels['io.sabalan.performance.source-hash'] === sourceHash
    && labels['io.sabalan.release.application-topology'] === 'erp-only', 'DRILL_IMAGE_MISMATCH');
  const capabilities = JSON.parse(docker([
    'run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--user=1000:1000', '--env=NODE_ENV=test',
    '--entrypoint=/usr/local/bin/node', image, '/app/dist/scripts/deployment-recovery-drill.js', '--compatibility',
  ]));
  assert.deepEqual(capabilities, {
    format: 'sabalan-independent-drill-capabilities/v1',
    checkpointFormats: [1, 2],
    retiredInquiryIntegrity: true,
    protectedCatalogPortability: true,
  }, 'DRILL_CAPABILITIES');
  return { image, commit, sourceHash, capabilities, restorePerformed: false };
}

async function verifyArchive(pin) {
  assert.match(pin, /^[a-f0-9]{64}$/);
  const manifest = lstatSync('release.json');
  assert.ok(manifest.isFile() && manifest.nlink === 1 && manifest.size <= 65536);
  const bytes = readFileSync('release.json');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), pin, 'DRILL_MANIFEST_CHANGED');
  const { format, commit, sourceHash, images } = JSON.parse(bytes);
  assert.equal(format, 'sabalan-qualified-erp-artifacts/v1');
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.match(sourceHash, /^[a-f0-9]{64}$/);
  const { archiveGraph } = images.backend;
  for (const id of [archiveGraph.config, archiveGraph.index]) assert.match(id, /^sha256:[a-f0-9]{64}$/);
  const archive = lstatSync('backend.tar');
  assert.ok(archive.isFile() && archive.nlink === 1 && archive.size > 0
    && archive.size === archiveGraph.archiveBytes, 'DRILL_ARCHIVE_CHANGED');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream('backend.tar')) hash.update(chunk);
  assert.equal(hash.digest('hex'), archiveGraph.archiveSha256, 'DRILL_ARCHIVE_CHANGED');
  return { commit, sourceHash, archiveGraph };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const result = args[0] === '--verify-archive' && args.length === 2
    ? await verifyArchive(args[1])
    : verifyDrillImage(args);
  console.log(JSON.stringify(result));
}
