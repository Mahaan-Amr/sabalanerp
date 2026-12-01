import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

export const url = process.env.LOCAL_QA_DATABASE_URL;
export async function inFixture(work: (db: PrismaClient, tx: Prisma.TransactionClient) => Promise<void>) {
  assert.ok(url);
  const target = new URL(url);
  assert.ok(['127.0.0.1', 'localhost', 'postgres'].includes(target.hostname) && /^\/(?:sabalanerp|sab520_qa_\d+)$/.test(target.pathname));
  const client = new PrismaClient({datasources: {db: {url}}});
  const done = new Error('rollback fixture');
  try {
    await assert.rejects(client.$transaction(async tx => {
      let queue: Promise<unknown> = Promise.resolve();
      const db = new Proxy(tx, {get(target, key, receiver) {
        return key === '$transaction' ? (fn: (transaction: typeof tx) => unknown) => (queue = queue.then(() => fn(tx))) : Reflect.get(target, key, receiver);
      }}) as unknown as PrismaClient;
      await work(db, tx);
      throw done;
    }, {timeout: 60000}), error => { if (error !== done) throw error; return true; });
  } finally { await client.$disconnect(); }
}

export async function ordinarySales(tx: Prisma.TransactionClient, query: {month: string; metric: string}, received: Date) {
  const name = randomUUID();
  const department = await tx.department.create({data: {name, namePersian: name}});
  const customer = await tx.crmCustomer.create({data: {firstName: 'مشتری', lastName: name}});
  const sellers = await Promise.all(['A','B'].map(async suffix => {
    const username = name + suffix;
    const user = await tx.user.create({data: {username, email: username + '@example.invalid', firstName: 'فروشنده', lastName: suffix,
      password: 'unused', departmentId: department.id}});
    await tx.sellerCommitmentRevision.create({data: {...query, sellerId: user.id, actorId: user.id, revision: 1,
      requestId: randomUUID(), targetToman: '10000000000'}});
    return {userId: user.id, role: user.role, departmentId: department.id, canManage: false, canCompany: false};
  }));
  const contracts = await Promise.all(sellers.map((seller, index) => tx.salesContract.create({data: {
    contractNumber: name + index, customerId: customer.id, departmentId: department.id, title: name, titlePersian: name,
    content: '', realizedSellerId: seller.userId, firstFinancialRecordAt: received,
    createdBy: sellers[1-index].userId, responsibleSellerId: sellers[1-index].userId,
  }})));
  return {sellers, contracts, customer};
}
