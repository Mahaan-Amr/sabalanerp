import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  type CatalogProjection, catalogHash, legacyRestoredCatalogHash, logicalCatalogHash, physicalColumnMap,
  parseProtectedCatalogRestore,
} from '../protectedCatalogPortability';
import { verifiedDormantPrincipals } from '../protectedDatabaseRoleRecovery';
import { compileProtectedCurrentRelease, parseProtectedCurrentReleaseReceipt,
  protectedCurrentReleaseNames } from '../protectedBridgeMigrations';

test('historical receipt parsing requires the exact epoch, owner, catalog identity and migration-specific proof', () => {
  const directory = path.resolve(__dirname, '../../../prisma/migrations');
  const files = compileProtectedCurrentRelease(protectedCurrentReleaseNames.map(name => [
    name, fs.readFileSync(path.join(directory, name, 'migration.sql')),
  ]));
  const historyCases = [
    { index: 0, epoch: 12, extra: {} },
    { index: 23, epoch: 24, extra: { pickupDispatchRows: '1:2' } },
    { index: 40, epoch: 41, extra: { personalPickupDispatchRows: '0:0' } },
    { index: 51, epoch: 54, extra: { sepidarSeedSha256: 'b'.repeat(64) } },
  ];
  for (const { index, epoch, extra } of historyCases) {
    const checksum = files[index].sha256;
    const base = {
      format: 'sabalan-protected-current-release/v1', sqlSha256: checksum, order: index,
      releaseSetSha256: createHash('sha256').update(files.slice(0, epoch).map(file => file.sha256).join('\n')).digest('hex'),
      catalogSha256: 'a'.repeat(64), deploymentId: 'original-controller', releaseId: 'original-release', ...extra,
    };
    const validRow = { checksum, finished: true, logs: JSON.stringify(base) };
    assert.equal(parseProtectedCurrentReleaseReceipt(validRow, files, index).logs, validRow.logs);
    const catalogDatabase = { name: 'sabalanerp', oid: '12', systemIdentifier: '100' };
    const v2 = { ...base, format: 'sabalan-protected-current-release/v2', catalogDatabase };
    const v2Row = { ...validRow, logs: JSON.stringify(v2) };
    assert.equal(parseProtectedCurrentReleaseReceipt(v2Row, files, index).logs, v2Row.logs);
    for (const invalid of [
      { ...base, deploymentId: '' }, { ...base, releaseId: '' }, { ...base, catalogSha256: 'x'.repeat(64) },
      { ...base, releaseSetSha256: '0'.repeat(64) }, { ...v2, catalogDatabase: { ...catalogDatabase, oid: '0' } },
      { ...v2, catalogDatabase: undefined }, ...Object.keys(extra).map(key => ({ ...base, [key]: 'malformed' })),
    ]) {
      assert.throws(() => parseProtectedCurrentReleaseReceipt({ ...validRow, logs: JSON.stringify(invalid) }, files, index),
        /PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN/);
    }
    assert.throws(() => parseProtectedCurrentReleaseReceipt({ ...validRow, finished: false }, files, index),
      /PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN/);
    assert.throws(() => parseProtectedCurrentReleaseReceipt({ ...validRow, checksum: '0'.repeat(64) }, files, index),
      /PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN/);
  }
});

function sourceProjection(): CatalogProjection {
  const projection = {
    tables: [{ name: 'payments', details: {
      columns: [{ name: 'id', number: 1, type: 'text' }, { name: 'amount', number: 3, type: 'numeric' }],
      foreignKeyEnforcement: [{ table: 'payments', schema: 'public', columns: '', enabled: 'O' }],
      owner: 'checkpoint_owner',
    } }],
    runtimeAcl: { tableGrants: { payments: ['SELECT'] } },
    functions: [{ name: 'proof', definition: 'CREATE FUNCTION proof() RETURNS boolean', owner: 'checkpoint_owner' }],
  };
  return projection;
}

test('a logical restore must reproduce the unchanged legacy catalog with its original ordered positions', () => {
  const original = sourceProjection(), clone = sourceProjection();
  clone.tables[0].details.columns![1].number = 2;
  assert.notEqual(catalogHash(original), catalogHash(clone));
  assert.equal(legacyRestoredCatalogHash(clone, physicalColumnMap(original)), catalogHash(original));
  assert.equal(logicalCatalogHash(original), logicalCatalogHash(clone));
  clone.tables[0].details.columns!.reverse();
  assert.throws(() => legacyRestoredCatalogHash(clone, physicalColumnMap(original)), /invalid/i);
  assert.notEqual(logicalCatalogHash(original), logicalCatalogHash(clone));
});

