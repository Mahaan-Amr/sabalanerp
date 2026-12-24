import crypto from 'crypto';
import {assertNoUnclosedContinuousWalOwners} from './continuousOnlineWalState';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { decryptRecoveryArchive, encryptRecoveryArchive, encryptRecoveryArchiveForRecipients, sha256File } from './recoveryCrypto';
import { LEGACY_INQUIRY_RECOVERY_FORMAT, RECOVERY_FORMAT_VERSION, INQUIRY_RECOVERY_COMPONENT, configuredInquiryRecoveryMode, recoveryCompatibility, recoveryPackageInquiryScope, type RecoveryApplicationTopology, type RecoveryPackageType } from './systemRecoveryPolicy';
import { RECOVERY_COORDINATION_DIR, RECOVERY_ROOT } from './recoveryRuntime';
import { publishNotificationEvent } from './notificationService';
import { decryptPerformanceExportArtifact, encryptPerformanceExportArtifact, performanceExportKeyFromEnvironment, performanceExportStorageDirectory } from './personnelPerformanceDisclosureStore';
import { verifyRestoredFiles } from './deploymentRestoreEvidence';
import { PROTECTED_CATALOG_COMPONENT, PROTECTED_DATABASE_ROLE_COMPONENT, PROTECTED_DORMANT_ACL_COMPONENT } from './deploymentCheckpointPolicy';
import { verifyProtectedCatalogCheckpointDatabase } from './protectedBridgeMigrations';
import { assertRuntimeControlOwnership } from './runtimeControlOwnership';
import {
  type CatalogDatabaseIdentity, type ProtectedCatalogRestore, type ProtectedCatalogSource,
  maxCatalogCertificateBytes, maxDormantAclBytes, parseProtectedCatalogRestore,
  parseProtectedCatalogSource, protectedDormantRoles, publishProtectedCatalogRestore, readProtectedCatalogRestore, sameCatalogDatabase,
} from './protectedCatalogPortability';
import { verifyRecoveredApplicationPayloads } from './deploymentDrillApplicationKeys';
import { applyProtectedDatabaseRoles, captureProtectedDatabaseRoles, promoteProtectedDatabaseStage, verifyPromotedProtectedDatabaseRoles,
  type ProtectedDatabaseRoleRecovery, type RoleSnapshot } from './protectedDatabaseRoleRecovery';
import { captureRecoveryBusinessProof, type RecoveryBusinessTableProof } from './deploymentRecoveryDataProof';
import { adoptRecoveryStagedInquiry, captureInquiryBusinessProof, verifyInquiryTransformation,
  type InquiryBusinessProof, type InquiryTransformation } from './inquiryMigrationPlan';
import { applicationRecoveryStageRole, prepareApplicationRecoveryStage, retireApplicationRecoveryStageRole } from './applicationRecoveryStage';
import { installRestoredInquiryRetirement, prepareInquiryRetirementRestore, publishInquiryRetirementArchive, readInquiryRetirementReceipt, type InquiryRetirementReceipt } from './inquiryRetirementArchive';
import { nativePostgresCliConnection } from './nativePostgresCli';
import { migrateRecoveryArchivePrivately } from './privateRecoveryPostgres';

const execFileAsync = promisify(execFile);
const PACKAGES_DIR = path.join(RECOVERY_ROOT, 'packages');
const UPLOADS_DIR = path.join(RECOVERY_ROOT, 'uploads');
const WORK_DIR = path.join(RECOVERY_ROOT, 'work');
const INQUIRY_SOURCE_DIR = process.env.INQUIRY_RECOVERY_SOURCE_DIR || path.join(process.cwd(), 'recovery-sources', 'inquiry');
const inquiryRestoreDirectory = (topology: RecoveryApplicationTopology) => topology === 'legacy-inquiry'
  ? INQUIRY_SOURCE_DIR : path.join(RECOVERY_ROOT, 'restored-legacy-inquiry');
const DISPATCH_DOCUMENT_STORAGE_DIR = path.join(process.cwd(), 'storage', 'dispatch-documents');
const PERFORMANCE_EXPORT_STORAGE_DIR = performanceExportStorageDirectory();

const FILE_RECOVERY_MAPPINGS = [
  { payloadPath: 'files/contracts', livePath: path.join(process.cwd(), 'storage', 'contracts'), safetyName: 'contracts' },
  { payloadPath: 'files/hr-hiring', livePath: path.join(process.cwd(), 'storage', 'hr-hiring'), safetyName: 'hr-hiring' },
  { payloadPath: 'files/accounting-contracts', livePath: path.join(process.cwd(), 'storage', 'accounting-contracts'), safetyName: 'accounting-contracts' },
  { payloadPath: 'files/dispatch-documents', livePath: DISPATCH_DOCUMENT_STORAGE_DIR, safetyName: 'dispatch-documents' },
  { payloadPath: 'files/support-tickets', livePath: path.join(process.cwd(), 'storage', 'support-tickets'), safetyName: 'support-tickets' },
  { payloadPath: 'files/performance-exports', livePath: PERFORMANCE_EXPORT_STORAGE_DIR, safetyName: 'performance-exports' },
  { payloadPath: 'files/uploads', livePath: path.join(process.cwd(), 'uploads'), safetyName: 'uploads' },
] as const;

const dispatchArtifactBackupPath = (payloadRoot: string, storageKey: string) => {
  const normalized = storageKey.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || normalized.split('/').includes('..')) {
    throw Object.assign(new Error('Dispatch artifact storage key is unsafe.'), { code: 'UNSAFE_RECOVERY_PATH' });
  }
  const root = path.resolve(payloadRoot, 'files', 'dispatch-documents');
  const candidate = path.resolve(root, normalized);
  if (!candidate.startsWith(`${root}${path.sep}`)) throw Object.assign(new Error('Dispatch artifact storage key is unsafe.'), { code: 'UNSAFE_RECOVERY_PATH' });
  return candidate;
};

const performanceExportRelativePath = (artifactPath: string, storageRoot = PERFORMANCE_EXPORT_STORAGE_DIR) => {
  const root = path.resolve(storageRoot);
  const resolved = path.resolve(artifactPath);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw Object.assign(new Error('Performance export artifact path is outside protected storage.'), {
      code: 'UNSAFE_RECOVERY_PATH',
    });
  }
  const relative = path.relative(root, resolved);
  if (!relative || relative.split(path.sep).includes('..')) {
    throw Object.assign(new Error('Performance export artifact path is unsafe.'), { code: 'UNSAFE_RECOVERY_PATH' });
  }
  return relative;
};

const performanceExportBackupPath = (payloadRoot: string, artifactPath: string, storageRoot = PERFORMANCE_EXPORT_STORAGE_DIR) =>
  path.join(payloadRoot, 'files', 'performance-exports', performanceExportRelativePath(artifactPath, storageRoot));

const hasValidPerformanceExportArtifact = async (artifactPath: string, receipt: {
  artifactHash: string | null;
  artifactSize: number | null;
  artifactKeyId: string | null;
}) => {
  if (!receipt.artifactHash || receipt.artifactSize === null || !receipt.artifactKeyId) return false;
  try {
    const exportKey = performanceExportKeyFromEnvironment();
    if (exportKey.keyId !== receipt.artifactKeyId) return false;
    const plaintext = decryptPerformanceExportArtifact(await fs.promises.readFile(artifactPath), exportKey.key);
    return plaintext.length === receipt.artifactSize
      && crypto.createHash('sha256').update(plaintext).digest('hex') === receipt.artifactHash;
  } catch {
    return false;
  }
};

export type RecoveryManifest = {
  format: 'sabalan-recovery';
  formatVersion: number;
  applicationTopology?: 'erp-only';
  inquiryRetirementArchive?: InquiryRetirementReceipt;
  packageType: RecoveryPackageType;
  createdAt: string;
  appVersion: string;
  commit: string | null;
  postgresVersion: string;
  sanitized: boolean;
  components: Array<{ path: string; sha256: string; size: number }>;
};

export const verifyPromotedRecoveryFiles = async (manifest: RecoveryManifest, verifiedErasedPaths: readonly string[] = [],
  inquiryTransformation?:InquiryTransformation, independentInquiryBusiness?:InquiryBusinessProof) => {
  const inquiryDirectory = inquiryRestoreDirectory(configuredInquiryRecoveryMode());
  let components=manifest.components;
  if(inquiryTransformation){
    const originals=components.filter(component=>component.path==='inquiry/inquiry.db');
    if(originals.length!==1)throw new Error('INQUIRY_TRANSFORMATION_COMPONENT_UNPROVEN');
    await verifyInquiryTransformation(path.join(inquiryDirectory,'inquiry.db'),inquiryTransformation,originals[0],independentInquiryBusiness);
    components=components.map(component=>component.path==='inquiry/inquiry.db'?{...component,...inquiryTransformation.target}:component);
  }
  return verifyRestoredFiles(components,[...FILE_RECOVERY_MAPPINGS,{payloadPath:'inquiry',livePath:inquiryDirectory}],verifiedErasedPaths);
};

const ensureDirectories = async () => {
  await Promise.all([PACKAGES_DIR, UPLOADS_DIR, WORK_DIR, RECOVERY_COORDINATION_DIR].map((directory) =>
    fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })));
  // A synthetic staging run owns only the temporary directories it creates.
  if (process.env.SABALAN_SYNTHETIC_MAINTENANCE_SHA256) {
    const { syntheticIdentity } = await import('./syntheticMaintenanceIdentity');
    if (!syntheticIdentity()) throw new Error('SYNTHETIC_WORK_DIRECTORY_UNPROVEN');
    return;
  }
  for (const entry of await fs.promises.readdir(WORK_DIR, { withFileTypes: true })) {
    const absolute = path.join(WORK_DIR, entry.name);
    const stat = await fs.promises.stat(absolute);
    if (Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000) {
      await fs.promises.rm(absolute, { recursive: entry.isDirectory(), force: true });
    }
  }
};

const databaseConfig = (databaseUrl = process.env.DATABASE_URL || '') => {
  const parsed = new URL(databaseUrl);
  return {
    host: parsed.hostname,
    port: parsed.port || '5432',
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
  };
};

const databaseArgs = (databaseUrl: string, database?: string) => {
  const config = databaseConfig(databaseUrl);
  const native = nativePostgresCliConnection(databaseUrl, database);
  return {
    config,
    connection: ['--dbname', native.url],
    env: { ...process.env, ...native.environment },
  };
};

const safeDatabaseName = (prefix: string) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;

