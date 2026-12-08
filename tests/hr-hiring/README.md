# HR hiring tests

## Local development

Run `npm run setup` from the [root setup guide](../../README.md#getting-started).
Install the host dependencies, generate the Prisma client and install Chrome:

```sh
npm run install:all
npm run db:generate
npx playwright install chrome
npm run test:hr-hiring:e2e
```

The browser checks applicant entry on the running `sabalanerp-local` frontend
without submitting an OTP. The database test migrates and seeds a unique database
on that project's PostgreSQL service, then reads the application's current invitation.
The runner drops only its own database when Playwright exits, including on failure.
Traces and screenshots are kept under `test-results/hr-hiring/<run-id>`.

## Hosted CI

The HR hiring GitHub workflow runs `npm run test:hr-hiring:e2e:ci` with its own
PostgreSQL service, frontend, backend and in-memory SMS adapter. It exercises OTP
submission and authenticated hiring workflows using the fixtures in that database.
