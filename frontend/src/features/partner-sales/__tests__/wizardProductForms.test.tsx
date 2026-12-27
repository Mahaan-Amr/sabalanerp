import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { partnerProductCartSummary } from '../../contract-creation/partner/partnerProductCartSummary';
import { presentPartnerRetailRows } from '../../contract-creation/partner/partnerRetailPresentation';
import { defaultPartnerRetailRows, partnerPriceLineTotal } from '../../contract-creation/partner/partnerRetail';
import { createWizardFixtures } from './wizardFixtures';
import { PreparedProductSection } from '../../contract-creation/components/product-modal-system/PreparedProductSection';
import { TechnicalProductConfiguration } from '../../contract-creation/partner/TechnicalProductConfiguration';
import type { Product } from '../../contract-creation/types/contract.types';
import { StairPartSubsection } from '../../contract-creation/components/product-modal-system/StairProductSection';
import { LongitudinalProductSection } from '../../contract-creation/components/product-modal-system/LongitudinalProductSection';
import { calculateSlabTechnical, calculateProductOperationsTechnical, createNewLongitudinalProductInput, parseCanonicalDecimal, parseStableIdentity } from '@sabalanerp/contract-product-graph';
import { SlabProductSection } from '../../contract-creation/components/product-modal-system/SlabProductSection';
import { createEmptySlabDraft } from '../../contract-creation/components/product-modal-system/slabProductState';
import { StairLayerDraftRow } from '../../contract-creation/components/product-modal-system/StairLayersSection';
import { OperationCollectionsSection } from '../../contract-creation/components/product-modal-system/OperationCollectionsSection';
import type { ProductOperationsTechnicalInput, LongitudinalTechnicalInput, SlabTechnicalInput } from '@sabalanerp/contract-product-graph';
import { PartnerTechnicalDraftSchema, previewPartnerTechnicalDraft } from '@sabalanerp/partner-sales-contracts';
import { createPartnerTechnicalCatalogFixtures } from '@sabalanerp/partner-sales-contracts/testing';
import { CanonicalStairLayerSummary } from '../../contract-creation/components/product-modal-system/CanonicalStairLayerSummary';
import { PartnerTechnicalDraftEditor, PartnerStairLayerEditor, partnerSlabTechnicalInput, createPartnerTechnicalOperationInput, overridePartnerStairQuantity, partnerStairCanonicalLength, partnerStairDisplayLength, syncPartnerFullCoverageGroup, syncPartnerLongitudinalCoverage } from '../../contract-creation/partner/PartnerTechnicalDraftEditor';
import { buildPartnerProductionTechnicalDraft } from '../../contract-creation/partner/partnerProductionTechnicalDraft';
import { addPartnerTechnicalProduct, draftForPartnerTechnicalEdit, refreshPartnerTechnicalProductVersion } from '../../contract-creation/partner/partnerTechnicalDraftAdapter';

test('Partner stair dimensions keep display units separate from canonical meters', () => {
  assert.equal(partnerStairCanonicalLength('22', 'cm'), '0.22');
  assert.equal(partnerStairDisplayLength('0.22', 'cm'), '22');
  assert.equal(partnerStairCanonicalLength('1.2', 'm'), '1.2');
  assert.equal(partnerStairDisplayLength('1.2', 'm'), '1.2');
});

test('Partner layer controls belong only to the stair currently being configured in a mixed contract', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const stone = catalog.products.find(item => item.families.includes('stair'))!;
  const first = { ...stone, catalogItemId: 'first-stair-stone', name: 'پله اول' };
  const second = { ...stone, catalogItemId: 'second-stair-stone', name: 'پله دوم' };
  const slab = catalog.products.find(item => item.families.includes('slab'))!;
  let draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 0, rows: [] });
  draft = addPartnerTechnicalProduct(draft, first, { family: 'stair', productRowId: 'first-stair',
    sourceBatchId: 'source-batch:first', stairSystemId: 'stair-system:first' });
  draft = addPartnerTechnicalProduct(draft, second, { family: 'stair', productRowId: 'second-stair',
    sourceBatchId: 'source-batch:second', stairSystemId: 'stair-system:second' });
  draft = addPartnerTechnicalProduct(draft, slab, { family: 'slab', productRowId: 'slab-row',
    sourceBatchId: 'source-batch:slab' });
  const prepared = catalog.products.find(item => item.families.includes('prepared'))!;
  draft = addPartnerTechnicalProduct(draft, prepared, { family: 'prepared', productRowId: 'prepared-row' });
  const longitudinal = catalog.products.find(item => item.families.includes('longitudinal'))!;
  draft = addPartnerTechnicalProduct(draft, longitudinal, { family: 'longitudinal', productRowId: 'longitudinal-row',
    sourceBatchId: 'source-batch:longitudinal' });
  const before = JSON.stringify(draft);
  const render = (parentProductRowId: string) => renderToStaticMarkup(<PartnerStairLayerEditor
    parentProductRowId={parentProductRowId} draft={draft} products={[first, second, slab, prepared, longitudinal]}
    operations={catalog.operations} previewRows={[]} previewDependents={[]} inventory={[]}
    onChange={() => assert.fail('Viewing layer controls must not mutate saved products')} />);
  assert.equal(render('slab-row'), '');
  assert.equal(render('prepared-row'), '');
  assert.equal(render('longitudinal-row'), '');
  assert.match(render('first-stair'), /لایه‌های پله/);
  assert.match(render('first-stair'), /پله اول/);
  assert.doesNotMatch(render('first-stair'), /پله دوم/);
  assert.match(render('second-stair'), /پله دوم/);
  assert.doesNotMatch(render('second-stair'), /پله اول/);
  assert.equal(JSON.stringify(draft), before);
});

