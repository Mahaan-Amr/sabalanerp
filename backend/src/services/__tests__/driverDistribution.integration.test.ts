import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { readDriverDistribution } from '../driverDistribution';
import { createTemporaryConcurrencyDatabase } from './shipmentStatementConcurrency/database';

const firstExitAt = new Date('2026-12-10T09:00:00.000Z');
const secondExitAt = new Date('2026-12-10T09:30:00.000Z');

async function departureFixture(db: PrismaClient, actorId: string) {
  const customer = await db.crmCustomer.create({ data: { firstName: 'نام کنونی', lastName: 'مشتری' } });
  const project = await db.projectAddress.create({ data: {
    customerId: customer.id, projectName: 'پروژه کنونی', address: 'نشانی آزمون',
  } });
  const loading = await db.logisticsLoading.create({ data: {
    loadingNumber: randomUUID(), customerId: customer.id, projectId: project.id, createdBy: actorId,
  } });
  const batch = await db.logisticsAllocationBatch.create({ data: {
    loadingId: loading.id, idempotencyKey: randomUUID(), finalizedBy: actorId,
  } });
  const waybills: { id: string; turnId: string; revisionId: string; integrityHash: string }[] = [];
  for (const [index, name] of ['راننده اول', 'راننده دوم', 'راننده بدون خروج'].entries()) {
    const driver = await db.externalDriver.create({ data: {
      firstName: 'نام کنونی', lastName: String(index), nationalCode: String(1000000000 + index),
      phone: '09120000000', createdBy: actorId,
    } });
    const vehicle = await db.externalVehicle.create({ data: { vehicleType: 'TRUCK', createdBy: actorId } });
    const turn = await db.guardDriverQueueTurn.create({ data: {
      driverSource: 'EXTERNAL', externalDriverId: driver.id, externalVehicleId: vehicle.id, loadingId: loading.id, admittedBy: actorId,
      admissionSnapshot: { fullName: name }, integrityHash: randomUUID(),
    } });
    const revision = await db.logisticsAllocationRevision.create({ data: {
      loadingId: loading.id, batchId: batch.id, queueTurnId: turn.id, revisionNumber: 1,
      finalizedBy: actorId, integrityHash: randomUUID(), snapshot: {
        loading: { customer: { name: 'مشتری هنگام بارگیری' }, project: { name: 'پروژه ثبت‌شده' } },
      },
    } });
    const candidate = await db.accountingDispatchCandidate.create({ data: { allocationRevisionId: revision.id } });
    const waybill = await db.accountingDispatchWaybill.create({ data: {
      candidateId: candidate.id, snapshot: {}, integrityHash: randomUUID(), issuedBy: actorId,
      issuedAt: new Date('2026-12-10T08:00:00.000Z'), status: index === 1 ? 'VOIDED' : 'ISSUED',
    } });
    waybills.push({ ...waybill, turnId: turn.id, revisionId: revision.id });
  }
  const pdf = Buffer.from('%PDF-fixture');
  const invoice = await db.salesDispatchInvoice.create({ data: {
    loadingId: loading.id, requestKey: randomUUID(), sourceHash: createHash('sha256').update('fixture').digest('hex'),
    snapshot: { evidence: waybills.map(waybill => ({ waybillId: waybill.id })) },
    pdf, pdfSha256: createHash('sha256').update(pdf).digest('hex'), issuedBy: actorId,
    issuedAt: new Date('2026-12-10T08:30:00.000Z'),
  } });
  const exits: { id: string }[] = [];
  for (const [index, occurredAt] of [firstExitAt, secondExitAt].entries()) {
    const waybill = waybills[index];
    exits.push(await db.guardPhysicalExit.create({ data: {
      waybillId: waybill.id, queueTurnId: waybill.turnId, allocationRevisionId: waybill.revisionId,
      occurredAt, recordedAt: new Date('2026-12-10T10:00:00.000Z'), recordedBy: actorId,
      method: 'MANAGER_RECORDED_PAST_EXIT',
      snapshot: index === 0 ? { salesInvoiceId: invoice.id } : {}, integrityHash: randomUUID(),
    } }));
  }
  return { exits, waybills, invoice, loading, batch };
}

