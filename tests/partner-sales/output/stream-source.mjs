import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';

async function completed(child, name) {
  const [status] = await once(child, 'close');
  if (status !== 0) throw Error(name + ' failed');
}

export async function streamSource(spawn, preflight, { root, remote, compose }) {
  preflight();
  const source = spawn('tar', ['-cf', '-',
    'backend/src', 'backend/public', 'backend/tsconfig.json',
    'packages/partner-sales-contracts/dist', 'packages/partner-sales-contracts/package.json',
    'packages/partner-sales-contracts/node_modules/zod',
    'frontend/node_modules/typescript',
    'frontend/node_modules/@types/node', 'frontend/node_modules/undici-types',
    'tests/partner-sales/output'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  const receiver = spawn('docker', [...compose, 'exec', '-T', 'backend', 'tar', '-xf', '-', '-C', remote],
    { cwd: root, stdio: ['pipe', 'inherit', 'inherit'] });
  await Promise.all([completed(source, 'Source archive'), completed(receiver, 'Container extraction'),
    pipeline(source.stdout, receiver.stdin)]);
}
