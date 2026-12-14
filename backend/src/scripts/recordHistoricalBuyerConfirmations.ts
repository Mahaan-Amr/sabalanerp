import { readFile, writeFile } from 'node:fs/promises';
import { disconnectDatabase, prisma } from '../lib/prisma';
import { historicalManifestFingerprint, planHistoricalBuyerConfirmations, recordHistoricalBuyerConfirmations } from '../services/historicalBuyerConfirmations';

// Run from the intended backend environment using its configured database.
// Preview creates an exclusive manifest file. Apply uses exactly that frozen list.
async function main() {
  const [mode, file, fingerprint, actorId] = process.argv.slice(2);
  if (!file || (mode !== 'preview' && mode !== 'apply')) throw new Error('Usage: preview FILE | apply FILE SHA256 ACTOR_ID');
  if (mode === 'preview') {
    const manifest = await prisma.$transaction(tx => planHistoricalBuyerConfirmations(tx, new Date()), { isolationLevel: 'RepeatableRead' });
    await writeFile(file, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ cutoffAt: manifest.cutoffAt, candidates: manifest.entries.length,
      conflicts: manifest.conflicts.length, alreadyConfirmed: manifest.alreadyConfirmed, sha256: historicalManifestFingerprint(manifest) }));
    return;
  }
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  if (!actorId || manifest.version !== 1 || !Array.isArray(manifest.entries) || fingerprint !== historicalManifestFingerprint(manifest)) {
    throw new Error('The saved historical manifest and fingerprint are required.');
  }
  const result = await prisma.$transaction(tx => recordHistoricalBuyerConfirmations(tx, { actorId, manifest, now: new Date() }),
    { isolationLevel: 'Serializable', timeout: 45_000 });
  console.log(JSON.stringify(result));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Historical confirmation failed.');
  process.exitCode = 1;
}).finally(disconnectDatabase);
