import { addWorkstation, prepareAddition, parseRegistryBase } from '../services/biometricWorkstationRegistry';

async function main() {
  const [action, expected, ...extra] = process.argv.slice(2);
  const directory = process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR;
  if (process.env.NODE_ENV !== 'development' || process.env.DEPLOYMENT_RELEASE_ID ||
      process.env.ERP_API_BUILD_ID || !directory || !expected || extra.length || !['check', 'add'].includes(action) || process.stdin.isTTY) {
    throw new Error('Invalid invocation');
  }
  const base = parseRegistryBase(process.env.BIOMETRIC_WORKSTATIONS_JSON || '');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 8192) throw new Error('Oversized export');
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks).toString('utf8');
  if (action === 'check') prepareAddition(directory, base, expected, input);
  else addWorkstation(directory, base, expected, input);
  console.log(JSON.stringify({ operation: action, workstationId: expected, result: 'ok' }));
}

main().catch(() => {
  // Never log a parser exception, key, credential document or environment.
  console.error('Registration failed. Check identity, registry state and permissions before retrying.');
  process.exitCode = 1;
});
