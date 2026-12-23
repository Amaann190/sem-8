# Deployment

[Back to the README](../README.md)

## Hosting options

**Render (recommended, API + web in one service).** `render.yaml` is a blueprint: it builds with `npm ci && npm run build`, starts `node dist/index.mjs`, health-checks `/api/health`, generates `JWT_SECRET` and `CRON_SECRET`, and mounts a persistent disk at `/var/data` for uploads and logs. Create the blueprint, then fill in the variables marked `sync: false` in the dashboard: `DATABASE_URL`, `DEFAULT_ADMIN_PASSWORD`, `ALLOWED_ORIGINS` and any optional integration keys. Run the service as a single instance (rate limits, the Telegram poller, schedulers and uploads are per-process; see [Scaling: one server](#scaling-one-server)).

**Docker.** `docker build -t agency-os .` then `docker run -p 3000:3000 --env-file .env -v agencyos-data:/data agency-os`. The image is multi-stage on Node 22, runs as the non-root `node` user and has a health check. The API bundle is self-contained, so the runtime stage only copies `dist/`.

**Vercel (web only).** The API is a long-running server (scheduler, Telegram polling, local-disk uploads) and cannot run on Vercel. `vercel.json` deploys only the static web app and proxies `/api/*` to your API host: replace `REPLACE-WITH-YOUR-API-HOST.onrender.com` in `vercel.json` with the real API URL. Because the browser talks to Vercel only, the refresh cookie stays same-origin. Do not also schedule a Vercel cron; the API runs its own scheduler.

## Deploying this to an existing production database

The database of a running deployment was built by older code (`drizzle-kit push` plus the old runtime DDL). The first start of this version brings it forward automatically, keeping all data, but treat it as a schema migration and rehearse it.

1. **Back up first.** Take a full backup (`pg_dump`, or a Neon point-in-time restore point / branch) and write down its name. Nothing below needs it if all goes well; if a step stops the start, the backup is the way back.
2. **Rehearse on a copy.** Create a Neon branch (or restore the backup into a scratch database), point a throw-away instance at it (`DATABASE_URL=<copy>`, `NODE_ENV=production` or `development`) and start the server once. Read the log, then start it a second time: the second start must log nothing about migrations.
3. **What the start does.** `runMigrations()` (`lib/db/src/migrate.ts`) takes a Postgres advisory lock, so two instances cannot migrate at once. On a database that already has tables, it first runs the guarded converge step (`lib/db/drizzle/converge/converge.sql`): it adds missing tables, columns, indexes and constraints, converts money columns from `real` to `numeric(14,2)` and timestamps to `timestamptz`, renames duplicate document numbers instead of deleting rows, and never drops a table or column or deletes a row. Then every pending numbered migration in `lib/db/drizzle` runs (soft delete for tasks, CHECK constraints, `holidays.date` as a real date). All of it is one transaction: if anything raises, everything rolls back, the log names the table and the fix, and the server exits with code 1 instead of starting on a half-migrated database. Lines starting with `converge:` say what was changed; a `WARNING: Skipped constraint ...` line means old rows break an advisory rule (for example an invoice whose total is not subtotal - discounts + tax) and that one constraint was left off until those rows are corrected.
4. **Brief table locks.** The type conversions rewrite tables: about 38 numeric conversions and 201 timestamptz conversions across the schema. Each `ALTER COLUMN ... TYPE` takes an `ACCESS EXCLUSIVE` lock on its table for as long as the rewrite takes. For this data size that is seconds, but reads and writes on those tables wait meanwhile. Run the first start in a quiet window and keep the old instance stopped (or in maintenance) until the new one is healthy.
5. **Use a direct connection for migrations.** Set `MIGRATION_DATABASE_URL` to the direct (non-pooled) connection string when `DATABASE_URL` goes through a transaction-mode pooler (PgBouncer, the Neon pooled host). The advisory lock and the single transaction need one real session. Without it the migration runs on `DATABASE_URL`.
6. **Roll out.** Deploy the rehearsed version, watch the first start's log, then call `/api/health`. Keep the backup until the first normal business day has passed.

`npm run db:migrate` runs the same migration code without starting the server.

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

## Moving files out of Postgres

Older versions kept a base64 copy of small uploads in `stored_files.data`, and some screens stored images as `data:` URLs in ordinary columns (logos, avatars, receipts, media lists). Files now live only on the upload disk (`UPLOADS_DIR`); the database keeps just the metadata and the `/api/uploads/<name>` link. To move the old ones:

```
npm run files:migrate -- --dry-run     # counts, bytes, and what would be left behind; changes nothing
npm run files:migrate                  # does it (set DATABASE_URL and UPLOADS_DIR like the server)
```

Or set `MIGRATE_DB_FILES=1` once and restart: the same function runs in the background after startup and never blocks or fails the server (set it back to `0` afterwards; with nothing left to move it does nothing anyway).

How it keeps your data safe: every file is written under a temporary name, renamed, read back, and compared (size and sha256) before its row is touched; the row is then updated in its own transaction (`data` set to NULL, or the data URL replaced by `/api/uploads/<random-name>.<ext>`), only if the row still holds exactly what was read. A file whose type is not on the upload allow-list (SVG, HTML and so on), whose base64 is invalid or whose size does not match, that would overwrite a different file already on disk, or whose update fails is left where it is and listed in the output; one bad row never stops the others. The command is idempotent and resumable (a second run only sees what is left; a crash can at worst leave one unreferenced file on disk). Only one run happens at a time (a Postgres advisory lock). Downloads keep working for old and new rows during the move. Back up the database before the first real run. Text that merely mentions a data URL inside free text (for example HTML) is reported but not rewritten.
