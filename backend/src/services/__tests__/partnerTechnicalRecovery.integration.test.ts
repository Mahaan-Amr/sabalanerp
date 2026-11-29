import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient, type Prisma } from '@prisma/client';
import { canonicalHash, partnerError, type PartnerTechnicalCheckpoint, type PartnerTechnicalRecoveryAccess } from '@sabalanerp/partner-sales-contracts';
import { createPartnerTechnicalRecoveryService } from '../partnerSales/cases/technicalRecovery';
import { createPartnerTechnicalSaveService, createPrismaPartnerTechnicalSaveService } from '../partnerSales/cases/technicalSave';
import { createPartnerTechnicalCatalogFixtures } from '@sabalanerp/partner-sales-contracts/testing';
import { createPartnerTechnicalRecoveryAuthority } from '../partnerSales/authorization/technicalRecovery';
import { createPartnerTechnicalEvidenceResolver } from '../partnerSales/cases/technicalEvidence';
import { compilePartnerTechnicalGraph } from '../partnerSales/cases/technicalGraph';
import { createSavedTechnicalConfigurationResolver, resolveSavedTechnicalConfiguration } from '../partnerSales/inquiries/adapters';
import { createPartnerLifecycleDatabase } from './partnerCaseLifecycleDatabase';

function localDatabaseUrl(): string {
  const value = process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL;
  if (!value) throw new Error('Explicit existing local recovery test database required');
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', 'postgres'].includes(url.hostname) || url.pathname !== '/sabalanerp') {
    throw new Error('Non-local recovery test database refused');
  }
  url.searchParams.set('connection_limit', '2');
  url.searchParams.set('pool_timeout', '10');
  return url.toString();
}

async function fixture(run: (tx: Prisma.TransactionClient, actorId: string, access: PartnerTechnicalRecoveryAccess) => Promise<void>) {
  const database = new PrismaClient({ datasources: { db: { url: localDatabaseUrl() } } });
  const rollback = new Error('successful test rollback');
  try {
    await database.$transaction(async tx => {
      const actorId = `technical-recovery-${randomUUID()}`;
      const access: PartnerTechnicalRecoveryAccess = { schemaVersion: 1, recoveryId: actorId,
        browserSessionId: 'test-browser', leaseToken: randomUUID(), baseRevision: 0 };
      await tx.salesContractEditSession.create({ data: { draftId: actorId, ownerUserId: actorId,
        browserSessionId: access.browserSessionId, leaseToken: access.leaseToken, schemaVersion: 2,
        baseRevision: 0, purpose: 'PARTNER_TECHNICAL' } });
      await run(tx, actorId, access);
      // Command receipts are append-only. Roll back all fixture writes instead
      // of deleting evidence, disabling triggers or creating another database.
      throw rollback;
    }, { timeout: 20_000 });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally { await database.$disconnect(); }
}

test('incomplete technical input is durably acknowledged and can be read by a new service instance without issuing configuration refs', async () => {
  await fixture(async (tx, actorId, access) => {
    const dependencies = { actorId, transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }) };
    const service = createPartnerTechnicalRecoveryService(dependencies);
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'save-1',
      draft: { schemaVersion: 1, inputRevision: 4, rows: [],
        editingValues: [{ entityId: 'new-row', field: 'quantity', text: '۲٫' }] } };
    const saved = await service.checkpoint(command);
    if (!saved.ok) throw new Error(saved.error.code);
    assert.equal(saved.value.recoveryRevision, 1);
    assert.equal(saved.value.inputRevision, 4);
    assert.equal(saved.value.replayed, false);
    assert.equal('configurationRef' in saved.value, false);
    const loaded = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    if (!loaded.ok) throw new Error(loaded.error.code);
    assert.equal(loaded.value.recoveryRevision, 1);
    assert.deepEqual(loaded.value.draft, command.draft);
  });
});

