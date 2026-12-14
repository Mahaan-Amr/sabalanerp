import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { prisma, disconnectDatabase } from '../../lib/prisma';
import { ContractConfirmationService } from '../contractConfirmationService';
import { deliverContractCancellationNotice } from '../contractCancellationNotice';

// The runner owns a newly created schema-only database on sabalanerp-local.
// The green side commits before rollback. The blue side opens a new DB query.
export async function createWitness() {
  const target = new URL(process.env.DATABASE_URL || '');
  const name = process.env.ERP_CUTOVER_QA_DATABASE || '';
  assert.match(name, /^qa_erp_cutover_[a-f0-9]{32}$/);
  assert.equal(target.hostname, 'postgres');
  assert.equal(target.port, '5432');
  assert.equal(target.pathname, '/' + name);
  const [identity] = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  assert.equal(identity.db, name);
  const key = randomUUID();
  const department = await prisma.department.create({ data: { name: key, namePersian: key } });
  const actor = await prisma.user.create({ data: { username: key, email: key + '@example.invalid',
    password: 'disabled', firstName: 'QA', lastName: 'Cutover', role: 'USER', departmentId: department.id } });
  const customer = await prisma.crmCustomer.create({ data: { firstName: 'QA', lastName: key,
    phoneNumbers: { create: { number: '09120000002', type: 'mobile', isPrimary: true } } } });
  const service = new ContractConfirmationService();
  const number = 'CUTOVER-' + key;
  let submissions = 0;
  const gateway = { sendContractCancellationMessage: async () => {
    submissions++;
    return { success: true, messageId: 404 };
  } };
  return {
    submissions: () => submissions,
    close: disconnectDatabase,
    async handle(req: IncomingMessage, res: ServerResponse) {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/cutover-contract');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const command = Buffer.concat(chunks).toString();
      if (command === 'create') {
        await prisma.salesContract.create({ data: { contractNumber: number, title: 'Cutover QA', titlePersian: 'آزمون',
          content: 'QA', createdBy: actor.id, responsibleSellerId: actor.id, departmentId: department.id,
          customerId: customer.id, totalAmount: 23071875, status: 'DRAFT', commercialFlowVersion: 1, commercialRevision: 2,
        } });
        const contract = await prisma.salesContract.findUniqueOrThrow({ where: { contractNumber: number } });
        await prisma.contractPublicConfirmation.create({ data: { contractId: contract.id, tokenHash: randomUUID(),
          phoneNumber: '09120000002', otpCodeHash: 'qa', otpExpiresAt: new Date(), linkExpiresAt: new Date(),
          status: 'VERIFIED', verifiedAt: new Date(), commercialRevision: 1, lastSentAt: new Date() } });
      } else assert.equal(command, 'retry');
      const contract = await prisma.salesContract.findUniqueOrThrow({ where: { contractNumber: number } });
      await service.cancelContract({ contractId: contract.id, requestedBy: actor.id, canCancelApproved: true });
      const notices = await prisma.contractCancellationNotice.findMany({ where: { contractId: contract.id } });
      assert.equal(notices.length, 1);
      await deliverContractCancellationNotice(prisma, notices[0].id, gateway);
      const attempts = await prisma.contractCancellationNoticeAttempt.findMany({ where: { noticeId: notices[0].id } });
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0].status, 'SENT');
      res.end(JSON.stringify({ id: contract.id, number: contract.contractNumber, amount: String(contract.totalAmount),
        noticeId: notices[0].id, attemptId: attempts[0].id, sent: submissions }));
    },
  };
}

