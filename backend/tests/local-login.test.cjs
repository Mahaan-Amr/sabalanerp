const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createTemporaryConcurrencyDatabase } = require('../src/services/__tests__/shipmentStatementConcurrency/database');

const source = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;

test('local login tolerates a slow profile write and still commits session, audit and notification together',
  { skip: !source, timeout: 300_000 }, async () => {
    const temp = await createTemporaryConcurrencyDatabase({
      repositoryRoot: path.resolve(__dirname, '../..'), sourceDatabaseUrl: source, migrateEmptySchema: true,
    });
    const previous = { ...process.env };
    try {
      process.env.DATABASE_URL = temp.databaseUrl;
      process.env.NODE_ENV = 'development';
      process.env.COMPOSE_PROJECT_NAME = 'sabalanerp-local';
      const { prisma: db } = require('../src/lib/prisma');
      let server;
      try {
        const [target] = await db.$queryRaw`SELECT current_database() AS name`;
        assert.equal(target.name, temp.databaseName);
        assert.match(target.name, /^sabalanerp_concurrency_[a-f0-9]{16}$/);
        const password = randomUUID();
        const identifier = 'login-test-' + randomUUID();
        const user = await db.user.create({ data: {
          username: identifier, email: identifier + '@example.invalid', password: await bcrypt.hash(password, 5),
          firstName: 'Local', lastName: 'Test', role: 'USER',
        } });
        const app = express();
        app.use(express.json(), require('../src/routes/auth').default);
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const login = async (value) => fetch('http://127.0.0.1:' + server.address().port + '/login', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier, password: value }),
        });

        const denied = await login(randomUUID());
        assert.equal(denied.status, 401);
        assert.equal(denied.headers.has('set-cookie'), false);
        assert.equal(await db.authSession.count({ where: { userId: user.id } }), 0);

        // Only the disposable fixture stalls. Exceed Prisma's default five-second transaction budget.
        await db.$executeRaw`CREATE FUNCTION fixture_stall() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN PERFORM pg_sleep(5.4); RETURN NEW; END $$`;
        await db.$executeRaw`CREATE TRIGGER fixture_stall BEFORE INSERT ON recognized_browser_profiles
          FOR EACH ROW EXECUTE FUNCTION fixture_stall()`;
        const response = await login(password);
        assert.equal(response.status, 200);
        assert.ok(response.headers.has('set-cookie'));
        const { session } = await response.json();
        assert.equal(await db.authSession.count({ where: { userId: user.id } }), 1);
        assert.equal(await db.authenticationEvent.count({ where: {
          userId: user.id, type: 'LOGIN_SUCCEEDED', sessionIdSnapshot: session.id,
        } }), 1);
        assert.equal(await db.notificationEvent.count({ where: {
          type: 'NEW_BROWSER_LOGIN', resourceId: session.id,
        } }), 1);
      } finally {
        server?.closeAllConnections();
        if (server) await new Promise(resolve => server.close(resolve));
        await db.$disconnect();
      }
    } finally {
      for (const key of ['DATABASE_URL', 'NODE_ENV', 'COMPOSE_PROJECT_NAME']) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      await temp.cleanup();
    }
  });
