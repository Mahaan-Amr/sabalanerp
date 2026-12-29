import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LEGACY_CATALOG_RECEIPT = 'sabalan-protected-current-release/v1';
export const LOGICAL_CATALOG_RECEIPT = 'sabalan-protected-current-release/v2';
export const protectedDormantRoles = { runtime: 'sabalan_application_runtime', controller: 'sabalan_allocation_controller' };
const restoreFilename = 'deployment-protected-catalog-restore.json';
export const maxCatalogCertificateBytes = 1024 * 1024;
export const maxDormantAclBytes = 4 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/;

type Column = { name: string; number: number };
type ForeignKeyTrigger = { table: string; schema: string; columns: string | string[] };
type Table = { name: string; details: { columns: Column[] | null; foreignKeyEnforcement: ForeignKeyTrigger[] | null } };
export type CatalogProjection = { tables: Table[]; [key: string]: unknown };
export type PhysicalColumnMap = { name: string; columns: Column[] }[];
export type CatalogDatabaseIdentity = { name: string; oid: string; systemIdentifier: string };
// Installation identity persists across later releases. The enclosing source
// identifies the checkpoint operation, whose deployment and target may differ.
export type SmsInstallation = Readonly<{
  deploymentId: string;
  targetCommit: string;
  receiptSha256: string;
  activationMicros: string;
}>;
export type ProtectedCatalogSource = {
  format: 'sabalan-protected-catalog-source/v1';
  deploymentId: string;
  database: CatalogDatabaseIdentity;
  migrationName: string;
  receiptSha256: string;
  physicalColumns: PhysicalColumnMap | null;
  accountingRowsSha256?: string;
  smsInstallation?: SmsInstallation;
};
export type ProtectedCatalogRestore = {
  format: 'sabalan-protected-catalog-restore/v1';
  operationId: string;
  checkpointSha256: string;
  database: CatalogDatabaseIdentity;
  source: ProtectedCatalogSource;
};

const invalid = (): never => {
  throw Object.assign(new Error('Protected catalog recovery evidence is invalid.'), { code: 'PROTECTED_CATALOG_RESTORE_UNPROVEN' });
};
const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
export const catalogHash = (value: string | CatalogProjection) => createHash('sha256')
  .update(typeof value === 'string' ? value : JSON.stringify(canonical(value))).digest('hex');

export function physicalColumnMap(projection: CatalogProjection): PhysicalColumnMap {
  return projection.tables.map(({ name, details }) => ({
    name, columns: (details.columns ?? []).map(({ name, number }) => ({ name, number })),
  }));
}

export function isCatalogDatabaseIdentity(value: any): value is CatalogDatabaseIdentity {
  return value && typeof value.name === 'string' && value.name.length > 0
    && typeof value.oid === 'string' && /^[1-9][0-9]*$/.test(value.oid)
    && typeof value.systemIdentifier === 'string' && /^[1-9][0-9]*$/.test(value.systemIdentifier);
}

export function sameCatalogDatabase(left: CatalogDatabaseIdentity, right: CatalogDatabaseIdentity) {
  return left.oid === right.oid && left.systemIdentifier === right.systemIdentifier && left.name === right.name;
}

export function legacyRestoredCatalogHash(projection: CatalogProjection, map: PhysicalColumnMap) {
  if (map.length !== projection.tables.length) invalid();
  const tables = projection.tables.map((table, tableIndex) => {
    const original = map[tableIndex];
    if (original.name !== table.name || original.columns.length !== (table.details.columns ?? []).length) invalid();
    let position = 0;
    const columns = table.details.columns?.map((column, columnIndex) => {
      const historical = original.columns[columnIndex];
      if (historical.name !== column.name || !Number.isInteger(historical.number) || historical.number <= position
        || historical.number > 32767) invalid();
      position = historical.number;
      return { ...column, number: position };
    }) ?? null;
    // PostgreSQL's native RI triggers use no UPDATE OF attribute vector.
    // A nonempty historical vector would also need its exact ordering proof.
    if (table.details.foreignKeyEnforcement?.some(trigger => trigger.columns !== '')) invalid();
    return { ...table, details: { ...table.details, columns } };
  });
  return catalogHash({ ...projection, tables });
}

export function logicalCatalogHash(projection: CatalogProjection) {
  const physical = new Map(physicalColumnMap(projection).map(table => [
    table.name, new Map(table.columns.map(column => [column.number, column.name])),
  ]));
  const tables = projection.tables.map(table => {
    const columns = table.details.columns?.map((column, i) => ({ ...column, number: i + 1 })) ?? null;
    const foreignKeyEnforcement = table.details.foreignKeyEnforcement?.map(trigger => {
      if (typeof trigger.columns !== 'string') return invalid();
      const numbers = trigger.columns === '' ? [] : trigger.columns.split(' ');
      const names = numbers.map(number => {
        const name = trigger.schema === 'public' && physical.get(trigger.table)?.get(Number(number));
        if (!name) return invalid();
        return name;
      });
      return { ...trigger, columns: names };
    }) ?? null;
    foreignKeyEnforcement?.sort((left, right) => {
      const a = JSON.stringify(canonical(left)), b = JSON.stringify(canonical(right));
      return a < b ? -1 : a > b ? 1 : 0;
    });
    return { ...table, details: { ...table.details, columns, foreignKeyEnforcement } };
  });
  return catalogHash({ ...projection, tables });
}

