import assert from 'node:assert/strict';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { getCrossWorkspaceDutyDetail, getCrossWorkspaceDutySummary, listCrossWorkspaceDuties, markCrossWorkspaceDutyAvailableSeen } from '../crossWorkspaceDutyInbox';
import { claimCrossWorkspaceDuty, reassignCrossWorkspaceDuty, respondToCrossWorkspaceDuty } from '../crossWorkspaceDutyModule';
import {
  completeSalesContractCorrectionEdit,
  reconcileSalesContractCorrectionDuties,
  requestAccountingSalesContractCorrection,
  requestSalesContractCorrection,
} from '../salesContractCorrectionDuty';

process.env.DATABASE_URL ??= 'postgresql://postgres:sabalanerp-local-only@127.0.0.1:55432/sabalanerp?schema=public';

// Shift the fixed scenario by whole weeks so real database timestamps precede its simulated clock.
const scenarioEpoch = Date.UTC(2026, 7, 16, 8);
const scenarioShift = (Math.ceil((Date.now() - scenarioEpoch) / (7 * 86400000)) + 1) * 7 * 86400000;
const fixtureTime = (iso: string) => new Date(Date.parse(iso) + scenarioShift);

const rollback = new Error('ROLLBACK_SALES_CONTRACT_CORRECTION_DUTY_TEST');