test('Partner stair defaults to system quantity and keeps a manually edited quantity independent', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const product = catalog.products.find(item => item.families.includes('stair'))!;
  const initial = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 0, rows: [] });
  const draft = addPartnerTechnicalProduct(initial, product, { family: 'stair', productRowId: 'stair-row',
    sourceBatchId: 'source-batch:stair-test', stairSystemId: 'stair-system:stair-test' });
  assert.equal(draft.rows[0].family, 'stair');
  if (draft.rows[0].family !== 'stair') return;
  assert.equal(draft.rows[0].configuration.quantityMode, 'system');
  assert.equal(draft.stairSystems?.[0]?.quantity.totalSteps, 1);
  const edited = overridePartnerStairQuantity(draft, 'stair-row', '7');
  assert.ok(edited.rows[0].family === 'stair');
  assert.equal(edited.rows[0].configuration.quantity, 7);
  assert.equal(edited.rows[0].configuration.quantityMode, 'manual');
  assert.equal(edited.stairSystems?.[0]?.quantity.totalSteps, 1);
});

test('partner whole-length coverage follows resolved meters without changing partial or split groups', () => {
  const decimal = parseCanonicalDecimal;
  const next: LongitudinalTechnicalInput = {
    inputRevision: 2, sourceBatchId: parseStableIdentity('source-batch', 'coverage-source'),
    motherWidthMeters: decimal('0.4'), lengthMeters: decimal('18.75'), widthMeters: decimal('0.2'),
    lastManualField: 'length', lastManualDimension: 'length', lengthDisplayUnit: 'm', widthDisplayUnit: 'cm',
    sawKerfEnabled: false, sawKerfMeters: decimal('0'), calibrationEnabled: false, calibrationSelection: 'manual',
  };
  const group = { operationGroupId: 'coverage', scope: '7.5' };
  const row = {
    productRowId: 'coverage-row', catalogItemId: 'stone', catalogSnapshotVersion: '1', family: 'longitudinal' as const,
    configuration: { ...next, lengthMeters: '7.5' },
    operations: { groups: [group], finishings: [], tools: [{ operationGroupId: 'coverage',
      toolSelectionId: 'half-round', catalogItemId: 'tool', catalogSnapshotVersion: '1',
      edges: ['front', 'back'] as ('front' | 'back')[] }] },
  };
  const updated = syncPartnerLongitudinalCoverage(row, '7.5', next);
  assert.equal(updated.operations?.groups[0].scope, '18.75');
  assert.deepEqual(updated.operations?.tools, row.operations.tools);
  assert.equal(syncPartnerLongitudinalCoverage(row, '7.5', { ...next, quantity: 0,
    lengthMeters: undefined, lastManualField: 'area', requestedAreaSquareMeters: decimal('3.75') })
    .operations?.groups[0].scope, '18.75');
  assert.equal(syncPartnerLongitudinalCoverage(row, '10', next), row);
  const split = { ...row, operations: { ...row.operations, groups: [group, { operationGroupId: 'other', scope: '2' }] } };
  assert.equal(syncPartnerLongitudinalCoverage(split, '9.5', next), split);
});

