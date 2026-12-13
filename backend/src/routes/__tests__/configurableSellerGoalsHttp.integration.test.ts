import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';

const databaseUrl = process.env.LOCAL_QA_DATABASE_URL
  || 'postgresql://postgres:sabalanerp-local-only@127.0.0.1:55432/sabalanerp?connection_limit=4&pool_timeout=10';
const location = new URL(databaseUrl);
assert.ok(['localhost', '127.0.0.1'].includes(location.hostname) && location.port === '55432'
  && /^\/(?:sabalanerp|sabalanerp_qa_[a-z0-9_]+)$/.test(location.pathname));
process.env.DATABASE_URL = databaseUrl;

type Actor = 'manager' | 'seller' | 'outside' | 'admin';
type Api = <T>(actor: Actor, path: string, expectedStatus: number, method?: string, body?: unknown) => Promise<T>;

async function withGoalsApi(run: (fixture: {
  api: Api; managerId: string; sellerId: string; outsideId: string; departmentId: string;
  prisma: typeof import('../../lib/prisma').prisma;
}) => Promise<void>) {
  const { prisma, disconnectDatabase } = await import('../../lib/prisma');
  const { createAuthoritativeSession, SESSION_COOKIE } = await import('../../services/identitySessionService');
  const { default: router } = await import('../sellerCommitments');
  const [departmentId, outsideDepartmentId, managerId, sellerId, outsideId, adminId] =
    Array.from({ length: 6 }, () => randomUUID());
  const actors = { manager: managerId, seller: sellerId, outside: outsideId, admin: adminId };
  const ids = Object.values(actors);
  const app = express();
  app.use(express.json());
  app.use('/api/sales/commitments', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sales/commitments`;
  try {
    await prisma.department.createMany({ data: [departmentId, outsideDepartmentId]
      .map(id => ({ id, name: id, namePersian: id })) });
    for (const id of ids) {
      await prisma.user.create({ data: {
        id, username: id, email: id + '@example.invalid', firstName: 'فروشنده', lastName: id,
        role: id === adminId ? 'ADMIN' : 'USER',
        password: 'unused', departmentId: id === adminId ? null : id === outsideId ? outsideDepartmentId : departmentId,
        workspacePermissions: { create: {
          workspace: 'sales', permissionLevel: id === managerId || id === outsideId ? 'admin' : 'view',
        } },
      } });
    }
    const tokens = new Map<string, string>();
    for (const id of ids) tokens.set(id, (await createAuthoritativeSession(prisma, id, {})).token);
    async function api<T>(actor: Actor, path: string, expectedStatus: number, method = 'GET', body?: unknown) {
      const response = await fetch(base + (path.startsWith('/team-goals') ? '' : '/configurable') + path, {
        method,
        headers: { cookie: `${SESSION_COOKIE}=${tokens.get(actors[actor])}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const payload = await response.text();
      assert.equal(response.status, expectedStatus, method + ' ' + path + ' ' + payload);
      const { success, data } = JSON.parse(payload) as { success: boolean; data: T };
      assert.equal(success, expectedStatus < 400);
      return data;
    }
    await run({ api, managerId, sellerId, outsideId, departmentId, prisma });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    try {
      const versions = await prisma.sellerGoalIndicatorVersion.findMany({
        where: { actorId: { in: ids } }, select: { indicatorId: true },
      });
      const indicatorIds = { in: versions.map(row => row.indicatorId) };
      const matchingGoals = { OR: [{ sellerId: { in: ids } }, { indicatorId: indicatorIds }] };
      const matchingTeamGoals = {createdById: {in: ids}};
      await prisma.salesTeamGoalRevision.deleteMany({where: {goal: matchingTeamGoals}});
      await prisma.salesTeamGoalMember.deleteMany({where: {goal: matchingTeamGoals}});
      await prisma.salesTeamGoal.deleteMany({where: matchingTeamGoals});
      await prisma.sellerGoalRevision.deleteMany({ where: { goal: matchingGoals } });
      await prisma.sellerGoal.deleteMany({ where: matchingGoals });
      await prisma.sellerGoalIndicatorVersion.deleteMany({ where: { indicatorId: indicatorIds } });
      await prisma.sellerGoalIndicator.deleteMany({ where: { id: indicatorIds } });
      await prisma.authSession.deleteMany({ where: { userId: { in: ids } } });
      await prisma.recognizedBrowserProfile.deleteMany({ where: { userId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.department.deleteMany({ where: { id: { in: [departmentId, outsideDepartmentId] } } });
    } finally {
      await disconnectDatabase();
    }
  }
}

type Indicator = { id: string; version: number; label: string; archived: boolean; editable: boolean; departmentId: string | null };
type Catalog = {
  canManage: boolean; templates: Array<{ key: string; filters: string[] }>;
  sellers: Array<{ id: string; departmentId: string | null }>; indicators: Indicator[];
};
type Goal = { id: string; sellerId: string; indicatorVersion: number; label: string; target: string;
  actual: string | null; percentage: number | null; remaining: string | null; version: number; editable: boolean; archived: boolean };
type Details = { goal: Goal; history: Array<{ target: string; version: number; archived: boolean; actorName: string }>;
  evidence: Array<{ occurredAt: string; value: string }> };
type Assignment = { goals: Array<{ id: string }> };
const finalizedCount = { label: 'هدف قراردادهای قطعی', templateKey: 'FINALIZED_CONTRACT_COUNT', filters: { saleKind: 'ORDINARY' } };
const oneDayFrom = (day: string) => new Date(new Date(day).valueOf() + 86_400_000).toISOString().slice(0, 10);
const todayInTehran = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran',
  year: 'numeric', month: '2-digit', day: '2-digit',
}).format();

