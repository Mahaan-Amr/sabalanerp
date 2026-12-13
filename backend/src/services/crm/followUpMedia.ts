import { execFile } from 'node:child_process';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Prisma } from '@prisma/client';
import { lockSupportStoredFile } from '../supportTicketStorage';
import {
  createSupportDurableUpload, prepareSupportTicketStorage,
  removeSupportStoredFile, verifySupportStoredArtifact,
} from '../supportFileRuntime';

const maxVoiceBytes = 9 * 1024 * 1024;
const maxAttachmentBytes = 50 * 1024 * 1024;
const tokenAgeMs = 30 * 60 * 1000;
const probe = promisify(execFile);
const allowedMime = {
  'image/jpeg': 'IMAGE',
  'image/png': 'IMAGE',
  'image/webp': 'IMAGE',
  'audio/webm': 'AUDIO',
  'audio/ogg': 'AUDIO',
  'audio/mp4': 'AUDIO',
  'video/mp4': 'VIDEO',
  'video/quicktime': 'VIDEO',
  'video/webm': 'VIDEO',
} as const;
type AllowedMime = keyof typeof allowedMime;
type StagedMedia = {
  actorId: string;
  storageName: string;
  name: string;
  mimeType: AllowedMime;
  size: number;
  kind: typeof allowedMime[AllowedMime];
  sha256: string;
  expiresAt: number;
};

export const isCrmStagedStorageName = (name: string) => /^staged-crm-[0-9a-f-]{36}$/.test(name);
export const followUpAttachmentInclude = {
  select: { id: true, name: true, mimeType: true, size: true, kind: true, withdrawnAt: true },
  orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
} satisfies NonNullable<Prisma.CrmFollowUpReportInclude['attachments']>;

export function createFollowUpMediaUpload() {
  const root = prepareSupportTicketStorage();
  return createSupportDurableUpload({
    storage: {
      destination: (_req, _file, done) => done(null, root),
      filename: (_req, _file, done) => done(null, `staged-crm-${randomUUID()}`),
    },
    // The multipart parser reports a limit as soon as the byte count reaches it.
    limits: { files: 1, fileSize: maxAttachmentBytes + 1, fields: 0 },
  });
}

export class FollowUpMediaInputError extends Error {
  constructor(message = 'پیوست انتخاب‌شده معتبر نیست یا زمان بارگذاری آن گذشته است.') { super(message); }
}

const sign = (payload: string) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw Error('CRM_MEDIA_STAGING_SECRET_REQUIRED');
  return createHmac('sha256', secret).update('crm-follow-up-media/v1:').update(payload).digest();
};

const hasSafeHeader = (mime: AllowedMime, bytes: Buffer) => {
  if (mime === 'image/jpeg') return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (mime.endsWith('/webm')) return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mime === 'audio/ogg') return bytes.toString('ascii', 0, 4) === 'OggS';
  return bytes.toString('ascii', 4, 8) === 'ftyp';
};

async function hasExpectedTracks(filePath: string, kind: StagedMedia['kind']) {
  if (kind === 'IMAGE') return true;
  try {
    const { stdout } = await probe('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'stream=codec_type',
      '-of', 'csv=p=0', filePath,
    ], { timeout: 10_000, maxBuffer: 16 * 1024, windowsHide: true });
    const tracks = stdout.trim().split(/\r?\n/);
    return kind === 'VIDEO' ? tracks.includes('video') : tracks.includes('audio') && !tracks.includes('video');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    return false;
  }
}