test('reducing a longitudinal product from five pieces to four adjusts its full-coverage operation group', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const product = catalog.products.find(item => item.families.includes('longitudinal'))!;
  const draft = buildPartnerProductionTechnicalDraft({ family: 'longitudinal', product, quantity: '5',
    lengthMeters: '1', widthMeters: '0.25', sourceLengthMeters: '2', sourceWidthMeters: '1',
    products: catalog.products, operationsCatalog: catalog.operations, includeRemainder: false,
  }, kind => `partner-quantity-${kind}`);
  const row = draft.rows[0];
  assert.equal(row.family, 'longitudinal');
  if (row.family !== 'longitudinal') return;
  const group = { operationGroupId: 'operation-group:five-pieces', scope: '5' };
  const withGroup = { ...row, operations: { groups: [group], tools: [], finishings: [] } };
  assert.equal(syncPartnerFullCoverageGroup(withGroup, 4).operations.groups[0].scope, '4');
  assert.equal(syncPartnerFullCoverageGroup({ ...withGroup, operations: { ...withGroup.operations,
    groups: [{ ...group, scope: '3' }] } }, 4).operations.groups[0].scope, '3');
  // A previous increase to six can leave the original five-piece group intact.
  // Reducing that saved row to four must not retain a five-piece operation.
  const savedAfterIncrease = { ...withGroup, configuration: { ...withGroup.configuration, quantity: 6 } };
  const corrected = syncPartnerFullCoverageGroup(savedAfterIncrease, 4);
  assert.equal(corrected.operations.groups[0].scope, '4');
  const updatedDraft = PartnerTechnicalDraftSchema.parse({ ...draft, inputRevision: draft.inputRevision + 1,
    rows: [{ ...corrected, configuration: { ...corrected.configuration, quantity: 4 } }] });
  const preview = previewPartnerTechnicalDraft(updatedDraft, catalog);
  assert.equal(preview.ok, true);
  for (const nextQuantity of [3, 2, 1]) {
    const reduced = syncPartnerFullCoverageGroup(savedAfterIncrease, nextQuantity);
    const candidate = PartnerTechnicalDraftSchema.parse({ ...draft, inputRevision: draft.inputRevision + nextQuantity + 1,
      rows: [{ ...reduced, configuration: { ...reduced.configuration, quantity: nextQuantity } }] });
    const result = previewPartnerTechnicalDraft(candidate, catalog);
    assert.equal(result.ok, true, `quantity ${nextQuantity}: ${JSON.stringify(result.ok ? [] : result.error)}`);
    assert.equal(reduced.operations.groups[0].scope, String(nextQuantity));
    const emptied = syncPartnerFullCoverageGroup(savedAfterIncrease, undefined);
    const enteredAfterBackspace = syncPartnerFullCoverageGroup({ ...emptied,
      configuration: { ...emptied.configuration, quantity: undefined } }, nextQuantity);
    const afterBackspace = PartnerTechnicalDraftSchema.parse({ ...draft, inputRevision: draft.inputRevision + nextQuantity + 10,
      rows: [{ ...enteredAfterBackspace, configuration: { ...enteredAfterBackspace.configuration, quantity: nextQuantity } }] });
    const afterBackspacePreview = previewPartnerTechnicalDraft(afterBackspace, catalog);
    assert.equal(afterBackspacePreview.ok, true,
      `backspace then ${nextQuantity}: ${JSON.stringify(afterBackspacePreview.ok ? [] : afterBackspacePreview.error)}`);
    assert.equal(enteredAfterBackspace.operations.groups[0].scope, String(nextQuantity));
  }
});

test('returned Partner row can adopt a current catalog version without losing row identity', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const product = catalog.products[0];
  const draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 3,
    rows: [{ productRowId: 'returned-row', catalogItemId: product.catalogItemId,
      catalogSnapshotVersion: '2026-08-01T00:00:00.000Z', family: 'prepared',
      configuration: { kind: 'readyPiece', unit: 'squareMeter', quantity: '2' } }],
  });
  const html = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={draft} products={catalog.products}
    operations={catalog.operations} onChange={() => undefined} />);
  assert.match(html, /ویرایش با نسخهٔ فعلی/);
  const refreshed = refreshPartnerTechnicalProductVersion(draft, 'returned-row', product);
  assert.equal(refreshed.rows[0].productRowId, 'returned-row');
  assert.equal(refreshed.rows[0].catalogSnapshotVersion, product.catalogSnapshotVersion);
  assert.equal(refreshed.inputRevision, 4);
});

test('editing a returned row with retained catalog evidence opens the current version and keeps its row identity', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const current = catalog.products[0];
  const retained = { ...current, catalogSnapshotVersion: '2026-08-01T00:00:00.000Z' };
  const draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 3,
    rows: [{ productRowId: 'returned-row', catalogItemId: current.catalogItemId,
      catalogSnapshotVersion: retained.catalogSnapshotVersion, family: 'prepared',
      configuration: { kind: 'readyPiece', unit: 'squareMeter', quantity: '2' } }],
  });
  const html = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={draft}
    products={[current, retained]} currentProducts={[current]} operations={catalog.operations}
    onChange={() => undefined} />);
  assert.match(html, /نسخهٔ کاتالوگ تغییر کرده است/);
  const editing = draftForPartnerTechnicalEdit(draft, 'returned-row', [current]);
  assert.equal(editing.rows[0].productRowId, 'returned-row');
  assert.equal(editing.rows[0].catalogSnapshotVersion, current.catalogSnapshotVersion);
  assert.equal(editing.rows[0].configuration.quantity, '2');
});

test('Partner longitudinal configuration shows the shared mandatory switch and percentage', () => {
  const input = { inputRevision: 1, sourceBatchId: parseStableIdentity('source-batch', 'mandatory-ui'),
    lengthMeters: parseCanonicalDecimal('1'), widthMeters: parseCanonicalDecimal('0.4'), quantity: 2,
    lastManualField: 'quantity' as const, lastManualDimension: 'length' as const,
    lengthDisplayUnit: 'm' as const, widthDisplayUnit: 'cm' as const,
    sawKerfEnabled: false, calibrationEnabled: false, calibrationSelection: 'manual' as const,
    motherWidthMeters: parseCanonicalDecimal('0.4'), sawKerfMeters: parseCanonicalDecimal('0.003') };
  const html = renderToStaticMarkup(<TechnicalProductConfiguration><LongitudinalProductSection
    input={input} onChange={() => undefined}
    technicalMandatory={{ enabled: true, percentage: '30' }}
    onTechnicalMandatoryChange={() => undefined} /></TechnicalProductConfiguration>);
  assert.match(html, /حکمی/);
  assert.match(html, /درصد حکمی/);
  assert.doesNotMatch(html, /قیمت پایه|نرخ برش/);
});