test('team goals retain live seller attribution and private history after a revision author loses access', () =>
  withGoalsApi(async ({api, prisma, managerId, sellerId, outsideId, departmentId}) => {
    const {persianMonthKey} = await import('../../services/sellerCommitments/month');
    const today = todayInTehran();
    const month = persianMonthKey(new Date());
    const customer = await prisma.crmCustomer.create({data: {firstName: 'مشتری', lastName: departmentId}});
    const newCustomer = await prisma.crmCustomer.create({data: {firstName: 'مشتری دوم', lastName: departmentId}});
    const outsideCustomer = await prisma.crmCustomer.create({data: {firstName: 'مشتری بیرون', lastName: departmentId}});
    const customerIds = [customer.id, newCustomer.id, outsideCustomer.id];
    async function recordSale(owner: string, amount: string, party: string, saleDepartmentId: string) {
      const contract = await prisma.salesContract.create({data: {
        contractNumber: randomUUID(), customerId: party, createdBy: owner, title: saleDepartmentId,
        titlePersian: saleDepartmentId, content: '', departmentId: saleDepartmentId, responsibleSellerId: owner,
        currency: 'IRR', totalAmount: amount, commercialFlowVersion: 1, commercialRevision: 1,
        salesApprovalRevision: 1, customerAcceptanceRevision: 1, status: 'SIGNED',
      }});
      await prisma.accountingAuditLog.create({data: {
        action: 'COMMERCIAL_CUSTOMER_PAPER_ACCEPTED', actorId: owner, entityType: 'SalesContract', contractId: contract.id,
        entityId: contract.id, afterState: JSON.parse(JSON.stringify(contract)),
      }});
    }
    try {
      await recordSale(sellerId, '70000000000', customer.id, departmentId);
      await recordSale(managerId, '30000000000', customer.id, departmentId);
      const members = [{sellerId, target: '6000000000'}, {sellerId: managerId, target: null}];
      const command = {requestId: randomUUID(), name: departmentId, month, metric: 'FINALIZED_CONTRACT', target: '10000000000', members};
      const team = '/team-goals';
      await api('seller', team, 403, 'POST', command);
      await api('manager', team, 400, 'POST', {...command, target: '1'});
      await api('manager', team, 403, 'POST', {...command, members: [members[0], {sellerId: outsideId}]});
      const {id} = await api<{id: string}>('manager', team, 200, 'POST', command);
      assert.deepEqual(await api('manager', team, 200, 'POST', command), {id});
      await api('manager', team, 409, 'POST', {...command, target: '12000000000'});
      const listing = (actor: Actor, query: string) => api<{goals: (Goal & {
        members: Array<{sellerId: string; actual: string; target: string | null; share: number | null}>;
      })[]}>(actor, team + query, 200);
      const manager = (await listing('manager', '?month=' + month)).goals.find(goal => goal.id === id)!;
      assert.equal(manager.actual, '10000000000');
      assert.equal(manager.percentage, 100);
      assert.equal(manager.members.length, 2);
      assert.equal(manager.members.find(member => member.sellerId === managerId)?.target, null);
      const personal = (await listing('seller', '?active=true&personal=true')).goals[0];
      assert.equal(personal.actual, manager.actual);
      assert.deepEqual(personal.members.map(row => [row.sellerId, row.actual, row.target, row.share]),
        [[sellerId, '7000000000', '6000000000', 70]]);
      assert.deepEqual((await listing('outside', '?month=' + month)).goals, []);
      await api('outside', `${team}/${id}/history`, 404);
      await api('manager', `${team}/${id}`, 400, 'PUT', {
        expectedVersion: 1, target: '11000000000', members: [members[0], {sellerId: outsideId}],
      });
      await api('manager', `${team}/${id}`, 200, 'PUT', {expectedVersion: 1, target: '11000000000', members});
      await api('manager', `${team}/${id}`, 409, 'DELETE', {expectedVersion: 1});
      await api('manager', `${team}/${id}`, 200, 'DELETE', {expectedVersion: 2});
      const history = await api<Array<{target: string; members: typeof members}>>('seller', `${team}/${id}/history`, 200);
      assert.deepEqual(history.map(row => [row.target, row.members.map(member => member.sellerId)]),
        [['11000000000', [sellerId]], ['11000000000', [sellerId]], ['10000000000', [sellerId]]]);
      assert.deepEqual((await listing('seller', '?active=true')).goals, []);

      const indicator = await api<Indicator>('manager', '/indicators', 200, 'POST', {
        ...finalizedCount, templateKey: 'FINALIZED_CUSTOMER_COUNT',
      });
      const ranged = await api<{id: string}>('manager', team, 200, 'POST', {
        name: departmentId, requestId: randomUUID(), indicatorId: indicator.id, expectedIndicatorVersion: indicator.version,
        startsOn: today, endsOn: oneDayFrom(today), target: '2', members: [{sellerId, target: '1'}, {sellerId: managerId}],
      });
      const goal = (await listing('manager', '?kind=ranged')).goals.find(row => row.id === ranged.id)!;
      assert.equal(goal.actual, '1');
      assert.equal(goal.percentage, 50);
      assert.deepEqual(goal.members.map(row => [row.actual, row.share]), [['1', null], ['1', null]]);
      await api('manager', '/indicators/' + indicator.id, 200, 'PUT', {...finalizedCount, expectedVersion: indicator.version});
      assert.equal((await listing('manager', '?kind=ranged')).goals.find(row => row.id === ranged.id)?.actual, '1');

      const currentMonth = await api<{id: string}>('manager', team, 200, 'POST', {...command, requestId: randomUUID()});
      await api('manager', `${team}/${currentMonth.id}`, 200, 'PUT', {expectedVersion: 1, target: '10000000000', members});
      await prisma.workspacePermission.update({where: {userId_workspace: {userId: managerId, workspace: 'sales'}},
        data: {permissionLevel: 'none'}});
      await api('manager', team + '?month=' + month, 403);
      await recordSale(sellerId, '40000000000', newCustomer.id, departmentId);
      const outsider = await prisma.user.findUniqueOrThrow({where: {id: outsideId}, select: {departmentId: true}});
      await recordSale(sellerId, '90000000000', outsideCustomer.id, outsider.departmentId!);

      const liveMonth = (await listing('seller', '?month=' + month)).goals.find(row => row.id === currentMonth.id)!;
      assert.equal(liveMonth.actual, '14000000000');
      assert.equal(liveMonth.percentage, 140);
      assert.deepEqual(liveMonth.members.map(row => [row.sellerId, row.actual]), [[sellerId, '11000000000']]);
      const liveRange = (await listing('seller', '?kind=ranged')).goals.find(row => row.id === ranged.id)!;
      assert.equal(liveRange.actual, '2');
      assert.equal(liveRange.percentage, 100);
      assert.deepEqual(liveRange.members.map(row => [row.sellerId, row.actual]), [[sellerId, '2']]);
      const archivedMonth = (await listing('seller', '?month=' + month + '&includeArchived=true')).goals.find(row => row.id === id);
      assert.equal(archivedMonth?.actual, '14000000000');
      assert.deepEqual((await listing('outside', '?month=' + month)).goals, []);
    } finally {
      await prisma.accountingAuditLog.deleteMany({where: {actorId: {in: [sellerId, managerId]}}});
      await prisma.salesContract.deleteMany({where: {customerId: {in: customerIds}}});
      await prisma.crmCustomer.deleteMany({where: {id: {in: customerIds}}});
    }
  }));

