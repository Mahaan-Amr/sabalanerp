const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const load = createRequire(process.cwd() + '/package.json');
const { mount } = require('./mount.cjs');
const { once } = require('node:events');

const { createTemporaryConcurrencyDatabase } = load(
  './src/services/__tests__/shipmentStatementConcurrency/database',
);
module.exports = async function fixture(work) {
  const temp = await createTemporaryConcurrencyDatabase({
    repositoryRoot: require('node:path').resolve('..'),
    sourceDatabaseUrl: process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL,
    migrateEmptySchema: true,
  });
  try {
    process.env.DATABASE_URL = temp.databaseUrl;
    const target = new URL(process.env.DATABASE_URL);
    assert.equal(target.pathname, '/' + temp.databaseName);
    assert.match(target.pathname, /^\/sabalanerp_concurrency_[a-f0-9]{16}$/);
    const { prisma: db } = load('./src/lib/prisma');
    let server;
    try {
      const verify = async () =>
        assert.equal('/' + (await db.$queryRaw`SELECT current_database() AS name`)[0].name, target.pathname);
      await verify();
      const express = load('express'),
        app = express();
      app.use(express.json());
      app.use('/api/auth', load('./src/routes/auth').default);
      app.use('/api/accounting/ledger', load('./src/routes/accountingLedger').default);
      await verify();
      const f = await load('./src/services/__tests__/customerFinanceFixture').customerFinanceData(db);
      const actorId = f.actor.id;
      await db.user.create({
        data: {
          id: actorId,
          username: actorId,
          email: 'forms@example.invalid',
          password: 'not-a-login',
          firstName: 'Test',
          lastName: 'Accountant',
          role: 'ADMIN',
        },
      });
      await db.workspacePermission.create({
        data: { userId: actorId, workspace: 'accounting', permissionLevel: 'edit' },
      });
      const session = await load('./src/services/identitySessionService').createAuthoritativeSession(
        db,
        actorId,
        {},
      );
      server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      const cookies = [{ name: 'sabalan_session', value: session.token, url: origin, httpOnly: true }];
      assert.equal((await fetch(origin + '/api/auth/me')).status, 401);

      await work({ origin, cookies, db, f, mount, load });
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
      await db.$disconnect();
    }
  } finally {
    await temp.cleanup();
  }
};