test('real pre-Case authority binds creator-private recovery to the current Partner lifecycle without an allow-all fixture', async () => {
  await fixture(async (tx, actorId, access) => {
    await tx.user.create({ data: { id: actorId, username: actorId, email: `${actorId}@example.invalid`,
      password: 'not-a-login', firstName: 'Fixture', lastName: 'Technical authority' } });
    await tx.partnerProfile.create({ data: { id: actorId, userId: actorId, state: 'ACTIVE' } });
    await tx.partnerReleaseCohort.create({ data: { id: actorId, name: actorId, activationEnabled: true,
      enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: {
      cohortId: actorId, enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerCohortMembership.create({ data: { id: actorId, profileId: actorId, cohortId: actorId,
      actorId, eligibilityEvidence: { fixture: true } } });
    const dependencies = { actorId, transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: createPartnerTechnicalRecoveryAuthority({ actorId, correlationId: 'technical-authority-test' }) };
    const service = createPartnerTechnicalRecoveryService(dependencies);
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'current-profile',
      draft: { schemaVersion: 1, inputRevision: 1, rows: [], editingValues: [{ entityId: 'draft-row', field: 'quantity', text: '۲٫' }] } };
    assert.equal((await service.checkpoint(command)).ok, true);
    await tx.partnerProfile.update({ where: { id: actorId }, data: { state: 'SUSPENDED', revision: { increment: 1 } } });
    const loaded = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    assert.equal(loaded.ok, true, 'suspension keeps creator-private read access');
    if (loaded.ok) assert.deepEqual(loaded.value.draft, command.draft);
    const denied = await service.checkpoint(command);
    assert.equal(denied.ok ? null : denied.error.code, 'PARTNER_NOT_ACTIVE', 'even a receipt replay reauthorizes current mutation rights');
    await tx.partnerProfile.update({ where: { id: actorId }, data: { state: 'TERMINATED', revision: { increment: 1 } } });
    assert.equal((await service.read(access)).ok, true, 'terminated creators retain private recovery read access');
    assert.equal((await service.checkpoint(command)).ok, false, 'termination still blocks writes');
  });
});

test('pre-Case technical authority rejects internal ADMIN, pending identity, foreign recovery ids and inactive creators', async () => {
  await fixture(async (tx, actorId, access) => {
    await tx.user.create({ data: { id: actorId, username: actorId, email: `${actorId}@example.invalid`, password: 'not-a-login',
      firstName: 'Fixture', lastName: 'Technical denial', role: 'ADMIN' } });
    const authorize = createPartnerTechnicalRecoveryAuthority({ actorId, correlationId: 'technical-denial-test' });
    const request = { actorId, recoveryId: access.recoveryId, operation: 'SAVE' as const };
    assert.equal((await authorize(tx, request)).ok, false, 'internal ADMIN cannot author Partner technical input');
    await tx.partnerProfile.create({ data: { id: actorId, userId: actorId, state: 'PENDING' } });
    assert.equal((await authorize(tx, request)).ok, false, 'pending identity is onboarding-only');
    await tx.partnerProfile.update({ where: { id: actorId }, data: { state: 'ACTIVE', revision: { increment: 1 } } });
    assert.equal((await authorize(tx, request)).ok, false, 'active identity outside a release cohort cannot write');
    assert.equal((await authorize(tx, { ...request, operation: 'READ' })).ok, false,
      'active identity outside a release cohort cannot read the mounted technical surface');
    await tx.partnerReleaseCohort.create({ data: { id: actorId, name: actorId, activationEnabled: true,
      enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: {
      cohortId: actorId, enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerCohortMembership.create({ data: { id: actorId, profileId: actorId, cohortId: actorId,
      actorId, eligibilityEvidence: { fixture: true } } });
    assert.equal((await authorize(tx, request)).ok, true, 'own active Partner bundle, even with a stray legacy role');
    assert.equal((await authorize(tx, { ...request, actorId: 'forged-actor' })).ok, false);
    await tx.salesContractEditSession.create({ data: { draftId: `foreign-${actorId}`, ownerUserId: 'another-creator',
      browserSessionId: 'other-browser', leaseToken: randomUUID(), schemaVersion: 2, baseRevision: 0 } });
    const foreign = await authorize(tx, { ...request, recoveryId: `foreign-${actorId}` });
    assert.deepEqual(foreign, await authorize(tx, { ...request, recoveryId: `missing-${actorId}` }));
    await tx.user.update({ where: { id: actorId }, data: { isActive: false } });
    assert.equal((await authorize(tx, request)).ok, false);
  });
});

test('real database policy and private catalog evidence produce a validated safe reference without exposing rates', async () => {
  await fixture(async (tx, actorId, access) => {
    await tx.user.create({ data: { id: actorId, username: actorId, email: `${actorId}@example.invalid`,
      password: 'not-a-login', firstName: 'Fixture', lastName: 'Technical evidence' } });
    await tx.partnerProfile.create({ data: { id: actorId, userId: actorId, state: 'ACTIVE',
      commercialAccount: { create: { id: actorId } } } });
    await tx.partnerReleaseCohort.create({ data: { id: actorId, name: actorId, activationEnabled: true,
      enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: {
      cohortId: actorId, enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerCohortMembership.create({ data: { id: actorId, profileId: actorId, cohortId: actorId,
      actorId, eligibilityEvidence: { fixture: true } } });
    const product = await tx.product.create({ data: { id: actorId, code: actorId, name: actorId, namePersian: 'سنگ تست فنی',
      cuttingDimensionCode: 'technical', cuttingDimensionName: 'technical', cuttingDimensionNamePersian: 'فنی',
      stoneTypeCode: 'technical', stoneTypeName: 'technical', stoneTypeNamePersian: 'تراورتن', widthCode: '40',
      widthValue: '40', widthName: '40', motherLengthValue: '2', thicknessCode: '2', thicknessValue: '2', thicknessName: '2',
      mineCode: 'technical', mineName: 'technical', mineNamePersian: 'معدن تست', finishCode: 'technical', finishName: 'technical',
      finishNamePersian: 'سابیده', colorCode: 'technical', colorName: 'technical', colorNamePersian: 'کرم', qualityCode: 'technical',
      qualityName: 'technical', qualityNamePersian: 'درجه یک', basePrice: '12000000', images: [] } });
    const terms = { schemaVersion: 1, purpose: 'PARTNER_TECHNICAL_PRICING',
      calculationPolicy: { calculation: 'calculation-v1', packing: 'packing-v1', pricing: 'pricing-v1', rounding: 'rounding-v2' },
      mandatoryPercentage: '20', mandatoryEnabled: true, slabCuttingPricingMethod: 'lineBased', sawKerfMeters: '0.005',
      materialRateScale: '0.1', currency: 'IRT', rates: { longitudinalCutRateToman: '1200', crossCutRateToman: '1400',
        calibrationCutRateToman: '900', verticalCutRateToman: '1600', squareMeterCutRateToman: '4500' } };
    const effectiveDate = new Date('2026-08-29T00:00:00.000Z');
    const integrityHash = await canonicalHash({ accountId: actorId, version: 1, effectiveDate: '2026-08-29', terms,
      actorId, reason: 'سیاست فنی تست تراکنشی' });
    await tx.partnerCommercialTerms.create({ data: { id: actorId, accountId: actorId, version: 1, effectiveDate,
      terms, integrityHash, actorId, reason: 'سیاست فنی تست تراکنشی' } });
    const dependencies = { actorId, transaction: <T>(run: (database: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: createPartnerTechnicalRecoveryAuthority({ actorId, correlationId: 'real-technical-evidence' }),
      resolveEvidence: createPartnerTechnicalEvidenceResolver() };
    const result = await createPartnerTechnicalSaveService(dependencies).save({ ...access, expectedRecoveryRevision: 0,
      idempotencyKey: 'real-evidence', draft: { schemaVersion: 1, inputRevision: 1, rows: [{ productRowId: 'prepared-row',
        catalogItemId: product.id, catalogSnapshotVersion: product.updatedAt.toISOString(), family: 'prepared',
        configuration: { kind: 'readyPiece', unit: 'count', quantity: '2' } }] } });
    if (!result.ok) throw new Error(result.error.code);
    assert.equal(result.value.rows[0].quantity, '2');
    assert.equal(JSON.stringify(result.value).includes('1200000'), false);
    assert.equal(JSON.stringify(result.value).includes('mandatoryPercentage'), false);
    const returned = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    if (!returned.ok) throw new Error(returned.error.code);
    assert.equal(returned.value.retainedCatalog?.products[0]?.catalogItemId, product.id);
    assert.deepEqual(returned.value.retainedCatalog?.products[0]?.suggestedRetailUnitPrice,
      { amount: '1200000', currency: 'IRT' });
    assert.equal(JSON.stringify(returned.value.retainedCatalog).includes('mandatoryPercentage'), false);
    const inquiryConfiguration = await resolveSavedTechnicalConfiguration(tx, { actorId,
      reference: result.value.rows[0].configurationRef });
    assert.equal(inquiryConfiguration.ok, true);
    let snapshotReads = 0;
    const snapshotTx = () => new Proxy(tx, { get(target, key) {
      if (key === '$queryRaw') return (...args: Parameters<typeof target.$queryRaw>) => {
        snapshotReads++; return target.$queryRaw(...args);
      };
      return Reflect.get(target, key);
    } });
    const resolver = createSavedTechnicalConfigurationResolver({ history: 'REFERENCED' });
    const firstSnapshot = snapshotTx();
    const reference = result.value.rows[0].configurationRef;
    const repeated = await Promise.all([resolver(firstSnapshot, { actorId, reference }), resolver(firstSnapshot, { actorId, reference })]);
    assert.ok(repeated.every(item => item.ok));
    assert.equal(snapshotReads, 1, 'multiple row resolutions share one verified history read');
    assert.equal((await resolver(snapshotTx(), { actorId, reference })).ok, true);
    assert.equal(snapshotReads, 2, 'another transaction must reread current evidence');
    assert.equal((await resolver(firstSnapshot, { actorId: `foreign-${actorId}`, reference })).ok, false,
      'cached evidence cannot cross the actor boundary');
    if (inquiryConfiguration.ok) {
      assert.equal(inquiryConfiguration.value.description, 'سنگ تست فنی');
      assert.equal(inquiryConfiguration.value.measures?.count, '2');
      assert.equal(inquiryConfiguration.value.mandatoryDefaultPercentage, '20');
      assert.equal(inquiryConfiguration.value.identity.catalogProductId, product.id);
      assert.deepEqual(inquiryConfiguration.value.configuration.filter(item => ['خانواده محصول', 'کد محصول', 'ابعاد کاتالوگی', 'طول', 'عرض'].includes(item.label)), [
        { label: 'خانواده محصول', value: 'آماده' },
        { label: 'کد محصول', value: product.code },
        { label: 'ابعاد کاتالوگی', value: 'فنی' },
        { label: 'طول', value: '2 متر' },
        { label: 'عرض', value: '40 سانتی‌متر' },
      ]);
      assert.deepEqual(inquiryConfiguration.value.configuration.find(item => item.label === 'تعداد'),
        { label: 'تعداد', value: '2 عدد' });
      assert.equal(JSON.stringify(inquiryConfiguration.value).includes('12000000'), false);
      assert.equal(JSON.stringify(inquiryConfiguration.value).includes('mandatoryPercentage'), false);
    }
  });
});

test('a checkpointed longitudinal Partner row with no catalog price saves its entered price on next step', async () => {
  await fixture(async (tx, actorId, access) => {
    await tx.user.create({ data: { id: actorId, username: actorId, email: `${actorId}@example.invalid`,
      password: 'not-a-login', firstName: 'Fixture', lastName: 'Longitudinal evidence' } });
    await tx.partnerProfile.create({ data: { id: actorId, userId: actorId, state: 'ACTIVE',
      commercialAccount: { create: { id: actorId } } } });
    const terms = { schemaVersion: 1, purpose: 'PARTNER_TECHNICAL_PRICING',
      calculationPolicy: { calculation: 'calculation-v1', packing: 'packing-v1', pricing: 'pricing-v1', rounding: 'rounding-v1' },
      mandatoryPercentage: '0', mandatoryEnabled: false, slabCuttingPricingMethod: 'lineBased', sawKerfMeters: '0.003',
      materialRateScale: '1', currency: 'IRT', rates: { longitudinalCutRateToman: '0', crossCutRateToman: '0',
        calibrationCutRateToman: '0', verticalCutRateToman: '0', squareMeterCutRateToman: '0' } };
    const effectiveDate = new Date('2026-01-01T00:00:00.000Z');
    const integrityHash = await canonicalHash({ accountId: actorId, version: 1, effectiveDate: '2026-01-01', terms,
      actorId, reason: 'سیاست بدون برش حکمی' });
    await tx.partnerCommercialTerms.create({ data: { id: `${actorId}-terms`, accountId: actorId, version: 1,
      effectiveDate, terms, integrityHash, actorId, reason: 'سیاست بدون برش حکمی' } });
    const product = await tx.product.create({ data: { id: actorId, code: actorId, name: actorId,
      namePersian: 'سنگ طولی تست فنی', cuttingDimensionCode: 'longitudinal', cuttingDimensionName: 'longitudinal',
      cuttingDimensionNamePersian: 'طولی', stoneTypeCode: 'technical', stoneTypeName: 'technical',
      stoneTypeNamePersian: 'کریستال', widthCode: '35', widthValue: '35', widthName: '35',
      thicknessCode: '3', thicknessValue: '3', thicknessName: '3', mineCode: 'technical', mineName: 'technical',
      mineNamePersian: 'معدن تست', finishCode: 'technical', finishName: 'technical', finishNamePersian: 'صیقلی',
      colorCode: 'technical', colorName: 'technical', colorNamePersian: 'سفید', qualityCode: 'technical',
      qualityName: 'technical', qualityNamePersian: 'درجه یک', basePrice: null, images: [],
      availableInLongitudinalContracts: true } });
    const draft = { schemaVersion: 1 as const, inputRevision: 2, rows: [{
      productRowId: 'product-row:longitudinal-regression', catalogItemId: product.id,
      catalogSnapshotVersion: product.updatedAt.toISOString(), family: 'longitudinal' as const,
      retailUnitPrice: { amount: '2000000', currency: 'IRT' as const },
      configuration: { sourceBatchId: 'source-batch:longitudinal-regression', lengthMeters: '1.25',
        widthMeters: '0.25', quantity: 1, lastManualField: 'quantity' as const,
        lastManualDimension: 'length' as const, lengthDisplayUnit: 'm' as const, widthDisplayUnit: 'm' as const,
        sawKerfEnabled: true, calibrationEnabled: false, calibrationSelection: 'automatic' as const },
    }] };
    const dependencies = { actorId, transaction: <T>(run: (database: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }), resolveEvidence: createPartnerTechnicalEvidenceResolver() };
    const evidence = await dependencies.resolveEvidence(tx, { actorId, recoveryId: access.recoveryId, draft, previous: null });
    if (!evidence.ok) throw new Error(`evidence:${evidence.error.code}`);
    const compiled = compilePartnerTechnicalGraph(draft, evidence.value.context);
    if (!compiled.ok) throw new Error(`compile:${compiled.error.code}`);
    const checkpoint = await createPartnerTechnicalRecoveryService(dependencies).checkpoint({ ...access,
      expectedRecoveryRevision: 0, idempotencyKey: 'longitudinal-checkpoint', draft });
    if (!checkpoint.ok) throw new Error(checkpoint.error.code);
    const result = await createPartnerTechnicalSaveService(dependencies).save({ ...access,
      expectedRecoveryRevision: checkpoint.value.recoveryRevision, idempotencyKey: 'longitudinal-save', draft });
    if (!result.ok) throw new Error(result.error.code);
    assert.deepEqual(result.value.rows.map(row => ({ unit: row.unit, quantity: row.quantity })), [
      { unit: 'squareMeter', quantity: '0.4375' },
    ]);
  });
});

test('retry reads the durable same-intent receipt while changed-key payloads and stale revisions cannot replace newer input', async () => {
  await fixture(async (tx, actorId, access) => {
    const dependencies = { actorId, transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }) };
    const service = createPartnerTechnicalRecoveryService(dependencies);
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'same-key',
      draft: { schemaVersion: 1, inputRevision: 1, rows: [] } };
    const first = await service.checkpoint(command);
    if (!first.ok) throw new Error(first.error.code);
    const reloaded = createPartnerTechnicalRecoveryService(dependencies);
    const replay = await reloaded.checkpoint(command);
    if (!replay.ok) throw new Error(replay.error.code);
    assert.deepEqual(replay.value, { ...first.value, replayed: true });
    const changed = await reloaded.checkpoint({ ...command, draft: { ...command.draft, inputRevision: 2 } });
    if (changed.ok) throw new Error('Changed payload reused a receipt');
    assert.equal(changed.error.code, 'IDEMPOTENCY_CONFLICT');
    const next = await reloaded.checkpoint({ ...command, expectedRecoveryRevision: 1, idempotencyKey: 'next-key',
      draft: { ...command.draft, inputRevision: 3 } });
    if (!next.ok) throw new Error(next.error.code);
    assert.equal(next.value.recoveryRevision, 2);
    const stale = await reloaded.checkpoint({ ...command, idempotencyKey: 'stale-key' });
    if (stale.ok) throw new Error('Stale checkpoint accepted');
    assert.equal(stale.error.code, 'ROW_STALE');
    const lateReplay = await reloaded.checkpoint(command);
    if (!lateReplay.ok) throw new Error(lateReplay.error.code);
    assert.deepEqual(lateReplay.value, { ...first.value, replayed: true });
    const current = await reloaded.read(access);
    if (!current.ok) throw new Error(current.error.code);
    assert.equal(current.value.recoveryRevision, 2);
    assert.equal(current.value.draft?.inputRevision, 3);
  });
});

test('current authority and lease gate every read and receipt replay, and private envelope fields never leave the service', async () => {
  await fixture(async (tx, actorId, access) => {
    let allowed = true;
    const dependencies = { actorId, transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => allowed ? { ok: true as const, value: undefined } : { ok: false as const, error: partnerError('FORBIDDEN') } };
    const service = createPartnerTechnicalRecoveryService(dependencies);
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'auth-key',
      draft: { schemaVersion: 1, inputRevision: 1, rows: [] } };
    const first = await service.checkpoint(command);
    if (!first.ok) throw new Error(first.error.code);
    const record = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: access.recoveryId } });
    await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId },
      data: { recovery: { ...(record.recovery as Prisma.JsonObject), privateEvidence: { rate: 'private-rate' } } } });
    const safe = await service.read(access);
    if (!safe.ok) throw new Error(safe.error.code);
    assert.equal(JSON.stringify(safe).includes('private-rate'), false);
    allowed = false;
    for (const result of [await service.read(access), await service.checkpoint(command)]) {
      if (result.ok) throw new Error('Revoked authority accepted');
      assert.equal(result.error.code, 'FORBIDDEN');
    }
    allowed = true;
    const foreign = await createPartnerTechnicalRecoveryService({ ...dependencies, actorId: 'foreign-user' }).read(access);
    if (foreign.ok) throw new Error('Foreign creator read accepted');
    assert.equal(foreign.error.code, 'NOT_FOUND');
    await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId }, data: { leaseToken: 'replacement-token' } });
    const revoked = await service.checkpoint(command);
    if (revoked.ok) throw new Error('Revoked lease replay accepted');
    assert.equal(revoked.error.code, 'FORBIDDEN');
    const reacquired = await service.checkpoint({ ...command, leaseToken: 'replacement-token' });
    if (!reacquired.ok) throw new Error(reacquired.error.code);
    assert.equal(reacquired.value.replayed, true, 'transport lease metadata does not change command intent');
  });
});

