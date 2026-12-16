# Agency OS

All-in-one management system for a creative/marketing agency: client CRM and portal, sales pipeline and proposals, projects and tasks, content calendar and approvals, invoicing and GST, quotations, purchase orders, attendance, leave and payroll, reports, and an optional AI assistant (Telegram/WhatsApp daily ops).

## Stack

- **Web**: React 19, Vite 7, Tailwind CSS 4, Radix UI / Base UI, TanStack Query, wouter (`artifacts/agency-os`)
- **API**: Node 22, Express 5, pino, JWT auth with refresh cookie (`artifacts/api-server`), bundled with esbuild
- **Database**: PostgreSQL via Drizzle ORM (`lib/db`)
- **Shared**: OpenAPI-derived zod schemas (`lib/api-zod`) and a React API client (`lib/api-client-react`)
- **Tests**: Vitest, Testing Library, supertest, with a throwaway embedded Postgres (no Docker needed)

## Prerequisites

- Node.js 22 or newer and npm 10 or newer (npm is the only supported package manager; there is one `package-lock.json`)
- Nothing else for local work: the dev and test databases run through the `embedded-postgres` npm package. For production you need a PostgreSQL 14+ database.

## Quick start (local development)

```bash
npm ci                      # install every workspace from the lockfile
cp .env.example .env        # then edit .env (see "Configuration")
npm run db:dev              # terminal 1: local Postgres on 127.0.0.1:55433, data in .local/pgdata
npm run db:migrate          # terminal 2 (once): create or upgrade the tables (the API also does this at every start)
npm run dev                 # builds if needed, serves API + web on http://localhost:3000
```

On first start the API creates the admin account from `DEFAULT_ADMIN_EMAIL` and `DEFAULT_ADMIN_PASSWORD` when no admin exists yet (set a password of your own in `.env`; the app never prints it). Sign in with that account.

`npm run db:dev` prints the `DATABASE_URL` to put in `.env`:
`postgres://agency:agency_dev_pw@127.0.0.1:55433/agencyos_dev`. The data persists between runs; delete `.local/pgdata` to reset. The credentials are for local use only.

Faster web iteration (hot reload): run the API (`PORT=8080 npm run dev`) and, in another terminal, `npm run dev --workspace=@workspace/agency-os`. The Vite dev server proxies `/api` to `API_SERVER_URL` (default `http://localhost:8080`).

## Configuration

All settings are environment variables; `.env.example` lists every one the code reads, with comments. The ones that matter:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string (required) |
| `DB_SSL` | `true` for hosted Postgres, `false` for local |
| `JWT_SECRET` | Signing secret. Required unless `NODE_ENV` is `development` or `test`; the server refuses to start without it |
| `ALLOWED_ORIGINS` | Comma-separated browser origins allowed to call the API with cookies. Empty in production means same-origin only |
| `DEFAULT_ADMIN_EMAIL`, `DEFAULT_ADMIN_PASSWORD` | First admin. Production refuses to start with no admin and no password |
| `CRON_SECRET` | Shared secret for `/api/daily-ops/cron` |
| `UPLOADS_DIR`, `LOG_DIRECTORY` | Where uploads and logs are written; use a persistent volume in production |

Set `NODE_ENV=development` in `.env` for local work (this relaxes the `JWT_SECRET` requirement and the secure-cookie flag).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Build if `dist/` is missing, then serve API + web on port 3000 |
| `npm start` | Serve the existing build (`npm run build` first) |
| `npm run build` | Build libs, web app and API into `dist/` |
| `npm run typecheck` | Type-check libs, web and API (`npm run lint` is an alias) |
| `npm test` | Full test suite against a throwaway local Postgres |
| `npm run test:unit` | Only the tests that need no database |
| `npm run test:coverage` | Full suite with a V8 coverage report in `coverage/` |
| `npm run db:dev` | Persistent local Postgres on port 55433 |
| `npm run db:migrate` | Apply the SQL migrations in `lib/db/drizzle` to `DATABASE_URL` (fresh DB: baseline; existing DB: guarded converge). Runs automatically when the API starts |
| `npm run db:generate` | After editing `lib/db/src/schema`, write the next migration file (never edit an applied one) |

**List endpoints and paging.** The list endpoints for clients, projects, proposals, quotations, purchase orders, vendors, tasks, invoices and leads return everything by default. Send `limit` (1 to 200) and optionally `offset` (or 1-based `page`) to get one page; the total comes back in the `X-Total-Count` response header. Tasks also accept `projectId`, `subprojectId`, `assigneeId` and `clientId` filters, projects and proposals accept `clientId`, invoices accept `clientId` and `status`.

**Invoice PDF and Excel export.** The Excel export (`/api/invoices/:id/excel`) is built in Node (exceljs) and prints every line. The PDF export needs `python3` with Playwright and Chromium (`PLAYWRIGHT_PYTHON` selects the interpreter); without them, or when the queue is full, the API answers with a printable HTML page instead. `PDF_MAX_CONCURRENCY` (default 2) and `PDF_MAX_QUEUE` (default 20) bound how many PDF renders run at once. The Docker image does not include Python, so PDFs there fall back to HTML unless you add it.

**AI calendar generation.** `POST /api/ai/generate-calendar` answers 503 when no AI key is set and 502 (nothing saved) when the AI call fails or returns something unusable; it never saves placeholder posts.

## Tests

