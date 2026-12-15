import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { startPrivateRuntime } from './privateRuntime';
import { resolveHrRedesignCutoverStartup } from './services/hrRedesignCutoverStartup';
import { assertPrivateRuntimeOwner } from './services/privateRuntimeOwner';
import { applicationRuntimeDatabaseUrl } from './services/runtimeNativeAuthority';

/** Separate, test-only child of online-runtime-owner.py. No recovery bootstrap,
 * public binding, role promotion, or credentials from dotenv. */
export async function launchPrivateRuntime(args: string[]) {
  const [purpose, generation, predecessor] = args;
  if (args.length !== 3 || (purpose !== 'http' && purpose !== 'jobs')
    || !/^[1-9]\d*$/.test(generation) || !Number.isSafeInteger(Number(generation))
    || (predecessor !== 'first' && (purpose !== 'jobs' || !/^[a-f0-9]{64}$/.test(predecessor)))) {
    throw Error('PRIVATE_RUNTIME_ARGUMENTS_INVALID');
  }
  const grant = assertPrivateRuntimeOwner(purpose);
  const { scope } = grant;
  const command = ['/usr/local/bin/node', '/app/dist/privateRuntimeEntry.js', ...args];
  const digest = createHash('sha256').update(JSON.stringify(command) + '\n').digest('hex');
  if (!applicationRuntimeDatabaseUrl(process.env, digest) || process.env.APP_COMMIT !== scope.sourceCommit
    || (await readFile('/app/.allocation-build-commit', 'utf8')).trim() !== scope.sourceCommit) {
    throw Error('PRIVATE_RUNTIME_COMMAND_UNPROVEN');
  }
  const runtime = await startPrivateRuntime({
    purpose, generation: Number(generation),
    async verifyCutover() {
      const { prisma } = await import('./lib/prisma');
      const [row] = await prisma.$queryRaw<Array<{ db: string; tag: string }>>
        `SELECT current_database()::text AS db, current_setting('application_name') AS tag`;
      if (row?.db !== scope.database.name || row.tag !== process.env.BACKEND_NATIVE_POSTGRES_APPLICATION_NAME) {
        throw Error('PRIVATE_RUNTIME_DATABASE_UNPROVEN');
      }
      const cutover = resolveHrRedesignCutoverStartup(process.env);
      if (cutover.enabled) {
        const { verifyHrRedesignCutover } = await import('./services/hrRedesignCutover');
        await verifyHrRedesignCutover(prisma, {
          acceptanceAttestation: JSON.parse(await readFile(cutover.acceptancePath!, 'utf8')),
          sourceRevision: cutover.sourceRevision!,
        });
      }
    },
    // Socket admission is closed on these slots. Never record a mock delivery.
    publish() { throw Error('PRIVATE_RUNTIME_REALTIME_UNAVAILABLE'); },
  });
  try { assertPrivateRuntimeOwner(purpose); }
  catch (error) {
    await runtime.drain();
    throw error;
  }
  return { runtime, grant };
}

/** One original stdin pipe, exactly one frame followed by EOF. A detached
 * controller or a frame for the other slot cannot attest a successful drain. */
export async function drainPrivateRuntime(input: AsyncIterable<Buffer>, scopeSha256: string,
  drain: () => Promise<void>) {
  const expected = Buffer.from(`DRAIN ${scopeSha256}\n`);
  let offset = 0;
  for await (const chunk of input) {
    if (!expected.subarray(offset, offset + chunk.length).equals(chunk)) throw Error('PRIVATE_RUNTIME_CONTROL_LOST');
    offset += chunk.length;
  }
  if (offset !== expected.length) throw Error('PRIVATE_RUNTIME_CONTROL_LOST');
  await drain();
}

async function main() {
  const { runtime, grant } = await launchPrivateRuntime(process.argv.slice(2));
  const { runtimeId, image, purpose } = grant.scope;
  const emit = (event: string) => process.stdout.write('SABALAN_PRIVATE_RUNTIME ' + JSON.stringify({
    event, runtimeId, image, purpose, scopeSha256: grant.sha256,
    address: runtime.address ?? null, productionAdmission: false,
  }) + '\n');
  emit('READY');
  try {
    await drainPrivateRuntime(process.stdin, grant.sha256, runtime.drain);
    const { disconnectDatabase } = await import('./lib/prisma');
    await disconnectDatabase();
    emit('DRAINED');
  } catch (error) {
    // Close admission even on transport loss. A failed drain remains failed
    // and holds the original descriptors. Never emit a completion on retry.
    setInterval(() => {}, 60_000);
    await runtime.drain();
    throw error;
  }
}

if (require.main === module) void main().catch(() => {
  process.exitCode = 1;
  console.error('PRIVATE_RUNTIME_HELD');
});