const psql = async (databaseUrl: string, database: string, sql: string) => {
  const args = databaseArgs(databaseUrl, database);
  return execFileAsync('psql', [...args.connection, '--set', 'ON_ERROR_STOP=1', '--command', sql], {
    env: args.env,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
};

const createDatabase = async (databaseUrl: string, name: string, protectedStage = false) => {
  const config = databaseConfig(databaseUrl);
  await psql(databaseUrl, 'postgres', `CREATE DATABASE "${name.replace(/"/g, '""')}"${protectedStage ? ' CONNECTION LIMIT 0' : ''}`);
  return { ...config, database: name };
};

const dropDatabase = async (databaseUrl: string, name: string) => {
  try {
    await psql(databaseUrl, 'postgres', `DROP DATABASE IF EXISTS "${name.replace(/"/g, '""')}" WITH (FORCE)`);
  } catch {
    // Cleanup must not mask the recovery result.
  }
};

const databaseUrlWithName = (databaseUrl: string, database: string) => {
  const parsed = new URL(databaseUrl);
  parsed.pathname = `/${database}`;
  return parsed.toString();
};

const withRecoveryDatabaseClient = async <T>(databaseUrl: string, work: (client: PrismaClient) => Promise<T>) => {
  const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    await client.$connect();
    return await work(client);
  } finally {
    await client.$disconnect();
  }
};

export const withSystemRecoveryDatabaseClient = async <T>(database: string, work: (client: PrismaClient) => Promise<T>) => {
  const configured = process.env.DATABASE_URL;
  if (!configured) throw Object.assign(new Error('DATABASE_URL is required for recovery database access.'), { code: 'RECOVERY_DATABASE_URL_REQUIRED' });
  return withRecoveryDatabaseClient(databaseUrlWithName(configured, database), work);
};

const dumpDatabase = async (databaseUrl: string, destination: string, snapshot?: string) => {
  const args = databaseArgs(databaseUrl);
  await execFileAsync('pg_dump', [...args.connection, '--format=custom', '--no-owner', '--no-privileges',
    ...(snapshot ? ['--snapshot', snapshot] : []), '--file', destination], {
    env: args.env,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
};

const restoreDatabase = async (databaseUrl: string, database: string, source: string, section?: 'pre-data' | 'data' | 'post-data') => {
  const args = databaseArgs(databaseUrl, database);
  await execFileAsync('pg_restore', [...args.connection, '--no-owner', '--no-privileges', '--exit-on-error',
    ...(section ? [`--section=${section}`] : []), source], {
    env: args.env,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
};

const minimalPdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const minimalPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const sanitizedText = Buffer.from('Sanitized test placeholder\n', 'utf8');

const sanitizedPlaceholder = (fileName: string) => {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.pdf') return minimalPdf;
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) return minimalPng;
  return sanitizedText;
};
export const sanitizedDispatchArtifactMetadata = (storageKey: string) => {
  const bytes = sanitizedPlaceholder(storageKey);
  return { byteLength: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
};

const crmCloneRedactionGuards = {
  crm_customers: ['partner_customer_owner_write_guard', 'crm_customer_retained_identity_guard'],
  project_addresses: ['partner_project_address_owner_write_guard', 'retained_address_guard'],
  phone_numbers: ['partner_phone_owner_write_guard', 'retained_phone_guard'],
  crm_contacts: ['partner_contact_owner_write_guard', 'retained_contact_guard'],
  crm_follow_up_reports: ['partner_follow_up_owner_write_guard'],
  crm_next_actions: ['partner_next_action_owner_write_guard'],
  crm_follow_up_attachments: ['crm_follow_up_attachment_withdraw_only'],
} as const;

const crmCloneRedactionGuardSql = (mode: 'DISABLE' | 'ENABLE') => Object.entries(crmCloneRedactionGuards)
  .flatMap(([table, guards]) => guards.map(guard => `ALTER TABLE "${table}" ${mode} TRIGGER "${guard}";`))
  .join('\n');

const sanitizedDatabaseSql = (database: string, disabledPassword: string, sanitizedExportKeyId: string): string => {
  if (!/^sabalan_sanitize_[0-9a-f]{12}$/.test(database)) {
    throw new Error('Sanitization requires a dedicated recovery clone.');
  }
  const sanitizedExportHash = crypto.createHash('sha256').update(sanitizedText).digest('hex');
  return `
    BEGIN;
    DO $clone$
    BEGIN
      IF current_database() <> '${database}' THEN
        RAISE EXCEPTION 'Cannot sanitize outside the selected recovery clone';
      END IF;
    END
    $clone$;
    -- Only this disposable clone may have its CRM evidence redacted. These
    -- guards stay active in the source and are restored before the clone commits.
    ${crmCloneRedactionGuardSql('DISABLE')}
    DELETE FROM "auth_sessions";
    DELETE FROM "recognized_browser_profiles";
    DELETE FROM "authentication_events";
    DELETE FROM "security_notifications";
    DELETE FROM "contract_confirmation_audit_logs";
    DELETE FROM "contract_public_confirmations";
    UPDATE "sales_contracts" SET "verificationCodeId" = NULL;
    DELETE FROM "contract_verification_codes";
    DELETE FROM "hr_candidate_access_attempts";
    DELETE FROM "hr_candidate_access_throttles";
    DELETE FROM "recovery_audit_events";
    UPDATE "users" SET
      "email" = 'test-' || substr(md5("id"), 1, 16) || '@example.invalid',
      "username" = 'test_' || substr(md5("id"), 1, 16),
      "password" = '${disabledPassword.replace(/'/g, "''")}',
      "firstName" = 'Test',
      "lastName" = substr(md5("id"), 1, 8),
      "isActive" = false,
      "mustChangePassword" = true,
      "creatorDisplayNameSnapshot" = NULL,
      "creatorUsernameSnapshot" = NULL,
      "erasureReason" = NULL,
      "erasedDisplayName" = NULL,
      "erasedUsernameSnapshot" = NULL;
    UPDATE "profiles" SET "avatar" = NULL, "bio" = NULL, "phone" = NULL, "address" = NULL, "city" = NULL, "country" = NULL;
    UPDATE "personnel" SET "firstName" = 'Person', "lastName" = substr(md5("id"), 1, 8), "nationalCode" = NULL, "employeeNumber" = 'T-' || substr(md5("id"), 1, 10);
    UPDATE "customers" SET "firstName" = 'Customer', "lastName" = substr(md5("id"), 1, 8), "companyName" = 'Company ' || substr(md5("id"), 1, 8), "email" = NULL, "phone" = NULL, "address" = NULL, "city" = NULL;
    UPDATE "crm_customers" SET
      "firstName" = 'Customer', "lastName" = substr(md5("id"), 1, 8), "companyName" = 'Company ' || substr(md5("id"), 1, 8),
      "address" = NULL, "city" = NULL, "nationalCode" = NULL, "homeAddress" = NULL, "homeNumber" = NULL,
      "projectManagerName" = NULL, "projectManagerNumber" = NULL, "referrerFirstName" = NULL, "referrerLastName" = NULL,
      "referrerPhoneNumber" = NULL, "workAddress" = NULL, "workNumber" = NULL, "communicationPreferences" = NULL, "customFields" = NULL;
    UPDATE "project_addresses" SET "address" = 'Sanitized address', "postalCode" = NULL, "projectManagerName" = NULL, "projectManagerNumber" = NULL, "marketerFirstName" = NULL, "marketerLastName" = NULL, "marketerPhoneNumber" = NULL;
    UPDATE "phone_numbers" SET "number" = '000' || substr(md5("id"), 1, 8);
    UPDATE "crm_contacts" SET "firstName" = 'Contact', "lastName" = substr(md5("id"), 1, 8), "email" = NULL, "phone" = NULL, "mobile" = NULL, "communicationHistory" = NULL;
    UPDATE "crm_leads" SET "companyName" = 'Company ' || substr(md5("id"), 1, 8), "contactName" = 'Contact ' || substr(md5("id"), 1, 8), "email" = NULL, "phone" = NULL, "notes" = NULL;
    UPDATE "crm_follow_up_reports" SET
      "summary" = CASE WHEN "summary" = '' THEN '' ELSE 'Sanitized follow-up' END,
      "outcome" = CASE WHEN "outcome" = '' THEN '' ELSE 'Sanitized outcome' END,
      "noNextActionReason" = NULL;
    UPDATE "crm_next_actions" SET "title" = 'Sanitized action', "instructions" = 'Sanitized instructions';
    UPDATE "crm_follow_up_attachments" SET
      "name" = 'Sanitized CRM media',
      "size" = ${sanitizedText.length}, "sha256" = '${sanitizedExportHash}',
      "withdrawalReason" = CASE WHEN "withdrawalReason" IS NULL THEN NULL ELSE 'Sanitized withdrawal reason' END;
    UPDATE "crm_timeline_events" SET "description" = NULL
      WHERE "eventType" IN ('follow_up', 'follow_up_attachment_withdrawn');
    -- This database is the sanitized clone. Complete packages retain the
    -- immutable evidence, including both contact and reviewer snapshots.
    DELETE FROM "crm_follow_up_reviews";
    DELETE FROM "crm_follow_up_corrections";
    DELETE FROM "crm_follow_up_review_states";
    UPDATE "hr_candidates" SET "firstName" = 'Candidate', "lastName" = substr(md5("id"), 1, 8), "mobile" = '000' || substr(md5("id"), 1, 8), "nationalCode" = NULL, "foreignIdentityNumber" = NULL, "postalCode" = NULL, "profileJson" = NULL;
    DELETE FROM "hr_candidate_invitations";
    UPDATE "hr_application_form_revisions" SET
      "dataJson" = '{}'::jsonb, "correctionFieldsJson" = NULL, "correctionDetailsJson" = NULL,
      "correctionReason" = NULL, "declarationFullName" = NULL, "submittedIp" = NULL, "submittedUserAgent" = NULL;
    UPDATE "hr_hiring_audits" SET "payloadJson" = NULL, "ipAddress" = NULL, "userAgent" = NULL;
    UPDATE "dispatch_document_artifacts" SET
      "byteLength" = CASE
        WHEN lower("storageKey") ~ '\\.pdf$' THEN ${sanitizedDispatchArtifactMetadata('artifact.pdf').byteLength}
        WHEN lower("storageKey") ~ '\\.(png|jpg|jpeg|webp)$' THEN ${sanitizedDispatchArtifactMetadata('artifact.png').byteLength}
        ELSE ${sanitizedDispatchArtifactMetadata('artifact.bin').byteLength}
      END,
      "sha256" = CASE
        WHEN lower("storageKey") ~ '\\.pdf$' THEN '${sanitizedDispatchArtifactMetadata('artifact.pdf').sha256}'
        WHEN lower("storageKey") ~ '\\.(png|jpg|jpeg|webp)$' THEN '${sanitizedDispatchArtifactMetadata('artifact.png').sha256}'
        ELSE '${sanitizedDispatchArtifactMetadata('artifact.bin').sha256}'
      END;
    UPDATE "performance_export_receipts"
      SET "artifactHash" = '${sanitizedExportHash}', "artifactSize" = ${sanitizedText.length},
        "artifactKeyId" = '${sanitizedExportKeyId.replace(/'/g, "''")}'
      WHERE "status" IN ('READY', 'DOWNLOADED');
    DO $sanitization$
    DECLARE sensitive RECORD;
    BEGIN
      FOR sensitive IN
        SELECT table_name, column_name, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND data_type IN ('text', 'character varying')
          AND column_name IN (
            'firstName', 'lastName', 'companyName', 'contactName', 'email', 'phone', 'mobile', 'phoneNumber',
            'nationalCode', 'foreignIdentityNumber', 'address', 'homeAddress', 'workAddress', 'homeNumber', 'workNumber',
            'postalCode', 'projectManagerName', 'projectManagerNumber', 'marketerFirstName', 'marketerLastName',
            'marketerPhoneNumber', 'referrerFirstName', 'referrerLastName', 'referrerPhoneNumber', 'bankAccount',
            'iban', 'accountNumber', 'cardNumber', 'ipAddress', 'userAgent', 'approximateLocation', 'originalName'
          )
      LOOP
        IF sensitive.is_nullable = 'YES' THEN
          EXECUTE format('UPDATE %I SET %I = NULL', sensitive.table_name, sensitive.column_name);
        ELSE
          EXECUTE format(
            'UPDATE %I SET %I = %L || substr(md5(ctid::text), 1, 12)',
            sensitive.table_name, sensitive.column_name, 'Sanitized-'
          );
        END IF;
      END LOOP;
    END
    $sanitization$;
    ${crmCloneRedactionGuardSql('ENABLE')}
    COMMIT;
  `;
};

const sanitizeDatabase = async (databaseUrl: string) => {
  const { database } = databaseConfig(databaseUrl);
  const disabledPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
  const sanitizedExportKey = performanceExportKeyFromEnvironment();
  await psql(databaseUrl, database, sanitizedDatabaseSql(database, disabledPassword, sanitizedExportKey.keyId));
};

const regularFiles = async (root: string, relative = ''): Promise<string[]> => {
  const directory = path.join(root, relative);
  const entries = await fs.promises.readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await regularFiles(root, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
};

const copyComponent = async (
  source: string,
  destination: string,
  sanitized: boolean,
  exclude?: (relativePath: string) => boolean,
  sanitizedTransform?: (relativePath: string) => Buffer,
) => {
  if (!fs.existsSync(source)) {
    await fs.promises.mkdir(destination, { recursive: true });
    return;
  }
  if (!sanitized) {
    await fs.promises.cp(source, destination, {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (candidate) => {
        const relative = path.relative(source, candidate);
        return !relative || !exclude?.(relative);
      },
    });
    return;
  }
  await fs.promises.mkdir(destination, { recursive: true });
  for (const relative of await regularFiles(source)) {
    if (exclude?.(relative)) continue;
    const target = path.join(destination, relative);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, sanitizedTransform?.(relative) ?? sanitizedPlaceholder(relative), { mode: 0o600 });
  }
};

const shouldExcludeSupportTicketCheckpointFile = (
  relativePath: string,
  referencedStorageNames: ReadonlySet<string>,
) => {
  const storageName = path.basename(relativePath);
  return storageName.startsWith('staged-') && !referencedStorageNames.has(storageName);
};

const backupInquiry = async (destinationDirectory: string, sanitized: boolean, sourceDirectory = INQUIRY_SOURCE_DIR) => {
  await fs.promises.mkdir(destinationDirectory, { recursive: true });
  const source = path.join(sourceDirectory, 'inquiry.db');
  if (!fs.existsSync(source)) throw Object.assign(new Error('Inquiry database is unavailable for the recovery snapshot.'), { code: 'INQUIRY_DATA_MISSING' });
  const destination = path.join(destinationDirectory, 'inquiry.db');
  await execFileAsync('sqlite3', [source, `.backup '${destination.replace(/'/g, "''")}'`], { windowsHide: true });
  if (sanitized) {
    const tables = await execFileAsync('sqlite3', [destination, `.tables`], { windowsHide: true });
    const candidates = tables.stdout.split(/\s+/).filter(Boolean);
    for (const table of candidates) {
      if (/^(Admin|User)$/i.test(table) || /session|audit|login|auth/i.test(table)) {
        await execFileAsync('sqlite3', [destination, `DELETE FROM "${table.replace(/"/g, '""')}";`], { windowsHide: true });
      }
    }
  }
};

export async function archiveInquiryForRetirement(input: {
  deploymentId: string; checksum: string; archivePath: string; manifest: RecoveryManifest;
  localKey: string; remotePublicKey: string; remoteRoot: string;
}) {
  if (recoveryPackageInquiryScope(input.manifest) !== 'legacy-inquiry') throw new Error('The retirement checkpoint must contain Inquiry.');
  const component = input.manifest.components.find(component => component.path === INQUIRY_RECOVERY_COMPONENT)!;
  await ensureDirectories();
  const workDir = await fs.promises.mkdtemp(path.join(WORK_DIR, 'inquiry-retirement-'));
  try {
    // Decrypt the protected checkpoint and extract only its already-validated
    // SQLite member. Do not read the retired application's live volume.
    const tar = path.join(workDir, 'checkpoint.tar.gz');
    await decryptRecoveryArchive(input.archivePath, tar, input.localKey, input.checksum);
    await execFileAsync('tar', ['-xzf', tar, '-C', workDir, './inquiry/inquiry.db'], { windowsHide: true });
    await fs.promises.unlink(tar);
    return await publishInquiryRetirementArchive({
      deploymentId: input.deploymentId, rollbackCheckpointSha256: input.checksum,
      expectedSqliteSha256: component.sha256, coordination: RECOVERY_COORDINATION_DIR,
      workDir, sourceSqlite: path.join(workDir, INQUIRY_RECOVERY_COMPONENT),
      localKey: input.localKey, remotePublicKey: input.remotePublicKey, remoteRoot: input.remoteRoot,
    });
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true });
  }
}

const writeManifest = async (payloadRoot: string, details: Omit<RecoveryManifest, 'components'>) => {
  const components: RecoveryManifest['components'] = [];
  for (const relative of await regularFiles(payloadRoot)) {
    if (relative === 'manifest.json') continue;
    const absolute = path.join(payloadRoot, relative);
    const stat = await fs.promises.stat(absolute);
    components.push({ path: relative.replace(/\\/g, '/'), sha256: await sha256File(absolute), size: stat.size });
  }
  const manifest: RecoveryManifest = { ...details, components };
  await fs.promises.writeFile(path.join(payloadRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return manifest;
};

const extractRecoveryArchive = async (archivePath: string, payloadRoot: string) => {
  const listed = await execFileAsync('tar', ['-tzf', archivePath], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const entries = listed.stdout.split(/\r?\n/).filter(Boolean);
  if (!entries.length || entries.length > 250_000) throw Object.assign(new Error('Recovery archive entry count is invalid.'), { code: 'INVALID_RECOVERY_ARCHIVE' });
  for (const entry of entries) {
    const normalized = entry.replace(/\\/g, '/').replace(/^\.\//, '');
    const isArchiveRoot = entry === '.' || entry === './';
    if ((!normalized && !isArchiveRoot) || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || normalized.split('/').includes('..')) {
      throw Object.assign(new Error('Recovery archive contains an unsafe path.'), { code: 'UNSAFE_RECOVERY_ARCHIVE' });
    }
  }
  const verbose = await execFileAsync('tar', ['-tvzf', archivePath], { windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (verbose.stdout.split(/\r?\n/).some((line) => line.length > 0 && !/^[-d]/.test(line))) {
    throw Object.assign(new Error('Recovery archive links are not permitted.'), { code: 'UNSAFE_RECOVERY_ARCHIVE' });
  }
  await execFileAsync('tar', ['-xzf', archivePath, '-C', payloadRoot, '--no-same-owner', '--no-same-permissions'], { windowsHide: true });
};

export const currentPostgresVersion = async (prisma: PrismaClient) => {
  const result = await prisma.$queryRawUnsafe<Array<{ version: string }>>('SHOW server_version');
  return result[0]?.version || 'unknown';
};

async function readProtectedRoleSnapshot(payloadRoot: string, manifest: RecoveryManifest,
  scope?: ProtectedDatabaseRoleRecovery | null, componentPath: string = PROTECTED_DATABASE_ROLE_COMPONENT): Promise<RoleSnapshot | undefined> {
  if (manifest?.format !== 'sabalan-recovery' || !Array.isArray(manifest.components)) {
    throw new Error('Invalid protected checkpoint manifest.');
  }
  const components = manifest.components.filter(item => item.path === componentPath);
  if (!scope && !components.length) return undefined;
  if (!scope || components.length !== 1 || manifest.packageType !== 'COMPLETE') {
    throw new Error('Protected role checkpoint scope is missing or differs from this recovery package.');
  }
  const component = components[0];
  const file = path.join(payloadRoot, componentPath);
  if (componentPath === PROTECTED_DORMANT_ACL_COMPONENT && (component.size < 1 || component.size > maxDormantAclBytes
    || (await fs.promises.stat(file)).size !== component.size)) throw new Error('Invalid dormant role checkpoint component size.');
  const bytes = await fs.promises.readFile(file);
  if (bytes.length !== component.size || crypto.createHash('sha256').update(bytes).digest('hex') !== component.sha256) {
    throw new Error('Protected role checkpoint component failed integrity validation.');
  }
  const snapshot = JSON.parse(bytes.toString('utf8')) as RoleSnapshot;
  if (snapshot?.version !== 1 || snapshot.sourceDatabase !== scope.source) {
    throw new Error('The role snapshot does not match the protected checkpoint database identity.');
  }
  return snapshot;
}

async function readProtectedCatalogSource(payloadRoot: string, manifest: RecoveryManifest) {
  const entries = manifest.components.filter(component => component.path === PROTECTED_CATALOG_COMPONENT);
  if (!entries.length) return undefined;
  const [component] = entries;
  const file = path.join(payloadRoot, PROTECTED_CATALOG_COMPONENT);
  if (entries.length !== 1 || manifest.packageType !== 'COMPLETE' || component.size < 1
    || component.size > maxCatalogCertificateBytes || (await fs.promises.stat(file)).size !== component.size) {
    throw new Error('Invalid protected catalog checkpoint component.');
  }
  const bytes = await fs.promises.readFile(file);
  if (bytes.length !== component.size || crypto.createHash('sha256').update(bytes).digest('hex') !== component.sha256) {
    throw new Error('Protected catalog checkpoint component changed.');
  }
  return parseProtectedCatalogSource(JSON.parse(bytes.toString('utf8')));
}

export type ProtectedCatalogDrill = {
  deploymentId: string;
  sourceDatabase: CatalogDatabaseIdentity;
  sourceComponentSha256: string;
  dormantAclComponentSha256?: string;
  assertBoundary(promoted?: boolean): Promise<void>;
};

async function readDrilledCatalogSource(payloadRoot: string, manifest: RecoveryManifest, scope: ProtectedCatalogDrill) {
  await scope.assertBoundary();
  const source = await readProtectedCatalogSource(payloadRoot, manifest);
  const sourceComponent = manifest.components.find(item => item.path === PROTECTED_CATALOG_COMPONENT);
  const dormantComponent = manifest.components.find(item => item.path === PROTECTED_DORMANT_ACL_COMPONENT);
  if (!source || source.deploymentId !== scope.deploymentId || !sameCatalogDatabase(source.database, scope.sourceDatabase)
    || sourceComponent?.sha256 !== scope.sourceComponentSha256 || dormantComponent?.sha256 !== scope.dormantAclComponentSha256) {
    throw new Error('Independent protected catalog restore is outside the verified checkpoint scope.');
  }
  return source;
}

function catalogProjectionEnvironment(databaseUrl: string, drill: ProtectedCatalogDrill | undefined,
  split: ProtectedDatabaseRoleRecovery | null | undefined) {
  return { ...process.env, DATABASE_URL: databaseUrl, ...(drill ? {
    BACKEND_RUNTIME_ROLE: 'control', DEPLOYMENT_CHECKPOINT_RUNTIME_USER: split?.roles.runtime,
  } : {}) };
}

async function readCrmFollowUpEvidence(database: PrismaClient, allowPendingMigration: boolean) {
  if (allowPendingMigration) {
    const [state] = await database.$queryRaw<Array<{ pending: boolean }>>`
      SELECT to_regclass('public.crm_follow_up_attachments') IS NULL AND NOT EXISTS (
        SELECT FROM public._prisma_migrations
        WHERE migration_name = '20261213106000_crm_follow_up_media' AND rolled_back_at IS NULL
      ) AS pending
    `;
    if (state?.pending) return [];
  }
  return database.crmFollowUpAttachment.findMany({ select: { storageName: true } });
}

export const createRecoveryPackage = async (input: {
  operationId: string;
  packageType: RecoveryPackageType;
  inquiryMode?: RecoveryApplicationTopology;
  passphrase?: string;
  recipients?: Array<{ keyId: string; passphrase: string } | { keyId: string; publicKeyPem: string }>;
  prisma: PrismaClient;
  protectedDatabaseRoles?: ProtectedDatabaseRoleRecovery;
  protectedCatalogSource?: ProtectedCatalogSource;
  syntheticSeed?: boolean;
  syntheticInquiry?: boolean;
  allowPendingCrmFollowUpMedia?: boolean;
  onProgress: (progress: number) => Promise<void>;
}) => {
  await ensureDirectories();
  const jobRoot = await fs.promises.mkdtemp(path.join(WORK_DIR, `${input.operationId}-`));
  const payloadRoot = path.join(jobRoot, 'payload');
  const databaseDump = path.join(payloadRoot, 'database', 'main.dump');
  const sanitized = input.packageType === 'SANITIZED_TEST';
  const inquiryMode = input.inquiryMode ?? configuredInquiryRecoveryMode();
  let sanitizedDatabase: string | null = null;
  let dormantRoles: RoleSnapshot | undefined;
  try {
    let syntheticDirectory: string | undefined;
    if (input.syntheticInquiry) {
      const { syntheticIdentity } = await import('./syntheticMaintenanceIdentity');
      const binding = syntheticIdentity();
      if (binding?.stage !== 'current' || binding.operation !== input.operationId || !input.syntheticSeed
        || !input.protectedDatabaseRoles || sanitized || inquiryMode !== 'legacy-inquiry' || !input.recipients) {
        throw new Error('SYNTHETIC_INQUIRY_SCOPE_INVALID');
      }
      syntheticDirectory = path.join(RECOVERY_ROOT,'synthetic-inquiry',binding.operation);
      const sql = path.join(syntheticDirectory,'inquiry.db');
      const info = await fs.promises.lstat(sql);
      if (await fs.promises.realpath(sql) !== sql || !info.isFile() || info.nlink !== 1 || info.uid !== 0
        || (info.mode & 0o777) !== 0o600) throw new Error('SYNTHETIC_INQUIRY_SOURCE_INVALID');
    }
    const inquiryRetirementArchive = inquiryMode === 'erp-only'
      ? await readInquiryRetirementReceipt(RECOVERY_COORDINATION_DIR).catch(error => {
        if (error?.code === 'ENOENT') return undefined;
        throw error;
      }) : undefined;
    if (sanitized && (input.protectedDatabaseRoles || input.protectedCatalogSource)) throw new Error('Protected checkpoints must be complete.');
    if (input.protectedCatalogSource && input.protectedCatalogSource.deploymentId !== input.operationId) {
      throw new Error('Protected catalog source does not belong to this checkpoint.');
    }
    await fs.promises.mkdir(path.dirname(databaseDump), { recursive: true });
    await input.onProgress(10);
    if (sanitized) {
      const sourceDump = path.join(jobRoot, 'source.dump');
      await dumpDatabase(process.env.DATABASE_URL || '', sourceDump);
    } else if (input.protectedDatabaseRoles) {
      const databaseUrl = process.env.DATABASE_URL || '';
      const roles = await captureProtectedDatabaseRoles(databaseUrl, input.protectedDatabaseRoles.roles,
        snapshot => dumpDatabase(databaseUrl, databaseDump, snapshot));
      if (roles.sourceDatabase !== input.protectedDatabaseRoles.source) throw new Error('Protected checkpoint database identity changed.');
      await fs.promises.writeFile(path.join(payloadRoot, PROTECTED_DATABASE_ROLE_COMPONENT), JSON.stringify(roles), { mode: 0o600 });
    } else if (input.protectedCatalogSource) {
      const databaseUrl = process.env.DATABASE_URL || '';
      dormantRoles = await captureProtectedDatabaseRoles(databaseUrl, protectedDormantRoles,
        snapshot => dumpDatabase(databaseUrl, databaseDump, snapshot), 'dormant');
      if (dormantRoles.sourceDatabase !== input.protectedCatalogSource.database.name) {
        throw new Error('Dormant role snapshot database differs from its owned catalog.');
      }
    } else {
      await dumpDatabase(process.env.DATABASE_URL || '', databaseDump);
    }
    await input.onProgress(35);
    const storedEvidence = await Promise.all([
      input.prisma.supportTicketAttachment.findMany({
        where: { storageName: { not: null } },
        select: { storageName: true },
      }),
      readCrmFollowUpEvidence(input.prisma, !sanitized && input.allowPendingCrmFollowUpMedia === true),
    ]);
    const referencedSupportTicketStorageNames = new Set(
      storedEvidence.flat()
        .map((attachment) => path.basename(String(attachment.storageName || '')))
        .filter(Boolean),
    );
    await Promise.all([
      ...FILE_RECOVERY_MAPPINGS.map((mapping) => copyComponent(
        mapping.livePath,
        path.join(payloadRoot, mapping.payloadPath),
        // Export envelopes remain encrypted in sanitized packages so their
        // database-to-file integrity metadata remains verifiable; the key is
        // never included in the recovery package.
        sanitized && mapping.safetyName !== 'performance-exports',
        mapping.safetyName === 'support-tickets'
          ? (relative) => shouldExcludeSupportTicketCheckpointFile(relative, referencedSupportTicketStorageNames)
          : undefined,
        mapping.safetyName === 'performance-exports'
          ? () => encryptPerformanceExportArtifact(sanitizedText, performanceExportKeyFromEnvironment().key)
          : undefined,
      )),
      ...(inquiryMode === 'legacy-inquiry' ? [backupInquiry(path.join(payloadRoot, 'inquiry'), sanitized, syntheticDirectory)] : []),
      copyComponent(
        RECOVERY_COORDINATION_DIR,
        path.join(payloadRoot, 'recovery-coordination'),
        sanitized,
        (relative) => path.basename(relative).startsWith('deployment-'),
      ),
    ]);
    if (input.syntheticSeed) {
      const { syntheticIdentity, seedDigest } = await import('./syntheticMaintenanceIdentity');
      const binding = syntheticIdentity();
      if (binding?.stage !== 'current' || binding.operation !== input.operationId || !input.protectedDatabaseRoles
        || input.protectedCatalogSource || sanitized) throw new Error('SYNTHETIC_SEED_PACKAGE_INVALID');
      const file = path.join(payloadRoot, 'recovery-coordination/deployment-synthetic-seed.json');
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, JSON.stringify({ binding, seedDigest }), { mode: 0o600, flag: 'wx' });
    }
    if (input.protectedCatalogSource) {
      const source = JSON.stringify(parseProtectedCatalogSource(input.protectedCatalogSource));
      if (Buffer.byteLength(source) > maxCatalogCertificateBytes) throw new Error('Protected catalog checkpoint exceeds its limit.');
      const target = path.join(payloadRoot, PROTECTED_CATALOG_COMPONENT);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, source, { mode: 0o600, flag: 'wx' });
      if (dormantRoles) {
        const acl = JSON.stringify(dormantRoles);
        if (Buffer.byteLength(acl) > maxDormantAclBytes) throw new Error('Dormant role checkpoint exceeds its limit.');
        await fs.promises.writeFile(path.join(payloadRoot, PROTECTED_DORMANT_ACL_COMPONENT), acl, { mode: 0o600, flag: 'wx' });
      }
    }
    await input.onProgress(55);
    if (sanitized) {
      const sourceDump = path.join(jobRoot, 'source.dump');
      sanitizedDatabase = safeDatabaseName('sabalan_sanitize');
      await createDatabase(process.env.DATABASE_URL || '', sanitizedDatabase);
      await restoreDatabase(process.env.DATABASE_URL || '', sanitizedDatabase, sourceDump);
      const sanitizedUrl = databaseUrlWithName(process.env.DATABASE_URL || '', sanitizedDatabase);
      await sanitizeDatabase(sanitizedUrl);
      await dumpDatabase(sanitizedUrl, databaseDump);
    }
    const manifest = await writeManifest(payloadRoot, {
      format: 'sabalan-recovery',
      ...(inquiryMode === 'legacy-inquiry' ? { formatVersion: LEGACY_INQUIRY_RECOVERY_FORMAT }
        : { formatVersion: RECOVERY_FORMAT_VERSION, applicationTopology: 'erp-only' as const }),
      ...(inquiryRetirementArchive ? { inquiryRetirementArchive } : {}),
      packageType: input.packageType,
      createdAt: new Date().toISOString(),
      appVersion: process.env.APP_VERSION || process.env.npm_package_version || '1.0.0',
      commit: process.env.APP_COMMIT || null,
      postgresVersion: await currentPostgresVersion(input.prisma),
      sanitized,
    });
    const archivePath = path.join(jobRoot, 'payload.tar.gz');
    await execFileAsync('tar', ['-czf', archivePath, '-C', payloadRoot, '.'], { windowsHide: true });
    await input.onProgress(75);
    const storageName = `${input.operationId}.sabrec`;
    const destination = syntheticDirectory ? path.join(syntheticDirectory, 'rollback.sabrec') : path.join(PACKAGES_DIR, storageName);
    if (input.recipients) await encryptRecoveryArchiveForRecipients(archivePath, destination, input.recipients);
    else if (input.passphrase) await encryptRecoveryArchive(archivePath, destination, input.passphrase);
    else throw Object.assign(new Error('Recovery package encryption key is required.'), { code: 'RECOVERY_ENCRYPTION_KEY_REQUIRED' });
    await input.onProgress(95);
    const stat = await fs.promises.stat(destination);
    return { storageName, destination, sha256: await sha256File(destination), size: stat.size, manifest };
  } finally {
    if (sanitizedDatabase) await dropDatabase(process.env.DATABASE_URL || '', sanitizedDatabase);
    await fs.promises.rm(jobRoot, { recursive: true, force: true });
  }
};

export const storeUploadedRecoveryPackage = async (temporaryPath: string, operationId: string) => {
  await ensureDirectories();
  const storageName = `${operationId}.sabrec`;
  const destination = path.join(UPLOADS_DIR, storageName);
  await fs.promises.rename(temporaryPath, destination);
  const stat = await fs.promises.stat(destination);
  return { storageName, destination, sha256: await sha256File(destination), size: stat.size };
};

export const recoveryPackagePath = (source: string, storageName: string) =>
  path.join(source === 'CREATED' ? PACKAGES_DIR : UPLOADS_DIR, path.basename(storageName));

export const validateRecoveryPackage = async (input: {
  sourcePath: string;
  expectedChecksum?: string;
  passphrase: string;
  prisma: PrismaClient;
  verifyRestore?: boolean;
  protectedDatabaseRoles?: ProtectedDatabaseRoleRecovery | null;
  protectedCatalogSource?: ProtectedCatalogSource;
  syntheticSeed?: boolean;
  protectedCatalogDrill?: ProtectedCatalogDrill;
  verifyApplicationPayloads?: boolean;
  verifyBusinessData?: boolean;
}) => {
  await ensureDirectories();
  const jobRoot = await fs.promises.mkdtemp(path.join(WORK_DIR, 'validate-'));
  const archivePath = path.join(jobRoot, 'payload.tar.gz');
  const payloadRoot = path.join(jobRoot, 'payload');
  let stagedDatabase: string | null = null;
  let businessDataProof: RecoveryBusinessTableProof[] | undefined;
  let inquiryBusinessProof:InquiryBusinessProof|undefined;
  try {
    await decryptRecoveryArchive(input.sourcePath, archivePath, input.passphrase, input.expectedChecksum);
    await fs.promises.mkdir(payloadRoot, { recursive: true });
    await extractRecoveryArchive(archivePath, payloadRoot);
    // Only this job's fully extracted intermediate is retired. The encrypted
    // source remains available for checksum verification, retries and recovery.
    await fs.promises.unlink(archivePath);
    const manifest = JSON.parse(await fs.promises.readFile(path.join(payloadRoot, 'manifest.json'), 'utf8')) as RecoveryManifest;
    if (manifest.format !== 'sabalan-recovery') throw Object.assign(new Error('Invalid recovery manifest.'), { code: 'INVALID_RECOVERY_MANIFEST' });
    if (!['COMPLETE', 'SANITIZED_TEST'].includes(manifest.packageType) || !Array.isArray(manifest.components)) {
      throw Object.assign(new Error('Recovery manifest fields are invalid.'), { code: 'INVALID_RECOVERY_MANIFEST' });
    }
    const inquiryMode = recoveryPackageInquiryScope(manifest);
    if (inquiryMode === 'erp-only' && fs.existsSync(path.join(payloadRoot, 'inquiry'))) throw new Error('ERP-only package has undeclared Inquiry data.');
    for (const component of manifest.components) {
      const absolute = path.resolve(payloadRoot, component.path);
      if (!absolute.startsWith(`${path.resolve(payloadRoot)}${path.sep}`)) throw Object.assign(new Error('Unsafe recovery component path.'), { code: 'UNSAFE_RECOVERY_PATH' });
      const stat = await fs.promises.stat(absolute);
      if (stat.size !== component.size || await sha256File(absolute) !== component.sha256) {
        throw Object.assign(new Error(`Recovery component failed integrity validation: ${component.path}`), { code: 'RECOVERY_INTEGRITY_FAILED' });
      }
    }
    const protectedRoles = input.protectedDatabaseRoles !== undefined || input.verifyRestore
      ? await readProtectedRoleSnapshot(payloadRoot, manifest, input.protectedDatabaseRoles)
      : undefined;
    if (input.protectedCatalogDrill && (!input.verifyRestore || !input.expectedChecksum || input.protectedCatalogSource)) {
      throw new Error('Independent catalog validation requires the verified detached checkpoint.');
    }
    const catalogSource = input.protectedCatalogDrill ? await readDrilledCatalogSource(payloadRoot, manifest, input.protectedCatalogDrill)
      : input.protectedCatalogSource ? await readProtectedCatalogSource(payloadRoot, manifest) : undefined;
    if (input.protectedCatalogSource && JSON.stringify(catalogSource) !== JSON.stringify(input.protectedCatalogSource)) {
      throw new Error('Locally verified catalog checkpoint differs from its owned source.');
    }
    const dormantRoles = catalogSource ? await readProtectedRoleSnapshot(payloadRoot, manifest,
      protectedRoles ? null : { roles: protectedDormantRoles, source: catalogSource.database.name },
      PROTECTED_DORMANT_ACL_COMPONENT) : undefined;
    const compatibility = recoveryCompatibility({
      sourceFormatVersion: manifest.formatVersion,
      sourceAppVersion: manifest.appVersion,
      targetAppVersion: process.env.APP_VERSION || process.env.npm_package_version || '1.0.0',
      sourcePostgresVersion: manifest.postgresVersion,
      targetPostgresVersion: await currentPostgresVersion(input.prisma),
    });
    if (input.verifyRestore && inquiryMode === 'legacy-inquiry') {
      const sqlite = await execFileAsync('sqlite3', [path.join(payloadRoot, 'inquiry', 'inquiry.db'), 'PRAGMA integrity_check;'], { windowsHide: true });
      if (sqlite.stdout.trim() !== 'ok') {
        throw Object.assign(new Error(`Recovery SQLite integrity check failed: ${sqlite.stdout.trim()}`), { code: 'RECOVERY_SQLITE_INTEGRITY_FAILED' });
      }
      inquiryBusinessProof=await captureInquiryBusinessProof(path.join(payloadRoot,'inquiry','inquiry.db'));
    }
    if (input.verifyRestore) {
      stagedDatabase = safeDatabaseName('sabalan_checkpoint_verify');
      await createDatabase(process.env.DATABASE_URL || '', stagedDatabase, Boolean(protectedRoles || dormantRoles));
      await restoreDatabase(process.env.DATABASE_URL || '', stagedDatabase, path.join(payloadRoot, 'database', 'main.dump'));
      const stagedUrl = databaseUrlWithName(process.env.DATABASE_URL || '', stagedDatabase);
      if (protectedRoles && input.protectedDatabaseRoles) {
        await applyProtectedDatabaseRoles(stagedUrl, input.protectedDatabaseRoles.roles, protectedRoles, input.protectedDatabaseRoles.source);
      }
      if (dormantRoles && catalogSource) {
        await applyProtectedDatabaseRoles(stagedUrl, protectedDormantRoles, dormantRoles, catalogSource.database.name, 'dormant');
      }
      const stagedClient = new PrismaClient({ datasources: { db: { url: stagedUrl } } });
      try {
        await stagedClient.$queryRawUnsafe('SELECT 1');
        if (input.syntheticSeed) {
          const { assertSeedCheckpoint, syntheticIdentity, seedDigest } = await import('./syntheticMaintenanceIdentity');
          if (syntheticIdentity()?.stage !== 'current' || catalogSource || !protectedRoles) throw new Error('SYNTHETIC_RESTORE_INVALID');
          const file = path.join(payloadRoot, 'recovery-coordination/deployment-synthetic-seed.json');
          if (await fs.promises.readFile(file, 'utf8') !== JSON.stringify({ binding: syntheticIdentity(), seedDigest })) {
            throw new Error('SYNTHETIC_RESTORE_BINDING_CHANGED');
          }
          await assertSeedCheckpoint(stagedClient);
        }
        if (catalogSource) await verifyProtectedCatalogCheckpointDatabase(stagedClient, catalogSource,
          catalogProjectionEnvironment(stagedUrl, input.protectedCatalogDrill, input.protectedDatabaseRoles),
          { independentDrill: Boolean(input.protectedCatalogDrill) });
        await validateStoredFileReferences(stagedClient, payloadRoot);
        if (input.verifyApplicationPayloads) await verifyRecoveredApplicationPayloads(stagedClient);
        if (input.verifyBusinessData) businessDataProof = await captureRecoveryBusinessProof(stagedClient);
      } finally {
        await stagedClient.$disconnect();
      }
    }
    await input.protectedCatalogDrill?.assertBoundary();
    return { manifest, compatibility, ...(businessDataProof ? { businessDataProof } : {}),...(inquiryBusinessProof?{inquiryBusinessProof}:{}) };
  } finally {
    if (stagedDatabase) await dropDatabase(process.env.DATABASE_URL || '', stagedDatabase);
    await fs.promises.rm(jobRoot, { recursive: true, force: true });
  }
};

type RestoreJournal = {
  operationId: string;
  phase: 'STAGED' | 'FILES_PROMOTED' | 'DATABASE_PROMOTED';
  stagedDatabase: string;
  applicationStageRole?: string;
  safetyDatabase: string;
  currentDatabase: string;
  safetyFilesRoot: string;
  packageType: RecoveryPackageType;
  checksum: string;
  actorId: string;
  actorDisplay: string;
  authorizationMode: 'TWO_ADMIN' | 'BREAK_GLASS';
  approvedById?: string | null;
  approvalExpiresAt?: string | null;
  breakGlassReason?: string | null;
  packageStoragePath: string;
  bootstrapUsername?: string;
  startedAt: string;
  preservePackage?: boolean;
  inquiryTransformation?:InquiryTransformation;
  inquiryDestinationMode?: RecoveryApplicationTopology;
  inquiryRetirementArchive?: InquiryRetirementReceipt;
  protectedCatalogRestore?: ProtectedCatalogRestore;
};

export const RESTORE_JOURNAL_PATH = path.join(RECOVERY_COORDINATION_DIR, 'pending-restore.json');
export const SANITIZED_MARKER_PATH = path.join(RECOVERY_COORDINATION_DIR, 'sanitized-environment.json');
export const INQUIRY_RESTART_MARKER = path.join(RECOVERY_COORDINATION_DIR, 'restart-inquiry');
const INQUIRY_STOPPED_MARKER = path.join(RECOVERY_COORDINATION_DIR, 'inquiry-stopped');

const pauseInquiryForRecovery = async (operationId: string) => {
  if (configuredInquiryRecoveryMode() === 'erp-only' || process.env.INQUIRY_RECOVERY_COORDINATED !== 'true') return;
  if (process.env.INQUIRY_ALREADY_DRAINED === 'true') return;
  await fs.promises.writeFile(INQUIRY_RESTART_MARKER, operationId, { encoding: 'utf8', mode: 0o600 });
  const deadline = Date.now() + 30_000;
  while (!fs.existsSync(INQUIRY_STOPPED_MARKER) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!fs.existsSync(INQUIRY_STOPPED_MARKER)) {
    await fs.promises.rm(INQUIRY_RESTART_MARKER, { force: true });
    throw Object.assign(new Error('Inquiry service did not enter recovery maintenance mode.'), { code: 'INQUIRY_MAINTENANCE_TIMEOUT' });
  }
};

export const resumeInquiryAfterRecovery = async () => {
  if (configuredInquiryRecoveryMode() === 'legacy-inquiry') await fs.promises.rm(INQUIRY_RESTART_MARKER, { force: true });
};

const writeRestoreJournal = async (journal: RestoreJournal) => {
  await fs.promises.mkdir(RECOVERY_COORDINATION_DIR, { recursive: true });
  const staged = RESTORE_JOURNAL_PATH + '.' + crypto.randomUUID();
  try {
    await fs.promises.writeFile(staged, JSON.stringify(journal), { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true });
    await fs.promises.rename(staged, RESTORE_JOURNAL_PATH);
    if (process.platform !== 'win32') {
      const directory = await fs.promises.open(RECOVERY_COORDINATION_DIR, 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally {
    await fs.promises.rm(staged, { force: true });
  }
};

const replaceDirectoryContents = async (source: string, destination: string, safetyDestination: string) => {
  await fs.promises.mkdir(destination, { recursive: true });
  const safetyStaging = `${safetyDestination}.copying`;
  await fs.promises.mkdir(path.dirname(safetyDestination), { recursive: true });
  await fs.promises.rm(safetyStaging, { recursive: true, force: true });
  await fs.promises.mkdir(safetyStaging, { recursive: true });
  const existing = await fs.promises.readdir(destination);
  for (const name of existing) {
    await fs.promises.cp(path.join(destination, name), path.join(safetyStaging, name), { recursive: true, force: true });
  }
  await fs.promises.rename(safetyStaging, safetyDestination);
  for (const name of existing) await fs.promises.rm(path.join(destination, name), { recursive: true, force: true });
  if (!fs.existsSync(source)) return;
  for (const name of await fs.promises.readdir(source)) {
    await fs.promises.cp(path.join(source, name), path.join(destination, name), { recursive: true, force: true });
  }
};

export const restoreDirectoryFromSafety = async (safety: string, destination: string) => {
  assertNoUnclosedContinuousWalOwners(RECOVERY_COORDINATION_DIR);
  if (!fs.existsSync(safety)) return;
  await fs.promises.mkdir(destination, { recursive: true });
  for (const name of await fs.promises.readdir(destination)) {
    await fs.promises.rm(path.join(destination, name), { recursive: true, force: true });
  }
  for (const name of await fs.promises.readdir(safety)) {
    await fs.promises.cp(path.join(safety, name), path.join(destination, name), { recursive: true, force: true });
  }
};

const migrateDatabase = async (databaseUrl: string) => {
  await execFileAsync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
};

const findReadyPerformanceExports = async (client: PrismaClient) => {
  try {
    return await client.performanceExportReceipt.findMany({
      where: { status: 'READY' },
      select: { id: true, artifactPath: true, artifactHash: true, artifactSize: true, artifactKeyId: true },
    });
  } catch (error: any) {
    // A production database can legitimately be one migration behind while the
    // deployment checkpoint is being created. Keep the exception narrow and
    // opt-in: ordinary schema drift must still fail closed.
    if (process.env.DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE === 'true' && error?.code === 'P2021') {
      console.warn('Performance export table is not present yet; checkpointing with zero ready exports before migration.');
      return [];
    }
    throw error;
  }
};

const createSanitizedBootstrapAdmin = async (databaseUrl: string, password: string) => {
  await withRecoveryDatabaseClient(databaseUrl, async (client) => {
    const hashed = await bcrypt.hash(password, 12);
    await client.user.deleteMany({ where: { OR: [{ username: 'local_recovery_admin' }, { email: 'local-recovery-admin@example.invalid' }] } });
    await client.user.create({
      data: {
        email: 'local-recovery-admin@example.invalid',
        username: 'local_recovery_admin',
        password: hashed,
        firstName: 'Local',
        lastName: 'Recovery Admin',
        role: 'ADMIN',
        isActive: true,
        mustChangePassword: true,
        creationSource: 'SYSTEM_SEEDED',
        creatorAttributionKind: 'AUTOMATIC',
      },
    });
  });
};

const liveStoredFileReferenceCandidates = (
  tableName: string,
  storageNameValue: string,
  applicationRoot = process.cwd(),
  recoveryRoot = RECOVERY_ROOT,
) => {
  const storageName = path.basename(String(storageNameValue || ''));
  if (!storageName) return [];
  if (tableName === 'recovery_operations') {
    return [
      path.join(recoveryRoot, 'packages', storageName),
      path.join(recoveryRoot, 'uploads', storageName),
    ];
  }
  if (tableName.startsWith('hr_')) return [path.join(applicationRoot, 'storage', 'hr-hiring', storageName)];
  if (tableName === 'support_ticket_attachments' || tableName === 'crm_follow_up_attachments') {
    return [path.join(applicationRoot, 'storage', 'support-tickets', storageName)];
  }
  return [
    path.join(applicationRoot, 'uploads', 'security-vehicle-pairs', storageName),
    path.join(applicationRoot, 'uploads', 'security-shift-log', storageName),
    path.join(applicationRoot, 'uploads', storageName),
  ];
};

const validateStoredFileReferences = async (client: PrismaClient, payloadRoot: string) => {
  const columns = await client.$queryRawUnsafe<Array<{ tableName: string; columnName: string }>>(`
    SELECT table_name AS "tableName", column_name AS "columnName"
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name IN ('storageName', 'returnEvidenceStorageName')
      AND table_name <> 'recovery_operations'
  `);
  // Recovery packages deliberately do not recursively embed older recovery
  // packages. Live deployment gates validate those files in RECOVERY_ROOT.
  const missing: Array<{ table: string; column: string; storageName: string }> = [];
  for (const column of columns) {
    if (!/^[A-Za-z0-9_]+$/.test(column.tableName) || !/^[A-Za-z0-9_]+$/.test(column.columnName)) continue;
    const values = await client.$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT "${column.columnName}" AS value FROM "${column.tableName}" WHERE "${column.columnName}" IS NOT NULL`,
    );
    for (const row of values) {
      const storageName = path.basename(String(row.value || ''));
      if (!storageName) continue;
      const inPrivateEvidenceDirectory = ['support_ticket_attachments', 'crm_follow_up_attachments'].includes(column.tableName);
      const candidates = column.tableName.startsWith('hr_')
        ? [path.join(payloadRoot, 'files', 'hr-hiring', storageName)]
        : inPrivateEvidenceDirectory
          ? [path.join(payloadRoot, 'files', 'support-tickets', storageName)]
        : [
            path.join(payloadRoot, 'files', 'uploads', 'security-vehicle-pairs', storageName),
            path.join(payloadRoot, 'files', 'uploads', 'security-shift-log', storageName),
            path.join(payloadRoot, 'files', 'uploads', storageName),
          ];
      if (!candidates.some((candidate) => fs.existsSync(candidate))) {
        missing.push({ table: column.tableName, column: column.columnName, storageName });
        if (missing.length >= 25) break;
      }
    }
    if (missing.length >= 25) break;
  }
  if (missing.length) {
    throw Object.assign(new Error(`Recovery package has missing stored-file references (${missing.length} shown).`), {
      code: 'RECOVERY_FILE_REFERENCE_MISSING',
      details: missing,
    });
  }
  const readyPerformanceExports = await findReadyPerformanceExports(client);
  const missingPerformanceExports: Array<{ id: string; artifactPath: string | null }> = [];
  for (const receipt of readyPerformanceExports) {
    if (!receipt.artifactPath) {
      missingPerformanceExports.push(receipt);
      continue;
    }
    const candidate = performanceExportBackupPath(payloadRoot, receipt.artifactPath);
      const stat = await fs.promises.stat(candidate).catch(() => null);
      if (!stat?.isFile() || !await hasValidPerformanceExportArtifact(candidate, receipt)) missingPerformanceExports.push(receipt);
  }
  if (missingPerformanceExports.length) {
    throw Object.assign(new Error(`Recovery package has missing performance-export artifacts (${missingPerformanceExports.length}).`), {
      code: 'RECOVERY_PERFORMANCE_EXPORT_MISSING',
      details: missingPerformanceExports.slice(0, 25),
    });
  }
  const dispatchArtifacts = await client.dispatchDocumentArtifact.findMany({ select: { id: true, storageKey: true, byteLength: true, sha256: true } });
  const missingDispatchArtifacts = dispatchArtifacts.filter(artifact => !fs.existsSync(dispatchArtifactBackupPath(payloadRoot, artifact.storageKey)));
  if (missingDispatchArtifacts.length) {
    throw Object.assign(new Error(`Recovery package has missing dispatch-document artifacts (${missingDispatchArtifacts.length}).`), {
      code: 'RECOVERY_DISPATCH_ARTIFACT_MISSING',
      details: missingDispatchArtifacts.slice(0, 25),
    });
  }
  const corruptDispatchArtifacts: Array<{ id: string; storageKey: string; expectedByteLength: string; actualByteLength: number; expectedSha256: string; actualSha256: string }> = [];
  for (const artifact of dispatchArtifacts) {
    const artifactPath = dispatchArtifactBackupPath(payloadRoot, artifact.storageKey);
    if (!fs.existsSync(artifactPath)) continue;
    const stat = await fs.promises.stat(artifactPath);
    const actualSha256 = stat.isFile() ? await sha256File(artifactPath) : '';
    if (!stat.isFile() || BigInt(stat.size) !== BigInt(artifact.byteLength) || actualSha256 !== artifact.sha256) {
      corruptDispatchArtifacts.push({
        id: artifact.id,
        storageKey: artifact.storageKey,
        expectedByteLength: String(artifact.byteLength),
        actualByteLength: stat.size,
        expectedSha256: artifact.sha256,
        actualSha256,
      });
    }
  }
  if (corruptDispatchArtifacts.length) {
    throw Object.assign(new Error(`Recovery package has corrupt dispatch-document artifacts (${corruptDispatchArtifacts.length}).`), {
      code: 'RECOVERY_DISPATCH_ARTIFACT_CORRUPT',
      details: corruptDispatchArtifacts.slice(0, 25),
    });
  }
};

export const validateLiveStoredFileReferences = async (client: PrismaClient, dispatchRoot = DISPATCH_DOCUMENT_STORAGE_DIR) => {
  const columns = await client.$queryRawUnsafe<Array<{ tableName: string; columnName: string }>>(`
    SELECT table_name AS "tableName", column_name AS "columnName"
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name IN ('storageName', 'returnEvidenceStorageName')
      AND table_name <> 'recovery_operations'
  `);
  // Recovery packages have their own expiry lifecycle and deliberately do not
  // recursively embed older recovery packages. Deployment checkpoints protect
  // the live databases and business-owned file roots instead.
  const missing: Array<{ table: string; column: string; storageName: string }> = [];
  for (const column of columns) {
    if (!/^[A-Za-z0-9_]+$/.test(column.tableName) || !/^[A-Za-z0-9_]+$/.test(column.columnName)) continue;
    const values = await client.$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT "${column.columnName}" AS value FROM "${column.tableName}" WHERE "${column.columnName}" IS NOT NULL`,
    );
    for (const row of values) {
      const storageName = path.basename(String(row.value || ''));
      if (!storageName) continue;
      const candidates = liveStoredFileReferenceCandidates(column.tableName, storageName);
      if (!candidates.some((candidate) => fs.existsSync(candidate))) missing.push({ table: column.tableName, column: column.columnName, storageName });
      if (missing.length >= 25) break;
    }
    if (missing.length >= 25) break;
  }
  if (missing.length) {
    throw Object.assign(new Error(`Live storage has missing database file references (${missing.length} shown).`), {
      code: 'DEPLOYMENT_FILE_REFERENCE_MISSING',
      details: missing,
    });
  }
  const readyPerformanceExports = await findReadyPerformanceExports(client);
  const missingPerformanceExports: Array<{ id: string; artifactPath: string | null }> = [];
  for (const receipt of readyPerformanceExports) {
    if (!receipt.artifactPath) {
      missingPerformanceExports.push(receipt);
      continue;
    }
    const candidate = path.join(PERFORMANCE_EXPORT_STORAGE_DIR, performanceExportRelativePath(receipt.artifactPath));
    const stat = await fs.promises.stat(candidate).catch(() => null);
    if (!stat?.isFile() || !await hasValidPerformanceExportArtifact(candidate, receipt)) missingPerformanceExports.push(receipt);
  }
  if (missingPerformanceExports.length) {
    throw Object.assign(new Error(`Live storage has missing performance-export artifacts (${missingPerformanceExports.length}).`), {
      code: 'DEPLOYMENT_PERFORMANCE_EXPORT_MISSING',
      details: missingPerformanceExports.slice(0, 25),
    });
  }
  const dispatchArtifacts = await client.dispatchDocumentArtifact.findMany({
    select: { id: true, storageKey: true, byteLength: true, sha256: true },
  });
  const missingDispatchArtifacts: Array<{ id: string; storageKey: string }> = [];
  const root = path.resolve(dispatchRoot);
  for (const artifact of dispatchArtifacts) {
    const key = String(artifact.storageKey).replace(/\\/g, '/');
    const candidate = path.resolve(root, key);
    if (!key.startsWith('dispatch-documents/') || key.split('/').some((part) => !part || part === '.' || part === '..')
      || !candidate.startsWith(`${root}${path.sep}`)) {
      missingDispatchArtifacts.push({ id: artifact.id, storageKey: artifact.storageKey });
      continue;
    }
    const [stat, real] = await Promise.all([
      fs.promises.lstat(candidate).catch(() => null),
      fs.promises.realpath(candidate).catch(() => null),
    ]);
    if (!stat?.isFile() || stat.isSymbolicLink() || !real?.startsWith(`${root}${path.sep}`)
      || BigInt(stat.size) !== BigInt(artifact.byteLength)
      || await sha256File(candidate) !== artifact.sha256) {
      missingDispatchArtifacts.push({ id: artifact.id, storageKey: artifact.storageKey });
    }
  }
  if (missingDispatchArtifacts.length) {
    throw Object.assign(new Error(`Live storage has missing or corrupt dispatch-document artifacts (${missingDispatchArtifacts.length}).`), {
      code: 'DEPLOYMENT_DISPATCH_ARTIFACT_MISSING',
      details: missingDispatchArtifacts.slice(0, 25),
    });
  }
  return { checkedColumns: columns.length, readyPerformanceExports: readyPerformanceExports.length,
    dispatchArtifacts: dispatchArtifacts.length };
};

export const stageAndPromoteRecovery = async (input: {
  operationId: string;
  sourcePath: string;
  passphrase: string;
  packageType: RecoveryPackageType;
  checksum: string;
  actorId: string;
  actorDisplay: string;
  authorizationMode: 'TWO_ADMIN' | 'BREAK_GLASS';
  approvedById?: string | null;
  approvalExpiresAt?: Date | null;
  breakGlassReason?: string | null;
  bootstrapPassword?: string;
  applyMigrations?: boolean;
  preservePackage?: boolean;
  prepareProtectedStage?: (client: PrismaClient) => Promise<void>;
  seedExchange?: Parameters<typeof promoteProtectedDatabaseStage>[4];
  protectedDatabaseRoles?: ProtectedDatabaseRoleRecovery & { assertBoundary(): Promise<void> };
  protectedCatalogRollback?: {
    deploymentId: string;
    sourceDatabase?: CatalogDatabaseIdentity;
    assertBoundary(): Promise<void>;
  };
  protectedCatalogDrill?: ProtectedCatalogDrill;
  applicationRecoveryRoles?: ProtectedDatabaseRoleRecovery & {
    assertBoundary(): Promise<void>;
    prepareStage?(client: PrismaClient): Promise<void>;
  };
  assertIndependentDrillBoundary?: () => Promise<void>;
  onProgress: (progress: number) => Promise<void>;
}) => {
  if (input.seedExchange && (process.argv[1] !== '/app/dist/scripts/deployment-seed-rollback.js'
    || !process.env.SYNTHETIC_ROLLBACK_AUTHORIZATION || !input.protectedDatabaseRoles || !input.prepareProtectedStage
    || input.protectedCatalogRollback || input.protectedCatalogDrill || input.applyMigrations !== false || !input.preservePackage)) {
    throw new Error('SYNTHETIC_STAGE_UNPROVEN');
  }
  if (input.protectedDatabaseRoles && input.applicationRecoveryRoles) {
    throw new Error('Application recovery and checkpoint recovery scopes are mutually exclusive.');
  }
  if (input.protectedCatalogDrill && (input.protectedCatalogRollback || input.applicationRecoveryRoles
    || !input.assertIndependentDrillBoundary || input.applyMigrations !== false)) {
    throw new Error('Independent catalog restore requires an exact detached stage.');
  }
  if (input.applicationRecoveryRoles && input.packageType === 'SANITIZED_TEST'
    && (process.env.NODE_ENV === 'production' || process.env.ALLOW_SANITIZED_RECOVERY !== 'true')) {
    throw Object.assign(new Error('Sanitized test restore is disabled in this environment.'), { code: 'SANITIZED_RESTORE_DISABLED' });
  }
  assertNoUnclosedContinuousWalOwners(RECOVERY_COORDINATION_DIR);
  await ensureDirectories();
  const jobRoot = await fs.promises.mkdtemp(path.join(WORK_DIR, `restore-${input.operationId}-`));
  const archivePath = path.join(jobRoot, 'payload.tar.gz');
  const payloadRoot = path.join(jobRoot, 'payload');
  const config = databaseConfig();
  const stagedDatabase = safeDatabaseName('sabalan_restore');
  const safetyDatabase = safeDatabaseName('sabalan_safety');
  const safetyFilesRoot = path.join(RECOVERY_ROOT, 'safety', input.operationId);
  const roleScope = input.applicationRecoveryRoles || input.protectedDatabaseRoles;
  let applicationStage: Awaited<ReturnType<typeof prepareApplicationRecoveryStage>> | undefined;
  let verifyPromotedRoles: (() => Promise<void>) | undefined;
  let verifyPromotedProtectedCatalog: (() => Promise<CatalogDatabaseIdentity>) | undefined;
  const journal: RestoreJournal = {
    operationId: input.operationId,
    phase: 'STAGED',
    stagedDatabase,
    applicationStageRole: input.applicationRecoveryRoles ? applicationRecoveryStageRole(stagedDatabase) : undefined,
    safetyDatabase,
    currentDatabase: config.database,
    safetyFilesRoot,
    packageType: input.packageType,
    checksum: input.checksum,
    actorId: input.actorId,
    actorDisplay: input.actorDisplay,
    authorizationMode: input.authorizationMode,
    approvedById: input.approvedById,
    approvalExpiresAt: input.approvalExpiresAt?.toISOString() || null,
    breakGlassReason: input.breakGlassReason,
    packageStoragePath: input.sourcePath,
    bootstrapUsername: input.packageType === 'SANITIZED_TEST' ? 'local_recovery_admin' : undefined,
    startedAt: new Date().toISOString(),
    preservePackage: input.preservePackage,
  };
  try {
    await writeRestoreJournal(journal);
    await decryptRecoveryArchive(input.sourcePath, archivePath, input.passphrase, input.checksum);
    await fs.promises.mkdir(payloadRoot, { recursive: true });
    await extractRecoveryArchive(archivePath, payloadRoot);
    await fs.promises.unlink(archivePath);
    const manifest = JSON.parse(await fs.promises.readFile(path.join(payloadRoot, 'manifest.json'), 'utf8')) as RecoveryManifest;
    if (manifest.format !== 'sabalan-recovery' || manifest.packageType !== input.packageType || !Array.isArray(manifest.components)) {
      throw new Error('Recovery manifest differs from the approved application package.');
    }
    const sourceInquiryMode = recoveryPackageInquiryScope(manifest);
    const destinationInquiryMode = configuredInquiryRecoveryMode();
    if (sourceInquiryMode === 'erp-only' && destinationInquiryMode === 'legacy-inquiry') {
      throw new Error('An ERP-only recovery package cannot restore a live Inquiry release.');
    }
    if (sourceInquiryMode === 'legacy-inquiry') {
      journal.inquiryDestinationMode = destinationInquiryMode;
      const sqlite = path.join(payloadRoot, INQUIRY_RECOVERY_COMPONENT);
      const component = manifest.components.find(item => item.path === INQUIRY_RECOVERY_COMPONENT)!;
      if ((await fs.promises.stat(sqlite)).size !== component.size || await sha256File(sqlite) !== component.sha256) {
        throw new Error('Recovery SQLite component changed.');
      }
      if (destinationInquiryMode === 'erp-only') {
        const result = await execFileAsync('sqlite3', ['-readonly', sqlite, 'PRAGMA integrity_check;'], { windowsHide: true, timeout: 30_000 });
        if (result.stdout.trim() !== 'ok') throw new Error('Historical Inquiry SQLite integrity check failed.');
      }
    }
    if (sourceInquiryMode === 'erp-only' && fs.existsSync(path.join(payloadRoot, 'inquiry'))) throw new Error('ERP-only package has undeclared Inquiry data.');
    const assertReceiptRestoreBoundary = roleScope?.assertBoundary ?? input.assertIndependentDrillBoundary;
    if (sourceInquiryMode === 'erp-only' && manifest.inquiryRetirementArchive !== undefined && assertReceiptRestoreBoundary) {
      await assertReceiptRestoreBoundary();
      journal.inquiryRetirementArchive = await prepareInquiryRetirementRestore(
        RECOVERY_COORDINATION_DIR, process.env.DEPLOYMENT_REMOTE_MOUNT || '', manifest.inquiryRetirementArchive);
    }
    const protectedRoles = input.applicationRecoveryRoles ? undefined
      : await readProtectedRoleSnapshot(payloadRoot, manifest, input.protectedDatabaseRoles);
    const catalogSource = input.protectedCatalogDrill ? await readDrilledCatalogSource(payloadRoot, manifest, input.protectedCatalogDrill)
      : input.protectedCatalogRollback ? await readProtectedCatalogSource(payloadRoot, manifest) : undefined;
    if (catalogSource && input.protectedCatalogRollback) {
      const owner = input.protectedCatalogRollback;
      if (process.env.BACKEND_RUNTIME_ROLE !== 'control' || input.applicationRecoveryRoles
        || input.applyMigrations !== false || !input.preservePackage || !owner.sourceDatabase
        || catalogSource.deploymentId !== owner.deploymentId || catalogSource.database.name !== config.database
        || !sameCatalogDatabase(catalogSource.database, owner.sourceDatabase)) {
        throw new Error('Protected catalog restore requires the original checkpoint rollback owner.');
      }
      assertRuntimeControlOwnership();
      await owner.assertBoundary();
    }
    const dormantRoles = catalogSource ? await readProtectedRoleSnapshot(payloadRoot, manifest,
      protectedRoles ? null : { roles: protectedDormantRoles, source: catalogSource.database.name },
      PROTECTED_DORMANT_ACL_COMPONENT) : undefined;
    if (protectedRoles && (input.packageType !== 'COMPLETE' || input.applyMigrations !== false)) {
      throw new Error('Protected role recovery requires an exact-schema rollback.');
    }
    await input.onProgress(20);
    await roleScope?.assertBoundary();
    await createDatabase(process.env.DATABASE_URL || '', stagedDatabase, Boolean(protectedRoles || dormantRoles || roleScope));
    const stagedUrl = databaseUrlWithName(process.env.DATABASE_URL || '', stagedDatabase);
    if (input.applicationRecoveryRoles) {
      applicationStage = await prepareApplicationRecoveryStage(process.env.DATABASE_URL || '', stagedDatabase,
        input.applicationRecoveryRoles, path.join(jobRoot, 'trusted-control-data.dump'));
    }
    const restoreUrl = applicationStage?.loginUrl || stagedUrl;
    let restoreDump = path.join(payloadRoot, 'database', 'main.dump');
    if (applicationStage && input.applicationRecoveryRoles) {
      const migrated = await migrateRecoveryArchivePrivately({ sourceDump: restoreDump, workDirectory: jobRoot,
        applyMigrations: input.applyMigrations !== false, databaseSemantics: applicationStage.databaseSemantics,
        assertBoundary: input.applicationRecoveryRoles.assertBoundary,
        verifyCurrentSchema: applicationStage.verifyMigratedSchema });
      restoreDump = migrated.dumpPath;
    }
    if (applicationStage?.authorityDataPath) {
      await restoreDatabase(restoreUrl, stagedDatabase, restoreDump, 'pre-data');
      await restoreDatabase(restoreUrl, stagedDatabase, restoreDump, 'data');
      await restoreDatabase(restoreUrl, stagedDatabase, applicationStage.authorityDataPath, 'data');
      await restoreDatabase(restoreUrl, stagedDatabase, restoreDump, 'post-data');
    } else {
      await restoreDatabase(restoreUrl, stagedDatabase, restoreDump);
    }
    if (protectedRoles && input.protectedDatabaseRoles) {
      await input.protectedDatabaseRoles.assertBoundary();
      await applyProtectedDatabaseRoles(stagedUrl, input.protectedDatabaseRoles.roles, protectedRoles, input.protectedDatabaseRoles.source);
    }
    if (dormantRoles && catalogSource) {
      await (input.protectedCatalogRollback ?? input.protectedCatalogDrill)!.assertBoundary();
      await applyProtectedDatabaseRoles(stagedUrl, protectedDormantRoles, dormantRoles, catalogSource.database.name, 'dormant');
    }
    if (input.applyMigrations !== false && !applicationStage) await migrateDatabase(restoreUrl);
    await applicationStage?.verifySchema();
    if (input.packageType === 'SANITIZED_TEST') {
      if (process.env.NODE_ENV === 'production' || process.env.ALLOW_SANITIZED_RECOVERY !== 'true') {
        throw Object.assign(new Error('Sanitized test restore is disabled in this environment.'), { code: 'SANITIZED_RESTORE_DISABLED' });
      }
      if (!input.bootstrapPassword) throw new Error('Bootstrap password is required.');
      await createSanitizedBootstrapAdmin(restoreUrl, input.bootstrapPassword);
    }
    const stagedClient = new PrismaClient({ datasources: { db: { url: restoreUrl } } });
    try {
      await stagedClient.$queryRaw`SELECT 1`;
      if (catalogSource) {
        const staged = await verifyProtectedCatalogCheckpointDatabase(stagedClient, catalogSource,
          catalogProjectionEnvironment(stagedUrl, input.protectedCatalogDrill, input.protectedDatabaseRoles),
          { independentDrill: Boolean(input.protectedCatalogDrill) });
        if (input.protectedCatalogRollback) {
          journal.protectedCatalogRestore = parseProtectedCatalogRestore({
            format: 'sabalan-protected-catalog-restore/v1', operationId: input.operationId, checkpointSha256: input.checksum,
            database: { ...staged, name: config.database }, source: catalogSource,
          });
        }
        if (input.protectedCatalogDrill) {
          const drill = input.protectedCatalogDrill;
          const expected = { ...staged, name: config.database };
          verifyPromotedProtectedCatalog = async () => {
            await drill.assertBoundary(true);
            const environment = catalogProjectionEnvironment(process.env.DATABASE_URL || '', drill, input.protectedDatabaseRoles);
            const actual = await withSystemRecoveryDatabaseClient(config.database, database =>
              verifyProtectedCatalogCheckpointDatabase(database, catalogSource, environment, { independentDrill: true }));
            if (!sameCatalogDatabase(actual, expected)) {
              throw new Error('Independent protected catalog restore did not promote the verified stage database.');
            }
            return actual;
          };
        }
      }
      await input.applicationRecoveryRoles?.prepareStage?.(stagedClient);
      if (input.prepareProtectedStage && (input.protectedDatabaseRoles || (catalogSource && input.protectedCatalogRollback))) {
        await input.protectedCatalogRollback?.assertBoundary();
        await input.prepareProtectedStage(stagedClient);
      }
      await validateStoredFileReferences(stagedClient, payloadRoot);
      await stagedClient.authSession.updateMany({
        where: { revokedAt: null },
        data: { revokedAt: new Date(), revocationReason: 'SYSTEM_RECOVERY_GLOBAL_REVOCATION' },
      });
    } finally {
      await stagedClient.$disconnect();
    }
    // A metadata callback must not introduce privileged definitions either.
    await applicationStage?.verifySchema();
    await applicationStage?.finalize();
    const verificationRoles = applicationStage?.trustedRoles || protectedRoles;
    if (verificationRoles && roleScope) {
      verifyPromotedRoles = () => verifyPromotedProtectedDatabaseRoles(
        process.env.DATABASE_URL || '', roleScope.roles, verificationRoles, roleScope.source);
    } else if (dormantRoles && catalogSource) {
      verifyPromotedRoles = () => verifyPromotedProtectedDatabaseRoles(
        process.env.DATABASE_URL || '', protectedDormantRoles, dormantRoles, catalogSource.database.name, 'dormant');
    }
    if (input.applyMigrations !== false && sourceInquiryMode === 'legacy-inquiry' && destinationInquiryMode === 'legacy-inquiry') {
      // Source/component verification precedes the owned transformation of a
      // private SQLite stage. Old-image rollback retains its original schema.
      if(await sha256File(input.sourcePath)!==input.checksum)throw Object.assign(new Error('Recovery archive changed.'),{code:'RECOVERY_INTEGRITY_FAILED'});
      const sqliteComponent=manifest.components.filter(component=>component.path===INQUIRY_RECOVERY_COMPONENT);
      const sqliteFile=path.join(payloadRoot,'inquiry','inquiry.db');
      if(sqliteComponent.length!==1 || (await fs.promises.stat(sqliteFile)).size!==sqliteComponent[0].size
        || await sha256File(sqliteFile)!==sqliteComponent[0].sha256)throw Object.assign(new Error('Recovery SQLite component changed.'),{code:'RECOVERY_INTEGRITY_FAILED'});
      const adopted=await adoptRecoveryStagedInquiry({databaseFile:sqliteFile,operationId:input.operationId,checksum:input.checksum,
        bootstrapPassword:input.packageType==='SANITIZED_TEST'?input.bootstrapPassword:undefined});
      journal.inquiryTransformation=adopted.transformation;
    }
    await writeRestoreJournal(journal);
    await input.onProgress(50);
    await roleScope?.assertBoundary();
    if (sourceInquiryMode === 'legacy-inquiry') await pauseInquiryForRecovery(input.operationId);
    const mappings = [
      ...FILE_RECOVERY_MAPPINGS.map(({ payloadPath, livePath, safetyName }) => [payloadPath, livePath, safetyName] as const),
      ...(sourceInquiryMode === 'legacy-inquiry' ? [['inquiry', inquiryRestoreDirectory(destinationInquiryMode), 'inquiry'] as const] : []),
    ] as const;
    for (const [relativeSource, destination, safetyName] of mappings) {
      await replaceDirectoryContents(path.join(payloadRoot, relativeSource), destination, path.join(safetyFilesRoot, safetyName));
    }
    journal.phase = 'FILES_PROMOTED';
    await writeRestoreJournal(journal);
    await input.onProgress(70);
    await roleScope?.assertBoundary();
    if (catalogSource) await (input.protectedCatalogRollback ?? input.protectedCatalogDrill)!.assertBoundary();
    const current = config.database.replace(/"/g, '""');
    const staged = stagedDatabase.replace(/"/g, '""');
    const safety = safetyDatabase.replace(/"/g, '""');
    if (!input.seedExchange) await psql(
      process.env.DATABASE_URL || '',
      'postgres',
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('${current.replace(/'/g, "''")}', '${staged.replace(/'/g, "''")}') AND pid <> pg_backend_pid()`,
    );
    if (protectedRoles || dormantRoles || applicationStage) {
      if (catalogSource && input.protectedCatalogRollback && !journal.protectedCatalogRestore) {
        throw new Error('Protected catalog rollback stage identity is missing.');
      }
      await promoteProtectedDatabaseStage(process.env.DATABASE_URL || '', stagedDatabase, safetyDatabase,
        journal.protectedCatalogRestore, input.seedExchange);
    } else {
      await psql(process.env.DATABASE_URL || '', 'postgres', `ALTER DATABASE "${current}" RENAME TO "${safety}"`);
      try {
        await psql(process.env.DATABASE_URL || '', 'postgres', `ALTER DATABASE "${staged}" RENAME TO "${current}"`);
      } catch (error) {
        await psql(process.env.DATABASE_URL || '', 'postgres', `ALTER DATABASE "${safety}" RENAME TO "${current}"`).catch(() => undefined);
        throw error;
      }
    }
    journal.phase = 'DATABASE_PROMOTED';
    await writeRestoreJournal(journal);
    if (input.packageType === 'SANITIZED_TEST') {
      await fs.promises.writeFile(SANITIZED_MARKER_PATH, JSON.stringify({ operationId: input.operationId, restoredAt: new Date().toISOString() }), { mode: 0o600 });
    } else if (!input.seedExchange) {
      await fs.promises.rm(SANITIZED_MARKER_PATH, { force: true });
    }
    await input.onProgress(90);
    return { promoted: true, journal, verifyPromotedRoles, verifyPromotedProtectedCatalog };
  } catch (error) {
    // Keep an ambiguous or failed isolated exchange for the recovery owner.
    if (input.seedExchange) throw error;
    const currentJournal = fs.existsSync(RESTORE_JOURNAL_PATH)
      ? JSON.parse(await fs.promises.readFile(RESTORE_JOURNAL_PATH, 'utf8')) as RestoreJournal
      : journal;
    if ((roleScope || currentJournal.protectedCatalogRestore || input.protectedCatalogDrill) && currentJournal.phase === 'FILES_PROMOTED') {
      // A failed client response can follow a committed rename. Leave an
      // ambiguous journal for startup recovery instead of reverting live files.
      const status = await psql(process.env.DATABASE_URL || '', 'postgres', `
        COPY (SELECT CASE
          WHEN EXISTS (SELECT FROM pg_database WHERE datname = '${safetyDatabase}')
            AND NOT EXISTS (SELECT FROM pg_database WHERE datname = '${stagedDatabase}') THEN 'promoted'
          WHEN EXISTS (SELECT FROM pg_database WHERE datname = '${stagedDatabase}')
            AND NOT EXISTS (SELECT FROM pg_database WHERE datname = '${safetyDatabase}') THEN 'staged'
          ELSE 'unknown' END) TO STDOUT
      `);
      if (status.stdout.trim() === 'promoted') {
        if (currentJournal.protectedCatalogRestore || input.protectedCatalogDrill) {
          if (currentJournal.protectedCatalogRestore) {
            await withSystemRecoveryDatabaseClient(config.database, database => verifyPromotedCatalogRestore(database, currentJournal));
          } else {
            if (!verifyPromotedProtectedCatalog) throw error;
            await verifyPromotedProtectedCatalog();
          }
          await verifyPromotedRoles?.();
          currentJournal.phase = 'DATABASE_PROMOTED';
          await writeRestoreJournal(currentJournal);
        }
        return { promoted: true, journal: currentJournal, verifyPromotedRoles, verifyPromotedProtectedCatalog };
      }
      if (status.stdout.trim() !== 'staged') throw error;
    }
    if (currentJournal.phase === 'DATABASE_PROMOTED') {
      // The promoted database stays behind the inquiry restart marker until
      // startup replays every post-checkpoint erasure and finalizes recovery.
      return { promoted: true, journal: currentJournal, verifyPromotedRoles, verifyPromotedProtectedCatalog };
    }
    if (fs.existsSync(safetyFilesRoot)) {
      const mappings = [
        ...FILE_RECOVERY_MAPPINGS.map(({ safetyName, livePath }) => [safetyName, livePath] as const),
        ['inquiry', inquiryRestoreDirectory(currentJournal.inquiryDestinationMode ?? configuredInquiryRecoveryMode())],
      ] as const;
      for (const [safetyName, destination] of mappings) {
        await restoreDirectoryFromSafety(path.join(safetyFilesRoot, safetyName), destination);
      }
    }
    await applicationStage?.cleanup();
    if (journal.applicationStageRole) {
      await retireApplicationRecoveryStageRole(process.env.DATABASE_URL || '', stagedDatabase, journal.applicationStageRole);
    }
    await dropDatabase(process.env.DATABASE_URL || '', stagedDatabase);
    await fs.promises.rm(RESTORE_JOURNAL_PATH, { force: true });
    await resumeInquiryAfterRecovery();
    throw error;
  } finally {
    await applicationStage?.cleanup();
    if (!input.seedExchange) await fs.promises.rm(jobRoot, { recursive: true, force: true });
  }
};

export const readRestoreJournal = async (): Promise<RestoreJournal | null> => {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(RESTORE_JOURNAL_PATH);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile()) throw new Error('RECOVERY_RESTORE_JOURNAL_INVALID');
  const contents = await fs.promises.readFile(RESTORE_JOURNAL_PATH, 'utf8');
  let journal: RestoreJournal;
  try {
    journal = JSON.parse(contents);
  } catch {
    throw new Error('RECOVERY_RESTORE_JOURNAL_INVALID');
  }
  if (!journal || typeof journal.operationId !== 'string' || !journal.operationId
    || !['STAGED', 'FILES_PROMOTED', 'DATABASE_PROMOTED'].includes(journal.phase)) {
    throw new Error('RECOVERY_RESTORE_JOURNAL_INVALID');
  }
  return journal;
};

export async function verifyPromotedCatalogRestore(prisma: PrismaClient, journal: RestoreJournal) {
  if (journal.protectedCatalogRestore !== undefined) {
    if (process.env.BACKEND_RUNTIME_ROLE !== 'control') throw new Error('Protected catalog rollback finalization requires its control owner.');
    assertRuntimeControlOwnership();
    const certificate = parseProtectedCatalogRestore(journal.protectedCatalogRestore);
    if (certificate.operationId !== journal.operationId || certificate.checkpointSha256 !== journal.checksum
      || !journal.preservePackage || !sameCatalogDatabase(certificate.database,
        await verifyProtectedCatalogCheckpointDatabase(prisma, certificate.source, process.env))) {
      throw new Error('Protected catalog rollback journal no longer identifies the restored database.');
    }
    return certificate;
  }
}

export async function finishInterruptedProtectedCatalogCleanup(prisma: PrismaClient, journal: RestoreJournal,
  certificate: ProtectedCatalogRestore) {
  const installed = readProtectedCatalogRestore(RECOVERY_COORDINATION_DIR);
  const restored = await prisma.recoveryOperation.findUnique({ where: { id: journal.operationId },
    select: { packageType: true, source: true, status: true, encryptedSha256: true } });
  if (JSON.stringify(installed) !== JSON.stringify(certificate) || restored?.packageType !== 'COMPLETE'
    || restored.source !== 'RESTORED' || restored.status !== 'COMPLETED' || restored.encryptedSha256 !== certificate.checkpointSha256
    || journal.safetyFilesRoot !== path.join(RECOVERY_ROOT, 'safety', journal.operationId)) {
    throw new Error('Protected catalog rollback safety database is absent before proven finalization.');
  }
  // The completed recovery row and installed certificate were published only
  // after verified erasure replay. The remaining cleanup can be retried.
  await fs.promises.rm(journal.safetyFilesRoot, { recursive: true, force: true });
  await fs.promises.rm(RESTORE_JOURNAL_PATH, { force: true });
}

export const finalizePromotedRecovery = async (prisma: PrismaClient, journal: RestoreJournal) => {
  assertNoUnclosedContinuousWalOwners(RECOVERY_COORDINATION_DIR);
  const certificate = await verifyPromotedCatalogRestore(prisma, journal);
  // Startup calls finalization only for a promoted database. A staged restore
  // or interrupted rollback never creates or deletes a retirement receipt.
  if (journal.inquiryRetirementArchive !== undefined) {
    if (configuredInquiryRecoveryMode() !== 'erp-only') throw new Error('The restored Inquiry retirement receipt requires ERP-only recovery.');
    await installRestoredInquiryRetirement(RECOVERY_COORDINATION_DIR, process.env.DEPLOYMENT_REMOTE_MOUNT || '', journal.inquiryRetirementArchive);
  }
  if(journal.inquiryTransformation){
    if(journal.inquiryTransformation.operationId!==journal.operationId||journal.inquiryTransformation.archiveSha256!==journal.checksum)throw new Error('INQUIRY_TRANSFORMATION_JOURNAL_MISMATCH');
    await verifyInquiryTransformation(path.join(inquiryRestoreDirectory(journal.inquiryDestinationMode ?? configuredInquiryRecoveryMode()),'inquiry.db'),journal.inquiryTransformation);
  }
  const actorExists = await prisma.user.findUnique({ where: { id: journal.actorId }, select: { id: true } });
  const existing = await prisma.recoveryOperation.findUnique({ where: { id: journal.operationId } });
  if (!existing) {
    await prisma.recoveryOperation.create({
      data: {
        id: journal.operationId,
        packageType: journal.packageType,
        source: 'RESTORED',
        status: 'COMPLETED',
        progress: 100,
        encryptedSha256: journal.checksum,
        createdById: actorExists?.id,
        approvedById: journal.approvedById && await prisma.user.findUnique({ where: { id: journal.approvedById }, select: { id: true } }).then((row) => row?.id),
        breakGlassReason: journal.breakGlassReason,
        restoreStartedAt: new Date(journal.startedAt),
        completedAt: new Date(),
      },
    });
  } else {
    await prisma.recoveryOperation.update({
      where: { id: journal.operationId },
      data: { status: 'COMPLETED', progress: 100, completedAt: new Date(), errorCode: null, errorMessage: null },
    });
  }
  await prisma.recoveryAuditEvent.create({
    data: {
      operationId: journal.operationId,
      actorId: actorExists?.id,
      eventType: 'RECOVERY_RESTORE_COMPLETED',
      packageChecksum: journal.checksum,
      details: {
        actorDisplay: journal.actorDisplay,
        packageType: journal.packageType,
        globalSessionRevocation: true,
        authorizationMode: journal.authorizationMode,
        approvedById: journal.approvedById,
        approvalExpiresAt: journal.approvalExpiresAt,
        breakGlassReason: journal.breakGlassReason,
      },
    },
  });
  if (journal.approvedById) {
    const approver = await prisma.user.findUnique({ where: { id: journal.approvedById }, select: { id: true } });
    await prisma.recoveryAuditEvent.create({
      data: {
        operationId: journal.operationId,
        actorId: approver?.id,
        eventType: 'RECOVERY_RESTORE_APPROVAL_PRESERVED',
        packageChecksum: journal.checksum,
        details: { approvalExpiresAt: journal.approvalExpiresAt, authorizationMode: journal.authorizationMode },
      },
    });
  }
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true, erasedAt: null }, select: { id: true } });
  if (admins.length) {
    await publishNotificationEvent(prisma, {
      type: 'SYSTEM_RECOVERY_COMPLETED',
      deduplicationKey: `system-recovery-completed:${journal.operationId}`,
      recipientIds: admins.map((admin) => admin.id),
      actorId: actorExists?.id,
      resourceType: 'RecoveryOperation',
      resourceId: journal.operationId,
      referenceId: journal.operationId,
      actionUrl: '/dashboard/admin/system-recovery',
      payload: { actorDisplay: journal.actorDisplay },
    });
  }
  if (certificate) await publishProtectedCatalogRestore(RECOVERY_COORDINATION_DIR, certificate);
  await dropDatabase(process.env.DATABASE_URL || '', journal.safetyDatabase);
  await fs.promises.rm(journal.safetyFilesRoot, { recursive: true, force: true });
  if (!journal.preservePackage) await fs.promises.rm(journal.packageStoragePath, { force: true });
  await fs.promises.rm(RESTORE_JOURNAL_PATH, { force: true });
};

export const isSanitizedRecoveryEnvironment = () => fs.existsSync(SANITIZED_MARKER_PATH);

export const rollbackInterruptedRecovery = async (journal: RestoreJournal) => {
  assertNoUnclosedContinuousWalOwners(RECOVERY_COORDINATION_DIR);
  const mappings = [
    ...FILE_RECOVERY_MAPPINGS.map(({ safetyName, livePath }) => [safetyName, livePath] as const),
    ['inquiry', inquiryRestoreDirectory(journal.inquiryDestinationMode ?? configuredInquiryRecoveryMode())],
  ] as const;
  try {
    for (const [safetyName, destination] of mappings) {
      await restoreDirectoryFromSafety(path.join(journal.safetyFilesRoot, safetyName), destination);
    }
  } finally {
    if (journal.applicationStageRole) {
      await retireApplicationRecoveryStageRole(process.env.DATABASE_URL || '', journal.stagedDatabase, journal.applicationStageRole);
    }
  }
  await dropDatabase(process.env.DATABASE_URL || '', journal.stagedDatabase);
  await fs.promises.rm(journal.safetyFilesRoot, { recursive: true, force: true });
  await fs.promises.rm(RESTORE_JOURNAL_PATH, { force: true });
};

export const removeRecoveryPackage = async (source: string, storageName?: string | null) => {
  assertNoUnclosedContinuousWalOwners(RECOVERY_COORDINATION_DIR);
  if (!storageName) return;
  await fs.promises.rm(recoveryPackagePath(source, storageName), { force: true });
};

export const recoveryEngineInternals = {
  databaseConfig,
  databaseUrlWithName,
  safeDatabaseName,
  sanitizedDatabaseSql,
  dispatchArtifactBackupPath,
  dispatchDocumentStorageDirectory: DISPATCH_DOCUMENT_STORAGE_DIR,
  performanceExportBackupPath,
  performanceExportStorageDirectory: PERFORMANCE_EXPORT_STORAGE_DIR,
  fileRecoveryMappings: FILE_RECOVERY_MAPPINGS,
  validateStoredFileReferences,
  liveStoredFileReferenceCandidates,
  shouldExcludeSupportTicketCheckpointFile,
};
