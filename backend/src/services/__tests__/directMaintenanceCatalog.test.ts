import assert from 'node:assert/strict';
import test from 'node:test';
import { directCatalogReceipt } from '../directMaintenanceCatalog';
import type { ProtectedCatalogSource } from '../protectedCatalogPortability';

test('direct checkpoint and return require the completed day catalog for this operation', () => {
  const prior = process.env.DEPLOYMENT_ID;
  const deploymentId = 'deploy-20261226T120000Z-0123456789abcdef-release';
  const source: ProtectedCatalogSource = {
    format: 'sabalan-protected-catalog-source/v1', deploymentId,
    database: { name: 'sabalanerp', oid: '123', systemIdentifier: '1234567890123456789' },
    migrationName: '20261227090000_attendance_day_completion',
    receiptSha256: 'a'.repeat(64), physicalColumns: null,
  };
  try {
    process.env.DEPLOYMENT_ID = deploymentId;
    for (const invalid of [undefined, {...source, migrationName: '20261223080000_attendance_reader_diagnostics'},
      {...source, migrationName: '20261227100000_paper_delivery_receipt'}, {...source, migrationName: '20261221160100_project_return_posting_runtime_permission'},
      {...source, deploymentId: deploymentId + 'x'}, {...source, physicalColumns: []},
      {...source, receiptSha256: ''}, {...source, database: {...source.database, name: 'other'}},
      {...source, accountingRowsSha256: 'b'.repeat(64)}]) {
      assert.throws(() => directCatalogReceipt(invalid), /DIRECT_MAINTENANCE_CATALOG_UNPROVEN/);
    }
    assert.equal(directCatalogReceipt(source), source.receiptSha256);
  } finally {
    if (prior === undefined) delete process.env.DEPLOYMENT_ID;
    else process.env.DEPLOYMENT_ID = prior;
  }
});
