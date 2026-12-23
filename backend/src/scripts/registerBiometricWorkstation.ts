import { readBiometricWorkstationConfig } from '../services/biometricWorkstationGateway';
import { addWorkstation, prepareAddition } from '../services/biometricWorkstationRegistry';

async function main() {
  const [action, expected, ...extra] = process.argv.slice(2);
  const directory = process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR;
  if (!directory || !expected || extra.length || !['check', 'add'].includes(action) || process.stdin.isTTY) {
    throw new Error('Invalid invocation');
  }
  const base = readBiometricWorkstationConfig();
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
