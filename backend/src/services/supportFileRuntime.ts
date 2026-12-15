import path from 'node:path';
import fs from 'node:fs/promises';
import { constants, mkdirSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { RuntimeWorkBoundary } from './runtimeWorkBoundary';
import { runtimeHttpRequests } from './httpRequestLifecycle';
import { VersionedFilePublication, type VersionedFileRootScope } from './versionedFilePublication';
import { createDurableUpload, createVersionedDurableUpload, type DurableUpload } from './durableUpload';
import { removeDurableFile } from './durableFilePublication';

export const supportTicketStorageDirectory = () => path.resolve(process.env.SUPPORT_TICKET_STORAGE_DIR
  || path.join(process.cwd(), 'storage', 'support-tickets'));
type Owner = { boundary: RuntimeWorkBoundary; root: string; publication: VersionedFilePublication; files: VersionedFileRootScope };
let phase: 'UNBOUND' | 'CONFIGURING' | 'READY' | 'FAILED' = 'UNBOUND';
let observed = false, selected: Owner | undefined;

/** Private exact-root startup composition. No reset, baseline adoption or environment activation. */
export async function configurePrivateVersionedSupportFiles(input: {
  boundary: RuntimeWorkBoundary; publication: VersionedFilePublication;
}): Promise<void> {
  if (phase !== 'UNBOUND') throw Error('SUPPORT_FILE_RUNTIME_ALREADY_BOUND');
  if (observed) throw Error('SUPPORT_FILE_RUNTIME_ALREADY_OBSERVED');
  runtimeHttpRequests.assertBeforeFirstRequest();
  const root = supportTicketStorageDirectory();
  if (!(input?.boundary instanceof RuntimeWorkBoundary) || input.boundary.requests !== runtimeHttpRequests
    || !(input.publication instanceof VersionedFilePublication) || !input.publication.ownsRoot(root)
    || !input.publication.ownsWork(input.boundary.context)) throw Error('SUPPORT_FILE_RUNTIME_SCOPE_INVALID');
  phase = 'CONFIGURING';
  try {
    const files = await input.publication.bindRoot(root);
    runtimeHttpRequests.assertBeforeFirstRequest();
    if (observed || root !== supportTicketStorageDirectory()) throw Error('SUPPORT_FILE_RUNTIME_ROOT_CHANGED');
    selected = { ...input, root, files }; phase = 'READY';
  } catch (error) { phase = 'FAILED'; throw error; }
}
function owner(active = true) {
  observed = true;
  if (phase === 'CONFIGURING' || phase === 'FAILED') throw Error('SUPPORT_FILE_RUNTIME_NOT_READY');
  if (selected) {
    if (selected.root !== supportTicketStorageDirectory()) throw Error('SUPPORT_FILE_RUNTIME_ROOT_CHANGED');
    if (active) selected.boundary.context.assertActive();
  }
  return selected;
}
function storageKey(name: string) {
  if (!name || path.basename(name) !== name || name === '.' || name === '..' || name.includes('\\') || name.includes('/')) {
    throw Error('SUPPORT_FILE_RUNTIME_PATH_INVALID');
  }
  return name;
}
/** Called by route construction. Configured roots already exist and are pinned;
 * ordinary startup retains its existing mkdir behavior. */
export function prepareSupportTicketStorage() {
  const bound = owner(false), root = supportTicketStorageDirectory();
  if (!bound) mkdirSync(root, { recursive: true });
  return root;
}
export function createSupportDurableUpload(options: Parameters<typeof createDurableUpload>[0]): DurableUpload {
  let chosen: DurableUpload | undefined;
  const requests = new WeakMap<Request, DurableUpload>();
  const select = () => {
    const bound = owner();
    return chosen ||= bound ? createVersionedDurableUpload(options, bound.root, bound.publication) : createDurableUpload(options);
  };
  const wrap = (build: (upload: DurableUpload) => RequestHandler): RequestHandler => {
    let handler: RequestHandler | undefined;
    return (request, response, next) => {
      try { const upload = select(); requests.set(request, upload); handler ||= build(upload); return handler(request, response, next); }
      catch (error) { next(error); }
    };
  };
  const original = (request: Request) => {
    const value = requests.get(request); if (!value) throw Error('SUPPORT_UPLOAD_REQUEST_OWNER_UNPROVEN'); return value;
  };
  return { single: field => wrap(upload => upload.single(field)),
    array: (field, maximum) => wrap(upload => upload.array(field, maximum)),
    fields: fields => wrap(upload => upload.fields(fields)), none: () => wrap(upload => upload.none()),
    any: () => wrap(upload => upload.any()),
    retain: (request, file) => { if (file) original(request).retain(request, file); },
    discardUnreferenced: (request, file) => file ? original(request).discardUnreferenced(request, file) : Promise.resolve('ABSENT'),
  };
}
const sameStagedFile = (verified: BigIntStats, current: BigIntStats) =>
  current.isFile() && current.dev === verified.dev && current.ino === verified.ino
  && current.size === verified.size && current.mtimeNs === verified.mtimeNs && current.ctimeNs === verified.ctimeNs;

/** Verify bytes before opening the ticket transaction. Recheck identity under the janitor lock. */
export async function verifySupportStoredArtifact(name: string, sha256: string, size: number, maximumBytes = 25 * 1024 * 1024) {
  const bound = owner(), key = storageKey(name), target = path.join(supportTicketStorageDirectory(), key);
  if (bound) {
    const read = await bound.files.readSettledDigest(key, maximumBytes);
    if (!read.head || read.head.operation !== 'PUT' || read.byteLength !== size || read.sha256 !== sha256) {
      throw Error('SUPPORT_STAGED_ARTIFACT_UNPROVEN');
    }
    const version = read.head.versionSha256;
    return async () => {
      const current = await bound.files.inspect(key);
      if (current?.versionSha256 !== version) throw Error('SUPPORT_STAGED_ARTIFACT_UNPROVEN');
    };
  }
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!sameStagedFile(before, await fs.lstat(target, { bigint: true }))
      || before.size !== BigInt(size) || before.size > BigInt(maximumBytes)) {
      throw Error('SUPPORT_STAGED_ARTIFACT_UNPROVEN');
    }
    const checksum = createHash('sha256');
    let bytesRead = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      bytesRead += chunk.length;
      if (bytesRead > size) throw Error('SUPPORT_STAGED_ARTIFACT_UNPROVEN');
      checksum.update(chunk);
    }
    if (bytesRead !== size || checksum.digest('hex') !== sha256
      || !sameStagedFile(before, await handle.stat({ bigint: true }))) {
      throw Error('SUPPORT_STAGED_ARTIFACT_UNPROVEN');
    }
    const recheck = async () => {
      const current = await fs.lstat(target, { bigint: true });
      if (!sameStagedFile(before, current)) throw Error('SUPPORT_STAGED_ARTIFACT_UNPROVEN');
    };
    await recheck();
    return recheck;
  } finally {
    await handle.close();
  }
}

export async function assertSupportStoredArtifact(name: string, sha256: string, size: number) {
  await verifySupportStoredArtifact(name, sha256, size);
}
/** Live deletion only. Immutable content/deletion ancestry and independent backups remain recoverable. */
export async function removeSupportStoredFile(name: string): Promise<boolean> {
  const bound = owner(), key = storageKey(name);
  if (bound) await bound.files.remove(key);
  else await removeDurableFile(path.join(supportTicketStorageDirectory(), key));
  return true;
}
export const supportRetainedCopyState = () => owner() ? 'VERSIONED_COPIES_PENDING_INDEPENDENT_ERASURE' : 'INDEPENDENT_BACKUP_LIFECYCLE';

export function runOwnedSupportFileWork<T>(work: () => Promise<T>): Promise<T> {
  const bound = owner(false);
  return bound ? bound.boundary.runBackground(work) : Promise.resolve().then(work);
}

/** Genuine settled storage port for the original domain deletion actor. */
export function versionedSupportDeletionFiles(): VersionedFileRootScope | undefined { return owner()?.files; }