test('layer summary consumes canonical rate-free strips and rejects a preview from an older edit', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const version = catalog.products[0].catalogSnapshotVersion;
  const preview = previewPartnerTechnicalDraft({ schemaVersion: 1, inputRevision: 10,
    rows: [{ productRowId: 'layer-parent', catalogItemId: 'fixture-technical-stone', catalogSnapshotVersion: version,
      family: 'stair', configuration: { stairSystemId: 'stairs', part: 'tread', sourceBatchId: 'parent-stock',
        lengthMeters: '1', crossDimensionMeters: '0.3', quantity: 2, lengthDisplayUnit: 'm', crossDimensionDisplayUnit: 'cm',
        sawKerfEnabled: false, calibrationEnabled: false, calibrationSelection: 'manual' } }],
    dependents: [{ kind: 'layer', creationOrder: 0, layerConfigurationId: 'technical-layer', parentProductRowId: 'layer-parent',
      sourceBatchId: 'layer-stock', catalogItemId: 'fixture-technical-layer', catalogSnapshotVersion: version,
      layersPerParentPiece: 1, widthMeters: '0.04', widthDisplayUnit: 'cm', targetSides: ['front'],
      source: { kind: 'new-material', catalogItemId: 'fixture-technical-stone', catalogSnapshotVersion: version,
        sourceRows: [{ sourceRowId: 'layer-source', lengthMeters: '1', widthMeters: '0.1', quantity: 1 }] },
      sawKerfEnabled: false, calibrationEnabled: false }],
  }, catalog);
  assert.ok(preview.ok);
  const layer = preview.value.dependents[0];
  assert.equal(layer.kind, 'layer');
  assert.ok(layer.calculation.ok);
  const html = renderToStaticMarkup(<CanonicalStairLayerSummary technical={{
    inputRevision: 10, layerConfigurationId: 'technical-layer', calculation: layer.calculation, calculating: false,
  }} />);
  assert.match(html, /جلو ۲ × ۱m/);
  assert.match(html, /۲ مجموعه/);
  assert.doesNotMatch(html, /هزینه برش|>جمع</);
  const stale = renderToStaticMarkup(<CanonicalStairLayerSummary technical={{
    inputRevision: 11, layerConfigurationId: 'technical-layer', calculation: layer.calculation, calculating: false,
  }} />);
  assert.doesNotMatch(stale, /جلو ۲ × ۱m/);
});

test('technical configuration previews the exact revision without dropping unfinished text or producing saved refs', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 12,
    rows: [{ productRowId: 'prepared-preview', catalogItemId: catalog.products[0].catalogItemId,
      catalogSnapshotVersion: catalog.products[0].catalogSnapshotVersion, family: 'prepared',
      configuration: { kind: 'cubic', unit: 'count', quantity: '3' } }],
    editingValues: [{ entityId: 'prepared-preview', field: 'quantity', text: '3.' }],
  });
  const original = JSON.stringify(draft);
  const html = renderToStaticMarkup(<TechnicalProductConfiguration draft={draft} catalog={catalog}>
    {preview => {
      assert.ok(preview.ok);
      assert.equal(preview.value.inputRevision, 12);
      assert.equal(preview.value.conflicts[0].code, 'editing-value-pending');
      assert.doesNotMatch(JSON.stringify(preview), /configurationRef|graphHash|rateToman/);
      return <p>{draft.editingValues![0].text}</p>;
    }}
  </TechnicalProductConfiguration>);
  assert.match(html, /3\./);
  assert.equal(JSON.stringify(draft), original);
});

test('rate-free operation controls show canonical quantities and retain a valid sibling beside an edge conflict', () => {
  const group = parseStableIdentity('operation-group', 'technical-group');
  const input: ProductOperationsTechnicalInput = {
    inputRevision: 7, productRowId: parseStableIdentity('product-row', 'technical-row'),
    lengthMeters: parseCanonicalDecimal('1.18'), widthMeters: parseCanonicalDecimal('0.35'), quantity: 32,
    groups: [{ operationGroupId: group, scope: parseCanonicalDecimal('32') }],
    tools: [
      { toolSelectionId: parseStableIdentity('tool-selection', 'valid-tool'), operationGroupId: group,
        catalogItemId: 'tool', catalogSnapshotVersion: 'v1', name: 'نیم لول', unit: 'meter', edges: ['front'] },
      { toolSelectionId: parseStableIdentity('tool-selection', 'missing-edge'), operationGroupId: group,
        catalogItemId: 'tool', catalogSnapshotVersion: 'v1', name: 'بدون لبه', unit: 'meter', edges: [] },
    ], finishings: [],
  };
  const html = renderToStaticMarkup(<OperationCollectionsSection input={input} onChange={() => undefined}
    loadTools={async () => []} loadFinishings={async () => []} />);
  assert.match(html, /37\.76/);
  assert.match(html, /حداقل یک لبه را انتخاب کنید/);
  assert.match(html, /تغییر مقدار/);
  assert.doesNotMatch(html, /نرخ ثبت نشده|نرخ در موجودی/);
});

test('Partner reuses the prepared form with geometry and unit choices but no internal price control or amount', () => {
  const product = { id: 'prepared-330', namePersian: 'کیوبیک', basePrice: 987654321 } as Product;
  const form = <PreparedProductSection product={product} config={{ preparedKind: 'cubic', preparedUnit: 'count', preparedQuantity: 2 }} onChange={() => undefined} catalogFactLine="کیوبیک" />;
  const internal = renderToStaticMarkup(form);
  assert.match(internal, /قیمت واحد/);
  const partner = renderToStaticMarkup(<TechnicalProductConfiguration>{form}</TechnicalProductConfiguration>);
  assert.match(partner, /مقدار/);
  assert.match(partner, /واحد/);
  assert.doesNotMatch(partner, /قیمت واحد|خلاصه محاسبه|987654321|۹۸۷/);
});