`npm test` starts its own embedded Postgres on `127.0.0.1:55432`, rebuilds the schema, seeds a test admin and runs everything. It refuses to run against any non-local database. It also refuses to run while a `.env` (in the repo or a parent folder) defines `DATABASE_URL`, so comment that line out or pass `DATABASE_URL` through the shell for dev commands. Details are in `tests/README.md`. CI (`.github/workflows/ci.yml`) runs typecheck, tests and build on every push and pull request.

## Deploy

**Render (recommended, API + web in one service).** `render.yaml` is a blueprint: it builds with `npm ci && npm run build`, starts `node dist/index.mjs`, health-checks `/api/health`, generates `JWT_SECRET` and `CRON_SECRET`, and mounts a persistent disk at `/var/data` for uploads and logs. Create the blueprint, then fill in the variables marked `sync: false` in the dashboard: `DATABASE_URL`, `DEFAULT_ADMIN_PASSWORD`, `ALLOWED_ORIGINS` and any optional integration keys. Run the service as a single instance (rate limits, the Telegram poller and uploads are per-process).

**Docker.** `docker build -t agency-os .` then `docker run -p 3000:3000 --env-file .env -v agencyos-data:/data agency-os`. The image is multi-stage on Node 22, runs as the non-root `node` user and has a health check. The API bundle is self-contained, so the runtime stage only copies `dist/`.

**Vercel (web only).** The API is a long-running server (scheduler, Telegram polling, local-disk uploads) and cannot run on Vercel. `vercel.json` deploys only the static web app and proxies `/api/*` to your API host: replace `REPLACE-WITH-YOUR-API-HOST.onrender.com` in `vercel.json` with the real API URL. Because the browser talks to Vercel only, the refresh cookie stays same-origin. Do not also schedule a Vercel cron; the API runs its own scheduler.

### Deploying this to an existing production database

The database of a running deployment was built by older code (`drizzle-kit push` plus the old runtime DDL). The first start of this version brings it forward automatically, keeping all data, but treat it as a schema migration and rehearse it.

1. **Back up first.** Take a full backup (`pg_dump`, or a Neon point-in-time restore point / branch) and write down its name. Nothing below needs it if all goes well; if a step stops the start, the backup is the way back.
2. **Rehearse on a copy.** Create a Neon branch (or restore the backup into a scratch database), point a throw-away instance at it (`DATABASE_URL=<copy>`, `NODE_ENV=production` or `development`) and start the server once. Read the log, then start it a second time: the second start must log nothing about migrations.
3. **What the start does.** `runMigrations()` (`lib/db/src/migrate.ts`) takes a Postgres advisory lock, so two instances cannot migrate at once. On a database that already has tables, it first runs the guarded converge step (`lib/db/drizzle/converge/converge.sql`): it adds missing tables, columns, indexes and constraints, converts money columns from `real` to `numeric(14,2)` and timestamps to `timestamptz`, renames duplicate document numbers instead of deleting rows, and never drops a table or column or deletes a row. Then every pending numbered migration in `lib/db/drizzle` runs (soft delete for tasks, CHECK constraints, `holidays.date` as a real date). All of it is one transaction: if anything raises, everything rolls back, the log names the table and the fix, and the server exits with code 1 instead of starting on a half-migrated database. Lines starting with `converge:` say what was changed; a `WARNING: Skipped constraint ...` line means old rows break an advisory rule (for example an invoice whose total is not subtotal - discounts + tax) and that one constraint was left off until those rows are corrected.
4. **Brief table locks.** The type conversions rewrite tables: about 38 numeric conversions and 201 timestamptz conversions across the schema. Each `ALTER COLUMN ... TYPE` takes an `ACCESS EXCLUSIVE` lock on its table for as long as the rewrite takes. For this data size that is seconds, but reads and writes on those tables wait meanwhile. Run the first start in a quiet window and keep the old instance stopped (or in maintenance) until the new one is healthy.
5. **Use a direct connection for migrations.** Set `MIGRATION_DATABASE_URL` to the direct (non-pooled) connection string when `DATABASE_URL` goes through a transaction-mode pooler (PgBouncer, the Neon pooled host). The advisory lock and the single transaction need one real session. Without it the migration runs on `DATABASE_URL`.
6. **Roll out.** Deploy the rehearsed version, watch the first start's log, then call `/api/health`. Keep the backup until the first normal business day has passed.

`npm run db:migrate` runs the same migration code without starting the server.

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
scripts/
  start.mjs      cross-platform launcher used by npm start / npm run dev
  dev-db.mjs     persistent local Postgres
  migrate.mjs       runs the database migrations (npm run db:migrate)
tests/           vitest suites (unit, frontend, integration, security, authorization)
```

## Security notes

- The access token (15 minutes) lives only in browser memory. It is never written to `localStorage` or `sessionStorage`.
- The refresh token is an `httpOnly` cookie (`aos_rt`, `SameSite=Strict`, `Secure` in production, path `/api/auth`). Page script cannot read it. `POST /api/auth/refresh` also requires the header `X-Requested-With: agency-os` as a CSRF guard.
- Changing a password, or "sign out everywhere", bumps the user's token version and invalidates every issued token.
- There are no default or fallback passwords. Never commit `.env`; only `.env.example` is tracked.
- Uploaded files are restricted to an extension allow-list and served with `nosniff`, a sandbox CSP and download disposition, apart from images, PDF, audio and video.
- Run the API behind HTTPS in production and set `ALLOWED_ORIGINS` explicitly if the web app lives on another origin.