test('a Sales manager can open the configurable catalog and see eligible sellers in their own department', () =>
  withGoalsApi(async ({ api, managerId, sellerId, outsideId, departmentId }) => {
    const { canManage, templates, sellers } = await api<Catalog>('manager', '/catalog', 200);
    assert.equal(canManage, true);
    assert.ok(templates.some(template => template.key === 'FINALIZED_CONTRACT'));
    assert.deepEqual(sellers.map(seller => seller.id).sort(), [managerId, sellerId].sort());
    assert.ok(sellers.every(seller => seller.departmentId === departmentId));
    const indicator = await api<Indicator>('manager', '/indicators', 200, 'POST', finalizedCount);
    const company = await api<Catalog>('admin', '/catalog', 200);
    assert.equal(company.indicators.find(item => item.id === indicator.id)?.departmentId, departmentId);
    assert.equal(company.sellers.find(item => item.id === sellerId)?.departmentId, departmentId);
    const outsideSeller = company.sellers.find(item => item.id === outsideId);
    assert.ok(outsideSeller?.departmentId);
    assert.notEqual(outsideSeller.departmentId, departmentId);
    const personal = await api<Catalog>('seller', '/catalog', 200);
    assert.equal(personal.canManage, false);
    assert.deepEqual(personal.sellers, []);
  }));

