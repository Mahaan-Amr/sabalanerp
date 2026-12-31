import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { reviewProtectedSmsSources } from '../backend/src/services/protectedSmsMigration';

const root = 'backend/prisma/migrations';
const grouped = '20261230160000_multiple_loadings_per_admission';
const files = new Map(readdirSync(root).flatMap(name => {
  const path = root + '/' + name + '/migration.sql';
  return existsSync(path) ? [[name, readFileSync(path)] as const] : [];
}));

test('the grouped departures plan binds the full ledger and three exact SQL files without admitting deployment', () => {
  const result = reviewProtectedSmsSources(files);
  assert.equal(result.count, 561);
  assert.equal(result.after, '9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22');
  assert.equal(result.releaseSet, 'f03a776e97d4275b5156e58a8ac71195a331ccb3312441a004d621cd620ea573');
  assert.equal(result.productionAdmission, false);
  const changed = new Map(files);
  changed.set(grouped, Buffer.concat([changed.get(grouped)!, Buffer.from(' ')]));
  assert.throws(() => reviewProtectedSmsSources(changed), /LOADINGS_MIGRATION_SOURCE_CHANGED/);
  const partial = new Map(files);
  partial.delete('20261228131500_project_return_measurement_modes');
  assert.throws(() => reviewProtectedSmsSources(partial), /LOADINGS_MIGRATION_SOURCE_CHANGED/);
});