test('Partner product configuration includes one compact customer unit-price field without a Sabalan purchase price', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 1,
    rows: [{ productRowId: 'retail-ui-row', catalogItemId: catalog.products[0].catalogItemId,
      catalogSnapshotVersion: catalog.products[0].catalogSnapshotVersion, family: 'prepared',
      retailUnitPrice: { amount: '1250000', currency: 'IRT' },
      configuration: { kind: 'readyPiece', unit: 'squareMeter', quantity: '2' } }],
  });
  const html = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={draft} products={catalog.products}
    operations={catalog.operations} onChange={() => undefined} />);
  assert.match(html, /کاتالوگ محصولات/);
  assert.match(html, /جستجوی محصول/);
  assert.match(html, /همه/);
  assert.match(html, /طولی/);
  assert.doesNotMatch(html, /سنگ حجمی|کوپ/);
  assert.match(html, /قیمت واحد \(تومان\)/);
  assert.match(html, /۱,۲۵۰,۰۰۰/);
  assert.doesNotMatch(html, /قیمت خرید شما از سبلان/);
});

test('Partner selected product shows its own physical count beside dimensions', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const product = catalog.products.find(item => item.families.includes('longitudinal'))!;
  const draft = buildPartnerProductionTechnicalDraft({ family: 'longitudinal', product, quantity: '10',
    lengthMeters: '2', widthMeters: '0.35', sourceLengthMeters: '3', sourceWidthMeters: '1',
    products: catalog.products, operationsCatalog: catalog.operations, includeRemainder: false,
  }, kind => `count-${kind}`);
  const html = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={draft} products={catalog.products}
    operations={catalog.operations} onChange={() => undefined} />);
  assert.match(html, /۲ متر × ۰٫۳۵ متر[\s\S]*تعداد: ۱۰ عدد/);
});

test('Partner remainder children use the ordinary Sales nested inventory and contract-row interaction', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const product = catalog.products.find(item => item.families.includes('longitudinal'))!;
  let sequence = 0;
  const draft = buildPartnerProductionTechnicalDraft({ family: 'longitudinal', product, quantity: '2',
    lengthMeters: '1', widthMeters: '0.1', sourceLengthMeters: '2', sourceWidthMeters: '1',
    products: catalog.products, operationsCatalog: catalog.operations, includeRemainder: true,
  }, kind => `partner-child-${kind}-${++sequence}`);
  const inventoryHtml = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={{ ...draft, dependents: [] }} products={catalog.products}
    operations={catalog.operations} onChange={() => undefined} />);
  const html = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={draft} products={catalog.products}
    operations={catalog.operations} onChange={() => undefined} />);
  assert.match(inventoryHtml, /باقی‌مانده —/);
  assert.match(inventoryHtml, /تعداد استفاده/);
  assert.match(inventoryHtml, />استفاده</);
  assert.match(html, /فرزند باقی‌مانده/);
  assert.match(html, />ویرایش<[\s\S]*>تکثیر<[\s\S]*>حذف</);
  assert.doesNotMatch(html, /افزودن فرزند|فرزندی تعریف نشده است/);
});

test('Partner layer and operation forms retain source, edge, and processing choices without catalog rates', () => {
  const group = parseStableIdentity('operation-group', 'partner-330-group');
  const html = renderToStaticMarkup(<TechnicalProductConfiguration>
    <StairLayerDraftRow draft={{ draftId: 'layer-330', layerTitle: 'دوبل', layerUnit: 'set', layerRateToman: '987654321', layersPerParentPiece: '2', width: '4', widthUnit: 'cm', targetSides: ['front'], source: 'contract-remainder', sourceLabel: 'باقی‌مانده منبع', description: '' }} parentQuantity={10} onChange={() => undefined} onRemove={() => undefined} />
    <OperationCollectionsSection input={{ policyVersion: 'operations-v1', pricingPolicyVersion: 'pricing-v1', roundingPolicyVersion: 'half-up-v1', productRowId: parseStableIdentity('product-row', 'partner-330-row'), lengthMeters: parseCanonicalDecimal('1'), widthMeters: parseCanonicalDecimal('0.4'), quantity: 2,
      groups: [{ operationGroupId: group, scope: parseCanonicalDecimal('2') }],
      tools: [{ toolSelectionId: parseStableIdentity('tool-selection', 'partner-330-tool'), operationGroupId: group, catalogItemId: 'tool-330', catalogSnapshotVersion: 'v1', name: 'نیم لول', unit: 'meter', edges: ['front'] }],
      finishings: [{ finishingSelectionId: parseStableIdentity('finishing-selection', 'partner-330-finishing'), operationGroupId: group, catalogItemId: 'finishing-330', catalogSnapshotVersion: 'v1', name: 'ساب سطح', unit: 'squareMeter', incompatibleCatalogItemIds: [] }],
    }} onChange={() => undefined} loadTools={async () => []} loadFinishings={async () => []} />
  </TechnicalProductConfiguration>);
  assert.match(html, /تعداد لایه برای هر پله/);
  const frontButton = html.match(/<button\b[^>]*>جلو<\/button>/)?.[0] ?? '';
  const backButton = html.match(/<button\b[^>]*>عقب<\/button>/)?.[0] ?? '';
  assert.match(frontButton, /aria-pressed="true"/);
  assert.match(frontButton, /sds-tone-primary sds-action-solid/);
  assert.match(backButton, /aria-pressed="false"/);
  assert.match(backButton, /sds-tone-neutral sds-action-outline/);
  assert.match(html, /نیم لول/);
  assert.match(html, /ساب سطح/);
  assert.doesNotMatch(html, /قیمت نوع لایه|نرخ ثبت نشده|نرخ در موجودی|987654321/);
});