export async function stageFollowUpMedia(file: Express.Multer.File, actorId: string) {
  const mimeType = file.mimetype.toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(allowedMime, mimeType) || file.size < 12 || file.size > maxAttachmentBytes) {
    throw new FollowUpMediaInputError('فقط عکس، ویدئو یا صدای مجاز قابل افزودن است. سقف هر عکس یا ویدئو ۵۰ مگابایت است.');
  }
  const mime = mimeType as AllowedMime;
  const kind = allowedMime[mime];
  if (kind === 'AUDIO' && file.size > maxVoiceBytes) {
    throw new FollowUpMediaInputError('حداکثر اندازه خلاصه صوتی ۹ مگابایت است.');
  }
  const handle = await open(file.path, 'r');
  const bytes = Buffer.alloc(12);
  try { await handle.read(bytes, 0, bytes.length, 0); }
  finally { await handle.close(); }
  if (!hasSafeHeader(mime, bytes) || !await hasExpectedTracks(file.path, kind)) {
    throw new FollowUpMediaInputError('محتوای فایل با نوع رسانه انتخاب‌شده سازگار نیست.');
  }
  const checksum = createHash('sha256');
  for await (const chunk of createReadStream(file.path)) checksum.update(chunk);
  const utf8Name = Buffer.from(file.originalname, 'latin1').toString('utf8');
  const name = path.basename(utf8Name.includes('\ufffd') ? file.originalname : utf8Name)
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 200) || 'پیوست';
  const value: StagedMedia = {
    actorId, storageName: file.filename, name, mimeType: mime, size: file.size, kind,
    sha256: checksum.digest('hex'), expiresAt: Date.now() + tokenAgeMs,
  };
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${payload}.${sign(payload).toString('base64url')}`;
}

function decodeToken(value: unknown, actorId: string): StagedMedia {
  if (typeof value !== 'string' || value.length > 2000 || !/^[\w-]+\.[\w-]+$/.test(value)) {
    throw new FollowUpMediaInputError();
  }
  const [payload, signature] = value.split('.');
  const actual = Buffer.from(signature, 'base64url');
  const expected = sign(payload);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new FollowUpMediaInputError();
  const staged = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as StagedMedia;
  if (staged.actorId !== actorId || staged.expiresAt <= Date.now() || !isCrmStagedStorageName(staged.storageName)) {
    throw new FollowUpMediaInputError();
  }
  return staged;
}

export async function prepareFollowUpMedia(tokens: unknown, actorId: string) {
  if (tokens === undefined) return [];
  if (!Array.isArray(tokens) || tokens.length > 5) throw new FollowUpMediaInputError('حداکثر ۵ پیوست قابل افزودن است.');
  const staged = tokens.map(token => decodeToken(token, actorId));
  const voiceCount = staged.filter(file => file.kind === 'AUDIO').length;
  if (staged.length - voiceCount > 4) throw new FollowUpMediaInputError('حداکثر ۴ عکس یا ویدئو قابل افزودن است.');
  if (new Set(staged.map(file => file.storageName)).size !== staged.length || voiceCount > 1) {
    throw new FollowUpMediaInputError('هر پیوست را یک‌بار اضافه کنید. هر گزارش یک خلاصه صوتی دارد.');
  }
  // Digest verification happens outside SQL. Under the file lock, recheck
  // the verified artifact identity against discard and expiry.
  return Promise.all(staged.map(async ({ actorId, expiresAt, sha256, ...file }) => {
    try {
      const maximumBytes = file.kind === 'AUDIO' ? maxVoiceBytes : maxAttachmentBytes;
      const recheck = await verifySupportStoredArtifact(file.storageName, sha256, file.size, maximumBytes);
      return { file, expiresAt, sha256, recheck };
    } catch { throw new FollowUpMediaInputError(); }
  }));
}

export async function bindFollowUpMedia(tx: Prisma.TransactionClient, reportId: string, staged: Awaited<ReturnType<typeof prepareFollowUpMedia>>) {
  for (const media of [...staged].sort((a, b) => a.file.storageName.localeCompare(b.file.storageName))) {
    await lockSupportStoredFile(tx, media.file.storageName);
    if (media.expiresAt <= Date.now() || await tx.crmFollowUpAttachment.findUnique({
      where: { storageName: media.file.storageName }, select: { id: true },
    })) throw new FollowUpMediaInputError();
    try { await media.recheck(); }
    catch { throw new FollowUpMediaInputError(); }
    await tx.crmFollowUpAttachment.create({ data: { ...media.file, reportId, sha256: media.sha256 } });
  }
}

export async function discardFollowUpMedia(tx: Prisma.TransactionClient, token: unknown, actorId: string) {
  const staged = decodeToken(token, actorId);
  await lockSupportStoredFile(tx, staged.storageName);
  if (await tx.crmFollowUpAttachment.findUnique({ where: { storageName: staged.storageName }, select: { id: true } })) {
    throw new FollowUpMediaInputError();
  }
  await removeSupportStoredFile(staged.storageName);
}
