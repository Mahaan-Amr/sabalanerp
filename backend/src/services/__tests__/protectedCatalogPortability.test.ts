import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type CatalogProjection, catalogHash, legacyRestoredCatalogHash, logicalCatalogHash, physicalColumnMap,
  parseProtectedCatalogRestore,
} from '../protectedCatalogPortability';

function sourceProjection(): CatalogProjection {
  return {
    tables: [{ name: 'payments', details: {
      columns: [{ name: 'id', number: 1, type: 'text' }, { name: 'amount', number: 3, type: 'numeric' }],
      foreignKeyEnforcement: [{ table: 'payments', schema: 'public', columns: '', enabled: 'O' }],
      owner: 'checkpoint_owner',
    } }],
    runtimeAcl: { tableGrants: { payments: ['SELECT'] } },
    functions: [{ name: 'proof', definition: 'CREATE FUNCTION proof() RETURNS boolean', owner: 'checkpoint_owner' }],
  } as CatalogProjection;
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