test('Partner longitudinal configuration keeps physical cutting choices without rate or policy inputs', () => {
  const input = createNewLongitudinalProductInput({
    calculationPolicyVersion: 'calculation-v1', packingPolicyVersion: 'packing-v1', pricingPolicyVersion: 'pricing-v1', roundingPolicyVersion: 'rounding-v1',
    sourceBatchId: parseStableIdentity('source-batch', 'partner-330-source'), motherWidthMeters: parseCanonicalDecimal('0.4'), defaultMandatoryPercentage: parseCanonicalDecimal('25'), sawKerfMeters: parseCanonicalDecimal('0.003'),
  });
  const html = renderToStaticMarkup(<TechnicalProductConfiguration><LongitudinalProductSection input={input} onChange={() => undefined} /></TechnicalProductConfiguration>);
  assert.match(html, /خوراک اره/);
  assert.match(html, /برش کالیبر/);
  assert.doesNotMatch(html, /فی هر مترمربع|درصد حکمی|نرخ برش طولی در کاتالوگ/);
});

test('longitudinal technical form derives real packing and area without private pricing inputs', () => {
  const decimal = parseCanonicalDecimal;
  const input: LongitudinalTechnicalInput = {
    inputRevision: 8, sourceBatchId: parseStableIdentity('source-batch', 'longitudinal-technical'),
    motherWidthMeters: decimal('0.4'), lengthMeters: decimal('1'), widthMeters: decimal('0.1'), quantity: 8,
    lastManualField: 'length', lastManualDimension: 'length', lengthDisplayUnit: 'm', widthDisplayUnit: 'cm',
    sawKerfEnabled: false, sawKerfMeters: decimal('0'), calibrationEnabled: false, calibrationSelection: 'manual',
  };
  const html = renderToStaticMarkup(<LongitudinalProductSection input={input} onChange={() => undefined} />);
  assert.match(html, /value="0\.8"/);
  assert.match(html, /8 × 1m × 10cm/);
  assert.doesNotMatch(html, /فی هر مترمربع|درصد حکمی|قیمت را وارد کنید/);
});

test('Partner slab form retains source and kerf editing but hides internal material and cut rates', () => {
  const input = createEmptySlabDraft({
    calculationPolicyVersion: 'calculation-v1', packingPolicyVersion: 'packing-v1', pricingPolicyVersion: 'pricing-v1', roundingPolicyVersion: 'rounding-v1',
    sourceBatchId: parseStableIdentity('source-batch', 'partner-330-slab'), kerfMeters: parseCanonicalDecimal('0.003'),
  });
  const html = renderToStaticMarkup(<TechnicalProductConfiguration><SlabProductSection input={input} onChange={() => undefined} /></TechnicalProductConfiguration>);
  assert.match(html, /افزودن منبع/);
  assert.match(html, /خوراک اره/);
  assert.doesNotMatch(html, /فی سنگ مادر|نرخ برش|روش محاسبه برش/);
});

test('slab technical form shows actual consumed and unused sources without priced calculation', () => {
  const decimal = parseCanonicalDecimal;
  const input: SlabTechnicalInput = {
    inputRevision: 9, sourceBatchId: parseStableIdentity('source-batch', 'slab-technical'),
    lengthMeters: decimal('1'), widthMeters: decimal('1'), quantity: 2,
    lengthDisplayUnit: 'm', widthDisplayUnit: 'm', kerfMeters: decimal('0'), verticalCutSides: [],
    sourceRows: [{ sourceRowId: parseStableIdentity('slab-source-row', 'source-one'),
      lengthMeters: decimal('2'), widthMeters: decimal('1'), quantity: 2, lengthDisplayUnit: 'm', widthDisplayUnit: 'm' }],
  };
  const html = renderToStaticMarkup(<SlabProductSection input={input} onChange={() => undefined} />);
  assert.match(html, /2 × 1m × 1m/);
  assert.match(html, /1 اسلب کامل/);
  assert.doesNotMatch(html, /فی سنگ مادر|روش محاسبه برش|نرخ برش/);
});

test('Partner stair parts retain dimension/copy controls without the internal base rate', () => {
  const html = renderToStaticMarkup(<TechnicalProductConfiguration><StairPartSubsection
    draft={{ part: 'riser', contractualTitle: 'خیز', length: '1', lengthUnit: 'm', crossDimension: '18', crossDimensionUnit: 'cm', quantity: '12', baseRateToman: '987654321', description: '' }}
    onChange={() => undefined} showCopyFromTread onCopyFromTread={() => undefined}
  /></TechnicalProductConfiguration>);
  assert.match(html, /کپی از کف پله/);
  assert.match(html, /ارتفاع/);
  assert.doesNotMatch(html, /فی خیز|987654321/);
});


