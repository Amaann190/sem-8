# Tests

`npm test` runs vitest against a real local Postgres. Nothing falls back to AlaSQL.

## Database

| Variable | Default |
| --- | --- |
| `TEST_DATABASE_URL` | `postgres://agency:agency_test_pw@127.0.0.1:55432/agencyos_test` |

If something already listens on the host/port of `TEST_DATABASE_URL` (for example your own Postgres or a Docker container), the tests use it as is. Otherwise global setup starts an embedded Postgres (the `embedded-postgres` devDependency, real Postgres binaries from npm) with its data dir at `<os tmp>/agencyos-test-pg`, the user, password and port from the URL, UTF8 encoding, and creates the database. It is non-persistent and stopped in teardown. Nothing needs Docker.

`tests/setup/global-setup.ts` runs once before the suite and:

1. Refuses to run unless the URL host is `localhost`, `127.0.0.1` or `::1`. It also refuses if a `.env` file above the working directory defines a database URL, because the app's DB layer would let it override the test URL.
2. Starts the embedded Postgres if nothing is listening, then waits up to 60 seconds (`TEST_DB_WAIT_MS` to change) for it to accept connections.
3. Drops and recreates the `public` schema (and `drizzle`). **All data in that database is lost on every run.**
4. Builds the schema by running the real SQL migrations (`runMigrations()` from `lib/db/src/migrate.ts`, the code the API runs at startup), then runs the API bootstrap (data seeding only). `tests/integration/migrations*.test.ts` also replay them on scratch databases and converge a database built by the original upstream code (`tests/fixtures/upstream-fbead47-*.sql`).
5. Runs the API's own `bootstrapDatabase()`, which creates the extra tables and seeds the SUPER_ADMIN.

`tests/setup/setup-env.ts` runs in each test worker and points `DATABASE_URL`, `NEON_DATABASE_URL` and `SUPABASE_DATABASE_URL` at the test database (the DB layer reads them in that priority order).

## Seeded SUPER_ADMIN

`tests/test-helper.ts` (`getTestAdmin`) and several integration tests look up a user with `systemRole = SUPER_ADMIN` and sign a JWT for it.

| Variable | Default |
| --- | --- |
| `TEST_ADMIN_EMAIL` | `test-admin@agencyos.test` |
| `TEST_ADMIN_PASSWORD` | `Test-Admin-Pass-1!` |
| `TEST_ADMIN_NAME` | `Test Super Admin` |
| `JWT_SECRET` | `test-jwt-secret-not-for-production` (if unset) |

These are test-only values. Do not reuse them anywhere real.
