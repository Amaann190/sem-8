# Deployment

[Back to the README](../README.md)

Read [Known limitations](known-limitations.md) before going live. The reasons for the one-server setup are in the [decision log](decisions.md#record-24-agency-os-runs-on-one-server-b-30-b-57-d-23).

## Hosting options

**Render (recommended, API + web in one service).** `render.yaml` is a blueprint: it builds with `npm ci --include=dev && npm run build`, starts `node dist/index.mjs`, health-checks `/api/health`, generates `JWT_SECRET` and `CRON_SECRET`, and mounts a persistent disk at `/var/data` for uploads and logs. Create the blueprint, then fill in the variables marked `sync: false` in the dashboard: `DATABASE_URL`, `DEFAULT_ADMIN_PASSWORD`, `ALLOWED_ORIGINS` and any optional integration keys. Run the service as a single instance (rate limits, the Telegram poller, schedulers and uploads are per-process; see [Scaling: one server](#scaling-one-server)).

**When Render deploys.** `autoDeployTrigger: checksPass` makes Render deploy a new commit on the linked branch only after all its GitHub checks pass. A failed check, or a commit with no checks, means no deploy, so the repository Render is linked to needs `.github/workflows/ci.yml` and GitHub Actions turned on. If the service was created by hand and not from the blueprint, `render.yaml` does not control it: set Settings > Auto-Deploy > After CI Checks Pass in the Render dashboard. Two cases may not wait for CI: a push that changes `render.yaml` can start a deploy through the blueprint sync, so merge such a change only when CI is green on its branch; and a manual deploy, so check the commit's CI result first. Reference: [Blueprint spec](https://render.com/docs/blueprint-spec), [Deploys](https://render.com/docs/deploys).

**Docker.** `docker build -t agency-os .` then `docker run -p 3000:3000 --env-file .env -v agencyos-data:/data agency-os`. The image is multi-stage on Node 22, runs as the non-root `node` user and has a health check. The API bundle is self-contained, so the runtime stage only copies `dist/`.

**Vercel (web only).** The API is a long-running server (scheduler, Telegram polling, local-disk uploads) and cannot run on Vercel. `vercel.json` deploys only the static web app and proxies `/api/*` to your API host: replace `REPLACE-WITH-YOUR-API-HOST.onrender.com` in `vercel.json` with the real API URL. Because the browser talks to Vercel only, the refresh cookie stays same-origin. Do not also schedule a Vercel cron; the API runs its own scheduler.

## Deploying this to an existing production database

The database of a running deployment was built by older code (`drizzle-kit push` plus the old runtime DDL). The first start of this version brings it forward automatically, keeping all data, but treat it as a schema migration and rehearse it.

1. **Back up first.** Take a Neon restore point / branch (or a `pg_dump` where that is available) and write down its name. The [backup script](#backups-and-restore) cannot be used for this first step: it refuses a database that has no recorded migrations yet. Nothing below needs the backup if all goes well; if a step stops the start, it is the way back.
2. **Rehearse on a copy.** Create a Neon branch (or restore the backup into a scratch database), point a throw-away instance at it (`DATABASE_URL=<copy>`, `NODE_ENV=production` or `development`) and start the server once. Read the log, then start it a second time: the second start must log nothing about migrations.
3. **What the start does.** `runMigrations()` (`lib/db/src/migrate.ts`) takes a Postgres advisory lock, so two instances cannot migrate at once. On a database that already has tables, it first runs the guarded converge step (`lib/db/drizzle/converge/converge.sql`): it adds missing tables, columns, indexes and constraints, converts money columns from `real` to `numeric(14,2)` and timestamps to `timestamptz`, renames duplicate document numbers instead of deleting rows, and never drops a table or column or deletes a row. Then every pending numbered migration in `lib/db/drizzle` runs (soft delete for tasks, CHECK constraints, `holidays.date` as a real date, the table for attendance corrections and the leave status `CANCELLED`). All of it is one transaction: if anything raises, everything rolls back, the log names the table and the fix, and the server exits with code 1 instead of starting on a half-migrated database. Lines starting with `converge:` say what was changed; a `WARNING: Skipped constraint ...` line means old rows break an advisory rule (for example an invoice whose total is not subtotal - discounts + tax) and that one constraint was left off until those rows are corrected.
4. **Brief table locks.** The type conversions rewrite tables: about 38 numeric conversions and 201 timestamptz conversions across the schema. Each `ALTER COLUMN ... TYPE` takes an `ACCESS EXCLUSIVE` lock on its table for as long as the rewrite takes. For this data size that is seconds, but reads and writes on those tables wait meanwhile. Run the first start in a quiet window and keep the old instance stopped (or in maintenance) until the new one is healthy.
5. **Use a direct connection for migrations.** Set `MIGRATION_DATABASE_URL` to the direct (non-pooled) connection string when `DATABASE_URL` goes through a transaction-mode pooler (PgBouncer, the Neon pooled host). The advisory lock and the single transaction need one real session. Without it the migration runs on `DATABASE_URL`.
6. **Roll out.** Deploy the rehearsed version, watch the first start's log, then call `/api/health`. Keep the backup until the first normal business day has passed.

`npm run db:migrate` runs the same migration code without starting the server.

## Starting and stopping

The server opens its port only after the migrations and the startup data step have finished, so a start that is going to fail never passes a health check. Unless `NODE_ENV` is `development` or `test`, it refuses to start when `JWT_SECRET` or `CRON_SECRET` is one of the example values from this repository, and logs a warning when `JWT_SECRET` is shorter than 32 characters.

On `SIGTERM` or `SIGINT` it stops accepting connections, waits up to 20 seconds for running requests, closes the database pool (up to 5 more seconds) and exits with code 0. The port closes immediately, so a new health probe gets "connection refused"; only a request on a connection that was already open can still see `/api/readyz` answer 503. A second signal ends it at once, except within the first 2 seconds: `npm start` delivers one Ctrl+C twice. Give it 30 seconds before it is killed: that is Render's default, but Docker's is 10, so use `docker stop -t 30` (or `--stop-timeout 30` on `docker run`).

Deleting an attachment removes its file from the uploads folder in the background, at least 30 seconds later and only if no other record in the database still mentions the file. If that check fails or takes longer than 10 seconds, the file stays. It also stays if the server stops before the clean-up is done, and nothing tries again after a restart. Such a file takes up space but does no harm.

## Logs

Errors in the client pages (shared calendar, portal and proposals) are logged like all other errors: as `Unhandled error`, or as `Database error mapped to client error`, with the method and the address. The older lines `[publicCalendar] Error ...`, `[publicPortal] Error ...` and `[publicProposal] Error ...` no longer exist, so change any alert that searches for them. In the access log and in these error lines, the token of a client link is replaced by `[token]`.

## Monitoring and alerts

Two things tell you that Agency OS is broken: the server sends an alert when it logs an error, and a scheduled GitHub workflow asks from outside whether the server answers.

### Error alerts

Every line of level `error` or `fatal` in the server log can send an alert: a request that failed because of a fault in the server, a failed daily report or attendance run, a failed migration, a crash. Lines with the category `access` (the access log) or `notification` (most failures to create or send a notification) never do.

| Channel | Who gets it | What it needs |
| --- | --- | --- |
| In the app | Every active Super Admin, as an urgent notification | Nothing. It is on by default |
| Telegram | The chats in `ERROR_ALERT_TELEGRAM_CHAT_ID` | That variable and `TELEGRAM_BOT_TOKEN` |

To use Telegram, create a bot with @BotFather, send it one message from the chat that will get the alerts, then set both variables and restart. A value that is not a chat id is ignored, with a warning in the log. Setting `TELEGRAM_BOT_TOKEN` also starts the bot's command listener, and only one running server may use a token.

- **Limits.** The first error of a kind is sent at once. The same error is then silent for 60 minutes, and the next message says how many were held back. At most 10 messages an hour are sent in total, plus 2 that only fatal errors can use. All faults of the database connection count as one error. With `LOG_DIRECTORY` set, the limits also hold over a restart.
- **What an alert says.** The environment, the version if Render gives one, the time in IST, the log text, the type and code of the error, the address with ids and tokens replaced by `:id`, and the place in the code. It leaves out the error's own message, SQL, user ids and the full address, because Telegram is an outside service. The full details are in the server log.
- **Development and tests** send nothing, unless `ERROR_ALERTS=on`. `ERROR_ALERTS=off` stops the alerts everywhere.
- **A failed alert** is not sent again. The log then has the warning `An error alert could not be sent`, or the error `Notification creation failed` when the notification in the app could not be saved.

What the alerts cannot do:

- A server that is not running cannot report itself. Use the ping below.
- An in-app alert cannot be written while the database is down. Without Telegram, only the ping notices that.
- A fault while the program is still loading, before the alerts are switched on, is only in the log.
- With `LOG_LEVEL=fatal`, lines of level `error` are not written, so they send no alert either.

### Finding an ERR- id

When a page crashes, the user sees an `Error ID` that starts with `ERR-`. Search the server log for that id. The line `Browser error reported` holds the error text, where it happened in the code, and the page address, with ids and tokens removed.

These lines are warnings and never send an alert, because anybody can send such a report without signing in. So `LOG_LEVEL` must not be `error` or `fatal`, or they are not logged. An id can be missing: the browser may have been offline, a page sends at most 5 reports until it is reloaded, the server accepts 20 per IP address in 15 minutes (`CLIENT_ERROR_RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`), and it logs at most 200 an hour. Then ask the user what they did.

### Health addresses

| Address | What it checks | Use it for |
| --- | --- | --- |
| `/api/health` | The server answers. It does not touch the database | The host's health check. Keep it there: with `/api/readyz`, a short database outage could restart a healthy server |
| `/api/readyz` | The database answers within 3 seconds. 200 with `ready`, otherwise 503 with `unavailable`, or `draining` while the server stops | Checks from outside |

### The outside ping

`.github/workflows/uptime.yml` asks `/api/readyz` twice an hour. It tries four times, 20 seconds apart, so a normal deploy does not fail it. A failed run means the server or its database could not be reached. To switch it on, after the file is on the default branch:

1. Choose ONE GitHub repository that has this file. Turn on Actions there, and enable the `Uptime` workflow if it is disabled: schedules start disabled in a fork.
2. Add the repository variable `UPTIME_URL`: the address of the server, starting with `https://` and without a slash at the end. Without it the job is skipped.
3. Keep the GitHub emails for failed workflow runs on.
4. Test it: run the workflow by hand once with the right address (green) and once with a wrong one (red), then put the right address back. The failed-run email of a scheduled run goes to one person only, see below.

Its limits:

- GitHub may start scheduled runs late or skip some. It runs them only from the default branch, and stops them in a public repository after 60 days without activity.
- GitHub emails the person who last changed the schedule line or last enabled the workflow again, not the whole team.
- It starts 48 runs a day. In a private repository they use Actions minutes; change the schedule to once an hour if that is too much.
- A failed ping can show as a failed check on the newest commit, and Render [waits for all checks](#hosting-options). This was not tested. If a repair is not deployed for that reason, check that the CI workflow is green and deploy by hand. To avoid it, set `UPTIME_URL` in a repository that Render is not linked to.

For a faster and more dependable check, use a monitoring service as well: GET `/api/readyz`, expect status 200, every 5 minutes, alert after 2 failures.

## Backups and restore

Two things hold the data: Postgres and the uploads folder (`UPLOADS_DIR`). `scripts/backup.mjs` saves both together, `scripts/restore.mjs` puts them back.

- **Neon point-in-time restore remains the first line of defence for the database.** It is faster and loses less. Use these scripts for what it does not cover: the uploaded files, a copy outside Neon, and history older than Neon keeps.
- **This is a logical data backup tied to the repository's migrations.** It stores rows, not the schema. A restore builds the schema from `lib/db/drizzle`, so it must run from the commit the backup was taken at. Note the commit with each backup.
- **Not in the backup:** the schema, environment variables and secrets, log files, and anything outside the `public` schema. Keep the environment variables in a password manager.
- **A backup holds everything**: password hashes, salaries, bank details, client files. It is not encrypted. Store it like the database itself, never in the repository.

### Taking a backup

```
DATABASE_URL=postgres://... UPLOADS_DIR=/data/uploads node scripts/backup.mjs --out /data/backups
```

Run it from a checkout with its dependencies installed, **on the server that has the uploads disk**. If the uploads folder does not exist it fails and saves nothing; `--no-uploads` saves the database only, on purpose. If the folder exists but is empty it prints a `WARNING`, with the number of database rows that link to uploaded files: check `UPLOADS_DIR` then. The app can stay online: the database is read in one consistent snapshot, then the files are copied. A file deleted between the two steps is missing from the backup. A single row larger than 400 MB cannot be read; the script then stops, names the table and saves nothing.

The result is one folder, `agencyos-<UTC time>`, with the rows of every table (`tables/`), the files (`uploads/`) and `manifest.json` (migrations, row counts, SHA-256 of every file). A folder ending in `.partial` was interrupted: delete it. The exit code is 1 on any failure.

- **Render:** a disk belongs to one service, so a Render cron job cannot read it. Run the command in the service's own Shell or over SSH, with `--out /var/data/backups`. Render also takes a daily snapshot of the disk and keeps it for seven days.
- **Docker:** the image contains only `dist/`, not the scripts. Use a second container with the same volume and a checkout in which `npm ci` was run on Linux. `--user node` keeps restored files writable for the app:

  ```
  docker run --rm --user node --env-file .env -e UPLOADS_DIR=/data/uploads -v agencyos-data:/data -v "$PWD":/app -w /app node:22 node scripts/backup.mjs --out /data/backups
  ```

### Every night

Schedule the backup with cron on the server (on Render: an outside machine that runs it over SSH), and make a failed run send somebody a message. An example crontab line, 02:30 every night, with the variables set in a file only the owner can read:

```
30 2 * * * cd /srv/agency-os && . /etc/agency-os.env && node scripts/backup.mjs --out /data/backups >> /var/log/agency-os-backup.log 2>&1
```

(The variables in that file need `export` in front of them.)

Keep **7 daily and 4 weekly** backups. The script never deletes anything; the operator does: once a week copy that day's folder to a `weekly/` folder, then delete daily folders older than 7 days and weekly ones older than 28. Check that the newest backup is good before deleting old ones.

**Copy every backup off the server** (`rsync`, `scp`, or an object-storage bucket with private access). A backup on the same disk as the uploads is lost with that disk. Copy the whole folder; the restore checks every file against the manifest, so a damaged copy is noticed.

### Restoring

1. Stop the app, so nothing writes to the target.
2. Create a **new, empty** database, and use an empty or missing uploads folder. The script refuses anything else, and there is no option to force it: no table in `public` may have a row, and the folder may contain nothing.
3. Check out the commit the backup was taken at and run `npm ci`.
4. Run it, with a direct (non-pooled) connection string:

   ```
   DATABASE_URL=postgres://...new-database UPLOADS_DIR=/data/uploads node scripts/restore.mjs --from /data/backups/agencyos-20260101T023000Z
   ```

5. Point the app at the new database, start it, log in, and open a client, an invoice and an uploaded file. After that you can deploy a newer version; it applies its own migrations.

The script first verifies every file hash, then runs the migrations, copies the files and loads all rows in one transaction. It compares every table's row count before it commits. If anything fails, the rows are rolled back and the files it copied are removed, so it can be run again. Two exceptions: if the process itself is killed, empty the uploads folder by hand first; if the connection breaks during the final commit, the message says what to check. If something else writes to the target meanwhile, the restore stops and leaves those rows alone. A database that was upgraded from an old version may have tables, columns, enum types or enum labels the migrations do not know; they are restored with their data, and each one is listed as a `WARNING`.

Only restore backups you trust. The file hashes find damage, but somebody who can change the backup can change the manifest too.

Both commands use `DATABASE_URL`. If `NEON_DATABASE_URL` or `SUPABASE_DATABASE_URL` is set to something else they stop, because the app would use that one.

### Restore rehearsal

A backup that was never restored is only a hope. Do this once now, and then every three months:

- [ ] Fetch the newest backup from the off-server copy, not from the server.
- [ ] Create a scratch database (a new empty one, not a Neon branch of production, which has rows) and choose an empty folder.
- [ ] Run the restore. Compare the last line (tables, rows, files) with the last lines of the backup's log, and read every `WARNING`.
- [ ] Start the app against the scratch database and folder without integration keys (`TELEGRAM_BOT_TOKEN`, WhatsApp and AI keys), so it does not send anything to real people.
- [ ] Log in, open a recent invoice and download an uploaded file.
- [ ] Write down the date, the backup used and how long it took. Delete the scratch database and files.

## Scaling: one server

Agency OS is built to run as **one** server process (one Render instance with its persistent disk). That is a deliberate choice, not an accident, and these parts are per-process:

| Part | With one instance | What breaks with 2 or more |
| --- | --- | --- |
| Rate limits (`app.ts`, memory store) | Counted per IP and per login email as configured | Each instance counts separately: the real limit is multiplied by the number of instances, and the login lockout can be sidestepped when requests land on different instances. A shared store (Redis) is needed first |
| Uploads (`UPLOADS_DIR`, local disk) | One disk, every file visible | A file uploaded on instance A does not exist on instance B (404 on download). Render disks attach to a single instance. Object storage (S3/R2) is needed first |
| Telegram polling (`TELEGRAM_BOT_TOKEN`) | One poller; the update offset is saved in `agency_settings.telegram_update_offset`, so a restart does not lose messages; one that was being handled when the server stopped is handled again | Every instance polls the bot: Telegram answers conflicts, and two instances can handle the same update. Run the poller on one instance only, or use a webhook |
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

How it keeps your data safe: every file is written under a temporary name, renamed, read back, and compared (size and sha256) before its row is touched; the row is then updated in its own transaction (`data` set to NULL, or the data URL replaced by `/api/uploads/<random-name>.<ext>`), only if the row still holds exactly what was read. A file whose type is not on the upload allow-list (SVG, HTML and so on), whose base64 is invalid or whose size does not match, that would overwrite a different file already on disk, or whose update fails is left where it is and listed in the output; one bad row never stops the others. The command is idempotent and resumable (a second run only sees what is left; a crash can at worst leave one unreferenced file on disk). Only one run happens at a time (a Postgres advisory lock). Downloads keep working for old and new rows during the move. [Back up](#backups-and-restore) the database before the first real run. Text that merely mentions a data URL inside free text (for example HTML) is reported but not rewritten.