test('a narrow product-view denial applies before a product goal can probe catalog identities', () =>
  withGoalsApi(async ({ api, prisma, managerId, sellerId }) => {
    const metric = { templateKey: 'FINALIZED_PRODUCT_QUANTITY_M', filters: { productId: randomUUID() } };
    const day = todayInTehran();
    const preview = { ...metric, sellerId, startsOn: day, endsOn: day };
    const indicator = await api<Indicator>('manager', '/indicators', 200, 'POST', finalizedCount);
    const edit = { ...metric, label: 'هدف طول', expectedVersion: indicator.version };
    await api('manager', '/preview', 400, 'POST', preview);
    await prisma.featurePermission.create({ data: {
      userId: managerId, workspace: 'sales', feature: 'sales_products_view', permissionLevel: 'none',
    } });
    await api('manager', '/preview', 403, 'POST', preview);
    await api('manager', '/indicators', 403, 'POST', { ...metric, label: edit.label });
    await api('manager', '/indicators/' + indicator.id, 403, 'PUT', edit);
    await api('manager', '/indicators/' + indicator.id, 200, 'DELETE', { expectedVersion: indicator.version });
  }));

test('an atomic assignment pins its definition and scoped sellers can read only their own goals', () =>
  withGoalsApi(async ({ api, managerId, sellerId, outsideId }) => {
    const today = todayInTehran();
    const nextDay = oneDayFrom(today);
    const indicator = await api<Indicator>('manager', '/indicators', 200, 'POST', finalizedCount);
    const listing = await api<Catalog>('outside', '/catalog', 200);
    assert.ok(!listing.indicators.some(item => item.id === indicator.id));
    await api('seller', '/indicators', 403, 'POST', finalizedCount);
    await api('manager', '/indicators', 400, 'POST', { ...finalizedCount, filters: { saleKind: 'UNKNOWN' } });
    const productTemplate = (await api<Catalog>('manager', '/catalog', 200)).templates
      .find(row => row.filters.includes('productId'));
    assert.ok(productTemplate);
    await api('manager', '/indicators', 400, 'POST', {
      ...finalizedCount, templateKey: productTemplate.key, filters: { productId: randomUUID() },
    });
    const command = { indicatorId: indicator.id, expectedIndicatorVersion: indicator.version, startsOn: today, endsOn: nextDay,
      targets: [{ sellerId, target: '10' }, { sellerId: managerId, target: '15' }] };
    await api('manager', '/goals', 403, 'POST', {
      ...command, targets: [command.targets[0], { sellerId: outsideId, target: '7' }],
    });
    await api('manager', '/goals', 400, 'POST', {
      ...command, targets: [command.targets[0], { sellerId: managerId, target: '1.5' }],
    });
    const { goals: [first, second] } = await api<Assignment>('manager', '/goals', 200, 'POST', command);
    await api('manager', '/goals', 409, 'POST', command);
    await api('outside', '/goals/' + first.id, 404);
    await api('seller', '/goals/' + second.id, 404);
    await api('seller', '/goals/' + first.id, 403, 'PUT', { target: '1', expectedVersion: 1 });
    const personal = await api<{ goals: Goal[] }>('seller', '/goals?active=true', 200);
    assert.deepEqual(personal.goals.map(goal => goal.id), [first.id]);
    const managerPersonal = await api<{ goals: Goal[] }>('manager', '/goals?personal=true&active=true', 200);
    assert.deepEqual(managerPersonal.goals.map(goal => goal.id), [second.id]);
    const versioned = await api<Indicator>('manager', '/indicators/' + indicator.id, 200, 'PUT', {
      ...finalizedCount, label: 'هدف مبلغ قرارداد', templateKey: 'FINALIZED_CONTRACT', expectedVersion: 1,
    });
    assert.equal(versioned.version, 2);
    await api('manager', '/goals', 409, 'POST', { ...command, startsOn: nextDay });
    const { goals: [overlapping] } = await api<Assignment>('manager', '/goals', 200, 'POST', {
      ...command, startsOn: nextDay, expectedIndicatorVersion: 2, targets: [{ sellerId, target: '10.012345678901' }],
    });
    const comparison = await api<{ goals: Goal[]; pages: number }>('manager',
      `/goals?indicatorId=${indicator.id}&indicatorVersion=1&startsOn=${today}&endsOn=${nextDay}&pageSize=1`, 200);
    assert.equal(comparison.pages, 2);
    assert.equal(comparison.goals.length, 1);
    assert.equal(comparison.goals[0].label, finalizedCount.label);
    assert.equal((await api<Details>('seller', '/goals/' + overlapping.id, 200)).goal.target, '10.012345678901');
    await api('manager', '/indicators/' + indicator.id, 200, 'DELETE', { expectedVersion: 2 });
    await api('manager', '/goals', 409, 'POST', { ...command, endsOn: oneDayFrom(nextDay), expectedIndicatorVersion: 2 });
    const detail = await api<Details>('seller', '/goals/' + first.id, 200);
    assert.equal(detail.goal.indicatorVersion, 1);
    assert.equal(detail.goal.label, finalizedCount.label);
  }));

