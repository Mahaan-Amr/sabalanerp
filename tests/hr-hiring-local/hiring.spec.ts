import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { projectCurrentApplicantOtp } from '../../backend/src/services/hrCandidateAccess';

const run = promisify(execFile);

test('the running applicant portal enables entry for a complete mobile number and code', async ({ page }) => {
  await page.goto('/apply', { waitUntil: 'domcontentloaded' });
  const submit = page.getByRole('button', { name: 'تأیید و ورود' });
  await expect(submit).toBeDisabled();
  await page.getByLabel('شماره همراه').fill('09120000001');
  await page.getByLabel('کد ورود شش‌رقمی').fill('12345');
  await expect(submit).toBeDisabled();
  await page.getByLabel('کد ورود شش‌رقمی').fill('123456');
  await expect(submit).toBeEnabled();
});

test('a migrated hiring database exposes the current invitation for the seeded application', async () => {
  test.setTimeout(180_000);
  const cwd = path.resolve(__dirname, '../../backend');
  await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { cwd });
  await run(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/prisma/seed-hr-hiring-e2e.ts'], { cwd });
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const invitations = await client.query(
      'SELECT id, "mobileSnapshot", "otpCiphertext", "createdAt", "expiresAt", "revokedAt", "overlapExpiresAt" '
      + 'FROM hr_candidate_invitations WHERE "applicationId" = $1',
      ['hr-e2e-application'],
    );
    expect(projectCurrentApplicantOtp(invitations.rows, '09120000001')).toMatchObject({
      invitationId: 'hr-e2e-invitation', code: '123456',
    });
  } finally { await client.end(); }
});