test('layer tools and finishings remain editable before its material preview succeeds', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const version = catalog.products[0].catalogSnapshotVersion;
  const draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 10,
    rows: [{ productRowId: 'layer-parent', catalogItemId: 'fixture-technical-stone', catalogSnapshotVersion: version,
      family: 'stair', configuration: { stairSystemId: 'stairs', part: 'tread', sourceBatchId: 'parent-stock',
        lengthMeters: '1', crossDimensionMeters: '0.3', quantity: 2, lengthDisplayUnit: 'm', crossDimensionDisplayUnit: 'cm',
        sawKerfEnabled: false, calibrationEnabled: false, calibrationSelection: 'manual' } }],
    dependents: [{ kind: 'layer', creationOrder: 0, layerConfigurationId: 'technical-layer', parentProductRowId: 'layer-parent',
      sourceBatchId: 'layer-stock', catalogItemId: 'fixture-technical-layer', catalogSnapshotVersion: version,
      layersPerParentPiece: 1, widthMeters: '0.04', widthDisplayUnit: 'cm', targetSides: ['front', 'left'],
      sawKerfEnabled: false, calibrationEnabled: false }],
  });
  const preview = previewPartnerTechnicalDraft(draft, catalog);
  assert.ok(preview.ok);
  assert.equal(preview.value.dependents[0].calculation.ok, false);
  const html = renderToStaticMarkup(<PartnerStairLayerEditor parentProductRowId="layer-parent" draft={draft}
    products={catalog.products} operations={catalog.operations} previewRows={preview.value.rows}
    previewDependents={preview.value.dependents} inventory={preview.value.inventory} onChange={() => undefined} />);
  assert.equal((html.match(/افزودن ابزار/g) ?? []).length, 1);
  assert.equal((html.match(/افزودن پرداخت/g) ?? []).length, 1);
  assert.match(html, /سمت جلو/);
  assert.match(html, /aria-label="اعمال روی"/);
  assert.match(html, />چپ</);
});

test('adding a tool to a stair layer keeps its generated group independent of the parent and other sides', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const version = catalog.products[0].catalogSnapshotVersion;
  const tool = catalog.operations.find(item => item.kind === 'TOOL')!;
  const empty = { groups: [], tools: [], finishings: [] };
  const draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 10,
    rows: [{ productRowId: 'layer-parent', catalogItemId: 'fixture-technical-stone', catalogSnapshotVersion: version,
      family: 'stair', operations: empty, configuration: { stairSystemId: 'stairs', part: 'tread', sourceBatchId: 'parent-stock',
        lengthMeters: '1', crossDimensionMeters: '0.3', quantity: 2, lengthDisplayUnit: 'm', crossDimensionDisplayUnit: 'cm',
        sawKerfEnabled: false, calibrationEnabled: false, calibrationSelection: 'manual' } }],
    dependents: [{ kind: 'layer', creationOrder: 0, layerConfigurationId: 'technical-layer', parentProductRowId: 'layer-parent',
      sourceBatchId: 'layer-stock', catalogItemId: 'fixture-technical-layer', catalogSnapshotVersion: version,
      layersPerParentPiece: 1, widthMeters: '0.04', widthDisplayUnit: 'cm', targetSides: ['front', 'back'],
      source: { kind: 'new-material', catalogItemId: 'fixture-technical-stone', catalogSnapshotVersion: version,
        sourceRows: [{ sourceRowId: 'layer-source', lengthMeters: '1', widthMeters: '0.1', quantity: 2 }] },
      sawKerfEnabled: false, calibrationEnabled: false }],
  });
  const sideOperations = (['front', 'back'] as const).map(side => {
    const operationCollectionId = `technical-layer:operations:${side}`;
    const input = createPartnerTechnicalOperationInput({ inputRevision: 10, productRowId: 'layer-parent',
      calculation: { lengthMeters: '1', widthMeters: '0.04', quantity: 2 }, catalog: catalog.operations,
      intent: empty, operationScopeId: operationCollectionId });
    const calculation = calculateProductOperationsTechnical(input);
    assert.ok(calculation.ok);
    const group = calculation.result.groups.find(item => item.automaticNoOperations)!;
    assert.ok(group);
    assert.notEqual(String(group.operationGroupId), 'layer-parent:no-operations');
    return { side, operationCollectionId, scopeIntent: 'side', operations: {
      groups: [{ operationGroupId: String(group.operationGroupId), scope: '2' }],
      tools: [{ operationGroupId: String(group.operationGroupId), toolSelectionId: `layer-tool:${side}`,
        catalogItemId: tool.catalogItemId, catalogSnapshotVersion: tool.catalogSnapshotVersion, edges: ['front'] }], finishings: [],
    } };
  });
  const result = previewPartnerTechnicalDraft(PartnerTechnicalDraftSchema.parse({ ...draft,
    dependents: draft.dependents?.map(item => ({ ...item, sideOperations })) }), catalog);
  assert.ok(result.ok, JSON.stringify(result));
});