// Shape validation only. A manifest cannot authenticate its own installation.
function validSmsSource(value: ProtectedCatalogSource) {
  const installation = value.smsInstallation;
  if (value.migrationName !== '20261228170000_sms_tracking') return installation === undefined;
  return !!installation && typeof installation === 'object' && !Array.isArray(installation)
    && Object.keys(installation).sort().join(',') === 'activationMicros,deploymentId,receiptSha256,targetCommit'
    && typeof installation.deploymentId === 'string' && /^deploy-[A-Za-z0-9_-]{1,43}$/.test(installation.deploymentId)
    && typeof installation.targetCommit === 'string' && /^[0-9a-f]{40}$/.test(installation.targetCommit)
    && typeof installation.activationMicros === 'string' && /^[1-9][0-9]{0,15}000$/.test(installation.activationMicros)
    && typeof installation.receiptSha256 === 'string' && installation.receiptSha256 === value.receiptSha256
    && value.physicalColumns === null && value.accountingRowsSha256 === undefined;
}

export function parseProtectedCatalogSource(raw: unknown): ProtectedCatalogSource {
  const value = raw as ProtectedCatalogSource;
  if (!value || value.format !== 'sabalan-protected-catalog-source/v1' || !isCatalogDatabaseIdentity(value.database)
    || !/^[a-zA-Z0-9_-]{1,160}$/.test(value.deploymentId) || !/^\d{14}_[a-zA-Z0-9_]+$/.test(value.migrationName)
    || !hex.test(value.receiptSha256) || !validSmsSource(value)
    || (value.accountingRowsSha256 !== undefined && (typeof value.accountingRowsSha256 !== 'string'
      || !hex.test(value.accountingRowsSha256)))
    || (value.physicalColumns !== null && (!Array.isArray(value.physicalColumns)
      || value.physicalColumns.some(row => !row || typeof row.name !== 'string' || !Array.isArray(row.columns)
        || row.columns.some(column => !column || typeof column.name !== 'string' || !Number.isInteger(column.number)))))) invalid();
  return value;
}

export function parseProtectedCatalogRestore(raw: unknown): ProtectedCatalogRestore {
  const value = raw as ProtectedCatalogRestore;
  if (!value || value.format !== 'sabalan-protected-catalog-restore/v1' || !isCatalogDatabaseIdentity(value.database)
    || !hex.test(value.checkpointSha256)) invalid();
  const source = parseProtectedCatalogSource(value.source);
  if (value.operationId !== `rollback-${source.deploymentId}`
    || value.database.systemIdentifier !== source.database.systemIdentifier || value.database.name !== source.database.name
    || value.database.oid === source.database.oid) invalid();
  return value;
}

export function readProtectedCatalogRestore(directory: string): ProtectedCatalogRestore | undefined {
  const file = path.join(directory, restoreFilename);
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error: any) { if (error?.code === 'ENOENT') return undefined; throw error; }
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.uid !== BigInt(process.getuid!()) || before.nlink !== 1n
      || (before.mode & 0o077n) !== 0n || before.size < 1n || before.size > BigInt(maxCatalogCertificateBytes)
      || fs.realpathSync(file) !== file) invalid();
    const bytes = fs.readFileSync(fd);
    const after = fs.fstatSync(fd, { bigint: true }), named = fs.lstatSync(file, { bigint: true });
    for (const key of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'nlink'] as const) {
      if (before[key] !== after[key] || before[key] !== named[key]) invalid();
    }
    return parseProtectedCatalogRestore(JSON.parse(bytes.toString('utf8')));
  } finally { fs.closeSync(fd); }
}

export async function publishProtectedCatalogRestore(directory: string, value: ProtectedCatalogRestore) {
  parseProtectedCatalogRestore(value);
  const file = path.join(directory, restoreFilename), staging = `${file}.${randomUUID()}`;
  const bytes = JSON.stringify(value);
  if (Buffer.byteLength(bytes) > maxCatalogCertificateBytes) invalid();
  try {
    await fs.promises.writeFile(staging, bytes, { mode: 0o600, flag: 'wx', flush: true });
    await fs.promises.rename(staging, file);
    const parent = await fs.promises.open(directory, 'r');
    try { await parent.sync(); } finally { await parent.close(); }
  } finally { await fs.promises.rm(staging, { force: true }); }
}
