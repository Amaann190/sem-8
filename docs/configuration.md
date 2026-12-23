# Configuration

[Back to the README](../README.md)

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
| `MIGRATE_DB_FILES` | `1` runs the base64-to-disk file migration in the background at startup (default off; see [Moving files out of Postgres](deployment.md#moving-files-out-of-postgres)) |

Set `NODE_ENV=development` in `.env` for local work (this relaxes the `JWT_SECRET` requirement and the secure-cookie flag).
