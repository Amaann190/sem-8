# Development

[Back to the README](../README.md)

The [quick start](../README.md#quick-start) gets the app running. This page covers day-to-day work.

The [data model](data-model.md) shows the tables and main flows. The [decision log](decisions.md) explains the choices behind the code and the ids cited in code comments.

## Local database

`npm run db:dev` prints the `DATABASE_URL` to put in `.env`:
`postgres://agency:agency_dev_pw@127.0.0.1:55433/agencyos_dev`. The data persists between runs; delete `.local/pgdata` to reset. The credentials are for local use only.

## Demo data

`npm run db:demo` fills an empty local database with about two months of linked example data, dated relative to today (India time). It takes one to two minutes.

```
npm run db:dev      # leave it running
npm run db:demo     # in another terminal, with DATABASE_URL in .env or in the shell
```

- **What it creates:** one user per role plus three ordinary employees, clients, leads, quotations, invoices in every status, payments, purchase orders, expenses, projects, tasks, content posts at every stage, ideas, meetings, shoots, attendance, overtime, two attendance corrections (one approved, one waiting for a decision), leaves (one of them cancelled), made-up bank details and PANs, a finalized payroll run for last month and work reports. Some items are left waiting for approval. It also makes a client portal link and a content calendar link.
- **How it works:** it applies the migrations, starts the API inside its own process and calls the real endpoints, so totals, numbers and approval states are the app's own. Only past dates, past attendance and which notifications are already read are written straight to the database. The code is in `artifacts/api-server/src/demo/`.
- **Files it writes:** the placeholder pictures of the content posts (about 70 PNG files, under 3 MB) are uploaded through the API, so they land in the app's upload folder: `UPLOADS_DIR` if it is set, otherwise `uploads/` in the project root. Start the app with the same setting, or the posts show broken images. The command prints the folder.
- **Signing in:** the command ends with a list of sign-in emails by role. All demo accounts share one password: `DEMO_PASSWORD` if it is set (8 to 72 characters), otherwise a random one that is shown once. If the first admin does not exist yet and `DEFAULT_ADMIN_PASSWORD` is not set, the admin gets the demo password too. The "Set up your agency" list on the admin dashboard does not show on the demo data, because the data completes every step.
- **When it refuses:** `NODE_ENV=production`, a database that is not on this machine, or a database that already holds data. Any row in any table counts as data, except what the app writes on its own while nobody works in it: the first admin, the standard roles and permission list, the fixed-date holidays, unchanged default settings, the first admin's automatic "absent" days, the empty evening reports of Daily Operations and the timers' own bookkeeping. So you may start the app and sign in before you run the command. Those rows are kept; the first admin has no demo attendance, so the "absent" days stay visible on that account. It makes no outside network calls: Telegram, WhatsApp and AI are switched off while it runs.
- **Starting over:** there is no reset option. Stop the local database (Ctrl+C), delete `.local/pgdata`, then run both commands again. The pictures of the earlier run, also of one that failed halfway, stay in the upload folder; nothing uses them any more, and you can delete them.

## Hot reload

Faster web iteration (hot reload): run the API (`PORT=8080 npm run dev`) and, in another terminal, `npm run dev --workspace=@workspace/agency-os`. The Vite dev server proxies `/api` to `API_SERVER_URL` (default `http://localhost:8080`).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Build if `dist/` is missing, then serve API + web on port 3000 |
| `npm start` | Serve the existing build (`npm run build` first) |
| `npm run build` | Build libs, web app and API into `dist/` |
| `npm run typecheck` | Type-check libs, web, API and tests. `npm run typecheck:tests` checks only the tests |
| `npm run lint` | ESLint. Violations counted in `eslint-suppressions.json` pass, new ones fail. After fixing old ones run `npm run lint:prune`; never run `--suppress-all` again |
| `npm test` | Full test suite against a throwaway local Postgres |
| `npm run test:unit` | Only the tests that need no database |
| `npm run test:coverage` | Full suite with a V8 coverage report in `coverage/` |
| `npm run test:e2e` | Build, then run the browser tests (see [Browser tests](#browser-tests)) |
| `npm run test:e2e:only` | Run the browser tests on the existing build in `dist/` |
| `npm run codegen` | After editing `lib/api-spec/openapi.yaml`, write the zod schemas and the web client again (see [API contract](#api-contract)) |
| `npm run db:dev` | Persistent local Postgres on port 55433 |
| `npm run db:migrate` | Apply the SQL migrations in `lib/db/drizzle` to `DATABASE_URL` (fresh DB: baseline; existing DB: guarded converge). Runs automatically when the API starts |
| `npm run db:demo` | Fill an empty local database with example data (see [Demo data](#demo-data)) |
| `npm run files:migrate` | Move files stored as base64 inside Postgres onto the upload disk (see [Moving files out of Postgres](deployment.md#moving-files-out-of-postgres)). `-- --dry-run` only reports |
| `npm run db:generate` | After editing `lib/db/src/schema`, write the next migration file (never edit an applied one) |

All pending migrations run in one transaction, and Postgres cannot use a new enum value in the transaction that adds it. Migration 0006 adds the leave status `CANCELLED`, so no later migration may write or compare that value. The same goes for any enum value a new migration adds.

## API contract

`lib/api-spec/openapi.yaml` describes every API route. The zod schemas in `lib/api-zod/src/generated` and the web client in `lib/api-client-react/src/generated` are written from it. To change the API, edit the YAML file, run `npm run codegen` and commit the file and the result together. Never edit a generated file by hand. After a merge conflict in one, merge the YAML file and run the command again.

CI runs the same command and fails when the result differs from what is committed.

## Tests

`npm test` starts its own embedded Postgres on `127.0.0.1:55432`, rebuilds the schema, seeds a test admin and runs everything. It refuses to run against any non-local database. It ignores `.env` files, so your development database is never touched. Details are in [`tests/README.md`](../tests/README.md). CI (`.github/workflows/ci.yml`) checks the generated API code, then runs typecheck, lint, tests and build on every push and pull request.

### Browser tests

`npm run test:e2e` builds the app, starts it on a new database with the demo data, and goes through the main journeys in a real browser: sign-in, every page in the menu, tasks, content approval, client links, invoices, payroll and attendance. `npm run test:e2e:only` does the same with the build that is already in `dist/`.

It uses the installed Microsoft Edge or Google Chrome and downloads nothing. Set `E2E_CHANNEL` for another browser, and `E2E_PORT` (3123) or `E2E_DB_PORT` (55434) if a port is taken. Your own database is never touched. After a failure, `npx playwright show-report playwright-report/3123` opens the report with the traces.

CI runs these tests in a second job, `e2e`, beside the first one. Both must pass. The journeys, the traces and the rules for a new test (first of all: sign in fresh in every test) are in [`tests/README.md`](../tests/README.md#browser-tests).

## Project structure

```
artifacts/
  agency-os/     React web app (Vite)
  api-server/    Express API, esbuild bundle -> dist/index.mjs
lib/
  db/            Drizzle schema, DB client, migrations config
  api-zod/       zod request/response schemas (source spec in lib/api-spec/openapi.yaml)
  api-client-react/  typed React Query client
  api-spec/      OpenAPI source
  money/         shared money and GST calculations
  permissions/   roles, modules and permissions shared by web and API
scripts/
  start.mjs      cross-platform launcher used by npm start / npm run dev
  dev-db.mjs     persistent local Postgres
  migrate.mjs    runs the database migrations (npm run db:migrate)
  demo-seed.mjs  fills an empty local database with example data (npm run db:demo)
  files-migrate.mjs moves base64 files out of Postgres (npm run files:migrate)
docs/            guides and screenshots
tests/           vitest suites (unit, frontend, integration, security, authorization)
  e2e/           Playwright browser tests
```