test('portable catalog verification retains owner, ACL, FK enforcement and function semantics', () => {
  const original = sourceProjection(), expected = catalogHash(original), logical = logicalCatalogHash(original);
  const changes = [
    (test: CatalogProjection) => Object.assign(test.tables[0].details, { owner: 'foreign_owner' }),
    (test: CatalogProjection) => Object.assign(test, { runtimeAcl: { tableGrants: { payments: ['UPDATE'] } } }),
    (test: CatalogProjection) => Object.assign(test.tables[0].details.foreignKeyEnforcement![0], { enabled: 'D' }),
    (test: CatalogProjection) => Object.assign(test, { functions: [] }),
  ];
  for (const change of changes) {
    const restored = sourceProjection();
    restored.tables[0].details.columns![1].number = 2;
    change(restored);
    assert.notEqual(legacyRestoredCatalogHash(restored, physicalColumnMap(original)), expected);
    assert.notEqual(logicalCatalogHash(restored), logical);
  }
});

test('logical foreign-key attribute vectors bind names, while v1 recovery refuses unknown vectors', () => {
  const original = sourceProjection(), restored = sourceProjection();
  original.tables[0].details.foreignKeyEnforcement![0].columns = '3';
  restored.tables[0].details.foreignKeyEnforcement![0].columns = '2';
  restored.tables[0].details.columns![1].number = 2;
  assert.equal(logicalCatalogHash(original), logicalCatalogHash(restored));
  assert.throws(() => legacyRestoredCatalogHash(restored, physicalColumnMap(original)), /invalid/i);
  restored.tables[0].details.foreignKeyEnforcement![0].columns = '1';
  assert.notEqual(logicalCatalogHash(original), logicalCatalogHash(restored));
});

test('restore evidence binds a real database replacement and the original deployment', () => {
  const source = {
    format: 'sabalan-protected-catalog-source/v1', deploymentId: 'deploy-sha-release',
    database: { name: 'sabalanerp', oid: '11', systemIdentifier: '100' },
    migrationName: '20261207120000_configurable_seller_goals', receiptSha256: 'b'.repeat(64),
    physicalColumns: physicalColumnMap(sourceProjection()),
  };
  const certificate = {
    format: 'sabalan-protected-catalog-restore/v1', operationId: 'rollback-deploy-sha-release',
    checkpointSha256: 'a'.repeat(64), database: { ...source.database, oid: '12' }, source,
  };
  assert.deepEqual(parseProtectedCatalogRestore(certificate), certificate);
  for (const database of [source.database, { ...certificate.database, name: 'unrelated' },
    { ...certificate.database, systemIdentifier: '999' }]) {
    assert.throws(() => parseProtectedCatalogRestore({ ...certificate, database }), /invalid/i);
  }
});

test('a proved early managed prefix can predate canonical roles, while promised roles and exact SQL remain mandatory', () => {
  const early = { name: '20261021120000_attendance_effective_rest_windows',
    checksum: '5f01ad2761a2464e85ad1f4827e7613dda22db8a8f3d9112492aea4914fb4700', finished: true };
  const firstRole = { name: '20261116133000_customer_allocation_controller_transition',
    checksum: '8f8389793094eb9ea72abb292a419e0ac547412c44559c6a2c03e00b06bc5cdc', finished: true };
  const controller = { name: 'sabalan_allocation_controller', login: false };
  assert.deepEqual([...verifiedDormantPrincipals([], [early], false)], []);
  assert.deepEqual([...verifiedDormantPrincipals([controller], [early, firstRole], false)], [controller.name]);
  assert.throws(() => verifiedDormantPrincipals([], [], false), /requires a missing dormant role/);
  assert.throws(() => verifiedDormantPrincipals([], [early, firstRole], false), /requires a missing dormant role/);
  assert.throws(() => verifiedDormantPrincipals([], [early], true), /requires a missing dormant role/);
  assert.throws(() => verifiedDormantPrincipals([controller], [early, { ...firstRole, checksum: '0'.repeat(64) }], false),
    /migration history requires inspection/);
  assert.throws(() => verifiedDormantPrincipals([{ ...controller, login: true }], [early, firstRole], false), /passwordless canonical/);
  assert.throws(() => verifiedDormantPrincipals([{ name: 'foreign_role', login: false }], [early], false), /passwordless canonical/);
});