test('a receipt cannot acknowledge a released and recreated draft that no longer contains its saved revision', async () => {
  await fixture(async (tx, actorId, access) => {
    const service = createPartnerTechnicalRecoveryService({ actorId,
      transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }) });
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'old-epoch-key',
      draft: { schemaVersion: 1, inputRevision: 1, rows: [] } };
    assert.equal((await service.checkpoint(command)).ok, true);
    // Simulate the existing release/recreate lifecycle. Immutable receipts stay.
    await tx.salesContractEditSession.delete({ where: { draftId: access.recoveryId } });
    await tx.salesContractEditSession.create({ data: { draftId: access.recoveryId, ownerUserId: actorId,
      browserSessionId: access.browserSessionId, leaseToken: access.leaseToken, schemaVersion: 2,
      baseRevision: 0, purpose: 'PARTNER_TECHNICAL' } });
    const replay = await service.checkpoint(command);
    if (replay.ok) throw new Error('Receipt acknowledged missing durable progress');
    assert.equal(replay.error.code, 'INTEGRITY_CONFLICT');
    const fresh = await service.checkpoint({ ...command, idempotencyKey: 'new-epoch-key' });
    if (!fresh.ok) throw new Error(fresh.error.code);
    const wrongEpoch = await service.checkpoint(command);
    if (wrongEpoch.ok) throw new Error('Old receipt matched a new draft with the same revision number');
    assert.equal(wrongEpoch.error.code, 'INTEGRITY_CONFLICT');
  });
});

