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

## Tests

`npm test` starts its own embedded Postgres on `127.0.0.1:55432`, rebuilds the schema, seeds a test admin and runs everything. It refuses to run against any non-local database. It also refuses to run while a `.env` (in the repo or a parent folder) defines `DATABASE_URL`, so comment that line out or pass `DATABASE_URL` through the shell for dev commands. Details are in `tests/README.md`. CI (`.github/workflows/ci.yml`) runs typecheck, tests and build on every push and pull request.

## Deploy

**Render (recommended, API + web in one service).** `render.yaml` is a blueprint: it builds with `npm ci && npm run build`, starts `node dist/index.mjs`, health-checks `/api/health`, generates `JWT_SECRET` and `CRON_SECRET`, and mounts a persistent disk at `/var/data` for uploads and logs. Create the blueprint, then fill in the variables marked `sync: false` in the dashboard: `DATABASE_URL`, `DEFAULT_ADMIN_PASSWORD`, `ALLOWED_ORIGINS` and any optional integration keys. Run the service as a single instance (rate limits, the Telegram poller and uploads are per-process).

**Docker.** `docker build -t agency-os .` then `docker run -p 3000:3000 --env-file .env -v agencyos-data:/data agency-os`. The image is multi-stage on Node 22, runs as the non-root `node` user and has a health check. The API bundle is self-contained, so the runtime stage only copies `dist/`.

**Vercel (web only).** The API is a long-running server (scheduler, Telegram polling, local-disk uploads) and cannot run on Vercel. `vercel.json` deploys only the static web app and proxies `/api/*` to your API host: replace `REPLACE-WITH-YOUR-API-HOST.onrender.com` in `vercel.json` with the real API URL. Because the browser talks to Vercel only, the refresh cookie stays same-origin. Do not also schedule a Vercel cron; the API runs its own scheduler.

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