test('Accounting creates a manager-approved correction for the Responsible Seller and verifies the result', async () => {
  const prisma = new PrismaClient();
  try {
    await assert.rejects(prisma.$transaction(async (tx) => {
      const suffix = `accounting-origin-${Date.now()}`;
      const [initiator, accountingManager, accountingVerifier, seller, salesManager, delegateSeller] = await Promise.all([
        tx.user.create({ data: {
          email: `${suffix}-initiator@example.invalid`, username: `${suffix}-initiator`, password: 'not-a-login-secret',
          firstName: 'Accounting', lastName: 'Initiator',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-manager@example.invalid`, username: `${suffix}-manager`, password: 'not-a-login-secret',
          firstName: 'Accounting', lastName: 'Manager',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-verifier@example.invalid`, username: `${suffix}-verifier`, password: 'not-a-login-secret',
          firstName: 'Accounting', lastName: 'Processor',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-seller@example.invalid`, username: `${suffix}-seller`, password: 'not-a-login-secret',
          firstName: 'Responsible', lastName: 'Seller',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-sales-manager@example.invalid`, username: `${suffix}-sales-manager`, password: 'not-a-login-secret',
          firstName: 'Sales', lastName: 'Manager',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-delegate@example.invalid`, username: `${suffix}-delegate`, password: 'not-a-login-secret',
          firstName: 'Delegate', lastName: 'Seller',
        } }),
      ]);
      const [department, customer] = await Promise.all([
        tx.department.create({ data: { name: `${suffix}-department`, namePersian: `${suffix}-department-fa` } }),
        tx.crmCustomer.create({ data: { firstName: 'Test', lastName: 'Customer', createdBy: seller.id } }),
      ]);
      const contract = await tx.salesContract.create({ data: {
        contractNumber: `SC-${suffix}`, title: 'Contract correction', titlePersian: 'اصلاح قرارداد',
        content: 'Contract content', customerId: customer.id, departmentId: department.id,
        createdBy: seller.id, responsibleSellerId: seller.id,
      } });
      await Promise.all([
        tx.workspacePermission.create({ data: {
          userId: initiator.id, workspace: 'accounting', permissionLevel: 'admin', grantedBy: accountingManager.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: initiator.id, workspace: 'accounting', feature: 'accounting_corrections_create',
          permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: initiator.id, workspace: 'accounting', feature: 'accounting_corrections_verify',
          permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: initiator.id, workspace: 'accounting', feature: 'accounting_corrections_approve',
          permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: accountingManager.id, workspace: 'accounting', feature: 'accounting_corrections_approve',
          permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
        tx.workspacePermission.create({ data: {
          userId: accountingVerifier.id, workspace: 'accounting', permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: accountingVerifier.id, workspace: 'accounting', feature: 'accounting_corrections_verify',
          permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
        tx.workspacePermission.create({ data: {
          userId: salesManager.id, workspace: 'sales', permissionLevel: 'admin', grantedBy: accountingManager.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: salesManager.id, workspace: 'sales', feature: 'sales_contracts_edit',
          permissionLevel: 'admin', grantedBy: accountingManager.id,
        } }),
        tx.workspacePermission.create({ data: {
          userId: delegateSeller.id, workspace: 'sales', permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: delegateSeller.id, workspace: 'sales', feature: 'sales_contracts_edit',
          permissionLevel: 'edit', grantedBy: accountingManager.id,
        } }),
      ]);

      const created = await requestAccountingSalesContractCorrection(tx, {
        contractId: contract.id,
        actorUserId: initiator.id,
        category: 'AMOUNT_PRICING',
        priority: 'HIGH',
        reason: 'مبلغ قرارداد باید اصلاح شود.',
        idempotencyKey: `${suffix}:request`,
        now: fixtureTime('2026-08-16T08:00:00.000Z'),
      });
      assert.deepEqual({
        status: created.correction.status,
        action: created.duty.sourceActionCode,
        assignee: created.duty.currentAssigneeUserId,
      }, {
        status: 'ACKNOWLEDGED',
        action: 'ACCOUNTING_DECIDE_CONTRACT_CORRECTION',
        assignee: null,
      });
      const joined = await requestAccountingSalesContractCorrection(tx, {
        contractId: contract.id, actorUserId: initiator.id, category: 'TAX_INFO', priority: 'MEDIUM',
        reason: 'یافته تکمیلی پیش از تصمیم مدیر.', idempotencyKey: `${suffix}:joined`,
        now: fixtureTime('2026-08-16T08:01:00.000Z'),
      });
      assert.equal(joined.joined, true);

      const approved = await respondToCrossWorkspaceDuty(tx, {
        dutyId: created.duty.id,
        actorUserId: initiator.id,
        actionCode: 'APPROVE',
        expectedSourceVersion: 1,
        expectedEnvelopeVersion: 1,
        reason: null,
        policyVersion: 2,
        now: fixtureTime('2026-08-22T08:02:00.000Z'),
      });
      assert.equal(approved.successor.currentAssigneeUserId, seller.id);
      assert.equal(approved.successor.sourceActionCode, 'SALES_EDIT_CONTRACT_CORRECTION');
      const sellerEditDuty = await getCrossWorkspaceDutyDetail(tx, {
        dutyId: approved.successor.id,
        actorUserId: seller.id,
        workspaceCode: 'SALES',
        now: fixtureTime('2026-08-23T08:00:00.000Z'),
      });
      assert.equal(sellerEditDuty.destinationHref, `/dashboard/sales/contracts/${contract.id}/edit`);
      assert.equal(await tx.crossWorkspaceDutyAuditVersion.count({ where: {
        dutyId: created.duty.id, eventCode: 'WORKSPACE_ADMIN_SELF_DECISION', actorUserId: initiator.id,
      } }), 1);
      const completedManagerDecision = await getCrossWorkspaceDutyDetail(tx, {
        dutyId: created.duty.id,
        actorUserId: initiator.id,
        workspaceCode: 'ACCOUNTING',
        now: fixtureTime('2026-08-23T08:00:00.000Z'),
      });
      assert.equal(completedManagerDecision.status, 'COMPLETED');
      assert.deepEqual(completedManagerDecision.allowedActionCodes, []);

      const queued = await requestAccountingSalesContractCorrection(tx, {
        contractId: contract.id, actorUserId: initiator.id, category: 'DELIVERY_SCHEDULE', priority: 'HIGH',
        reason: 'یافته جدید پس از شروع ویرایش باید در زنجیره بعدی باز شود.',
        idempotencyKey: `${suffix}:queued`, now: fixtureTime('2026-08-24T07:30:00.000Z'),
      });
      assert.equal(queued.queuedSuccessor, true);

      await reassignCrossWorkspaceDuty(tx, {
        dutyId: approved.successor.id, actorUserId: salesManager.id, targetUserId: delegateSeller.id,
        expectedAssigneeUserId: seller.id, reason: 'بازتخصیص ممیزی‌شده توسط مدیر فروش.', policyVersion: 2,
        now: fixtureTime('2026-08-24T07:45:00.000Z'),
      });

      const released = await reassignCrossWorkspaceDuty(tx, {
        dutyId: approved.successor.id, actorUserId: salesManager.id, targetUserId: null,
        expectedAssigneeUserId: delegateSeller.id, reason: 'بازگشت به صف فروش', policyVersion: 2,
        now: fixtureTime('2026-08-24T07:46:00.000Z'),
      });
      const correctionOwner = async () => (await tx.accountingCorrectionRequest.findUniqueOrThrow({
        where: { id: released.sourceId },
      })).assignedToUserId;
      assert.equal(await correctionOwner(), null);
      await claimCrossWorkspaceDuty(tx, {
        dutyId: released.id, actorUserId: delegateSeller.id, policyVersion: 2,
        now: fixtureTime('2026-08-24T07:47:00.000Z'),
      });
      assert.equal(await correctionOwner(), delegateSeller.id);
      const edited = await completeSalesContractCorrectionEdit(tx, {
        contractId: contract.id,
        actorUserId: delegateSeller.id,
        note: 'اصلاح فروش ثبت شد.',
        policyVersion: 2,
        now: fixtureTime('2026-08-24T08:00:00.000Z'),
      });
      assert.equal(edited.successor.currentAssigneeUserId, null);
      assert.equal(edited.successor.sourceActionCode, 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION');
      const editNotifications = await tx.notificationEvent.findMany({
        where: { deduplicationKey: { startsWith: `sales-contract-correction-edited:${created.correction.id}:3:` } },
        include: { notifications: { select: { userId: true, title: true, message: true, actionUrl: true } } },
      });
      const materializedNotifications = editNotifications.flatMap(event => event.notifications);
      const notifiedUserIds = materializedNotifications.map(({ userId }) => userId);
      assert.equal(notifiedUserIds.includes(initiator.id), true, 'the Accounting workspace manager is notified');
      assert.equal(notifiedUserIds.includes(accountingVerifier.id), true, 'the Accounting processor is notified');
      assert.equal(notifiedUserIds.includes(accountingManager.id), true, 'the Accounting decision manager is notified');
      assert.equal(notifiedUserIds.includes(seller.id), false, 'the Sales requester is excluded');
      assert.equal(new Set(notifiedUserIds).size, notifiedUserIds.length, 'each eligible user receives one notification');
      assert.equal(materializedNotifications.every(({ title }) => title === 'اصلاح قرارداد ثبت شد'), true);
      assert.equal(materializedNotifications.every(({ message }) => message.includes(contract.contractNumber)), true);
      assert.equal(materializedNotifications.find(({ userId }) => userId === accountingVerifier.id)?.actionUrl,
        `/dashboard/accounting/duties/${edited.successor.id}`);
      assert.equal(materializedNotifications.find(({ userId }) => userId === accountingManager.id)?.actionUrl,
        '/dashboard/accounting/correction-requests');

      const verified = await respondToCrossWorkspaceDuty(tx, {
        dutyId: edited.successor.id,
        actorUserId: initiator.id,
        actionCode: 'VERIFY',
        expectedSourceVersion: 3,
        expectedEnvelopeVersion: 1,
        reason: 'تغییرات با درخواست حسابداری منطبق است.',
        policyVersion: 2,
        now: fixtureTime('2026-08-24T09:00:00.000Z'),
      });
      assert.equal(verified.correction.status, 'RESOLVED');
      assert.equal(verified.successor?.sourceActionCode, 'ACCOUNTING_DECIDE_CONTRACT_CORRECTION');
      assert.equal((await tx.accountingCorrectionRequest.count({ where: { contractId: contract.id } })), 2);
      throw rollback;
    }, { timeout: 120_000 }), (error: unknown) => error === rollback);
  } finally {
    await prisma.$disconnect();
  }
});

test('ADMIN may execute every correction stage through the audited workflow without becoming the Responsible Seller', async () => {
  const prisma = new PrismaClient();
  try {
    await assert.rejects(prisma.$transaction(async (tx) => {
      const suffix = `admin-correction-override-${Date.now()}`;
      const [admin, seller] = await Promise.all([
        tx.user.create({ data: {
          email: `${suffix}-admin@example.invalid`, username: `${suffix}-admin`, password: 'not-a-login-secret',
          firstName: 'System', lastName: 'Admin', role: 'ADMIN',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-seller@example.invalid`, username: `${suffix}-seller`, password: 'not-a-login-secret',
          firstName: 'Responsible', lastName: 'Seller',
        } }),
      ]);
      const [department, customer] = await Promise.all([
        tx.department.create({ data: { name: `${suffix}-department`, namePersian: `${suffix}-department-fa` } }),
        tx.crmCustomer.create({ data: { firstName: 'Admin', lastName: 'Override', createdBy: seller.id } }),
      ]);
      const contract = await tx.salesContract.create({ data: {
        contractNumber: `SC-${suffix}`, title: 'Admin correction', titlePersian: 'اصلاح مدیر سیستم',
        content: 'Contract content', customerId: customer.id, departmentId: department.id,
        createdBy: seller.id, responsibleSellerId: seller.id,
      } });
      const createdAt = fixtureTime('2026-08-22T10:00:00.000Z');
      const created = await requestAccountingSalesContractCorrection(tx, {
        contractId: contract.id, actorUserId: admin.id, category: 'OTHER', priority: 'URGENT',
        reason: 'مدیر سیستم زنجیره رسمی اصلاح را آغاز می‌کند.', idempotencyKey: `${suffix}:request`, now: createdAt,
      });
      await tx.crossWorkspaceDutyAuditVersion.create({ data: {
        dutyId: created.duty.id,
        version: 2,
        eventCode: 'NEAR_DUE',
        actorUserId: null,
        sourceVersion: created.duty.sourceVersion,
        envelopeVersion: created.duty.envelopeVersion,
        policyVersion: 2,
      } });
      const assignedDetail = await getCrossWorkspaceDutyDetail(tx, {
        dutyId: created.duty.id, actorUserId: admin.id, workspaceCode: 'ACCOUNTING',
        now: fixtureTime('2026-08-22T10:01:30.000Z'),
      });
      assert.equal(assignedDetail.access, 'SHARED');
      assert.equal(assignedDetail.responseRequiresReason, false);
      const approved = await respondToCrossWorkspaceDuty(tx, {
        dutyId: created.duty.id, actorUserId: admin.id, actionCode: 'APPROVE',
        expectedSourceVersion: 1, expectedEnvelopeVersion: 1,
        reason: null, policyVersion: 2,
        now: fixtureTime('2026-08-22T10:02:00.000Z'),
      });
      assert.equal(await tx.crossWorkspaceDutyAuditVersion.count({ where: {
        dutyId: created.duty.id, eventCode: 'SYSTEM_ADMIN_SELF_DECISION', actorUserId: admin.id,
      } }), 1);
      assert.equal(approved.successor.currentAssigneeUserId, seller.id);
      await assert.rejects(completeSalesContractCorrectionEdit(tx, {
        contractId: contract.id, actorUserId: admin.id, note: 'تلاش پس از پایان مهلت', policyVersion: 2,
        now: fixtureTime('2026-09-01T10:03:00.000Z'),
      }), /DUTY_SALES_EDIT_EXPIRED/, 'ADMIN also requires a renewed opportunity after expiry');
      const edited = await completeSalesContractCorrectionEdit(tx, {
        contractId: contract.id, actorUserId: admin.id, note: 'ویرایش با Admin Override ثبت شد.', policyVersion: 2,
        now: fixtureTime('2026-08-23T10:03:00.000Z'),
      });
      assert.equal(edited.successor.currentAssigneeUserId, null);
      const verified = await respondToCrossWorkspaceDuty(tx, {
        dutyId: edited.successor.id, actorUserId: admin.id, actionCode: 'VERIFY',
        expectedSourceVersion: 3, expectedEnvelopeVersion: 1,
        reason: 'تغییرات توسط مدیر سیستم بازبینی شد.', policyVersion: 2,
        now: fixtureTime('2026-08-23T10:04:00.000Z'),
      });
      assert.equal(verified.correction.status, 'RESOLVED');
      const actors = await tx.accountingAuditLog.findMany({
        where: { contractId: contract.id }, select: { action: true, actorId: true }, orderBy: { createdAt: 'asc' },
      });
      assert.ok(actors.length >= 4);
      assert.ok(actors.every(({ actorId }) => actorId === admin.id));
      assert.equal(await tx.crossWorkspaceDutyAuditVersion.count({ where: {
        dutyId: approved.successor.id, eventCode: 'ADMIN_OVERRIDE_EXPIRED_DUTY', actorUserId: admin.id,
      } }), 0);
      throw rollback;
    }, { timeout: 120_000 }), (error: unknown) => error === rollback);
  } finally {
    await prisma.$disconnect();
  }
});