test('competing checkpoints from one expected revision accept only one draft and retain the winning input', async () => {
  await fixture(async (tx, actorId, access) => {
    const service = createPartnerTechnicalRecoveryService({ actorId,
      transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }) });
    const outcomes = await Promise.all([11, 12].map(inputRevision => service.checkpoint({ ...access,
      expectedRecoveryRevision: 0, idempotencyKey: `concurrent-${inputRevision}`,
      draft: { schemaVersion: 1, inputRevision, rows: [] } })));
    assert.equal(outcomes.filter(result => result.ok).length, 1);
    const accepted = outcomes.find(result => result.ok);
    if (!accepted?.ok) throw new Error('No checkpoint accepted');
    const current = await service.read(access);
    if (!current.ok) throw new Error(current.error.code);
    assert.equal(current.value.recoveryRevision, 1);
    assert.equal(current.value.draft?.inputRevision, accepted.value.inputRevision);
  });
});

test('expired lease or seven-day recovery blocks read and checkpoint even when a durable receipt exists', async () => {
  await fixture(async (tx, actorId, access) => {
    const service = createPartnerTechnicalRecoveryService({ actorId,
      transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }) });
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'expiry-key',
      draft: { schemaVersion: 1, inputRevision: 1, rows: [] } };
    assert.equal((await service.checkpoint(command)).ok, true);
    await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId }, data: { updatedAt: new Date(Date.now() - 90_000) } });
    const expiredLease = await service.checkpoint(command);
    if (expiredLease.ok) throw new Error('Expired lease replay accepted');
    assert.equal(expiredLease.error.code, 'FORBIDDEN');
    const row = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: access.recoveryId } });
    await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId }, data: { updatedAt: new Date(),
      recovery: { ...(row.recovery as Prisma.JsonObject), updatedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 } } });
    for (const result of [await service.read(access), await service.checkpoint(command)]) {
      if (result.ok) throw new Error('Expired recovery accepted');
      assert.equal(result.error.code, 'STATE_CONFLICT');
    }
  });
});

test('transaction failure rolls back both the checkpoint and its receipt before a retry is acknowledged', async () => {
  await fixture(async (tx, actorId, access) => {
    const dependencies = { actorId, transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }) };
    const transactionFailure = new Error('test transaction failure');
    const failing = createPartnerTechnicalRecoveryService({ ...dependencies, transaction: async run => {
      await tx.$executeRaw`SAVEPOINT technical_checkpoint_failure`;
      try { await run(tx); throw transactionFailure; }
      finally { await tx.$executeRaw`ROLLBACK TO SAVEPOINT technical_checkpoint_failure`; }
    } });
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'atomic-key',
      draft: { schemaVersion: 1, inputRevision: 1, rows: [] } };
    await assert.rejects(failing.checkpoint(command), error => error === transactionFailure);
    const service = createPartnerTechnicalRecoveryService(dependencies);
    const current = await service.read(access);
    if (!current.ok) throw new Error(current.error.code);
    assert.equal(current.value.recoveryRevision, 0);
    assert.equal(current.value.draft, null);
    const retried = await service.checkpoint(command);
    if (!retried.ok) throw new Error(retried.error.code);
    assert.equal(retried.value.replayed, false);
    assert.equal(retried.value.recoveryRevision, 1);
  });
});

test('no-op or input-revision-only checkpoints renew lease presence but not the seven-day meaningful-change clock', async () => {
  await fixture(async (tx, actorId, access) => {
    const service = createPartnerTechnicalRecoveryService({ actorId,
      transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }) });
    const command: PartnerTechnicalCheckpoint = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'initial',
      draft: { schemaVersion: 1, inputRevision: 1, rows: [] } };
    assert.equal((await service.checkpoint(command)).ok, true);
    const lastMeaningfulChange = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const row = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: access.recoveryId } });
    await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId }, data: {
      recovery: { ...(row.recovery as Prisma.JsonObject), updatedAt: lastMeaningfulChange.getTime() } } });
    const noOp = await service.checkpoint({ ...command, expectedRecoveryRevision: 1, idempotencyKey: 'no-op' });
    if (!noOp.ok) throw new Error(noOp.error.code);
    assert.equal(noOp.value.updatedAt, lastMeaningfulChange.toISOString());
    const revisionOnly = await service.checkpoint({ ...command, expectedRecoveryRevision: 2, idempotencyKey: 'revision-only',
      draft: { ...command.draft, inputRevision: 9 } });
    if (!revisionOnly.ok) throw new Error(revisionOnly.error.code);
    const unchanged = await service.read(access);
    if (!unchanged.ok) throw new Error(unchanged.error.code);
    assert.equal(unchanged.value.updatedAt, lastMeaningfulChange.toISOString());
    assert.equal(unchanged.value.draft?.inputRevision, 9);
    const changed = await service.checkpoint({ ...command, expectedRecoveryRevision: 3, idempotencyKey: 'meaningful',
      draft: { ...command.draft, editingValues: [{ entityId: 'new-row', field: 'quantity', text: '۳' }] } });
    if (!changed.ok) throw new Error(changed.error.code);
    assert.ok(Date.parse(changed.value.updatedAt) > lastMeaningfulChange.getTime());
  });
});

function preparedSaveSetup(tx: Prisma.TransactionClient, actorId: string, access: PartnerTechnicalRecoveryAccess) {
    const catalog = createPartnerTechnicalCatalogFixtures(), product = catalog.products[0];
    const dependencies = { actorId, transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }),
      resolveEvidence: async () => ({ ok: true as const, value: {
        context: { catalog, policy: { calculation: 'calc-v1', packing: 'packing-v1', pricing: 'pricing-v1', rounding: 'rounding-v1' },
          products: [{ catalogItemId: product.catalogItemId, catalogSnapshotVersion: product.catalogSnapshotVersion,
            preparedRates: [{ kind: 'cubic' as const, unit: 'ton' as const, rateToman: '12345' }] }] },
        identities: [{ productRowId: 'prepared-row', identity: {
          schemaVersion: 1 as const, partnerSellerId: actorId, catalogProductId: product.catalogItemId,
          family: 'prepared' as const, unit: 'ton', configuration: [{ key: 'kind', value: 'cubic' }],
          materialRateEvidenceId: 'private-material', materialRateHash: 'sha256-v1:' + 'a'.repeat(64), components: [],
          currency: 'IRT' as const, calculationPolicyVersion: 'calc-v1', roundingPolicyVersion: 'rounding-v1',
        } }],
      } }),
    };
    const service = createPartnerTechnicalSaveService(dependencies);
    const command = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'validated',
      draft: { schemaVersion: 1 as const, inputRevision: 7, rows: [{
        productRowId: 'prepared-row', catalogItemId: product.catalogItemId, catalogSnapshotVersion: product.catalogSnapshotVersion,
        family: 'prepared' as const, configuration: { kind: 'cubic' as const, unit: 'ton' as const, quantity: '2.5' },
      }] } };
    return { dependencies, service, command };
}

