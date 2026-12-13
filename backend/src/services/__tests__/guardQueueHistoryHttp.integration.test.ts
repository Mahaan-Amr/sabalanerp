import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { GuardDriverQueueTurnStatus } from '@prisma/client';
import express from 'express';
import { prisma } from '../../lib/prisma';
import router from '../../routes/security';
import accountingRouter from '../../routes/accounting';
import dispatchConfirmationRouter from '../../routes/dispatch-confirmation';
import { deliverPendingDispatchDeliverySms } from '../dispatchDeliverySmsWorker';
import { createReadyPartnerLoadingDriver } from './partnerLoadingDriverFixture';
import { createAuthoritativeSession, SESSION_COOKIE } from '../identitySessionService';

test('Guard live queue, historical pages and selected event timeline preserve scope and order', {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const target = new URL(process.env.DATABASE_URL!);
  assert.ok(['127.0.0.1:55432', 'localhost:55432'].includes(target.host));
  assert.match(target.pathname, /^\/sabalanerp_concurrency_[a-f0-9]{16}$/);
  const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.equal(target.pathname, `/${database.name}`);

  let server: ReturnType<express.Express['listen']> | undefined;
  try {
    const createActor = async (id: string, permission?: 'view' | 'edit' | 'admin', role: 'USER' | 'ADMIN' | 'MANAGER' = 'USER') => {
      await prisma.user.create({ data: {
        id, username: id, email: `${id}@example.invalid`, password: 'not-a-login', firstName: 'Guard', lastName: 'Tester', role,
      } });
      if (permission) await prisma.workspacePermission.create({ data: { userId: id, workspace: 'security', permissionLevel: permission } });
      return (await createAuthoritativeSession(prisma, id, {})).token;
    };
    const guard = await createActor('guard-read-editor', 'edit');
    const viewer = await createActor('guard-read-viewer', 'view');
    const denied = await createActor('guard-read-outsider');
    const customer = await prisma.crmCustomer.create({ data: { firstName: 'Guard', lastName: 'Fixture' } });
    const project = await prisma.projectAddress.create({ data: { customerId: customer.id, address: 'Guard fixture' } });
    const loading = await prisma.logisticsLoading.create({ data: { loadingNumber: 'guard-read-fixture',
      customerId: customer.id, projectId: project.id, createdBy: 'guard-read-editor' } });
    const personnel = await prisma.personnel.create({ data: { firstName: 'Guard', lastName: 'Driver' } });
    const internalDriver = await prisma.internalDriverProfile.create({ data: {
      personnelId: personnel.id, createdBy: 'guard-read-editor',
    } });
    const companyVehicle = await prisma.companyVehicle.create({ data: {
      fleetCode: 'guard-history-test', vehicleType: 'TRUCK', createdBy: 'guard-read-editor',
    } });
    const assignment = await prisma.driverVehicleAssignment.create({ data: {
      driverId: internalDriver.id, vehicleId: companyVehicle.id, effectiveFrom: new Date('2026-11-19T08:00:00Z'),
      reason: 'Guard history fixture', recordedBy: 'guard-read-editor',
    } });
    await prisma.driverBiometricEnrollment.create({ data: {
      personnelId: personnel.id, enrolledBy: 'guard-read-editor', confirmationPhone: '09120000002',
    } });
    const createTurn = (id: string, status: GuardDriverQueueTurnStatus, admittedAt: string, personal = false) =>
      prisma.guardDriverQueueTurn.create({ data: {
        id, status, admittedAt: new Date(admittedAt), admittedBy: 'guard-read-editor', integrityHash: id,
        driverSource: personal ? 'PERSONAL_PICKUP' : id === 'history-b' ? 'INTERNAL' : 'CUSTOMER_PICKUP',
        ...(id === 'history-b' && { internalDriverId: internalDriver.id, companyVehicleId: companyVehicle.id, assignmentId: assignment.id }),
        loadingId: personal ? loading.id : null,
        admissionSnapshot: { kind: personal ? 'PERSONAL_PICKUP_SELECTION' : 'ADMISSION',
          driver: { firstName: 'Visit', lastName: id, ...(id === 'history-exit' && { phone: '09120000001' }) },
          plate: { plate: '123456', normalizedPlate: id } },
      } });
    await createTurn('active-a', 'WAITING_AT_GATE', '2026-11-21T08:00:00Z');
    await createTurn('active-b', 'AVAILABLE_FOR_LOADING', '2026-11-21T08:00:00Z');
    await createTurn('history-a', 'CLOSED_WITHOUT_LOADING', '2026-11-20T08:00:00Z');
    await createTurn('history-b', 'VOIDED', '2026-11-20T08:00:00Z');
    await createTurn('history-personal', 'EXIT_RECORDED', '2026-11-22T08:00:00Z', true);
    await createTurn('history-exit', 'EXIT_RECORDED', '2026-11-21T07:00:00Z');
    await prisma.sepidarDispatchInvoice.createMany({ data: [
      { loadingId: loading.id, number: '008765' },
      { loadingId: loading.id, number: '98765', amountRial: '12345' },
    ] });
    const batch = await prisma.logisticsAllocationBatch.create({ data: {
      loadingId: loading.id, idempotencyKey: 'guard-history-batch', finalizedBy: 'guard-read-editor',
    } });
    const exitRevision = await prisma.logisticsAllocationRevision.create({ data: {
      batchId: batch.id, loadingId: loading.id, queueTurnId: 'history-exit', revisionNumber: 1,
      snapshot: {}, integrityHash: 'guard-history-revision', finalizedBy: 'guard-read-editor',
      candidate: { create: { status: 'ACCEPTED' } },
    }, include: { candidate: true } });
    const waybill = await prisma.accountingDispatchWaybill.create({ data: {
      candidateId: exitRevision.candidate!.id, status: 'EXIT_RECORDED', snapshot: {},
      integrityHash: 'guard-history-waybill', issuedBy: 'guard-read-editor',
    } });
    const confirmation = await prisma.dispatchConfirmationSession.create({ data: {
      waybillId: waybill.id, method: 'CUSTOMER_PICKUP_OTP', driverSource: 'CUSTOMER_PICKUP', driverId: 'history-exit',
      accountingActorId: 'guard-read-editor', waybillIntegrityHash: waybill.integrityHash,
      workstationId: 'history-workstation', expiresAt: new Date('2026-11-21T10:00:00Z'),
    } });
    const authorization = await prisma.dispatchExitAuthorization.create({ data: {
      waybillId: waybill.id, method: 'CUSTOMER_PICKUP_OTP', driverSource: 'CUSTOMER_PICKUP', driverId: 'history-exit',
      waybillIntegrityHash: waybill.integrityHash, evidenceSnapshot: {}, integrityHash: 'guard-history-authorization',
      validUntil: new Date('2026-11-21T10:00:00Z'), status: 'CONSUMED',
      sessionId: confirmation.id,
    } });
    await prisma.guardPhysicalExit.create({ data: {
      authorizationId: authorization.id, waybillId: waybill.id, queueTurnId: 'history-exit', allocationRevisionId: exitRevision.id,
      occurredAt: new Date('2026-11-21T08:00:00Z'), recordedBy: 'guard-read-editor',
      snapshot: {}, integrityHash: 'guard-history-exit',
    } });
    await prisma.securityVehicleMovement.createMany({ data: [
      { movementNumber: 'history-legacy-exit', direction: 'OUTBOUND', purpose: 'SALES_EXIT', status: 'EXITED',
        loadingId: loading.id, createdBy: 'guard-read-editor' },
      { movementNumber: 'history-inbound-return', direction: 'INBOUND', purpose: 'SALES_RETURN', status: 'INFO_COMPLETED',
        loadingId: loading.id, createdBy: 'guard-read-editor', driverSnapshot: { phone: '09120000003' } },
    ] });
    await prisma.guardDriverQueueEvent.createMany({ data: [
      { id: 'event-b', turnId: 'history-b', eventHash: 'history-event-b', eventType: 'VOIDED', toStatus: 'VOIDED',
        recordedAt: new Date('2026-11-20T09:00:00Z'), actorId: 'guard-read-editor', payload: {}, reason: 'correction evidence' },
      { id: 'event-a', turnId: 'history-b', eventHash: 'history-event-a', eventType: 'ADMITTED', toStatus: 'WAITING_AT_GATE',
        recordedAt: new Date('2026-11-20T09:00:00Z'), actorId: 'guard-read-editor', payload: {} },
      { id: 'other-event', turnId: 'history-a', eventHash: 'other-history-event', eventType: 'ADMITTED', toStatus: 'WAITING_AT_GATE',
        recordedAt: new Date('2026-11-20T08:00:00Z'), actorId: 'guard-read-editor', payload: {} },
    ] });

    const app = express();
    app.use(express.json());
    app.use('/api/accounting', accountingRouter);
    app.use('/api/security', router);
    app.use('/api/dispatch-confirmation', dispatchConfirmationRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/security`;
    const read = async (path: string, token?: string, endpoint = '/canonical-driver-queue') => {
      const response = await fetch(`${base}${endpoint}${path}`, { headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {} });
      return { status: response.status, body: await response.json() as any };
    };

    assert.equal((await read('')).status, 401);
    assert.equal((await read('?history=true', denied)).status, 403);
    assert.equal((await read('/history-b/events', denied)).status, 403);

    const active = await read('', guard);
    assert.equal(active.status, 200);
    assert.deepEqual(active.body.data.map((turn: { id: string }) => turn.id), ['active-a', 'active-b']);
    assert.ok(active.body.data.every((turn: object) => !('events' in turn)));

    for (const [page, id] of [[1, 'history-exit'], [2, 'history-b'], [3, 'history-a']] as const) {
      const history = await read(`?history=true&page=${page}&pageSize=1`, guard);
      assert.equal(history.status, 200);
      assert.deepEqual(history.body.pagination, { page, pageSize: 1, total: 3 });
      assert.deepEqual(history.body.data.map((turn: { id: string }) => turn.id), [id]);
      assert.ok(!('events' in history.body.data[0]));
      assert.equal('physicalExit' in history.body.data[0], false);
      assert.deepEqual(history.body.data[0].sepidarInvoiceNumbers, page === 1 ? ['008765', '98765'] : undefined);
      assert.equal(history.body.data[0].driverPhone, ['09120000001', '09120000002', null][page - 1]);
    }
    const limitedExit = await read('?history=true&pageSize=1', viewer);
    assert.equal(limitedExit.body.data[0].sepidarInvoiceNumbers, undefined);
    assert.equal(limitedExit.body.data[0].driverPhone, undefined);
    assert.equal(limitedExit.body.data[0].admissionSnapshot.driver.phone, undefined);
    const movements = await read('', guard, '/vehicle-movements');
    assert.equal(movements.status, 200);
    assert.deepEqual(movements.body.data.find((row: any) => row.movementNumber === 'history-legacy-exit').sepidarInvoiceNumbers, ['008765', '98765']);
    assert.equal(movements.body.data.find((row: any) => row.movementNumber === 'history-inbound-return').sepidarInvoiceNumbers, undefined);
    assert.equal(movements.body.data.find((row: any) => row.movementNumber === 'history-inbound-return').driverPhone, '09120000003');
    const limitedMovements = await read('?direction=OUTBOUND', viewer, '/vehicle-movements');
    assert.equal(limitedMovements.body.data[0].sepidarInvoiceNumbers, undefined);
    assert.equal((await read('?history=true&pageSize=1000', guard)).status, 400);
    assert.equal((await read('/history-personal/events', guard)).status, 404);

    const details = await read('/history-b/events', guard);
    assert.equal(details.status, 200);
    assert.deepEqual(details.body.data.map((event: { id: string }) => event.id), ['event-a', 'event-b']);
    assert.equal(details.body.data[1].reason, 'correction evidence');
    const limited = await read('/history-b/events', viewer);
    assert.equal(limited.status, 200);
    assert.deepEqual(limited.body.data.map((event: { id: string }) => event.id), ['event-a', 'event-b']);
    assert.equal(limited.body.data[1].reason, undefined);
    assert.equal(limited.body.data[1].actorId, undefined);

    process.env.NODE_ENV = 'development';
    process.env.COMPOSE_PROJECT_NAME = 'sabalanerp-local';
    process.env.SMS_IR_ENVIRONMENT = 'sandbox';
    process.env.LOCAL_DISPATCH_SMS_INBOX = '1';
    process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT = '2026-01-01T00:00:00Z';

    // The historical turn's state can differ from its actual departure.
    const workspaceAdmin = await createActor('guard-workspace-admin', 'admin');
    const manager = await createActor('delivery-return-manager', undefined, 'MANAGER');
    const ready = await createReadyPartnerLoadingDriver(prisma, 'guard-read-editor', {
      firstName: 'راننده', lastName: 'آزمون', nationalCode: '0000000546', phone: '09120000546',
      vehicleType: 'کامیون', plate: '12 ب 345 ایران 67', normalizedPlate: '12ب345ایران67',
    });
    const recordedTurn = await prisma.guardDriverQueueTurn.create({ data: {
      id: 'manager-past-turn', status: 'VOIDED', driverSource: 'EXTERNAL',
      externalDriverId: ready.driver.id, externalVehicleId: ready.vehicle.id, admittedBy: 'guard-read-editor',
      integrityHash: 'manager-past-turn', admissionSnapshot: { driver: { firstName: 'راننده', lastName: 'آزمون' } },
    } });
    const revision = await prisma.logisticsAllocationRevision.create({ data: {
      batchId: batch.id, loadingId: loading.id, queueTurnId: recordedTurn.id, revisionNumber: 1,
      snapshot: { notification: { confirmationPhone: '09120000545' } }, integrityHash: 'manager-past-revision', finalizedBy: 'guard-read-editor',
      candidate: { create: { status: 'ACCEPTED' } },
    }, include: { candidate: true } });
    const pastWaybill = await prisma.accountingDispatchWaybill.create({ data: {
      candidateId: revision.candidate!.id, status: 'VOIDED', snapshot: {},
      integrityHash: 'manager-past-waybill', issuedBy: 'guard-read-editor',
    } });
    const occurredAt = new Date();
    const actualExit = await prisma.guardPhysicalExit.create({ data: {
      waybillId: pastWaybill.id, queueTurnId: recordedTurn.id, allocationRevisionId: revision.id,
      method: 'MANAGER_RECORDED_PAST_EXIT', occurredAt, recordedBy: 'delivery-return-manager', snapshot: {},
      integrityHash: 'manager-past-exit', deliveryReceipt: { create: { confirmationPhone: '09120000545' } },
    } });
    const guardReceipt = async (token: string) => {
      const result = await read('?history=true', token);
      assert.equal(result.status, 200);
      return result.body.data.find((turn: any) => turn.id === recordedTurn.id)?.deliveryReceipts?.[0];
    };
    const pending = await guardReceipt(guard);
    assert.equal(typeof pending?.receiptId, 'string');
    assert.deepEqual(pending, {
      receiptId: pending.receiptId, exitId: actualExit.id, source: 'PHYSICAL', occurredAt: occurredAt.toISOString(),
      status: 'PENDING', outcomeVersion: 0, canReturn: true, canReopen: false, canRecover: true,
    });
    assert.equal(await guardReceipt(viewer), undefined);
    const post = (url: string, token: string, payload: object) => fetch(`${base}${url}`, {
      method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const change = (action: 'return' | 'reopen', token: string, outcomeVersion: number) =>
      post(`/delivery-receipts/${pending.receiptId}/${action}`, token, { outcomeVersion });
    const accountingOutcome = async () => {
      const result = await fetch(`${base.replace(/security$/, 'accounting')}/driver-distribution`, {
        headers: { cookie: `${SESSION_COOKIE}=${manager}` },
      });
      assert.equal(result.status, 200);
      const { data } = await result.json() as any;
      const row = data.rows.find((row: any) => row.exitId === actualExit.id);
      return [row.buyerConfirmed, row.returned];
    };
    assert.deepEqual(await accountingOutcome(), [false, false]);
    assert.equal((await change('return', viewer, 0)).status, 403);
    const returns = await Promise.all([change('return', guard, 0), change('return', guard, 0)]);
    assert.deepEqual(returns.map(response => response.status).sort(), [200, 409]);
    assert.deepEqual(await accountingOutcome(), [false, true]);
    assert.equal((await guardReceipt(guard)).canReturn, false);

    const admission = await post('/canonical-driver-queue', guard, {
      source: 'EXTERNAL', purpose: 'PROJECT_RETURN', driverId: ready.driver.id, vehicleId: ready.vehicle.id,
    });
    assert.equal(admission.status, 201);
    const admitted = (await admission.json() as any).data;
    assert.equal(admitted.projectReturnStatus, 'AWAITING_RECEIPT');

    assert.equal((await change('reopen', workspaceAdmin, 1)).status, 403);
    assert.equal((await guardReceipt(manager)).canReopen, true);
    assert.equal((await change('reopen', manager, 1)).status, 200);
    assert.deepEqual(await accountingOutcome(), [false, false]);
    assert.equal((await change('return', guard, 0)).status, 409);
    const newAdmission = await read('', guard);
    assert.equal(newAdmission.body.data.find((turn: any) => turn.id === admitted.id).projectReturnStatus, 'AWAITING_RECEIPT');
    const outcomeEvents = await read(`/${recordedTurn.id}/events`, manager);
    assert.deepEqual(outcomeEvents.body.data.map((event: any) =>
      [event.eventType, event.actorId, event.payload.outcomeVersion]), [
      ['DELIVERY_RECEIPT_RETURNED', 'guard-read-editor', 1],
      ['DELIVERY_RECEIPT_REOPENED', 'delivery-return-manager', 2],
    ]);

    const primaryContact = await prisma.crmContact.create({ data: {
      customerId: customer.id, firstName: 'Guard', lastName: 'Fixture', mobile: '09120000545', isPrimary: true,
    } });
    await prisma.crmCustomer.update({ where: { id: customer.id }, data: { primaryContactId: primaryContact.id } });
    const anotherRevision = await prisma.logisticsAllocationRevision.create({ data: {
      batchId: batch.id, loadingId: loading.id, queueTurnId: 'history-b', revisionNumber: 1, snapshot: {},
      integrityHash: 'another-delivery-revision', finalizedBy: 'guard-read-editor',
      candidate: { create: { status: 'ACCEPTED' } },
    }, include: { candidate: true } });
    const anotherWaybill = await prisma.accountingDispatchWaybill.create({ data: {
      candidateId: anotherRevision.candidate!.id, status: 'VOIDED', snapshot: {},
      integrityHash: 'another-delivery-waybill', issuedBy: 'guard-read-editor',
    } });
    const anotherExit = await prisma.guardPhysicalExit.create({ data: {
      waybillId: anotherWaybill.id, queueTurnId: 'history-b', allocationRevisionId: anotherRevision.id,
      method: 'MANAGER_RECORDED_PAST_EXIT', occurredAt, recordedBy: 'delivery-return-manager', snapshot: {},
      integrityHash: 'another-delivery-exit', deliveryReceipt: { create: {} },
    }, include: { deliveryReceipt: true } });
    const resend = (token: string, payload: object = {}) => post(
      `/delivery-receipts/${pending.receiptId}/resend`, token, payload);
    assert.equal((await resend(viewer)).status, 403);
    assert.equal((await resend(guard, { phoneNumber: '09121110545' })).status, 400);
    assert.equal((await resend(guard)).status, 200);

    const accounting = await createActor('delivery-recovery-accounting', undefined, 'ADMIN');
    const apiBase = base.replace(/security$/, '');
    const accountingReceipt = `${apiBase}accounting/driver-distribution/${pending.receiptId}`;
    const authenticated = (url: string, token: string, payload?: object) => fetch(url, {
      method: payload ? 'POST' : 'GET',
      headers: { cookie: `${SESSION_COOKIE}=${token}`, 'content-type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const readSms = async () => {
      await deliverPendingDispatchDeliverySms(prisma);
      const response = await authenticated(`${apiBase}dispatch-confirmation/sandbox/sms-inbox`, accounting);
      assert.equal(response.status, 200);
      const { data } = await response.json() as any;
      return data.find((message: any) => message.reference === actualExit.id);
    };
    const first = await readSms();
    assert.equal(first.recipient, '0912••••45');
    assert.equal((await authenticated(accountingReceipt, guard)).status, 403);
    assert.equal((await authenticated(`${accountingReceipt}/resend`, accounting, {})).status, 200);
    const second = await readSms();
    assert.notEqual(first.code, second.code);

    assert.equal((await authenticated(`${accountingReceipt}/correct-phone`, accounting, {
      phoneNumber: '۱۲۳',
    })).status, 400);
    assert.equal((await authenticated(`${accountingReceipt}/correct-phone`, accounting, {
      phoneNumber: '+۹۸۹۳۵۱۱۱۰۰۶۶',
    })).status, 200);
    const corrected = await readSms();
    assert.equal(corrected.recipient, '0935••••66');
    const detailResponse = await authenticated(accountingReceipt, accounting);
    assert.equal(detailResponse.status, 200);
    const receiptDetail = (await detailResponse.json() as any).data;
    assert.equal(receiptDetail.confirmationPhone, '09351110066');
    assert.deepEqual(receiptDetail.recoveries.map((entry: any) =>
      [entry.action, entry.actorId, entry.previousPhone, entry.phoneNumber]), [
      ['CORRECT_PHONE', 'delivery-recovery-accounting', '09120000545', '09351110066'],
      ['RESEND', 'delivery-recovery-accounting', '09120000545', '09120000545'],
      ['RESEND', 'guard-read-editor', '09120000545', '09120000545'],
    ]);
    assert.ok(!JSON.stringify(await guardReceipt(guard)).includes('09351110066'));
    assert.equal((await authenticated(`${accountingReceipt}/correct-phone`, guard, {
      phoneNumber: '09127778888',
    })).status, 403);
    const sealedRevision = await prisma.logisticsAllocationRevision.findUniqueOrThrow({ where: { id: revision.id } });
    assert.deepEqual(sealedRevision.snapshot, { notification: { confirmationPhone: '09120000545' } });
    const unchangedContact = await prisma.crmContact.findUniqueOrThrow({ where: { id: primaryContact.id } });
    assert.equal(unchangedContact.mobile, '09120000545');
    assert.equal((await resend(guard)).status, 200);
    const latest = await readSms();
    assert.equal(latest.recipient, '0935••••66');
    assert.notEqual(latest.code, corrected.code);
    const confirm = (code: string) => post(`/delivery-receipts/${pending.receiptId}/verify`, guard, { code });
    assert.equal((await confirm(first.code)).status, 422);
    assert.equal((await confirm(second.code)).status, 422);
    assert.equal((await confirm(corrected.code)).status, 422);
    const wrongExit = await post(`/delivery-receipts/${anotherExit.deliveryReceipt!.id}/verify`, guard, { code: latest.code });
    assert.equal(wrongExit.status, 422);
    assert.equal((await confirm(latest.code)).status, 200);
    assert.equal((await confirm(latest.code)).status, 422);
    assert.equal((await resend(guard)).status, 409);
    assert.equal((await change('return', guard, 2)).status, 409);
    assert.deepEqual(await accountingOutcome(), [true, false]);
    await prisma.guardDriverQueueTurn.update({ where: { id: 'history-exit' }, data: { status: 'LOADING_FINALIZED' } });
    const withActualExit = await read('?history=true', guard);
    assert.deepEqual(withActualExit.body.data.find((turn: any) => turn.id === 'history-exit').sepidarInvoiceNumbers,
      ['008765', '98765']);

  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  }
});