test('Responsible Seller creates one correction request assigned to an eligible Accounting processor', async () => {
  const prisma = new PrismaClient();
  try {
    await assert.rejects(prisma.$transaction(async (tx) => {
      const suffix = `seller-correction-${Date.now()}`;
      const [seller, alternateManager, processor] = await Promise.all([
        tx.user.create({ data: {
          email: `${suffix}-seller@example.invalid`, username: `${suffix}-seller`, password: 'not-a-login-secret',
          firstName: 'Responsible', lastName: 'Seller',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-alternate-manager@example.invalid`, username: `${suffix}-alternate-manager`, password: 'not-a-login-secret',
          firstName: 'Alternate', lastName: 'Manager',
        } }),
        tx.user.create({ data: {
          email: `${suffix}-processor@example.invalid`, username: `${suffix}-processor`, password: 'not-a-login-secret',
          firstName: 'Accounting', lastName: 'Processor',
        } }),
      ]);
      const [department, customer] = await Promise.all([
        tx.department.create({ data: { name: `${suffix}-department`, namePersian: `${suffix}-department-fa` } }),
        tx.crmCustomer.create({ data: { firstName: 'Test', lastName: 'Customer', createdBy: seller.id } }),
      ]);
      const contract = await tx.salesContract.create({ data: {
        contractNumber: `SC-${suffix}`, title: 'Contract correction', titlePersian: 'اصلاح قرارداد',
        content: 'Contract content', customerId: customer.id, departmentId: department.id,
        createdBy: seller.id, responsibleSellerId: seller.id,
      } });
      await Promise.all([
        tx.workspacePermission.create({ data: {
          userId: processor.id, workspace: 'accounting', permissionLevel: 'admin', grantedBy: seller.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: processor.id, workspace: 'accounting', feature: 'accounting_corrections_manage',
          permissionLevel: 'admin', grantedBy: seller.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: processor.id, workspace: 'accounting', feature: 'accounting_corrections_approve',
          permissionLevel: 'edit', grantedBy: seller.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: processor.id, workspace: 'accounting', feature: 'accounting_corrections_verify',
          permissionLevel: 'edit', grantedBy: seller.id,
        } }),
        tx.workspacePermission.create({ data: {
          userId: alternateManager.id, workspace: 'accounting', permissionLevel: 'admin', grantedBy: seller.id,
        } }),
        tx.featurePermission.create({ data: {
          userId: alternateManager.id, workspace: 'accounting', feature: 'accounting_corrections_approve',
          permissionLevel: 'edit', grantedBy: seller.id,
        } }),
      ]);

      const summaryBefore = await getCrossWorkspaceDutySummary(tx, {
        actorUserId: processor.id,
        workspaceCode: 'ACCOUNTING',
        now: fixtureTime('2026-08-16T07:59:00.000Z'),
      });

      const created = await requestSalesContractCorrection(tx, {
        contractId: contract.id,
        actorUserId: seller.id,
        category: 'AMOUNT_PRICING',
        priority: 'HIGH',
        reason: 'مبلغ قرارداد نیازمند اصلاح است.',
        idempotencyKey: `${suffix}:request`,
        now: fixtureTime('2026-08-16T08:00:00.000Z'),
      });

      assert.deepEqual({
        sourceStatus: created.correction.status,
        dutyAction: created.duty.sourceActionCode,
        assignee: created.duty.currentAssigneeUserId,
        destination: created.duty.destinationWorkspaceCode,
      }, {
        sourceStatus: 'OPEN',
        dutyAction: 'ACCOUNTING_PROCESS_CONTRACT_CORRECTION',
        assignee: null,
        destination: 'ACCOUNTING',
      });

      const available = await listCrossWorkspaceDuties(tx, {
        actorUserId: processor.id,
        workspaceCode: 'ACCOUNTING',
        view: 'available',
        now: fixtureTime('2026-08-16T08:02:00.000Z'),
      });
      assert.deepEqual(
        available.filter(({ id }) => id === created.duty.id).map(({ id, access }) => ({ id, access })),
        [{ id: created.duty.id, access: 'AVAILABLE' }],
      );
      const summaryAfter = await getCrossWorkspaceDutySummary(tx, {
        actorUserId: processor.id,
        workspaceCode: 'ACCOUNTING',
        now: fixtureTime('2026-08-16T08:02:00.000Z'),
      });
      assert.equal(summaryAfter.open, summaryBefore.open);
      assert.equal(summaryAfter.available, summaryBefore.available + 1);
      assert.equal(summaryAfter.availableUnseen, summaryBefore.availableUnseen + 1);
      assert.equal(summaryAfter.attention, summaryAfter.open + summaryAfter.availableUnseen);
      assert.equal(summaryAfter.triage, summaryBefore.triage + 1);
      assert.equal(summaryAfter.canManageTriage, true);
      await markCrossWorkspaceDutyAvailableSeen(tx, {
        actorUserId: processor.id,
        workspaceCode: 'ACCOUNTING',
        seenThrough: fixtureTime('2026-08-24T08:02:00.000Z'),
        now: fixtureTime('2026-08-24T08:02:00.000Z'),
      });
      assert.equal((await getCrossWorkspaceDutySummary(tx, {
        actorUserId: processor.id,
        workspaceCode: 'ACCOUNTING',
        now: fixtureTime('2026-08-24T08:02:30.000Z'),
      })).availableUnseen, 0);

      const claimed = await claimCrossWorkspaceDuty(tx, {
        dutyId: created.duty.id,
        actorUserId: processor.id,
        policyVersion: 1,
        now: fixtureTime('2026-08-16T08:03:00.000Z'),
      });
      assert.equal(claimed.currentAssigneeUserId, processor.id);

      const detail = await getCrossWorkspaceDutyDetail(tx, {
        dutyId: created.duty.id,
        actorUserId: processor.id,
        workspaceCode: 'ACCOUNTING',
        now: fixtureTime('2026-08-16T08:05:00.000Z'),
      });
      assert.deepEqual(detail.fields, {
        title: `اصلاح قرارداد ${contract.contractNumber}`,
        description: 'مشتری: Test Customer\nمبلغ قرارداد نیازمند اصلاح است.',
        dueAt: fixtureTime('2026-08-17T08:00:00.000Z').toISOString(),
      });
      const reconciliation = await reconcileSalesContractCorrectionDuties(tx, { sourceIds: [created.correction.id] });
      assert.deepEqual(reconciliation, {
        ok: true,
        counts: { actionableSources: 1, openDuties: 1, grandfatheredLegacySources: 0 },
        findings: [],
      });

      const replay = await requestSalesContractCorrection(tx, {
        contractId: contract.id,
        actorUserId: seller.id,
        category: 'AMOUNT_PRICING',
        priority: 'HIGH',
        reason: 'مبلغ قرارداد نیازمند اصلاح است.',
        idempotencyKey: `${suffix}:request`,
        now: fixtureTime('2026-08-16T08:01:00.000Z'),
      });
      assert.deepEqual({ correctionId: replay.correction.id, dutyId: replay.duty.id, replayed: replay.replayed }, {
        correctionId: created.correction.id,
        dutyId: created.duty.id,
        replayed: true,
      });

      await assert.rejects(requestSalesContractCorrection(tx, {
        contractId: contract.id,
        actorUserId: seller.id,
        category: 'AMOUNT_PRICING',
        priority: 'HIGH',
        reason: 'درخواست فعال تکراری',
        idempotencyKey: `${suffix}:duplicate`,
        now: fixtureTime('2026-08-16T08:10:00.000Z'),
      }), /DUTY_ACTIVE_CHAIN_CONFLICT/);

      const forwarded = await respondToCrossWorkspaceDuty(tx, {
        dutyId: created.duty.id,
        actorUserId: processor.id,
        actionCode: 'FORWARD_TO_MANAGER',
        expectedSourceVersion: 1,
        expectedEnvelopeVersion: 1,
        reason: 'نیازمند تصمیم مدیر حسابداری است.',
        policyVersion: 1,
        now: fixtureTime('2026-08-16T09:00:00.000Z'),
      });
      assert.deepEqual({
        sourceStatus: forwarded.correction.status,
        predecessorStatus: forwarded.predecessor.status,
        dutyAction: forwarded.successor.sourceActionCode,
        assignee: forwarded.successor.currentAssigneeUserId,
      }, {
        sourceStatus: 'ACKNOWLEDGED',
        predecessorStatus: 'COMPLETED',
        dutyAction: 'ACCOUNTING_DECIDE_CONTRACT_CORRECTION',
        assignee: null,
      });

      assert.equal(forwarded.successor.currentAssigneeUserId, null);

      const approved = await respondToCrossWorkspaceDuty(tx, {
        dutyId: forwarded.successor.id,
        actorUserId: alternateManager.id,
        actionCode: 'APPROVE',
        expectedSourceVersion: 2,
        expectedEnvelopeVersion: 1,
        reason: null,
        policyVersion: 1,
        now: fixtureTime('2026-08-16T10:00:00.000Z'),
      });
      assert.deepEqual({
        sourceStatus: approved.correction.status,
        predecessorStatus: approved.predecessor.status,
        dutyAction: approved.successor.sourceActionCode,
        assignee: approved.successor.currentAssigneeUserId,
        dueAt: approved.successor.dueAt.toISOString(),
      }, {
        sourceStatus: 'APPROVED_FOR_SALES_EDIT',
        predecessorStatus: 'COMPLETED',
        dutyAction: 'SALES_EDIT_CONTRACT_CORRECTION',
        assignee: seller.id,
        dueAt: fixtureTime('2026-08-19T10:00:00.000Z').toISOString(),
      });

      const edited = await completeSalesContractCorrectionEdit(tx, {
        contractId: contract.id,
        actorUserId: seller.id,
        note: 'مبلغ قرارداد اصلاح شد.',
        policyVersion: 1,
        now: fixtureTime('2026-08-17T08:00:00.000Z'),
      });
      assert.deepEqual({
        sourceStatus: edited.correction.status,
        predecessorStatus: edited.predecessor.status,
        dutyAction: edited.successor.sourceActionCode,
        assignee: edited.successor.currentAssigneeUserId,
      }, {
        sourceStatus: 'SALES_EDITED',
        predecessorStatus: 'COMPLETED',
        dutyAction: 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION',
        assignee: null,
      });

      await assert.rejects(completeSalesContractCorrectionEdit(tx, {
        contractId: contract.id,
        actorUserId: seller.id,
        note: 'ذخیره دوم نباید مجاز باشد.',
        policyVersion: 1,
        now: fixtureTime('2026-08-17T08:05:00.000Z'),
      }), /DUTY_SALES_EDIT_ALREADY_CONSUMED/);

      await assert.rejects(respondToCrossWorkspaceDuty(tx, {
        dutyId: edited.successor.id,
        actorUserId: seller.id,
        actionCode: 'VERIFY',
        expectedSourceVersion: 4,
        expectedEnvelopeVersion: 1,
        reason: null,
        policyVersion: 1,
        now: fixtureTime('2026-08-17T09:00:00.000Z'),
      }), /DUTY_ASSIGNEE_INELIGIBLE|SEPARATION_OF_DUTIES_CONFLICT/);

      const returned = await respondToCrossWorkspaceDuty(tx, {
        dutyId: edited.successor.id,
        actorUserId: processor.id,
        actionCode: 'RETURN_TO_SELLER',
        expectedSourceVersion: 4,
        expectedEnvelopeVersion: 1,
        reason: 'اصلاح تکمیلی به تصمیم مدیر نیاز دارد.',
        policyVersion: 1,
        now: fixtureTime('2026-08-17T09:05:00.000Z'),
      });
      assert.deepEqual({
        sourceStatus: returned.correction.status,
        dutyAction: returned.successor.sourceActionCode,
        sourceVersion: returned.successor.sourceVersion,
      }, {
        sourceStatus: 'ACKNOWLEDGED',
        dutyAction: 'ACCOUNTING_DECIDE_CONTRACT_CORRECTION',
        sourceVersion: 5,
      });

      const reapproved = await respondToCrossWorkspaceDuty(tx, {
        dutyId: returned.successor.id,
        actorUserId: processor.id,
        actionCode: 'APPROVE',
        expectedSourceVersion: 5,
        expectedEnvelopeVersion: 1,
        reason: null,
        policyVersion: 1,
        now: fixtureTime('2026-08-17T09:10:00.000Z'),
      });
      assert.equal(reapproved.successor.sourceVersion, 6);
      const reedited = await completeSalesContractCorrectionEdit(tx, {
        contractId: contract.id,
        actorUserId: seller.id,
        note: 'اصلاح تکمیلی ذخیره شد.',
        policyVersion: 1,
        now: fixtureTime('2026-08-17T09:20:00.000Z'),
      });
      assert.equal(reedited.successor.sourceVersion, 7);
      const verified = await respondToCrossWorkspaceDuty(tx, {
        dutyId: reedited.successor.id,
        actorUserId: processor.id,
        actionCode: 'VERIFY',
        expectedSourceVersion: 7,
        expectedEnvelopeVersion: 1,
        reason: 'اصلاح قرارداد بررسی و تأیید شد.',
        policyVersion: 1,
        now: fixtureTime('2026-08-17T09:25:00.000Z'),
      });
      assert.deepEqual({
        sourceStatus: verified.correction.status,
        predecessorStatus: verified.predecessor.status,
        successor: verified.successor,
      }, {
        sourceStatus: 'RESOLVED',
        predecessorStatus: 'COMPLETED',
        successor: null,
      });

      throw rollback;
    }, { timeout: 180_000 }), rollback);
  } finally {
    await prisma.$disconnect();
  }
});

test('competing Seller requests create exactly one active correction chain', async () => {
  const prisma = new PrismaClient();
  const suffix = `seller-correction-concurrency-${Date.now()}`;
  const seeded = await prisma.$transaction(async (tx) => {
    const [seller, processor] = await Promise.all([
      tx.user.create({ data: {
        email: `${suffix}-seller@example.invalid`, username: `${suffix}-seller`, password: 'not-a-login-secret',
        firstName: 'Concurrent', lastName: 'Seller',
      } }),
      tx.user.create({ data: {
        email: `${suffix}-processor@example.invalid`, username: `${suffix}-processor`, password: 'not-a-login-secret',
        firstName: 'Concurrent', lastName: 'Processor',
      } }),
    ]);
    const [department, customer] = await Promise.all([
      tx.department.create({ data: { name: `${suffix}-department`, namePersian: `${suffix}-department-fa` } }),
      tx.crmCustomer.create({ data: { firstName: 'Concurrent', lastName: 'Customer', createdBy: seller.id } }),
    ]);
    const contract = await tx.salesContract.create({ data: {
      contractNumber: `SC-${suffix}`, title: 'Concurrent correction', titlePersian: 'اصلاح هم‌زمان',
      content: 'Contract content', customerId: customer.id, departmentId: department.id,
      createdBy: seller.id, responsibleSellerId: seller.id,
    } });
    await Promise.all([
      tx.workspacePermission.create({ data: {
        userId: processor.id, workspace: 'accounting', permissionLevel: 'admin', grantedBy: seller.id,
      } }),
      tx.featurePermission.create({ data: {
        userId: processor.id, workspace: 'accounting', feature: 'accounting_corrections_manage',
        permissionLevel: 'admin', grantedBy: seller.id,
      } }),
    ]);
    return { seller, processor, department, customer, contract };
  });
  const first = new PrismaClient();
  const second = new PrismaClient();
  try {
    const request = (database: PrismaClient, idempotencyKey: string) => requestSalesContractCorrection(database, {
      contractId: seeded.contract.id,
      actorUserId: seeded.seller.id,
      category: 'OTHER',
      priority: 'MEDIUM',
      reason: 'تنها یک زنجیره فعال باید ایجاد شود.',
      idempotencyKey,
      now: fixtureTime('2026-08-16T08:00:00.000Z'),
    });
    const outcomes = await Promise.allSettled([
      request(first, `${suffix}:first`),
      request(second, `${suffix}:second`),
    ]);
    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    const rejected = outcomes.find(({ status }) => status === 'rejected');
    assert.equal(
      rejected?.status === 'rejected' && rejected.reason instanceof Error ? rejected.reason.message : null,
      'DUTY_ACTIVE_CHAIN_CONFLICT',
    );
  } finally {
    await Promise.all([first.$disconnect(), second.$disconnect()]);
    await prisma.$transaction(async (tx) => {
      const corrections = await tx.accountingCorrectionRequest.findMany({
        where: { contractId: seeded.contract.id }, select: { id: true },
      });
      const correctionIds = corrections.map(({ id }) => id);
      const duties = await tx.crossWorkspaceDuty.findMany({
        where: { sourceType: 'SALES_CONTRACT_CORRECTION', sourceId: { in: correctionIds } }, select: { id: true },
      });
      const dutyIds = duties.map(({ id }) => id);
      await tx.crossWorkspaceDutyNotificationIdentity.deleteMany({ where: { dutyId: { in: dutyIds } } });
      await tx.crossWorkspaceDutyAuditVersion.deleteMany({ where: { dutyId: { in: dutyIds } } });
      await tx.crossWorkspaceDutyAssignmentHistory.deleteMany({ where: { dutyId: { in: dutyIds } } });
      await tx.crossWorkspaceDuty.deleteMany({ where: { id: { in: dutyIds } } });
      await tx.accountingAuditLog.deleteMany({ where: { contractId: seeded.contract.id } });
      await tx.accountingCorrectionRequest.deleteMany({ where: { id: { in: correctionIds } } });
      await tx.salesContract.delete({ where: { id: seeded.contract.id } });
      await tx.crmCustomer.delete({ where: { id: seeded.customer.id } });
      await tx.department.delete({ where: { id: seeded.department.id } });
      await tx.featurePermission.deleteMany({ where: { userId: { in: [seeded.seller.id, seeded.processor.id] } } });
      await tx.workspacePermission.deleteMany({ where: { userId: { in: [seeded.seller.id, seeded.processor.id] } } });
      await tx.user.deleteMany({ where: { id: { in: [seeded.seller.id, seeded.processor.id] } } });
    }, { timeout: 120_000 });
    await prisma.$disconnect();
  }
});

test('competing Sales saves consume an approved correction opportunity exactly once', async () => {
  const prisma = new PrismaClient();
  const suffix = `seller-correction-save-concurrency-${Date.now()}`;
  const seeded = await prisma.$transaction(async (tx) => {
    const [seller, accountingAdmin] = await Promise.all([
      tx.user.create({ data: {
        email: `${suffix}-seller@example.invalid`, username: `${suffix}-seller`, password: 'not-a-login-secret',
        firstName: 'Save', lastName: 'Seller',
      } }),
      tx.user.create({ data: {
        email: `${suffix}-accounting@example.invalid`, username: `${suffix}-accounting`, password: 'not-a-login-secret',
        firstName: 'General', lastName: 'Manager', role: 'MANAGER',
      } }),
    ]);
    const [department, customer] = await Promise.all([
      tx.department.create({ data: { name: `${suffix}-department`, namePersian: `${suffix}-department-fa` } }),
      tx.crmCustomer.create({ data: { firstName: 'Save', lastName: 'Customer', createdBy: seller.id } }),
    ]);
    const contract = await tx.salesContract.create({ data: {
      contractNumber: `SC-${suffix}`, title: 'Save concurrency', titlePersian: 'ذخیره هم‌زمان',
      content: 'Contract content', customerId: customer.id, departmentId: department.id,
      createdBy: seller.id, responsibleSellerId: seller.id,
    } });
    await Promise.all([
      tx.workspacePermission.create({ data: {
        userId: accountingAdmin.id, workspace: 'accounting', permissionLevel: 'admin', grantedBy: accountingAdmin.id,
      } }),
      tx.featurePermission.create({ data: {
        userId: accountingAdmin.id, workspace: 'accounting', feature: 'accounting_corrections_manage',
        permissionLevel: 'edit', grantedBy: accountingAdmin.id,
      } }),
      tx.featurePermission.create({ data: {
        userId: accountingAdmin.id, workspace: 'accounting', feature: 'accounting_corrections_approve',
        permissionLevel: 'edit', grantedBy: accountingAdmin.id,
      } }),
    ]);
    return { seller, accountingAdmin, department, customer, contract };
  }, { timeout: 120_000 });
  const first = new PrismaClient();
  const second = new PrismaClient();
  try {
    const created = await requestSalesContractCorrection(prisma, {
      contractId: seeded.contract.id,
      actorUserId: seeded.seller.id,
      category: 'OTHER',
      priority: 'MEDIUM',
      reason: 'فرصت اصلاح فقط یک بار مصرف شود.',
      idempotencyKey: `${suffix}:request`,
    });
    assert.equal((await getCrossWorkspaceDutySummary(prisma, {
      actorUserId: seeded.accountingAdmin.id,
      workspaceCode: 'ACCOUNTING',
    })).canManageTriage, true);
    await claimCrossWorkspaceDuty(prisma, {
      dutyId: created.duty.id, actorUserId: seeded.accountingAdmin.id, policyVersion: 1,
    });
    const forwarded = await respondToCrossWorkspaceDuty(prisma, {
      dutyId: created.duty.id, actorUserId: seeded.accountingAdmin.id,
      actionCode: 'FORWARD_TO_MANAGER',
      expectedSourceVersion: 1, expectedEnvelopeVersion: 1,
      reason: 'تصمیم مدیر لازم است.', policyVersion: 1,
    });
    await respondToCrossWorkspaceDuty(prisma, {
      dutyId: forwarded.successor.id, actorUserId: seeded.accountingAdmin.id,
      actionCode: 'APPROVE', expectedSourceVersion: 2, expectedEnvelopeVersion: 1,
      reason: null, policyVersion: 1,
    });
    const save = (database: PrismaClient, note: string) => completeSalesContractCorrectionEdit(database, {
      contractId: seeded.contract.id,
      actorUserId: seeded.seller.id,
      note,
      policyVersion: 1,
    });
    const outcomes = await Promise.allSettled([
      save(first, 'ذخیره هم‌زمان اول'),
      save(second, 'ذخیره هم‌زمان دوم'),
    ]);
    assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
    const correction = await prisma.accountingCorrectionRequest.findFirstOrThrow({
      where: { contractId: seeded.contract.id },
    });
    assert.equal(correction.status, 'SALES_EDITED');
    assert.equal(await prisma.crossWorkspaceDuty.count({ where: {
      sourceType: 'SALES_CONTRACT_CORRECTION', sourceId: correction.id,
      sourceActionCode: 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION', status: 'OPEN',
    } }), 1);
  } finally {
    await Promise.all([first.$disconnect(), second.$disconnect()]);
    await prisma.$transaction(async (tx) => {
      const corrections = await tx.accountingCorrectionRequest.findMany({
        where: { contractId: seeded.contract.id }, select: { id: true },
      });
      const correctionIds = corrections.map(({ id }) => id);
      const duties = await tx.crossWorkspaceDuty.findMany({
        where: { sourceType: 'SALES_CONTRACT_CORRECTION', sourceId: { in: correctionIds } }, select: { id: true },
      });
      const dutyIds = duties.map(({ id }) => id);
      await tx.crossWorkspaceDutyNotificationIdentity.deleteMany({ where: { dutyId: { in: dutyIds } } });
      await tx.crossWorkspaceDutyAuditVersion.deleteMany({ where: { dutyId: { in: dutyIds } } });
      await tx.crossWorkspaceDutyAssignmentHistory.deleteMany({ where: { dutyId: { in: dutyIds } } });
      await tx.crossWorkspaceDuty.deleteMany({ where: { id: { in: dutyIds } } });
      await tx.accountingAuditLog.deleteMany({ where: { contractId: seeded.contract.id } });
      await tx.accountingCorrectionRequest.deleteMany({ where: { id: { in: correctionIds } } });
      await tx.salesContract.delete({ where: { id: seeded.contract.id } });
      await tx.crmCustomer.delete({ where: { id: seeded.customer.id } });
      await tx.department.delete({ where: { id: seeded.department.id } });
      await tx.user.deleteMany({ where: { id: { in: [seeded.seller.id, seeded.accountingAdmin.id] } } });
    }, { timeout: 120_000 });
    await prisma.$disconnect();
  }
});