test('two legacy-cohort Partners save deep technical histories concurrently and replay past receipts', async () => {
  const url = new URL(localDatabaseUrl());
  url.searchParams.set('connection_limit', '4');
  const temporary = await createPartnerLifecycleDatabase({ repositoryRoot: path.resolve(__dirname, '../../../..'),
    sourceDatabaseUrl: url.toString() });
  const database = temporary.client();
  let releaseEvidence!: () => void;
  const evidenceReleased = new Promise<void>(resolve => { releaseEvidence = resolve; });
  let pending: Promise<unknown> = Promise.resolve();
  try {
    await database.effectiveAuthorizationState.create({ data: { id: 1, revision: 1 } });
    await database.partnerReleaseCohort.create({ data: { id: 'deep-cohort', name: 'Deep technical fixture', activationEnabled: true } });
    await database.partnerOperationsControl.create({ data: { id: 'partner-operations', cohortId: 'deep-cohort' } });
    const actors = ['deep-actor-a', 'deep-actor-b'];
    let entered = 0;
    const setup = async (actorId: string) => {
      const access: PartnerTechnicalRecoveryAccess = { schemaVersion: 1, recoveryId: actorId, baseRevision: 0,
        browserSessionId: 'test-browser', leaseToken: randomUUID() };
      await database.user.create({ data: { id: actorId, username: actorId, email: `${actorId}@example.invalid`,
        password: 'not-a-login', firstName: 'Fixture', lastName: 'Technical', role: 'USER' } });
      await database.partnerProfile.create({ data: { id: actorId, userId: actorId, state: 'ACTIVE' } });
      await database.partnerCohortMembership.create({ data: { profileId: actorId, cohortId: 'deep-cohort',
        actorId, eligibilityEvidence: {} } });
      await database.salesContractEditSession.create({ data: { draftId: actorId, ownerUserId: actorId, baseRevision: 0,
        browserSessionId: access.browserSessionId, leaseToken: access.leaseToken, schemaVersion: 2, purpose: 'PARTNER_TECHNICAL' } });
      const { dependencies, command } = preparedSaveSetup(database, actorId, access);
      const service = createPrismaPartnerTechnicalSaveService({ database, actorId,
        authorize: createPartnerTechnicalRecoveryAuthority({ actorId, correlationId: actorId }),
        resolveEvidence: async (_tx, input) => {
          if (input.draft.inputRevision === 20) {
            entered += 1;
            await evidenceReleased;
          }
          const evidence = await dependencies.resolveEvidence();
          return { ...evidence, value: { ...evidence.value, identities: input.draft.rows.map(row => ({
            ...evidence.value.identities[0], productRowId: row.productRowId,
          })) } };
        },
      });
      const request = (revision: number) => ({ ...command, expectedRecoveryRevision: revision - 1,
        idempotencyKey: `deep-save-${revision}`, draft: { ...command.draft, inputRevision: revision,
          rows: Array.from({ length: 20 }, (_, index) => ({ ...command.draft.rows[0], productRowId: `technical-row-${index}` })) } });
      for (let revision = 1; revision < 20; revision += 1) {
        const saved = await service.save(request(revision));
        assert.ok(saved.ok, JSON.stringify(saved));
      }
      return { service, request };
    };
    const prepared: Awaited<ReturnType<typeof setup>>[] = [];
    for (const actor of actors) prepared.push(await setup(actor));
    const saves = Promise.all(prepared.map(({ service, request }) => service.save(request(20))));
    pending = saves;
    const deadline = Date.now() + 3000;
    await Promise.race([saves, (async () => {
      while (entered < actors.length && Date.now() < deadline) await delay(15);
      assert.equal(entered, actors.length, 'both technical saves must resolve evidence before either commits');
    })()]);
    releaseEvidence();
    for (const saved of await saves) {
      assert.ok(saved.ok, JSON.stringify(saved));
      assert.equal(saved.value.recoveryRevision, 20);
      assert.equal(saved.value.rows.length, 20);
    }
    for (const { service, request } of prepared) {
      const replay = await service.save(request(1));
      assert.ok(replay.ok, JSON.stringify(replay));
      assert.equal(replay.value.replayed, true);
      assert.equal(replay.value.recoveryRevision, 1);
    }
  } finally {
    releaseEvidence();
    await pending.catch(() => undefined);
    await database.$disconnect();
    await temporary.cleanup();
  }
});

test('validated technical save returns exact canonical configuration references and reloads without disclosing its private graph', async () => {
  await fixture(async (tx, actorId, access) => {
    const { service, command, dependencies } = preparedSaveSetup(tx, actorId, access);
    const result = await service.save(command);
    if (!result.ok) throw new Error(result.error.code);
    assert.deepEqual(result.value.rows, [{ configurationRef: {
      recoveryId: access.recoveryId, recoveryRevision: 1, productRowId: 'prepared-row',
    }, quantity: '2.5', unit: 'ton', configurationChange: 'NEW' }]);
    assert.equal(result.value.inputRevision, 7);
    assert.equal(result.value.replayed, false);
    const loaded = await createPartnerTechnicalSaveService(dependencies).readSaved({ ...access, recoveryRevision: 1 });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const { replayed: _replay, ...view } = result.value;
    assert.deepEqual(loaded.value, view);
    assert.equal(JSON.stringify(loaded).includes('12345'), false);
    assert.equal(JSON.stringify(loaded).includes('private-material'), false);
    const draft = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    if (!draft.ok) throw new Error(draft.error.code);
    assert.deepEqual(draft.value.draft, command.draft);
  });
});

test('pre-graphHash validated snapshots remain readable through a verified deterministic projection', async () => {
  await fixture(async (tx, actorId, access) => {
    const { service, command, dependencies } = preparedSaveSetup(tx, actorId, access);
    const saved = await service.save(command);
    if (!saved.ok) throw new Error(saved.error.code);
    const session = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: access.recoveryId } });
    const recovery = structuredClone(session.recovery) as { validatedSnapshots: Array<{
      payload: { view: Record<string, unknown> }; integrityHash: string;
    }> };
    const envelope = recovery.validatedSnapshots[0];
    delete envelope.payload.view.graphHash;
    envelope.integrityHash = await canonicalHash(envelope.payload);
    await tx.salesContractEditSession.update({ where: { id: session.id },
      data: { recovery: recovery as unknown as Prisma.InputJsonValue } });
    const loaded = await createPartnerTechnicalSaveService(dependencies).readSaved({ ...access, recoveryRevision: 1 });
    if (!loaded.ok) throw new Error(loaded.error.code);
    assert.equal(loaded.value.graphHash, saved.value.graphHash);
  });
});