test('only one concurrent target change wins, and archiving keeps the target history', () =>
  withGoalsApi(async ({ api, sellerId }) => {
    const today = todayInTehran();
    const indicator = await api<Indicator>('admin', '/indicators', 200, 'POST', finalizedCount);
    const visible = await api<Catalog>('manager', '/catalog', 200);
    assert.equal(visible.indicators.find(row => row.id === indicator.id)?.editable, false);
    await api('manager', '/indicators/' + indicator.id, 403, 'PUT', { ...finalizedCount, expectedVersion: 1 });
    const { goals: [goal] } = await api<Assignment>('manager', '/goals', 200, 'POST', {
      indicatorId: indicator.id, startsOn: today, endsOn: oneDayFrom(today), targets: [{ sellerId, target: '8' }],
    });
    const path = '/goals/' + goal.id;
    await api('manager', path, 400, 'PUT', { expectedVersion: 1, target: '9', startsOn: oneDayFrom(today) });
    const put = (target: string) => api<Goal>('manager', path, 200, 'PUT', { expectedVersion: 1, target });
    const results = await Promise.allSettled([put('9'), put('10')]);
    const winner = results.find(row => row.status === 'fulfilled');
    const loser = results.find(row => row.status === 'rejected');
    assert.ok(winner?.status === 'fulfilled');
    assert.ok(loser?.status === 'rejected');
    assert.match(loser.reason.message, /409 !== 200/);
    const { target } = winner.value;
    await api('manager', path, 409, 'DELETE', { expectedVersion: 1 });
    await api('manager', path, 200, 'DELETE', { expectedVersion: 2 });
    assert.deepEqual((await api<{ goals: Goal[] }>('seller', '/goals?active=true', 200)).goals, []);
    assert.deepEqual((await api<{ goals: Goal[] }>('seller', '/goals?includeArchived=true', 200)).goals.map(item => item.id), [goal.id]);
    const archived = await api<Details>('seller', path, 200);
    assert.equal(archived.goal.archived, true);
    assert.equal(archived.goal.editable, false);
    assert.deepEqual(archived.history.map(row => [row.version, row.target, row.archived]), [
      [3, target, true], [2, target, false], [1, '8', false],
    ]);
    assert.ok(archived.history.every(row => row.actorName.length > 0));
  }));

