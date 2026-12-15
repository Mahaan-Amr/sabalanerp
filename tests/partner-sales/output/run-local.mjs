import { execFileSync, spawn } from 'node:child_process';
import { streamSource } from './stream-source.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const remote = '/tmp/customer-output-325';
const compose = ['compose', '-f', 'docker-compose.local.yml'];
function docker(args) {
  execFileSync('docker', [...compose, 'ps'], { cwd: root, stdio: 'inherit' });
  return execFileSync('docker', [...compose, ...args], { cwd: root, stdio: 'inherit' });
}
docker(['exec', '-T', 'backend', 'mkdir', '-p', remote]);
await streamSource(spawn, () => execFileSync('docker', [...compose, 'ps'], { cwd: root, stdio: 'inherit' }),
  { root, remote, compose });
docker(['exec', '-T', 'backend', 'sh', '-c',
  `cd ${remote} && ln -sfn /app/node_modules backend/node_modules && mkdir -p packages/partner-sales-contracts/node_modules/@sabalanerp && ln -sfn /packages/contract-product-graph packages/partner-sales-contracts/node_modules/@sabalanerp/contract-product-graph`]);
docker(['exec', '-T', 'backend', 'node', '-r', `${remote}/tests/partner-sales/output/typescript-loader.cjs`,
  '--test', `${remote}/backend/src/services/__tests__/partnerCustomerOutput.test.ts`]);