test('quantity-only validated successors preserve configuration identity and retry history across incomplete checkpoints', async () => {
  await fixture(async (tx, actorId, access) => {
    const { service, command, dependencies } = preparedSaveSetup(tx, actorId, access);
    const first = await service.save(command);
    if (!first.ok) throw new Error(first.error.code);
    const quantityDraft = { ...command.draft, inputRevision: 8, rows: [{ ...command.draft.rows[0],
      configuration: { ...command.draft.rows[0].configuration, quantity: '3.75' } }] };
    const next = await service.save({ ...command, expectedRecoveryRevision: 1, idempotencyKey: 'quantity-change', draft: quantityDraft });
    if (!next.ok) throw new Error(next.error.code);
    assert.equal(next.value.rows[0].configurationChange, 'UNCHANGED');
    assert.equal(next.value.rows[0].quantity, '3.75');
    assert.equal(next.value.rows[0].configurationRef.recoveryRevision, 2);
    const checkpoint = createPartnerTechnicalRecoveryService(dependencies);
    const incomplete = { ...quantityDraft, inputRevision: 9, editingValues: [{ entityId: 'prepared-row', field: 'quantity' as const, text: '۴٫' }] };
    assert.equal((await checkpoint.checkpoint({ ...command, expectedRecoveryRevision: 2, idempotencyKey: 'editing', draft: incomplete })).ok, true);
    const invalid = await service.save({ ...command, expectedRecoveryRevision: 3, idempotencyKey: 'invalid-save', draft: incomplete });
    if (invalid.ok) throw new Error('Incomplete draft received an inquiry-ready reference');
    assert.equal(invalid.error.code, 'INVALID_PAYLOAD');
    assert.equal((await service.readSaved({ ...access, recoveryRevision: 3 })).ok, false);
    const replay = await createPartnerTechnicalSaveService(dependencies).save(command);
    if (!replay.ok) throw new Error(replay.error.code);
    assert.deepEqual(replay.value, { ...first.value, replayed: true });
    const old = await service.readSaved({ ...access, recoveryRevision: 1 });
    if (!old.ok) throw new Error(old.error.code);
    assert.equal(old.value.rows[0].quantity, '2.5');
    const current = await checkpoint.read(access);
    if (!current.ok) throw new Error(current.error.code);
    assert.equal(current.value.recoveryRevision, 3);
    assert.deepEqual(current.value.draft, incomplete);
    const changedKey = await service.save({ ...command, draft: quantityDraft });
    if (changedKey.ok) throw new Error('Idempotency key accepted changed intent');
    assert.equal(changedKey.error.code, 'IDEMPOTENCY_CONFLICT');
  });
});

test('validated saves cannot reuse a stable row identity for another product family even with matching owner evidence', async () => {
  await fixture(async (tx, actorId, access) => {
    const { service, command, dependencies } = preparedSaveSetup(tx, actorId, access);
    assert.equal((await service.save(command)).ok, true);
    const replacement = createPartnerTechnicalSaveService({ ...dependencies, resolveEvidence: async () => {
      const evidence = await dependencies.resolveEvidence();
      return { ok: true, value: { ...evidence.value,
        identities: evidence.value.identities.map(item => ({ ...item, identity: { ...item.identity, family: 'volumetric' as const } })) } };
    } });
    const rebound = await replacement.save({ ...command, expectedRecoveryRevision: 1, idempotencyKey: 'rebind',
      draft: { ...command.draft, inputRevision: 8, rows: [{ ...command.draft.rows[0], family: 'volumetric' }] } });
    if (rebound.ok) throw new Error('Stable row ID rebound to a different family');
    assert.equal(rebound.error.code, 'INVALID_PAYLOAD');
    const current = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    if (!current.ok) throw new Error(current.error.code);
    assert.equal(current.value.recoveryRevision, 1);
    assert.equal(current.value.draft?.rows[0].family, 'prepared');
  });
});

test('validated save reauthorizes after graph evidence resolution and never publishes a reference after authority is revoked', async () => {
  await fixture(async (tx, actorId, access) => {
    const { command, dependencies } = preparedSaveSetup(tx, actorId, access);
    let allowed = true;
    const service = createPartnerTechnicalSaveService({ ...dependencies,
      authorize: async () => allowed ? { ok: true, value: undefined } : { ok: false, error: partnerError('FORBIDDEN') },
      resolveEvidence: async () => { allowed = false; return dependencies.resolveEvidence(); },
    });
    const denied = await service.save(command);
    if (denied.ok) throw new Error('Revoked writer issued a saved reference');
    assert.equal(denied.error.code, 'FORBIDDEN');
    const current = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    if (!current.ok) throw new Error(current.error.code);
    assert.equal(current.value.recoveryRevision, 0);
    const retried = await createPartnerTechnicalSaveService(dependencies).save(command);
    if (!retried.ok) throw new Error(retried.error.code);
    assert.equal(retried.value.replayed, false);
  });
});

test('a lease that expires during owner evidence lookup cannot be renewed by a successful validated save', async () => {
  await fixture(async (tx, actorId, access) => {
    const { command, dependencies } = preparedSaveSetup(tx, actorId, access);
    const service = createPartnerTechnicalSaveService({ ...dependencies, resolveEvidence: async () => {
      await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId }, data: { updatedAt: new Date(Date.now() - 90_000) } });
      return dependencies.resolveEvidence();
    } });
    const expired = await service.save(command);
    if (expired.ok) throw new Error('Expired writer renewed itself while publishing a reference');
    assert.equal(expired.error.code, 'FORBIDDEN');
    await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId }, data: { updatedAt: new Date() } });
    const current = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    if (!current.ok) throw new Error(current.error.code);
    assert.equal(current.value.recoveryRevision, 0);
  });
});

test('validated graph, safe references and idempotency receipt roll back together when the transaction fails', async () => {
  await fixture(async (tx, actorId, access) => {
    const { command, dependencies, service } = preparedSaveSetup(tx, actorId, access);
    const failure = new Error('commit failed');
    const failing = createPartnerTechnicalSaveService({ ...dependencies, transaction: async run => {
      await tx.$executeRaw`SAVEPOINT technical_validated_failure`;
      try { await run(tx); throw failure; }
      finally { await tx.$executeRaw`ROLLBACK TO SAVEPOINT technical_validated_failure`; }
    } });
    await assert.rejects(failing.save(command), error => error === failure);
    const missing = await service.readSaved({ ...access, recoveryRevision: 1 });
    if (missing.ok) throw new Error('Rolled-back reference remained readable');
    assert.equal(missing.error.code, 'NOT_FOUND');
    const draft = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    if (!draft.ok) throw new Error(draft.error.code);
    assert.equal(draft.value.recoveryRevision, 0);
    const retry = await service.save(command);
    if (!retry.ok) throw new Error(retry.error.code);
    assert.equal(retry.value.recoveryRevision, 1);
    assert.equal(retry.value.replayed, false);
  });
});

test('saved references and their retries require current owner authority and reject corrupted private snapshots', async () => {
  await fixture(async (tx, actorId, access) => {
    const { command, dependencies, service } = preparedSaveSetup(tx, actorId, access);
    assert.equal((await service.save(command)).ok, true);
    const denied = createPartnerTechnicalSaveService({ ...dependencies,
      authorize: async () => ({ ok: false, error: partnerError('FORBIDDEN') }) });
    for (const outcome of [await denied.readSaved({ ...access, recoveryRevision: 1 }), await denied.save(command),
      await service.readSaved({ ...access, leaseToken: 'stale-token', recoveryRevision: 1 }),
      await service.save({ ...command, leaseToken: 'stale-token' })]) {
      if (outcome.ok) throw new Error('Stale authority accessed saved evidence');
      assert.equal(outcome.error.code, 'FORBIDDEN');
    }
    const foreign = await createPartnerTechnicalSaveService({ ...dependencies, actorId: 'different-owner' }).readSaved({ ...access, recoveryRevision: 1 });
    if (foreign.ok) throw new Error('Another owner read the saved configuration');
    assert.equal(foreign.error.code, 'NOT_FOUND');
    const row = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: access.recoveryId } });
    const recovery = JSON.parse(JSON.stringify(row.recovery));
    recovery.validatedSnapshots[0].payload.graph.rows[0].commercial.baseRateToman = '99999';
    await tx.salesContractEditSession.update({ where: { draftId: access.recoveryId }, data: { recovery } });
    for (const outcome of [await service.readSaved({ ...access, recoveryRevision: 1 }), await service.save(command)]) {
      if (outcome.ok) throw new Error('Corrupted private graph accepted');
      assert.equal(outcome.error.code, 'INTEGRITY_CONFLICT');
      assert.equal(JSON.stringify(outcome).includes('99999'), false);
    }
  });
});

