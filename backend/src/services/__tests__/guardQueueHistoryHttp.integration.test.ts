import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { GuardDriverQueueTurnStatus } from '@prisma/client';
import express from 'express';
import { prisma } from '../../lib/prisma';
import router from '../../routes/security';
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
    const createActor = async (id: string, permission?: 'view' | 'edit') => {
      await prisma.user.create({ data: {
        id, username: id, email: `${id}@example.invalid`, password: 'not-a-login', firstName: 'Guard', lastName: 'Tester', role: 'USER',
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
    app.use('/api/security', router);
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
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  }
});
