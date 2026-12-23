# Development

[Back to the README](../README.md)

The [quick start](../README.md#quick-start) gets the app running. This page covers day-to-day work.

## Local database

`npm run db:dev` prints the `DATABASE_URL` to put in `.env`:
`postgres://agency:agency_dev_pw@127.0.0.1:55433/agencyos_dev`. The data persists between runs; delete `.local/pgdata` to reset. The credentials are for local use only.

## Hot reload

Faster web iteration (hot reload): run the API (`PORT=8080 npm run dev`) and, in another terminal, `npm run dev --workspace=@workspace/agency-os`. The Vite dev server proxies `/api` to `API_SERVER_URL` (default `http://localhost:8080`).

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
| `npm run files:migrate` | Move files stored as base64 inside Postgres onto the upload disk (see [Moving files out of Postgres](deployment.md#moving-files-out-of-postgres)). `-- --dry-run` only reports |
| `npm run db:generate` | After editing `lib/db/src/schema`, write the next migration file (never edit an applied one) |

## Tests

`npm test` starts its own embedded Postgres on `127.0.0.1:55432`, rebuilds the schema, seeds a test admin and runs everything. It refuses to run against any non-local database. It also refuses to run while a `.env` (in the repo or a parent folder) defines `DATABASE_URL`, so comment that line out or pass `DATABASE_URL` through the shell for dev commands. Details are in [`tests/README.md`](../tests/README.md). CI (`.github/workflows/ci.yml`) runs typecheck, tests and build on every push and pull request.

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
  files-migrate.mjs moves base64 files out of Postgres (npm run files:migrate)
docs/            guides and screenshots
tests/           vitest suites (unit, frontend, integration, security, authorization)
```
