# Configuration

[Back to the README](../README.md)

All settings are environment variables; `.env.example` lists every one the code reads, with comments. The ones that matter:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string (required). Leave the old names `NEON_DATABASE_URL` and `SUPABASE_DATABASE_URL` unset: if one of them is set, it is used instead of `DATABASE_URL` (in that order). The server logs a warning when they point to different databases |
| `DB_SSL` | `true` for hosted Postgres, `false` for local |
| `JWT_SECRET` | Signing secret. Required unless `NODE_ENV` is `development` or `test`; the server refuses to start without it. Unless `NODE_ENV` is `development` or `test` (an unset `NODE_ENV` counts as production here), it also refuses the example values from this repository, and warns below 32 characters |
| `ALLOWED_ORIGINS` | Comma-separated browser origins allowed to call the API with cookies. Empty in production means same-origin only |
| `DEFAULT_ADMIN_EMAIL`, `DEFAULT_ADMIN_PASSWORD` | First admin. Production refuses to start with no admin and no password |
| `CRON_SECRET` | Shared secret for `/api/daily-ops/cron`. The server refuses to start with an example value, under the same `NODE_ENV` rule as `JWT_SECRET` |
| `UPLOADS_DIR`, `LOG_DIRECTORY` | Where uploads and logs are written; use a persistent volume in production. The [backup and restore scripts](deployment.md#backups-and-restore) read `DATABASE_URL` and `UPLOADS_DIR` too |
| `MIGRATE_DB_FILES` | `1` runs the base64-to-disk file migration in the background at startup (default off; see [Moving files out of Postgres](deployment.md#moving-files-out-of-postgres)) |

Set `NODE_ENV=development` in `.env` for local work (this relaxes the `JWT_SECRET` and `CRON_SECRET` checks and the secure-cookie flag).
