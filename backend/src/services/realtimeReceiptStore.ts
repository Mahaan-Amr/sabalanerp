import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';

const carrierRoot = '/app/recovery-coordination/erp-api';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function valid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}
function requireSafe(ok: boolean): asserts ok {
  if (!ok) throw Error('REALTIME_STORE_UNSAFE');
}
type Entry = { proof: string; verifier: string };
type Receipts = Map<string, Entry>;

/** The ERP carrier runs a single writer per build. Only completed operations
 * survive owner restart. A missing reservation can never yield a proof. */
export class RealtimeReceiptStore {
  private initialized = false;
  private readonly pending = new Map<string, string>();
  private readonly slot: string;
  private readonly file: string;
  private readonly build: string;
  private readonly capacity: number;

  constructor(build: string, root = carrierRoot, capacity = 1024) {
    requireSafe(typeof build === 'string' && /^[a-z][a-z0-9_-]{7,95}$/.test(build));
    requireSafe(Number.isInteger(capacity) && capacity > 0 && capacity <= 1024);
    requireSafe(root !== carrierRoot || process.platform === 'linux');
    this.build = build;
    this.capacity = capacity;
    this.slot = join(root, hash(build));
    this.file = join(this.slot, 'realtime-receipts.json');
  }

  ready(): boolean {
    try { this.read(); return true; } catch { return false; }
  }

  private encode(entries: Receipts) {
    const rows = [...entries];
    return JSON.stringify({ rows, checksum: hash(this.build + ':' + JSON.stringify(rows)) });
  }

  private read(): Receipts {
    const slot = fs.lstatSync(this.slot);
    requireSafe(slot.isDirectory() && fs.realpathSync(this.slot) === this.slot);
    if (process.platform !== 'win32') {
      requireSafe(slot.uid === process.geteuid!() && (slot.mode & 0o7777) === 0o700);
    }
    fs.accessSync(this.slot, fs.constants.W_OK | fs.constants.X_OK);
    // Never adopt a torn or uncommitted snapshot. Fail closed for inspection.
    requireSafe(!fs.lstatSync(this.file + '.pending', { throwIfNoEntry: false }));
    const stat = fs.lstatSync(this.file, { throwIfNoEntry: false });
    if (!stat) {
      requireSafe(!this.initialized);
      return new Map();
    }
    requireSafe(stat.isFile() && stat.nlink === 1 && stat.size <= 256 * 1024);
    if (process.platform !== 'win32') {
      requireSafe(stat.uid === slot.uid && (stat.mode & 0o7777) === 0o600);
    }
    const raw = fs.readFileSync(this.file, 'utf8');
    const { rows } = JSON.parse(raw);
    requireSafe(Array.isArray(rows) && rows.length <= 1024);
    const entries: Receipts = new Map();
    for (const [key, { proof, verifier }] of rows) {
      requireSafe(valid(key) && valid(proof) && valid(verifier));
      entries.set(key, { proof, verifier });
    }
    requireSafe(this.encode(entries) === raw);
    // A previous rename may have succeeded before its directory sync failed.
    this.syncDirectory();
    this.initialized = true;
    return entries;
  }
  private write(entries: Receipts) {
    const temp = this.file + '.pending';
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, this.encode(entries));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, this.file);
    this.initialized = true;
    this.syncDirectory();
  }

  private syncDirectory() {
    if (process.platform === 'win32') return;
    const fd = fs.openSync(this.slot, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }

  reserve(challenge: string, id: string): boolean {
    if (!valid(challenge) || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return false;
    const key = hash(challenge);
    const entries = this.read();
    if (this.pending.size + entries.size >= this.capacity || this.pending.has(key) || entries.has(key)) return false;
    this.pending.set(key, id);
    return true;
  }

  // Only for a failed handshake before any acceptance header was issued.
  cancelUnaccepted(challenge: string) {
    this.pending.delete(hash(challenge));
  }

  complete(challenge: string): string {
    requireSafe(valid(challenge));
    const key = hash(challenge);
    const id = this.pending.get(key);
    if (!id) throw Error('REALTIME_RESERVATION_REQUIRED');
    const entries = this.read();
    const sign = (label: string) => createHmac('sha256', challenge)
      .update(label + ':' + id + ':' + this.build).digest('hex');
    const proof = sign('ended');
    requireSafe(!entries.has(key) && entries.size < this.capacity);
    entries.set(key, { proof, verifier: hash(sign('ack')) });
    this.write(entries);
    this.pending.delete(key);
    return proof;
  }

  lookup(key: string): string | undefined {
    return valid(key) ? this.read().get(key)?.proof : undefined;
  }

  acknowledge(key: string, token: string): boolean {
    if (!valid(key) || !valid(token) || this.pending.has(key)) return false;
    const entries = this.read();
    const entry = entries.get(key);
    if (!entry) return true;
    if (!timingSafeEqual(Buffer.from(entry.verifier), Buffer.from(hash(token)))) return false;
    entries.delete(key);
    this.write(entries);
    return true;
  }
}