test('a Tehran end day includes its last millisecond and closed goals stay readable and locked', () =>
  withGoalsApi(async ({ api, prisma, managerId, sellerId, departmentId }) => {
    const date = '2026-03-21';
    const customerId = randomUUID();
    const times = [
      '2026-03-20T20:29:59.999Z', '2026-03-20T20:30:00.000Z',
      '2026-03-21T20:29:59.999Z', '2026-03-21T20:30:00.000Z',
    ];
    await prisma.crmCustomer.create({ data: { id: customerId, firstName: 'مشتری', lastName: departmentId } });
    try {
      for (const createdAt of times) {
        const row = await prisma.salesContract.create({ data: {
          contractNumber: randomUUID(), customerId, createdBy: sellerId, title: departmentId,
          titlePersian: departmentId, content: '', departmentId, responsibleSellerId: sellerId,
          currency: 'IRR', totalAmount: '150', commercialFlowVersion: 1, commercialRevision: 1,
          salesApprovalRevision: 1, customerAcceptanceRevision: 1, status: 'SIGNED',
        } });
        await prisma.accountingAuditLog.create({ data: {
          action: 'COMMERCIAL_CUSTOMER_PAPER_ACCEPTED', actorId: sellerId, entityType: 'SalesContract', contractId: row.id,
          entityId: row.id, afterState: JSON.parse(JSON.stringify(row)), createdAt: new Date(createdAt),
        } });
      }
      const range = { sellerId, startsOn: date, endsOn: date };
      const { actual, evidence } = await api<{ actual: string; evidence: Details['evidence'] }>('manager', '/preview', 200, 'POST', {
        ...range, templateKey: finalizedCount.templateKey, filters: finalizedCount.filters,
      });
      assert.equal(actual, '2');
      assert.deepEqual(evidence.map(row => row.occurredAt).sort(), times.slice(1, 3));
      const indicator = await api<Indicator>('manager', '/indicators', 200, 'POST', finalizedCount);
      const indicatorId = indicator.id;
      await api('manager', '/goals', 409, 'POST', {
        indicatorId, startsOn: date, endsOn: date, targets: [{ sellerId, target: '4' }],
      });
      // Seed a previously saved goal to exercise its locked HTTP lifecycle.
      const past = await prisma.sellerGoal.create({ data: {
        sellerId, indicatorId, indicatorVersion: indicator.version, startsOn: new Date(date), endsOn: new Date(date),
        revisions: { create: { version: 1, target: '4', actorId: managerId } },
      } });
      const path = '/goals/' + past.id;
      await api('manager', path, 409, 'PUT', { expectedVersion: 1, target: '5' });
      await api('manager', path, 409, 'DELETE', { expectedVersion: 1 });
      const detail = await api<Details>('seller', path, 200);
      assert.equal(detail.goal.actual, '2');
      assert.equal(detail.goal.percentage, 50);
      assert.equal(detail.goal.remaining, '2');
      assert.equal(detail.goal.editable, false);
    } finally {
      await prisma.accountingAuditLog.deleteMany({ where: { actorId: sellerId } });
      await prisma.salesContract.deleteMany({ where: { customerId } });
      await prisma.crmCustomer.delete({ where: { id: customerId } });
    }
  }));
