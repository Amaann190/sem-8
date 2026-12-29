# Security

[Back to the README](../README.md)

## Security notes

The reasons behind these rules are in the [decision log](decisions.md#sign-in-files-and-deletion), and the [data model](data-model.md#sign-in-and-session-refresh) shows the sign-in steps. What is not protected is listed under [Access and privacy](known-limitations.md#access-and-privacy) in the known limitations.

- The access token (15 minutes) lives only in browser memory. It is never written to `localStorage` or `sessionStorage`.
- The refresh token is an `httpOnly` cookie (`aos_rt`, `SameSite=Strict`, `Secure` in production, path `/api/auth`). Page script cannot read it. `POST /api/auth/refresh` also requires the header `X-Requested-With: agency-os` as a CSRF guard.
- Changing a password, or "sign out everywhere", bumps the user's token version and invalidates every issued token.
- There are no default or fallback passwords. Never commit `.env`; only `.env.example` is tracked. See [Security checklist for the repo owner](#security-checklist-for-the-repo-owner).
- Uploaded files are restricted to an extension allow-list and served with `nosniff`, a sandbox CSP and download disposition, apart from images, PDF, audio and video.
- Client links (portal, shared calendar and proposal) work without signing in, so their tokens are replaced by `[token]` in the server logs. A portal link can be renewed or turned off on the client's page; the old link then stops working. The audit log records who did it, without the token.
- The Audit Trail is open to everyone with `users.view`. People who may not see other people's leave do not see the type, dates and reason in its leave entries. People without payroll rights see which pay details changed, but not the values.
- Run the API behind HTTPS in production and set `ALLOWED_ORIGINS` explicitly if the web app lives on another origin.

## Route access table

`artifacts/api-server/src/authz/routeTable.ts` has one line for each API route. The line says who may call the route: everyone (`public`), every signed-in account (`signed-in`), or only accounts with the listed permissions and role checks (`needs`, all of them). The table protects nothing itself; the middleware on the routes does. Two tests keep the two the same:

| Test | What it checks |
| --- | --- |
| `tests/unit/route-access.test.ts` (no database) | Every route has a line, every line has a route, and the line matches the guards in the code |
| `tests/security/route-access-probe.test.ts` (test database) | It calls the routes. Without sign-in, every route that is not public answers 401. An employee without modules gets 403 on every route that needs more than the default employee permissions |

**When a test fails**

1. If the unit test says a route has no line, it prints the line to add. Check that this is the guard you meant, then paste it.
2. If it says a line differs, it prints what the table says and what the code does. Decide which one is right before you change either. Do not change the table only to make the test pass.
3. If the probe fails, a route let someone in or gave another answer than expected. It lists every such route in one run. Look at the guard of the route and at the order of the middleware.

**A new guard.** Wrap the middleware in `tagGuard` (`artifacts/api-server/src/middleware/guardMeta.ts`), so the test can see it. A new kind of role check also needs a name in `CheckName` in that file. Middleware that is not an access rule, such as validation or a rate limit, gets the kind `helper`. The unit test fails on a guard without a mark.

**What the table does not prove.** `why` describes the further rule inside the handler, for example "own rows only". The tests check that it is there where it is required, not that it is true. If you change such a rule, update `why` and test the rule itself, as `tests/security/idor.test.ts` does.

## Security checklist for the repo owner

An earlier commit in this repository's **public git history** contained a fragment of the database password, and the original code shipped a well-known default admin password. History is not being rewritten (product-owner decision), so the old values stay readable forever and **must be rotated**, not just removed:

1. Rotate the database password in your Postgres provider (Neon: reset the role password) and put the new connection string in the host's `DATABASE_URL`. Revoke any old role or connection string you no longer use.
2. Rotate **every** admin password (all Super Admins and admin-class accounts; an admin can use `POST /api/users/:id/reset-password` or Change password). Do not reuse the old `Admin@123`-style defaults.
3. Set these in the host's environment (Render dashboard), not in the repo: `DEFAULT_ADMIN_PASSWORD` (a strong one), `JWT_SECRET` (`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`; changing it signs everyone out), `CRON_SECRET`, and `ALLOWED_ORIGINS` (the exact origins of your web app, or empty for same-origin).
4. Never commit `.env`. Only `.env.example` is tracked; check `git status` before every commit and keep real values in the host's secret store.
5. Rotate any API key that was ever pasted into the repo or a chat: `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`, the WhatsApp token.
6. After rotating, restart the service and confirm `/api/health`, then sign in with the new admin password.
