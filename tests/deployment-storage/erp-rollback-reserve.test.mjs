import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeBrowserPublication} from '../../deploy/scripts/browser-routing-store.mjs';
import {ERP_ROUTING_FORMAT} from '../../deploy/scripts/browser-release-routing.mjs';

const blue = 'erp_blue_longer', green = 'erp_green';
const history = 64 * 1024 * 1024;
const size = value => Buffer.byteLength(JSON.stringify(value) + '\n');

function publication(generation, current = green, other = blue) {
  const builds = [current, other].map(id => ({
    application: 'erp', id, slotId: 'frontend_' + id,
    image: 'sha256:' + '1'.repeat(64), manifestSha256: 'a'.repeat(64),
    retiredAt: id === current ? null : '2026-12-14T06:00:00.000Z',
    supportUntil: id === current ? null : '2026-12-15T06:00:00.000Z',
    actionIds: [], assets: [],
  }));
  return {
    format: 'sabalan-browser-publication/v1', generation,
    previousPublicationSha256: 'b'.repeat(64), registryIdentity: 'c'.repeat(64),
    registry: {
      format: ERP_ROUTING_FORMAT, generation, current: {erp: current}, legacy: {erp: blue}, builds,
      apiBindings: builds.map(build => ({
        buildId: build.id, browserManifestSha256: build.manifestSha256,
        slotId: 'backend_single', image: 'sha256:' + '2'.repeat(64), manifestSha256: 'd'.repeat(64),
      })),
    },
  };
}

test('the last inventory slot can serve an immediate return but cannot admit a promotion', () => {
  const record = publication(8192);
  assert.throws(() => encodeBrowserPublication(record, {total: 0, previousCurrent: blue, rollbackBuildId: null}),
    /INVENTORY_CAPACITY/);
  const rollback = publication(8192, blue, green);
  assert.equal(encodeBrowserPublication(rollback, {total: history - size(rollback),
    previousCurrent: green, rollbackBuildId: blue}).length, size(rollback));
});

test('rollback history includes the longer previous id and both generation counters crossing 9 to 10', () => {
  const promotion = publication(9);
  const total = history - size(promotion) - size(publication(10, blue, green));
  const options = {total, previousCurrent: blue, rollbackBuildId: 'erp_older'};
  assert.throws(() => encodeBrowserPublication(promotion, {...options, total: total + 1}), /HISTORY_CAPACITY/);
  assert.equal(encodeBrowserPublication(promotion, options).length, size(promotion));
});

test('a promotion that fits by itself must leave a rollback within the per-record limit', () => {
  const promotion = publication(9);
  promotion.registry.padding = '';
  promotion.registry.padding = 'x'.repeat(4 * 1024 * 1024 - size(promotion));
  assert.equal(size(promotion), 4 * 1024 * 1024);
  assert.throws(() => encodeBrowserPublication(promotion, {total: 0, previousCurrent: blue, rollbackBuildId: null}),
    /HISTORY_CAPACITY/);
});

test('retirement reserves the previous serving build and charges the proof only once', () => {
  const retirement = publication(8191);
  retirement.format = 'sabalan-browser-publication/erp-retirement-v1';
  retirement.retirement = {observedAt: '2026-12-17T06:00:00.000Z', proof: {buildIds: ['erp_older']}};
  const total = history - size(retirement) - size(publication(8192, blue, green));
  const options = {total, previousCurrent: green, rollbackBuildId: blue};
  assert.equal(encodeBrowserPublication(retirement, options).length, size(retirement));
  assert.throws(() => encodeBrowserPublication(retirement, {...options, total: total + 1}), /HISTORY_CAPACITY/);
  retirement.generation = retirement.registry.generation = 8192;
  assert.throws(() => encodeBrowserPublication(retirement, options), /INVENTORY_CAPACITY/);
});

test('return can spend the reserve but cannot exceed the history bound', () => {
  const rollback = publication(8192, blue, green);
  assert.throws(() => encodeBrowserPublication(rollback, {total: history - size(rollback) + 1,
    previousCurrent: green, rollbackBuildId: blue}), /HISTORY_CAPACITY/);
});