test('Partner slab modal adapts persisted geometry without sending the kerf flag to the strict calculator', () => {
  for (const sawKerfEnabled of [false, true]) {
    const input = partnerSlabTechnicalInput({ sourceBatchId: 'source-batch:partner-slab',
      lengthMeters: '1', widthMeters: '1', quantity: 50, lastManualField: 'length',
      lastManualDimension: 'length', lengthDisplayUnit: 'm', widthDisplayUnit: 'm', verticalCutSides: [],
      sourceRows: [{ sourceRowId: 'slab-source-row:partner-slab', lengthMeters: '1', widthMeters: '1',
        quantity: 50, lengthDisplayUnit: 'm', widthDisplayUnit: 'm' }], sawKerfEnabled,
    }, 1, '0.003');
    assert.equal('sawKerfEnabled' in input, false);
    assert.equal(input.kerfMeters, sawKerfEnabled ? '0.003' : '0');
    const result = calculateSlabTechnical(input);
    assert.equal(result.ok, true, JSON.stringify(result));
    const html = renderToStaticMarkup(<SlabProductSection input={input}
      sawKerfMeters={parseCanonicalDecimal('0.003')} showValidation onChange={() => undefined} />);
    assert.doesNotMatch(html, /اطلاعات فنی اسلب قابل خواندن نیست/);
  }
});


test('cart summary uses derived area and customer material basis for each family', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  for (const family of ['longitudinal', 'stair', 'slab', 'prepared'] as const) {
    const product = catalog.products.find(item => item.families.includes(family))!;
    const draft = buildPartnerProductionTechnicalDraft({ family, product, quantity: '2',
      lengthMeters: '1', widthMeters: family === 'slab' ? '1' : '0.1', sourceLengthMeters: '2', sourceWidthMeters: '2',
      products: catalog.products, operationsCatalog: catalog.operations, includeRemainder: false }, kind => `${family}-${kind}`);
    draft.rows[0].retailUnitPrice = { amount: '100', currency: 'IRT' };
    const preview = previewPartnerTechnicalDraft(draft, catalog);
    const summary = partnerProductCartSummary(draft, preview);
    assert.ok(summary, family);
    assert.ok(summary.area !== null);
    if (family === 'longitudinal') { assert.equal(summary.area, '0.2'); assert.equal(summary.materialTotal, '40'); }
    if (family === 'stair') assert.equal(summary.materialTotal, '80');
    if (family === 'prepared') assert.equal(summary.materialTotal, '200');
    if (family === 'slab' && preview.ok) {
      const calculation = preview.value.rows[0].calculation;
      assert.ok(calculation.ok);
      if (calculation.ok && 'finishedAreaSquareMeters' in calculation.result)
        assert.equal(summary.materialTotal, String(Number(calculation.result.materialAreaSquareMeters) * 100));
    }
    assert.equal(partnerProductCartSummary({ ...draft, inputRevision: draft.inputRevision + 1 }, preview), null);
  }
  assert.equal(partnerPriceLineTotal([{ quantity: '0.1', rate: { amount: '9007199254740993.02', currency: 'IRT' } }], 'IRT'), '900719925474099.302');
});

test('legacy wizard checkpoints recover product names and child links from exact technical identities', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const product = catalog.products.find(item => item.families.includes('longitudinal'))!;
  let sequence = 0;
  const draft = buildPartnerProductionTechnicalDraft({ family: 'longitudinal', product, quantity: '2',
    lengthMeters: '1', widthMeters: '0.1', sourceLengthMeters: '2', sourceWidthMeters: '1',
    products: catalog.products, operationsCatalog: catalog.operations, includeRemainder: true }, kind => `legacy-${kind}-${sequence++}`);
  const child = draft.dependents?.find(item => item.kind === 'remainder');
  assert.ok(child && child.kind === 'remainder');
  const fixture = createWizardFixtures();
  const rows = defaultPartnerRetailRows([draft.rows[0].productRowId, child.productRowId].map(productRowId => ({
    productRowId, quantity: '1', unit: 'meter', inquiryRow: fixture.inquiry.rows[0], retailUnitPrice: { amount: '0', currency: 'IRT' as const } })));
  const presented = presentPartnerRetailRows(rows, draft, catalog.products);
  assert.equal(presented[0].inquiryRow.description, product.name);
  assert.equal(presented[1].parentProductRowId, draft.rows[0].productRowId);
  assert.deepEqual(presented[1].retailUnitPrice, rows[1].retailUnitPrice);
});


test('cart header displays only the canonical final payable including services and discount', () => {
  const catalog = createPartnerTechnicalCatalogFixtures();
  const draft = PartnerTechnicalDraftSchema.parse({ schemaVersion: 1, inputRevision: 1, rows: [] });
  const html = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={draft} products={catalog.products}
    operations={catalog.operations} finalTotal={{ amount: '887125000', currency: 'IRT' }} onChange={() => undefined} />);
  assert.match(html, /جمع کل نهایی:.*۸۸۷,۱۲۵,۰۰۰ تومان/);
  assert.doesNotMatch(html, /جمع قیمت پایهٔ سنگ/);
  const pending = renderToStaticMarkup(<PartnerTechnicalDraftEditor draft={draft} products={catalog.products}
    operations={catalog.operations} finalTotalStatus="در حال محاسبه" onChange={() => undefined} />);
  assert.match(pending, /جمع کل نهایی:.*در حال محاسبه/);
  assert.doesNotMatch(pending, /۸۸۷,۱۲۵,۰۰۰/);
});
