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
| `MIGRATE_DB_FILES` | `1` runs the base64-to-disk file migration in the background at startup (default off; see below) |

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
| `npm run files:migrate` | Move files stored as base64 inside Postgres onto the upload disk (see "Moving files out of Postgres"). `-- --dry-run` only reports |
| `npm run db:generate` | After editing `lib/db/src/schema`, write the next migration file (never edit an applied one) |

**List endpoints and paging.** The list endpoints for clients, projects, proposals, quotations, purchase orders, vendors, tasks, invoices and leads return everything by default. Send `limit` (1 to 200) and optionally `offset` (or 1-based `page`) to get one page; the total comes back in the `X-Total-Count` response header. Tasks also accept `projectId`, `subprojectId`, `assigneeId` and `clientId` filters, projects and proposals accept `clientId`, invoices accept `clientId` and `status`.

**Invoice PDF and Excel export.** The Excel export (`/api/invoices/:id/excel`) is built in Node (exceljs) and prints every line. The PDF export needs `python3` with Playwright and Chromium (`PLAYWRIGHT_PYTHON` selects the interpreter); without them, or when the queue is full, the API answers with a printable HTML page instead. `PDF_MAX_CONCURRENCY` (default 2) and `PDF_MAX_QUEUE` (default 20) bound how many PDF renders run at once. The Docker image does not include Python, so PDFs there fall back to HTML unless you add it.

**AI calendar generation.** `POST /api/ai/generate-calendar` answers 503 when no AI key is set and 502 (nothing saved) when the AI call fails or returns something unusable; it never saves placeholder posts.

**Lean lists.** The client, project, task and invoice lists accept `?fields=id,name,status` and return only those top-level keys (plus `id`); without it the rows are unchanged. `GET /api/attendance` accepts the same optional paging as the other lists plus `from` / `to` (`YYYY-MM-DD`) next to `month`. To load one project's tasks or one client's projects and invoices, use the `projectId` / `clientId` filters instead of loading the whole list and filtering in the browser.

**Password reset.** There is no email flow. A user with `users.manage` calls `POST /api/users/:id/reset-password` (a Super Admin is required for Super Admin, admin-class and delegated-admin accounts; never for yourself). The response carries a random temporary password exactly once; the user is signed out everywhere and flagged `mustChangePassword`. The password is not logged or audited.

**Payroll.** Pay is gross, minus loss of pay, plus approved overtime. Statutory deductions (PF/ESI/PT/TDS) are not calculated, and payslips, the payroll summary (`notes` array) and the payslip API say so.

### Moving files out of Postgres

Older versions kept a base64 copy of small uploads in `stored_files.data`, and some screens stored images as `data:` URLs in ordinary columns (logos, avatars, receipts, media lists). Files now live only on the upload disk (`UPLOADS_DIR`); the database keeps just the metadata and the `/api/uploads/<name>` link. To move the old ones:

```
npm run files:migrate -- --dry-run     # counts, bytes, and what would be left behind; changes nothing
npm run files:migrate                  # does it (set DATABASE_URL and UPLOADS_DIR like the server)
```

Or set `MIGRATE_DB_FILES=1` once and restart: the same function runs in the background after startup and never blocks or fails the server (set it back to `0` afterwards; with nothing left to move it does nothing anyway).

How it keeps your data safe: every file is written under a temporary name, renamed, read back, and compared (size and sha256) before its row is touched; the row is then updated in its own transaction (`data` set to NULL, or the data URL replaced by `/api/uploads/<random-name>.<ext>`), only if the row still holds exactly what was read. A file whose type is not on the upload allow-list (SVG, HTML and so on), whose base64 is invalid or whose size does not match, that would overwrite a different file already on disk, or whose update fails is left where it is and listed in the output; one bad row never stops the others. The command is idempotent and resumable (a second run only sees what is left; a crash can at worst leave one unreferenced file on disk). Only one run happens at a time (a Postgres advisory lock). Downloads keep working for old and new rows during the move. Back up the database before the first real run. Text that merely mentions a data URL inside free text (for example HTML) is reported but not rewritten.

## Scaling: one server

AgencyOS is built to run as **one** server process (one Render instance with its persistent disk). That is a deliberate choice, not an accident, and these parts are per-process:

| Part | With one instance | What breaks with 2 or more |
| --- | --- | --- |
| Rate limits (`app.ts`, memory store) | Counted per IP and per login email as configured | Each instance counts separately: the real limit is multiplied by the number of instances, and the login lockout can be sidestepped when requests land on different instances. A shared store (Redis) is needed first |
| Uploads (`UPLOADS_DIR`, local disk) | One disk, every file visible | A file uploaded on instance A does not exist on instance B (404 on download). Render disks attach to a single instance. Object storage (S3/R2) is needed first |
| Telegram polling (`TELEGRAM_BOT_TOKEN`) | One poller; the update offset is saved in `agency_settings.telegram_update_offset`, so a restart neither replays nor skips messages | Every instance polls the bot: Telegram answers conflicts, and two instances can handle the same update. Run the poller on one instance only, or use a webhook |
| Schedulers (daily ops report, attendance auto-absent) | One timer each | Every instance runs them: duplicate reports and notifications |
| Logs (`LOG_DIRECTORY`) | One folder | One folder per instance |

Migrations are safe with several instances (they take a Postgres advisory lock), and sessions, refresh tokens and all business data live in Postgres. Zero-downtime deploys that briefly run two instances overlap these parts for a short time; that is acceptable for rate limits and tolerable for the rest, but avoid long overlaps.

## Security checklist for the repo owner

An earlier commit in this repository's **public git history** contained a fragment of the database password, and the original code shipped a well-known default admin password. History is not being rewritten (product-owner decision), so the old values stay readable forever and **must be rotated**, not just removed:

1. Rotate the database password in your Postgres provider (Neon: reset the role password) and put the new connection string in the host's `DATABASE_URL`. Revoke any old role or connection string you no longer use.
2. Rotate **every** admin password (all Super Admins and admin-class accounts; an admin can use `POST /api/users/:id/reset-password` or Change password). Do not reuse the old `Admin@123`-style defaults.
3. Set these in the host's environment (Render dashboard), not in the repo: `DEFAULT_ADMIN_PASSWORD` (a strong one), `JWT_SECRET` (`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`; changing it signs everyone out), `CRON_SECRET`, and `ALLOWED_ORIGINS` (the exact origins of your web app, or empty for same-origin).
4. Never commit `.env`. Only `.env.example` is tracked; check `git status` before every commit and keep real values in the host's secret store.
5. Rotate any API key that was ever pasted into the repo or a chat: `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`, the WhatsApp token.
6. After rotating, restart the service and confirm `/api/health`, then sign in with the new admin password.

## Tests

`npm test` starts its own embedded Postgres on `127.0.0.1:55432`, rebuilds the schema, seeds a test admin and runs everything. It refuses to run against any non-local database. It also refuses to run while a `.env` (in the repo or a parent folder) defines `DATABASE_URL`, so comment that line out or pass `DATABASE_URL` through the shell for dev commands. Details are in `tests/README.md`. CI (`.github/workflows/ci.yml`) runs typecheck, tests and build on every push and pull request.

## Deploy

**Render (recommended, API + web in one service).** `render.yaml` is a blueprint: it builds with `npm ci && npm run build`, starts `node dist/index.mjs`, health-checks `/api/health`, generates `JWT_SECRET` and `CRON_SECRET`, and mounts a persistent disk at `/var/data` for uploads and logs. Create the blueprint, then fill in the variables marked `sync: false` in the dashboard: `DATABASE_URL`, `DEFAULT_ADMIN_PASSWORD`, `ALLOWED_ORIGINS` and any optional integration keys. Run the service as a single instance (rate limits, the Telegram poller, schedulers and uploads are per-process; see "Scaling: one server").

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
  files-migrate.mjs moves base64 files out of Postgres (npm run files:migrate)
tests/           vitest suites (unit, frontend, integration, security, authorization)
```

## Security notes

- The access token (15 minutes) lives only in browser memory. It is never written to `localStorage` or `sessionStorage`.
- The refresh token is an `httpOnly` cookie (`aos_rt`, `SameSite=Strict`, `Secure` in production, path `/api/auth`). Page script cannot read it. `POST /api/auth/refresh` also requires the header `X-Requested-With: agency-os` as a CSRF guard.
- Changing a password, or "sign out everywhere", bumps the user's token version and invalidates every issued token.
- There are no default or fallback passwords. Never commit `.env`; only `.env.example` is tracked. See "Security checklist for the repo owner".
- Uploaded files are restricted to an extension allow-list and served with `nosniff`, a sandbox CSP and download disposition, apart from images, PDF, audio and video.
- Run the API behind HTTPS in production and set `ALLOWED_ORIGINS` explicitly if the web app lives on another origin.