test('changed owner-issued inquiry evidence reports a configuration change without rewriting the historical reference', async () => {
  await fixture(async (tx, actorId, access) => {
    const { command, dependencies, service } = preparedSaveSetup(tx, actorId, access);
    assert.equal((await service.save(command)).ok, true);
    const changed = createPartnerTechnicalSaveService({ ...dependencies, resolveEvidence: async () => {
      const evidence = await dependencies.resolveEvidence();
      return { ok: true, value: { ...evidence.value, identities: evidence.value.identities.map(item => ({ ...item,
        identity: { ...item.identity, components: [{ componentId: 'new-component', evidenceHash: 'sha256-v1:' + 'b'.repeat(64) }] } })) } };
    } });
    const next = await changed.save({ ...command, expectedRecoveryRevision: 1, idempotencyKey: 'new-evidence' });
    if (!next.ok) throw new Error(next.error.code);
    assert.equal(next.value.rows[0].configurationChange, 'CHANGED');
    const original = await service.readSaved({ ...access, recoveryRevision: 1 });
    if (!original.ok) throw new Error(original.error.code);
    assert.equal(original.value.rows[0].configurationChange, 'NEW');
    assert.equal(original.value.rows[0].configurationRef.recoveryRevision, 1);
  });
});

test('discard erases saved draft content while permanent receipts retain only non-content replay identity', async () => {
  await fixture(async (tx, actorId, access) => {
    const { command, service } = preparedSaveSetup(tx, actorId, access);
    assert.equal((await service.save(command)).ok, true);
    await tx.salesContractEditSession.delete({ where: { draftId: access.recoveryId } });
    const old = await service.readSaved({ ...access, recoveryRevision: 1 });
    if (old.ok) throw new Error('Discarded technical content remained readable');
    assert.equal(old.error.code, 'NOT_FOUND');
    // This is the pre-agreed persistence/erasure boundary: immutable audit
    // evidence must outlive discard, but must not retain discarded draft data.
    const retained = await tx.partnerCommandOutcome.findMany({ where: { actorId, targetScope: access.recoveryId } });
    assert.equal(retained.length, 1);
    const outcome = retained[0].outcome as Prisma.JsonObject;
    assert.deepEqual(Object.keys(outcome).sort(), ['recoveryRevision', 'sessionId', 'version']);
    assert.equal(outcome.recoveryRevision, 1);
    assert.equal(JSON.stringify(outcome).includes('prepared-row'), false);
    assert.equal(JSON.stringify(outcome).includes('2.5'), false);
  });
});

test('discard and recreation of the same recovery ID cannot reissue an old configuration reference for different content', async () => {
  await fixture(async (tx, actorId, access) => {
    const { command, service, dependencies } = preparedSaveSetup(tx, actorId, access);
    const original = await service.save(command);
    if (!original.ok) throw new Error(original.error.code);
    await tx.salesContractEditSession.delete({ where: { draftId: access.recoveryId } });
    await tx.salesContractEditSession.create({ data: { draftId: access.recoveryId, ownerUserId: actorId,
      browserSessionId: access.browserSessionId, leaseToken: access.leaseToken, schemaVersion: 2,
      baseRevision: 0, purpose: 'PARTNER_TECHNICAL' } });
    const fresh = await createPartnerTechnicalSaveService(dependencies).save({ ...command, idempotencyKey: 'new-incarnation',
      draft: { ...command.draft, rows: [{ ...command.draft.rows[0], configuration: { ...command.draft.rows[0].configuration, quantity: '8' } }] } });
    if (!fresh.ok) throw new Error(fresh.error.code);
    assert.ok(fresh.value.recoveryRevision > original.value.recoveryRevision);
    assert.notDeepEqual(fresh.value.rows[0].configurationRef, original.value.rows[0].configurationRef);
    const stale = await service.readSaved({ ...access, recoveryRevision: original.value.recoveryRevision });
    if (stale.ok) throw new Error('Old reference resolved to the new incarnation');
    assert.equal(stale.error.code, 'NOT_FOUND');
    const oldRetry = await service.save(command);
    if (oldRetry.ok) throw new Error('Old receipt crossed recovery incarnation');
    assert.equal(oldRetry.error.code, 'INTEGRITY_CONFLICT');
  });
});

test('independent service-only recovery validates real catalog, freezes rates and never creates inquiry subjects', async () => {
  await fixture(async (tx, actorId, access) => {
    const catalogService = await tx.subService.create({ data: { code: actorId, namePersian: 'ابزار تست', pricePerMeter: '100', calculationBase: 'length' } });
    const dependencies = { actorId, transaction: <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: async () => ({ ok: true as const, value: undefined }),
      resolveEvidence: async () => ({ ok: true as const, value: { context: {
        catalog: { products: [], operations: [], sawKerfMeters: '0' }, products: [],
        policy: { calculation: 'c', packing: 'p', pricing: 'p', rounding: 'r' },
      }, identities: [] } }) };
    const command = { ...access, expectedRecoveryRevision: 0, idempotencyKey: 'independent-service', draft: { schemaVersion: 1 as const,
      inputRevision: 1, rows: [], serviceRows: [{serviceRowId:'service-row',sourceType:'tool' as const,catalogItemId:catalogService.id,
        catalogSnapshotVersion:catalogService.updatedAt.toISOString(),title:'ابزار مشتری',unit:'meter' as const,quantity:'2.5',
        retailUnitPrice:{amount:'2000',currency:'IRR' as const}}] } };
    const saved = await createPartnerTechnicalSaveService(dependencies).save(command);
    assert.equal(saved.ok,true,JSON.stringify(saved)); if(!saved.ok)return;
    assert.deepEqual(saved.value.rows,[]);
    assert.deepEqual(saved.value.pricingSubjects,[]);
    assert.deepEqual(saved.value.serviceRows,[{serviceRowId:'service-row',quantity:'2.5',unit:'meter'}]);
    const loaded = await createPartnerTechnicalSaveService(dependencies).readSaved({...access,recoveryRevision:saved.value.recoveryRevision});
    assert.equal(loaded.ok,true);
    const replay = await createPartnerTechnicalSaveService(dependencies).save(command); assert.equal(replay.ok,true);
    const current = await tx.salesContractEditSession.findUniqueOrThrow({where:{draftId:access.recoveryId}});
    const recovery = current.recovery as unknown as {validatedSnapshots: Array<{payload:{serviceRows:Array<{wholesaleUnitPriceAmount:string;retailUnitPrice:{amount:string}}>;graph:{rows:unknown[]};identities:unknown[]}}>};
    const snapshot=recovery.validatedSnapshots[0].payload;
    assert.equal(snapshot.serviceRows[0].wholesaleUnitPriceAmount,'100');
    assert.equal(snapshot.serviceRows[0].retailUnitPrice.amount,'200');
    assert.deepEqual(snapshot.identities,[]);assert.deepEqual(snapshot.graph.rows,[]);
    const stale = await createPartnerTechnicalSaveService(dependencies).save({...command,idempotencyKey:'stale-service',expectedRecoveryRevision:saved.value.recoveryRevision,
      draft:{...command.draft,inputRevision:2,serviceRows:[{...command.draft.serviceRows[0],catalogSnapshotVersion:'2020-01-01T00:00:00.000Z'}]}});
    assert.equal(stale.ok,false);if(!stale.ok)assert.equal(stale.error.code,'ROW_STALE');
  });
});

