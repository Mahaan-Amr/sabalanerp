import { defineConfig, devices } from "@playwright/test";
import path from "node:path";

const repositoryRoot = __dirname;
const backendRoot = path.join(repositoryRoot, "backend");
const frontendRoot = path.join(repositoryRoot, "frontend");
const backendPort = "5100";
const backendBaseUrl = "http://127.0.0.1:5100";
const frontendPort = process.env.HR_HIRING_E2E_FRONTEND_PORT || "3100";
const frontendBaseUrl = `http://127.0.0.1:${frontendPort}`;
process.env.HR_HIRING_E2E_BASE_URL = frontendBaseUrl;

if (!process.env.DATABASE_URL) throw new Error("Run npm run test:hr-hiring:e2e locally or supply the dedicated CI database URL.");
process.env.JWT_SECRET ??= "hr-hiring-e2e-secret-with-at-least-32-characters";
process.env.FRONTEND_URL ??= frontendBaseUrl;
process.env.PUBLIC_APP_URL ??= frontendBaseUrl;
process.env.NEXT_PUBLIC_API_URL ??= "/api";
process.env.BACKEND_API_ORIGIN ??= backendBaseUrl;
process.env.SMS_IR_ENVIRONMENT ??= "sandbox";
process.env.HR_HIRING_E2E ??= "true";
process.env.HR_HIRING_SMS_ADAPTER ??= "memory";

// Keep the single-worker E2E process below the small CI PostgreSQL connection budget.
const e2eDatabaseUrl = new URL(process.env.DATABASE_URL);
const runId = process.env.HR_HIRING_E2E_RUN_ID;
const isDedicatedDatabase = runId
  ? /^[0-9a-f]{32}$/.test(runId) && e2eDatabaseUrl.pathname === `/sabalanerp_hr_e2e_${runId}`
  : process.env.CI === "true" && e2eDatabaseUrl.pathname === "/sabalanerp_e2e";
if (!isDedicatedDatabase || !["127.0.0.1", "localhost"].includes(e2eDatabaseUrl.hostname)) {
  throw new Error("Provide a dedicated hiring test database through the local runner or hosted CI.");
}
e2eDatabaseUrl.searchParams.set("connection_limit", "1");
e2eDatabaseUrl.searchParams.set("pool_timeout", "10");
process.env.DATABASE_URL = e2eDatabaseUrl.toString();

export default defineConfig({
  outputDir: runId
    ? path.join(repositoryRoot, "test-results/hr-hiring", runId)
    : undefined,
  testDir: runId ? "./tests/hr-hiring-local" : "./tests/hr-hiring",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: frontendBaseUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    locale: "fa-IR",
    timezoneId: "Asia/Tehran",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: "chrome" },
    },
  ],
  webServer: runId ? undefined : [
    {
      command:
        "node node_modules/prisma/build/index.js migrate deploy && node node_modules/tsx/dist/cli.mjs src/prisma/seed-hr-hiring-e2e.ts && npm run dev",
      cwd: backendRoot,
      url: `${backendBaseUrl}/api/ready`,
      env: {
        ...process.env,
        PORT: backendPort,
        NODE_ENV: "test",
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `npm run dev -- --port ${frontendPort}`,
      cwd: frontendRoot,
      url: `${frontendBaseUrl}/login`,
      env: {
        ...process.env,
        NODE_ENV: "test",
        BACKEND_API_ORIGIN: backendBaseUrl,
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
