import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

test('local Playwright uses the running frontend and hosted CI owns its application servers', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hiring-config-'));
  const config = path.join(temp, 'probe.config.cjs');
  fs.writeFileSync(config, `const options = require(${JSON.stringify(path.join(root, 'playwright.hr-hiring.config.ts'))}).default;
    const [api, web] = options.webServer || [];
    console.log(JSON.stringify({ api: api?.url, webServers: options.webServer?.length || 0, target: web?.env.BACKEND_API_ORIGIN, base: options.use.baseURL, database: process.env.DATABASE_URL, output: options.outputDir, testDir: options.testDir }));
    module.exports = { ...options, testDir: ${JSON.stringify(path.join(root, 'tests/hr-hiring'))} };`);
  try {
    for (const local of [false, true]) {
      const db = local ? 'sabalanerp_hr_e2e_0123456789abcdef0123456789abcdef' : 'sabalanerp_e2e';
      const env = { ...process.env, CI: local ? '' : 'true', DATABASE_URL: 'postgresql://postgres@127.0.0.1:5432/' + db };
      if (local) Object.assign(env, { HR_HIRING_E2E_FRONTEND_PORT: '41000', HR_HIRING_E2E_BACKEND_PORT: '41001', HR_HIRING_E2E_RUN_ID: db.slice(-32) });
      const result = execFileSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--list',
        '--config', config, '--reporter', 'list'], { cwd: root, env, encoding: 'utf8' });
      const resolved = JSON.parse(result.split(/\r?\n/).find(line => line.startsWith('{')));
      const api = 'http://127.0.0.1:' + (local ? '41001' : '5100');
      if (local) {
        assert.equal(resolved.webServers, 0);
        assert.equal(resolved.base, 'http://127.0.0.1:41000');
        assert.ok(resolved.testDir.endsWith('hr-hiring-local'));
      } else {
        assert.equal(resolved.api, api + '/api/ready');
        assert.equal(resolved.target, api);
      }
      assert.equal(new URL(resolved.database).pathname, '/' + db);
      if (local) assert.ok(resolved.output.includes(db.slice(-32)));
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('the CI entry refuses a developer database before migrations can run', () => {
  assert.throws(() => execFileSync(process.execPath, ['node_modules/@playwright/test/cli.js',
    'test', '--list', '--config=playwright.hr-hiring.config.ts'], {
    cwd: root, env: { ...process.env, CI: 'true', DATABASE_URL: 'postgresql://postgres@127.0.0.1:55432/sabalanerp' },
    stdio: 'pipe',
  }), /dedicated hiring test database/);
});