test('Accounting receives two independent actual departures with their shared issued invoice', async context => {
  const sourceDatabaseUrl = process.env.DATABASE_URL;
  assert.ok(sourceDatabaseUrl, 'DATABASE_URL must point at sabalanerp-local');
  const database = await createTemporaryConcurrencyDatabase({
    repositoryRoot: path.resolve(process.cwd(), '..'), sourceDatabaseUrl, migrateEmptySchema: true,
  });
  const db = database.client();
  try {
    const actor = await db.user.create({ data: {
      email: 'accounting-driver-distribution@example.invalid', username: 'driver-distribution',
      password: 'test-not-login', firstName: 'آزمون', lastName: 'حسابداری', role: 'ADMIN', isActive: true,
    } });
    const { exits, invoice, loading, batch } = await departureFixture(db, actor.id);
    const distribution = (filters: Partial<Parameters<typeof readDriverDistribution>[1]> = {}) =>
      readDriverDistribution(db, { actorId: actor.id, correlationId: randomUUID(), ...filters });
    const { rows } = await distribution();
    assert.deepEqual(rows.map(row => [row.exitId, row.driverName, row.occurredAt, row.salesInvoiceNumber,
      row.customerName, row.projectName, row.buyerConfirmed, row.returned]), [
      [exits[1].id, 'راننده دوم', secondExitAt.toISOString(), String(invoice.number),
        'مشتری هنگام بارگیری', 'پروژه ثبت‌شده', false, false],
      [exits[0].id, 'راننده اول', firstExitAt.toISOString(), String(invoice.number),
        'مشتری هنگام بارگیری', 'پروژه ثبت‌شده', false, false],
    ]);
    await context.test('Accounting projects separate delivery results even when admission was overridden', async () => {
      await db.dispatchDeliveryReceipt.create({ data: { physicalExitId: exits[1].id,
        admissionOverrideAt: secondExitAt, admissionOverrideBy: actor.id } });
      assert.deepEqual((await distribution()).rows.map(row => [row.buyerConfirmed, row.returned]), [[false, false], [false, false]]);
      await db.dispatchDeliveryReceipt.update({ where: { physicalExitId: exits[1].id },
        data: { status: 'RETURNED', outcomeVersion: { increment: 1 } } });
      await db.dispatchDeliveryReceipt.create({ data: { physicalExitId: exits[0].id, status: 'CONFIRMED', outcomeVersion: 1 } });
      const { rows: decided } = await distribution();
      const matchingIds = async (filters: Parameters<typeof distribution>[0]) =>
        (await distribution(filters)).rows.map(row => row.exitId);
      assert.deepEqual(await matchingIds({ q: 'راننده اول مشتري' }), [exits[0].id]);
      assert.deepEqual(await matchingIds({ q: String(invoice.number).replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]) }),
        [exits[1].id, exits[0].id]);
      assert.deepEqual(await matchingIds({ status: 'CONFIRMED', q: 'پروژه ثبت شده' }), [exits[0].id]);
      assert.deepEqual(await matchingIds({ status: 'RETURNED' }), [exits[1].id]);
      assert.deepEqual(await matchingIds({ status: 'UNCONFIRMED' }), []);
      assert.deepEqual(await matchingIds({ status: 'RETURNED', q: 'راننده اول' }), []);
      assert.deepEqual(decided.map(row => [row.exitId, row.buyerConfirmed, row.returned]), [
        [exits[1].id, false, true], [exits[0].id, true, false],
      ]);
    });

    await context.test('Accounting marks pickup only after an actual departure on the seller authorization', async () => {
      const seller = await db.user.create({ data: {
        email: 'seller-driver-distribution@example.invalid', username: 'seller-distribution',
        password: 'test-not-login', firstName: 'فروشنده', lastName: 'آزمون', role: 'SALES', isActive: true,
      } });
      const authorizedPickupIds: string[] = [];
      const restrictedPickupIds: string[] = [];
      for (const [driverSource, method, name, historicalPermit] of [
        ['CUSTOMER_PICKUP', 'CUSTOMER_PICKUP_OTP', 'راننده متفرقه', null],
        ['PERSONAL_PICKUP', 'PERSONAL_PICKUP_ACCOUNTING', 'راننده شخصی', null],
        ['PERSONAL_PICKUP', 'PERSONAL_PICKUP_ACCOUNTING', 'سواری معتبر هنگام خروج', 'VALID'],
        ['CUSTOMER_PICKUP', 'CUSTOMER_PICKUP_OTP', 'متفرقه پس از لغو مجوز', 'REVOKED'],
        ['CUSTOMER_PICKUP', 'CUSTOMER_PICKUP_OTP', 'متفرقه بدون مجوز', 'MISSING'],
      ] as const) {
        const turn = await db.guardDriverQueueTurn.create({ data: {
          driverSource, status: 'LOADING_FINALIZED', loadingId: loading.id, admittedBy: actor.id,
          admissionSnapshot: { fullName: name, kind: 'PERSONAL_PICKUP_SELECTION', plate: { normalizedPlate: 'آزمون' } },
          integrityHash: randomUUID(),
        } });
        const revision = await db.logisticsAllocationRevision.create({ data: {
          loadingId: loading.id, batchId: batch.id, queueTurnId: turn.id, revisionNumber: 1,
          snapshot: {}, finalizedBy: actor.id, integrityHash: randomUUID(),
        } });
        const candidate = await db.accountingDispatchCandidate.create({ data: { allocationRevisionId: revision.id } });
        const waybill = await db.accountingDispatchWaybill.create({ data: {
          candidateId: candidate.id, snapshot: {}, integrityHash: randomUUID(), issuedBy: actor.id,
        } });
        const session = await db.dispatchConfirmationSession.create({ data: {
          waybillId: waybill.id, method, driverSource, driverId: turn.id, accountingActorId: seller.id,
          status: 'CONFIRMED', waybillIntegrityHash: waybill.integrityHash, workstationId: 'seller-dispatch',
          expiresAt: new Date('2026-12-10T12:00:00.000Z'),
        } });
        const authorization = historicalPermit === 'MISSING' ? null : await db.dispatchExitAuthorization.create({ data: {
          waybillId: waybill.id, sessionId: session.id, method, driverSource, driverId: turn.id,
          waybillIntegrityHash: waybill.integrityHash, status: 'ACTIVE', evidenceSnapshot: {}, integrityHash: randomUUID(),
          issuedAt: new Date('2026-12-10T08:30:00.000Z'), validUntil: new Date('2026-12-10T12:00:00.000Z'),
        } });
        assert.ok(!(await distribution()).rows.some(row => row.driverName === name));
        if (authorization) {
          const revokeAt = new Date(secondExitAt.getTime() + (historicalPermit === 'VALID' ? 1 : -1));
          await db.dispatchExitAuthorization.update({ where: { id: authorization.id }, data: historicalPermit
            ? { status: 'REVOKED', revokedAt: revokeAt, revokedBy: actor.id, revocationReason: 'Historical exit fixture' }
            : { status: 'CONSUMED', consumedAt: secondExitAt, consumedBy: actor.id } });
        }
        const exit = await db.guardPhysicalExit.create({ data: {
          waybillId: waybill.id, queueTurnId: turn.id, allocationRevisionId: revision.id,
          authorizationId: historicalPermit ? null : authorization!.id,
          ...(historicalPermit && { method: 'MANAGER_RECORDED_PAST_EXIT' }),
          occurredAt: secondExitAt, recordedBy: actor.id, snapshot: {}, integrityHash: randomUUID(),
        } });
        await db.guardDriverQueueTurn.update({ where: { id: turn.id }, data: { status: 'EXIT_RECORDED' } });
        const outcomeIds = historicalPermit === 'MISSING' || historicalPermit === 'REVOKED' ? restrictedPickupIds : authorizedPickupIds;
        outcomeIds.push(exit.id);
      }
      const { rows: withPickup } = await distribution();
      assert.deepEqual(withPickup.filter(row => authorizedPickupIds.includes(row.exitId))
        .map(row => [row.buyerConfirmed, row.returned]), [[true, false], [true, false], [true, false]]);
      assert.deepEqual(withPickup.filter(row => restrictedPickupIds.includes(row.exitId))
        .map(row => [row.buyerConfirmed, row.returned]), [[false, false], [false, false]]);
    });
  } finally {
    await db.$disconnect();
    await database.cleanup();
  }
});