test('Partner edit saves added operations, refreshes all rates, reopens the successor and preserves prior evidence', async () => {
  await fixture(async (tx, actorId, access) => {
    await tx.user.create({ data: { id: actorId, username: actorId, email: `${actorId}@example.invalid`,
      password: 'not-a-login', firstName: 'Fixture', lastName: 'Technical evidence' } });
    await tx.partnerProfile.create({ data: { id: actorId, userId: actorId, state: 'ACTIVE',
      commercialAccount: { create: { id: actorId } } } });
    await tx.partnerReleaseCohort.create({ data: { id: actorId, name: actorId, activationEnabled: true,
      enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: {
      cohortId: actorId, enrollmentPaused: false, operationalPaused: false } });
    await tx.partnerCohortMembership.create({ data: { id: actorId, profileId: actorId, cohortId: actorId,
      actorId, eligibilityEvidence: { fixture: true } } });
    const product = await tx.product.create({ data: { id: actorId, code: actorId, name: actorId, namePersian: 'سنگ تست فنی',
      cuttingDimensionCode: 'technical', cuttingDimensionName: 'technical', cuttingDimensionNamePersian: 'فنی',
      stoneTypeCode: 'technical', stoneTypeName: 'technical', stoneTypeNamePersian: 'تراورتن', widthCode: '40',
      widthValue: '40', widthName: '40', motherLengthValue: '2', thicknessCode: '2', thicknessValue: '2', thicknessName: '2',
      mineCode: 'technical', mineName: 'technical', mineNamePersian: 'معدن تست', finishCode: 'technical', finishName: 'technical',
      finishNamePersian: 'سابیده', colorCode: 'technical', colorName: 'technical', colorNamePersian: 'کرم', qualityCode: 'technical',
      qualityName: 'technical', qualityNamePersian: 'درجه یک', basePrice: '12000000', images: [] } });
    const terms = { schemaVersion: 1, purpose: 'PARTNER_TECHNICAL_PRICING',
      calculationPolicy: { calculation: 'calculation-v1', packing: 'packing-v1', pricing: 'pricing-v1', rounding: 'rounding-v2' },
      mandatoryPercentage: '20', mandatoryEnabled: true, slabCuttingPricingMethod: 'lineBased', sawKerfMeters: '0.005',
      materialRateScale: '0.1', currency: 'IRT', rates: { longitudinalCutRateToman: '1200', crossCutRateToman: '1400',
        calibrationCutRateToman: '900', verticalCutRateToman: '1600', squareMeterCutRateToman: '4500' } };
    const effectiveDate = new Date('2026-08-29T00:00:00.000Z');
    const integrityHash = await canonicalHash({ accountId: actorId, version: 1, effectiveDate: '2026-08-29', terms,
      actorId, reason: 'سیاست فنی تست تراکنشی' });
    await tx.partnerCommercialTerms.create({ data: { id: actorId, accountId: actorId, version: 1, effectiveDate,
      terms, integrityHash, actorId, reason: 'سیاست فنی تست تراکنشی' } });
    const dependencies = { actorId, transaction: <T>(run: (database: Prisma.TransactionClient) => Promise<T>) => run(tx),
      authorize: createPartnerTechnicalRecoveryAuthority({ actorId, correlationId: 'real-technical-evidence' }),
      resolveEvidence: createPartnerTechnicalEvidenceResolver() };

    const service = createPartnerTechnicalSaveService(dependencies);
    const tool = await tx.subService.create({ data: { id: `${actorId}-tool`, code: `${actorId}-tool`,
      namePersian: 'پوساب پالیش پله', pricePerMeter: '150000', calculationBase: 'length' } });
    const draft = { schemaVersion: 1 as const, inputRevision: 1, rows: [{ productRowId: 'editable-row',
      catalogItemId: product.id, catalogSnapshotVersion: product.updatedAt.toISOString(), family: 'longitudinal' as const,
      retailUnitPrice: { amount: '3000000', currency: 'IRT' as const },
      configuration: { sourceBatchId: 'editable-stock', lengthMeters: '2', widthMeters: '0.3', quantity: 2,
        lastManualField: 'quantity' as const, lastManualDimension: 'width' as const, lengthDisplayUnit: 'm' as const,
        widthDisplayUnit: 'cm' as const, sawKerfEnabled: false, calibrationEnabled: false,
        calibrationSelection: 'manual' as const, mandatoryEnabled: false } }] };
    const first = await service.save({ ...access, expectedRecoveryRevision: 0, idempotencyKey: 'initial', draft });
    assert.ok(first.ok, !first.ok ? first.error.code : undefined);
    const initial = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: actorId } });
    const predecessor = JSON.stringify((initial.recovery as any).validatedSnapshots[0]);
    const edited = { ...draft, inputRevision: 2, rows: [{ ...draft.rows[0], operations: {
      groups: [{ operationGroupId: 'group', scope: '2' }], finishings: [], tools: [{ operationGroupId: 'group',
        toolSelectionId: 'selected-polish', catalogItemId: tool.id, catalogSnapshotVersion: tool.updatedAt.toISOString(),
        edges: ['front' as const] }] } }], serviceRows: [{ serviceRowId: 'independent-service', sourceType: 'tool' as const,
          catalogItemId: tool.id, catalogSnapshotVersion: tool.updatedAt.toISOString(), title: 'خدمت مستقل', unit: 'meter' as const,
          quantity: '2', retailUnitPrice: { amount: '200000', currency: 'IRT' as const } }] };
    const checkpoint = await createPartnerTechnicalRecoveryService(dependencies).checkpoint({ ...access,
      expectedRecoveryRevision: first.value.recoveryRevision, idempotencyKey: 'edited-checkpoint', draft: edited });
    assert.ok(checkpoint.ok);
    const saved = await service.save({ ...access, expectedRecoveryRevision: checkpoint.value.recoveryRevision,
      idempotencyKey: 'edited-save', draft: edited });
    assert.ok(saved.ok, !saved.ok ? saved.error.message : undefined);
    assert.equal(saved.value.rows[0].configurationChange, 'UNCHANGED', 'stone quote identity is retained');
    const reopened = await createPartnerTechnicalRecoveryService(dependencies).read(access);
    assert.ok(reopened.ok);
    assert.deepEqual(reopened.value.draft, edited);
    assert.equal(reopened.value.retainedCatalog?.operations.some(item => item.kind === 'TOOL' && item.catalogItemId === tool.id), true);
    await tx.subService.update({ where: { id: tool.id }, data: { pricePerMeter: '175000' } });
    const changed = { ...edited, inputRevision: 3, rows: [{ ...edited.rows[0], description: 'ویرایش دوباره قرارداد' }] };
    const command = { ...access, expectedRecoveryRevision: saved.value.recoveryRevision, idempotencyKey: 'rate-refresh', draft: changed };
    const refreshed = await createPartnerTechnicalSaveService(dependencies).save(command);
    assert.ok(refreshed.ok, !refreshed.ok ? refreshed.error.message : undefined);
    const stored = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: actorId } });
    const history = (stored.recovery as any).validatedSnapshots;
    assert.equal(JSON.stringify(history[0]), predecessor, 'prior snapshots are never rewritten');
    assert.equal(history.at(-1).payload.context.operations[0].rateToman, '175000');
    assert.equal(history.at(-1).payload.serviceRows[0].wholesaleUnitPriceAmount, '175000');
    assert.equal(history.at(-1).payload.graph.rows[0].commercial.baseRateToman, '3000000');
    assert.equal(history.at(-1).payload.serviceRows[0].retailUnitPrice.amount, '200000');
    await tx.subService.update({ where: { id: tool.id }, data: { isActive: false } });
    const replay = await createPartnerTechnicalSaveService(dependencies).save(command);
    assert.ok(replay.ok);
    assert.equal(replay.value.recoveryRevision, refreshed.value.recoveryRevision);
    assert.equal(replay.value.replayed, true);
    const rejected = await service.save({ ...access, expectedRecoveryRevision: refreshed.value.recoveryRevision,
      idempotencyKey: 'invalid-component', draft: { ...changed, rows: [{ ...changed.rows[0], description: 'تغییر تازه' }] } });
    assert.ok(!rejected.ok);
    assert.equal(rejected.error.component?.kind, 'TOOL');
    assert.match(rejected.error.message, /پوساب پالیش پله.*غیرفعال/);
    const retained = await service.readSaved({ ...access, recoveryRevision: refreshed.value.recoveryRevision });
    assert.ok(retained.ok, 'last valid contract edit is still readable after the failure');
    const unchanged = await tx.salesContractEditSession.findUniqueOrThrow({ where: { draftId: actorId } });
    assert.deepEqual(unchanged.recovery, stored.recovery, 'failed save writes no partial snapshot');
  });
});
