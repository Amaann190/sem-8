# Tests

`npm test` runs vitest against a real local Postgres. Nothing falls back to AlaSQL.

## Database

| Variable | Default |
| --- | --- |
| `TEST_DATABASE_URL` | `postgres://agency:agency_test_pw@127.0.0.1:55432/agencyos_test` |

If something already listens on the host/port of `TEST_DATABASE_URL` (for example your own Postgres or a Docker container), the tests use it as is. Otherwise global setup starts an embedded Postgres (the `embedded-postgres` devDependency, real Postgres binaries from npm) with its data dir at `<os tmp>/agencyos-test-pg`, the user, password and port from the URL, UTF8 encoding, and creates the database. It is non-persistent and stopped in teardown. Nothing needs Docker.

`tests/setup/global-setup.ts` runs once before the suite and:

1. Refuses to run unless the URL host is `localhost`, `127.0.0.1` or `::1`. `.env` files are ignored in test mode, and the setup checks that every database variable, and the connection the app would open, points at the test database.
2. Starts the embedded Postgres if nothing is listening, then waits up to 60 seconds (`TEST_DB_WAIT_MS` to change) for it to accept connections.
3. Drops and recreates the `public` schema (and `drizzle`). **All data in that database is lost on every run.**
4. Builds the schema by running the real SQL migrations (`runMigrations()` from `lib/db/src/migrate.ts`, the code the API runs at startup). `tests/integration/migrations*.test.ts` also replay them on scratch databases and converge a database built by the original upstream code (`tests/fixtures/upstream-fbead47-*.sql`).
5. Runs the API's own `bootstrapDatabase()`. It only adds data: the SUPER_ADMIN, the holidays and the user and role links. It creates no tables.

`tests/setup/setup-env.ts` runs in each test worker and points `DATABASE_URL`, `NEON_DATABASE_URL`, `SUPABASE_DATABASE_URL` and `MIGRATION_DATABASE_URL` at the test database, so it does not matter which one the DB layer reads first.

## Seeded SUPER_ADMIN

`tests/test-helper.ts` (`getTestAdmin`) and several integration tests look up a user with `systemRole = SUPER_ADMIN` and sign a JWT for it.

| Variable | Default |
| --- | --- |
| `TEST_ADMIN_EMAIL` | `test-admin@agencyos.test` |
| `TEST_ADMIN_PASSWORD` | `Test-Admin-Pass-1!` |
| `TEST_ADMIN_NAME` | `Test Super Admin` |
| `JWT_SECRET` | `test-jwt-secret-not-for-production` (if unset) |

These are test-only values. Do not reuse them anywhere real.

## Browser tests

The `*.spec.ts` files in `tests/e2e` use the built app in a real browser, with the demo data. They run with Playwright and are not part of `npm test`.

One file in this folder does run with `npm test`: `setup/stop-postgres.test.ts`. It uses no browser. It checks, on Windows only, that the browser tests leave no database running.

| Command | What it does |
| --- | --- |
| `npm run test:e2e` | Builds the app, then runs the browser tests |
| `npm run test:e2e:only` | Runs them on the build that is already in `dist/`. If you changed the app, build first |
| `npm run test:e2e:only -- tests/e2e/tasks.spec.ts` | Runs one file. Add `-g "part of a title"` for one test |
| `npx tsc --noEmit -p tests/e2e` | Type-checks them. `npm run typecheck` does not cover this folder |

Do not build while a run is going on: the running app serves its files from `dist/`.

**What a run does.** `tests/e2e/setup/global-setup.ts` starts a new embedded Postgres, fills it with the demo data (1 to 2 minutes, longer on a busy machine) and starts the app. It stops all of it at the end and deletes the temporary files. Your own database is not touched. Every run makes its own password and client links. A run never reuses or stops a program that is already on one of its ports; it names the port and ends.

**Browser.** On your computer the tests use the installed Microsoft Edge or, if there is none, Google Chrome. Nothing is downloaded, so do not run `playwright install`. CI downloads Playwright's own Chromium. Firefox, Safari and phone sizes are not tested.

| Variable | Default | Use |
| --- | --- | --- |
| `E2E_CHANNEL` | the installed Edge, then Chrome | Another browser that Playwright knows, for example `chrome` or `msedge-beta` |
| `E2E_PORT` | `3123` | Port of the app |
| `E2E_DB_PORT` | `55434` | Port of its database |

Two runs at the same time need different values for both ports.

### What is tested

| File | Journeys |
| --- | --- |
| `smoke.spec.ts` | The login page opens, and the test helpers work |
| `auth.spec.ts` | Sign in, reload and sign out; a wrong password; the home page of four roles; a page the person may not open |
| `crawl.spec.ts` | Every page in the menu opens without an error, for the Super Admin and for an employee |
| `tasks.spec.ts` | A manager assigns a task, the employee does it and sends it for review, the manager approves it |
| `content.spec.ts` | The content lead approves a post, then the client approves it through the calendar link |
| `public-links.spec.ts` | The client portal, the content calendar with a new idea, and links that do not exist |
| `invoice.spec.ts` | An invoice is created and issued, then paid in two parts |
| `payroll.spec.ts` | HR sees last month's payroll; an employee sees only their own payslips |
| `attendance.spec.ts` | Check in, reload, check out |

### When a test fails

The output is in one folder per port, `3123` unless you set `E2E_PORT`. The next run on the same port replaces it.

- Report: `npx playwright show-report playwright-report/3123`
- Trace (every step, with the page and its requests): `npx playwright show-trace test-results/3123/<test folder>/trace.zip`
  The trace of `crawl.spec.ts` has the steps and requests but not the pages. The report has a picture of each broken page instead.
- Output of the app: `test-results/3123/server.log`

In CI, open the failed run on GitHub and download `browser-tests` under Artifacts. It holds both folders and is kept for 7 days. Unzip it in the project root and use the same commands. CI tries a failed test a second time; a test that then passes is listed as flaky and does not fail the run.

These two look like errors but are not:

- The two smoke tests named "(expected to fail)" show an `x`, although the run passes.
- `embedded-postgres` prints "SYNCHRONOUS TERMINATION NOTICE" at the end.

If a run was killed, its app or database can stay behind. The next run then says which port is in use: stop that program, or set another port.

A run ends after 20 minutes (12 in CI), even if tests are left. The time to fill the database counts too. After that, or after a kill, a folder `agencyos-e2e-*` can stay in the temp folder of your system. You can delete it when no browser tests are running.

### Writing a browser test

- Take `test` and `expect` from `./support/fixtures`, not from `@playwright/test`. This `test` also fails on an uncaught error, an error in the browser console, an `/api` answer of 500 or more, or the page "Something went wrong.".
- A refused request counts as a console error too. If the test wants one, allow it first: `guard.allow(401, "/api/auth/login")`. A 5xx cannot be allowed.
- Sign in fresh in every test with `signIn(page, "manager")`. Do not save cookies and share them: the refresh token changes on every page load, and an old one that is used again ends all sessions of that person. The accounts are in `support/people.ts`.
- All tests of a run share one database. Create your own data with a unique name for each attempt, because a retry runs on the changed data.
- Take dates from `support/dates.ts` (India time). Do not wait for a fixed time; wait for what the page shows.
- `support/api.ts` prepares or checks data through the API. Call `password()` and `publicLinks()` inside a test, not at the top of the file.
