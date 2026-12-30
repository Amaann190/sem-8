# Decision log

[Back to the README](../README.md)

Code comments that cite "decisions.md" or `.claude/plans/decisions.md` mean this file.

This page records the choices that shaped Agency OS and that the code alone does not explain. It was edited from the team's working notes, and every record was checked against the code at commit d421135 and the start-up checks added after it. Records 30 to 37, and the older records they changed, were checked on 2026-12-29, and Record 21 on 2026-12-30. Where the code has moved on, the record describes what the code does now and its status says "Superseded".

How to read it:

- To resolve a code comment, search this page for the name or id in the comment, or use the [index](#index-of-names-and-ids-cited-in-the-code) at the end.
- "Reason not recorded" means the working notes state the choice but not why it was made.
- Alternatives are listed only where the notes, the code comments or the review records name one.
- Some section names contain a phase number, such as "Phase 4 contracts". The project was reworked in numbered phases, and the comments use those names.

## Sign-in, files and deletion

### Record 1. Short access token in memory, refresh token in a cookie

**Status:** In force, and extended since.

**Context.** The web app has to stay signed in between visits, but a script running in the page must not be able to steal a long-lived credential.

**Choice.** Sign-in issues two signed tokens. The access token lasts 15 minutes by default, is sent in the `Authorization` header and is kept only in the web app's memory. The refresh token lasts 7 days by default and exists only in the `aos_rt` cookie, which is `HttpOnly`, `SameSite=Strict`, limited to `/api/auth` and `Secure` in production. Each token states its type, so one cannot be used as the other. Both carry the user's token version, so raising that number signs the user out everywhere. The refresh endpoint also requires the header `X-Requested-With: agency-os` as protection against cross-site requests.

**Alternatives considered.** Older versions of the web app kept the token in browser storage. The app now deletes those old storage keys.

**Consequence.** Reloading the page loses the access token, so the app asks for a new one at start-up. The server refuses to start without `JWT_SECRET` unless `NODE_ENV` is `development` or `test`. Under the same rule it refuses the example secrets published in this repository. Two behaviours were added after the original decision: every refresh replaces the refresh token and detects the reuse of an old one, and a refresh request with no cookie answers normally with an empty session instead of an error. The [sign-in diagram](data-model.md#sign-in-and-session-refresh) shows the steps.

### Record 2. Exact email lookup and no built-in passwords

**Status:** In force.

**Context.** The original sign-in matched emails with a pattern search, so wildcard characters could match another account. It also accepted fixed fallback passwords.

**Choice.** The email is compared exactly, ignoring only upper and lower case. The bcrypt password comparison is the only credential check. There is no default administrator password.

**Consequence.** In production the server refuses to start when no administrator exists and `DEFAULT_ADMIN_PASSWORD` is not set. Passwords are never logged. Database errors are logged without the values of the query.

### Record 3. Uploads are limited to a list of safe file types

**Status:** Superseded in part. PDF files are no longer served with the `sandbox` rule.

**Context.** An uploaded SVG or HTML file can carry a script that runs in the application's own origin.

**Choice.** The server accepts only listed extensions for images, office documents, PDF, text, audio, video and zip. SVG, HTML, XML and JavaScript are refused. The stored name is random plus the accepted extension. Files are served with `nosniff` and a restrictive content security policy. Everything except raster images, PDF, audio and video is sent as a download.

**What changed.** The original decision applied the `sandbox` rule to every file. The browser's built-in PDF viewer refuses to work under it, so PDFs now get `default-src 'none'` without `sandbox`. Other files keep both.

**Consequence.** Users cannot upload SVG logos; they need PNG, JPG, GIF or WebP.

### Record 4. Business records are hidden, not erased

**Status:** In force for the records it names.

**Context.** Erasing a client, an invoice or a user would also break the history that refers to it.

**Choice.** Deleting a client, invoice, payment, quotation, purchase order, user or task sets a deletion time and keeps the row. Lists leave such rows out. Users are deactivated at the same time. An issued invoice cannot be deleted at all; the request fails with status 409.

**Consequence.** Document numbers of deleted invoices are never reused. The decision does not cover every record: projects, leads, unsigned proposals, content posts, meetings and shoots are still removed permanently. So are attachments, together with their files ([Record 35](#record-35-the-file-of-a-deleted-attachment-is-removed)). See [Known limitations](known-limitations.md#some-records-are-deleted-permanently). The later review finding [D-07](#d-07) brought tasks into line with this record.

### Record 5. One shared confirmation dialog

**Status:** In force.

**Choice.** Every destructive action in the web app asks through one shared dialog (`useConfirm` in `components/common/confirm-dialog.tsx`) instead of the browser's own pop-ups. Reason not recorded.

**Consequence.** The browser's `confirm`, `alert` and `prompt` functions are not used in the web app. The question about unsaved work in a form is a separate dialog; see [Record 36](#record-36-forms-ask-before-typed-work-is-thrown-away).

## Money

This is the section that `lib/db/src/schema/_money.ts` and `artifacts/api-server/src/lib/money.ts` cite as "Money".

### Record 6. Exact decimal columns, and totals computed by the server

**Status:** In force.

**Context.** Money was stored in floating-point columns, which cannot hold every amount exactly. Totals sent by the browser were trusted.

**Choice.** Amounts are stored as `numeric(14,2)` and percentage rates as `numeric(6,3)`. The server computes the subtotal, tax and total from the line items and ignores totals sent by the client. Business rules for payroll and GST may be changed only with the project owners' approval.

**Consequence.** The calculation now lives in one package, `lib/money`, which works in whole paise. The server and the web app both use it, so a preview and the stored document agree. [How money is stored](data-model.md#how-money-is-stored) explains the details.

## Payroll and GST rules

The project owners approved these rules on 2026-12-16. `artifacts/api-server/src/lib/payroll-calc.ts` cites this section.

### Record 7. Overtime is paid at 1.5 times the hourly rate, after approval

**Status:** In force. The hourly-rate divisor was superseded by Record 9.

**Choice.** Overtime comes from attendance check-in and check-out times. It starts as a claim and is paid only after a manager approves it. The rate is 1.5 times the hourly rate, and at most 4 hours are paid per day. Overtime sessions that an employee starts and stops by hand are also unpaid until approved. The reason for the figures 1.5 and 4 is not recorded.

**What changed.** The first version divided the salary by configured working days times 8 hours. The code divides by the pay-divisor days of Record 9 times 8 hours, so paid holidays are part of the divisor.

**Consequence.** Overtime is counted from the end of the standard day, or from the check-in if the person arrived later. A shift that runs past midnight can still be closed. Unapproved overtime appears separately as pending and does not change the pay. An attendance correction that changes the overtime minutes sets the overtime back to pending, even if it was approved; if no overtime is left, it is removed ([Record 30](#record-30-attendance-corrections-are-requested-and-approved)). Once a month is finalized, its overtime can no longer be reviewed unless a Super Admin reopens the month.

### Record 8. How loss of pay is counted

**Status:** In force. The per-day rate was superseded by Record 9.

**Choice.** The company's configured weekdays decide which days are working days. A working day with no attendance and no approved leave costs one day of pay. A half day costs half a day. Approved unpaid leave costs one day for each working day. Paid leave, holidays and weekly offs cost nothing. Reason not recorded.

**Consequence.** Loss of pay is the number of lost days times the per-day rate and can never exceed the monthly salary. Working days that have not happened yet are not counted as absences. A leave day on which the person worked is no longer leave ([Record 31](#record-31-changing-approved-leave-and-working-on-a-leave-day)).

### Record 9. Paid holidays stay in the pay divisor

**Status:** In force. Replaces the divisor in Records 7 and 8.

**Context.** Dividing the salary by working days alone leaves paid holidays out, even though they are paid days.

**Choice.** The per-day rate is the monthly salary divided by the working days plus the paid holidays that fall on a configured weekday. An unpaid holiday is treated like a weekly off: it is not in the divisor and is not deducted.

**Consequence.** The API reports the divisor as `payDivisorDays`, and a finalized payslip keeps it.

### Record 10. A finalized payroll month is a snapshot

**Status:** In force, with extra checks added since.

**Context.** Payroll was calculated live, so a later change to a salary or holiday would silently change past months.

**Choice.** A payroll manager finalizes a month, which saves one payslip row per employee. Later changes do not alter it. Only a Super Admin can reopen a finalized month.

**Consequence.** Reading a finalized month returns the saved rows with `finalized: true`. The code also refuses to finalize a month that has not ended or that has nobody to pay. Until a finalized month is reopened, these are refused for its days: approving, cancelling or cutting short leave, checking in on a day of approved leave, and asking for, approving or directly making an attendance correction. A pending correction can still be rejected or withdrawn. The payroll page warns about corrections that are still pending before the month is finalized. Each payslip also keeps the bank account (last four characters), IFSC and PAN of that moment; payslips finalized before this was added show the current ones. Finalizing and reopening are written to the audit log.

### Record 11. Which documents count towards GST

**Status:** In force.

**Choice.** GST collected comes only from issued tax invoices, by invoice date; drafts, cancelled invoices and proformas are left out. Input tax credit comes only from purchase orders that are received and marked as eligible. CGST, SGST and IGST are totalled separately, with a net figure. The period is a month or a quarter, and the default is the current month. Reason not recorded.

**Consequence.** Four details are fixed by the code. A quarter is a quarter of the Indian financial year, so Q1 is April to June. A purchase order counts on its receipt date, or on its order date when it has no receipt date. A received purchase order can only be cancelled or have its notes and terms edited, so its credit cannot move to another period. Employee expenses never add input tax credit to the ledger.

## Phase 4 contracts

These are the agreements about money documents, company details, payroll runs and overtime. Record 10 covers the payroll-run endpoints, and Record 11 covers the GST summary endpoint `GET /api/gst/summary`.

### Record 12. One source for the company's own details

**Status:** In force. More roles can read the details than first agreed.

**Context.** Printed documents contained a fixed company name, bank account and GST number (GSTIN).

**Choice.** The company's details live in one settings row, read through `GET /api/settings/company` and changed through `PUT /api/settings/company`, which needs `settings.update`. Every print and export uses only this source. When the GSTIN is empty, the document shows "Company GSTIN not set: Settings > Company" instead of an invented value.

**What changed.** The original text gave read access to users with finance, invoice or quotation access. The code also accepts permission to view purchase orders, expenses or settings.

**Consequence.** The company details must be filled in before the first invoice is issued.

### Record 13. One totals rule for invoices, quotations and purchase orders

**Status:** In force.

**Choice.** For each line, the amount is quantity times rate. A line discount comes off before tax. A discount on the whole document is spread over the lines in proportion to their value, also before tax. Each line is taxed at its own rate, and a rate of 0 is respected. Each line is rounded to two decimals, and the document totals are the sums of the rounded lines. CGST and SGST apply when the place of supply is the company's own state; otherwise IGST applies. The company's state is taken from its GSTIN when there is one, and otherwise from the state in the settings. A purchase order compares the vendor's state instead. Amounts travel as JSON numbers with two decimals, and rates with up to three. Reason not recorded.

**Consequence.** The parts of a printed document always add up to its total. If either state is unknown, the code falls back to CGST and SGST and returns a warning (see [M1](#checks-from-the-money-and-payroll-test-round)).

### Record 14. Document numbers restart each financial year

**Status:** In force. Extended to quotations, proformas and purchase orders.

**Context.** Taking the highest existing number and adding one gives two users the same number when they save at the same time.

**Choice.** Invoice numbers are unique within an Indian financial year (April to March) and are allocated inside the database transaction that saves the document. The existing number formats were kept.

**Alternatives considered.** "Highest number plus one" was rejected because of that race.

**Consequence.** The `finance_sequences` table holds one counter per document type and year, and a unique index is the final safeguard. The text said "unique per company"; one installation serves one company, so the index has no company column.

### Record 15. Issued invoices are locked

**Status:** Superseded in part. Credit notes were never built.

**Choice.** Once an invoice is no longer a draft, it cannot be deleted and its lines cannot be edited. It can be cancelled with a reason. Reason not recorded.

**What changed.** The original text said an issued invoice could be cancelled "or credited". The code has no credit note. An invoice with recorded payments cannot be cancelled until those payments are reversed.

**Consequence.** To correct an issued invoice, cancel it and issue a new one. Cancelling frees the client expenses that were charged on it, so they can be charged again. A quotation that was converted is locked while its invoice stands.

### Record 16. Overtime approvers

**Status:** In force.

**Choice.** Overtime may be approved or rejected by a Super Admin, by anyone in a manager-class role, or by a user with the attendance module or the `attendance.manage` permission. Nobody may review their own overtime. The code also includes delegated administrators. Reason not recorded.

**Consequence.** The web app asks the server whether to show the buttons (`GET /api/attendance/overtime/access`), so the screen and the rule cannot disagree. The rule is in `artifacts/api-server/src/lib/overtimeAccess.ts`. Attendance corrections have a narrower rule: only the `attendance.manage` permission counts ([Record 30](#record-30-attendance-corrections-are-requested-and-approved)).

### Record 17. Old overtime is treated as approved

**Status:** In force.

**Context.** Overtime recorded before approvals existed had no approver, so the new rule would have removed it from past pay.

**Choice.** Overtime recorded before the change is marked approved with the note "approved by migration" and no approver. Only later overtime needs a manager.

**Consequence.** Past months keep their overtime pay. The step runs once, when an older database is upgraded.

## Phase 5 decisions

These are the agreements about the database schema, the API contract and permissions. `lib/permissions/src/index.ts` cites this section.

### Record 18. The schema files and SQL migrations are the only source of tables

**Status:** In force.

**Context.** Tables were created in several places, including code that altered the database while the server was running.

**Choice.** The Drizzle schema files are the source. The SQL files in `lib/db/drizzle` are generated from them, with hand-written data steps where a change needs one, and can be replayed on an empty database. All other table-changing code was removed.

**Consequence.** After editing the schema, run `npm run db:generate`. Start-up code only inserts data, such as the first administrator.

### Record 19. Old databases are brought to a baseline without losing data

**Status:** In force.

**Context.** Existing databases had been built by several older methods and did not match each other.

**Choice.** Migration 0000 creates the full schema on an empty database. A database that already has tables is first adjusted by a guarded script, `lib/db/drizzle/converge/converge.sql`. The script checks before each change and never drops a table or a column that holds data. The baseline is then recorded as applied.

**What changed.** The notes detected an old database by looking for the users, clients and invoices tables. The code treats any database that has tables and no recorded baseline as an old one.

**Consequence.** The first start on an old database is a real migration. [Deployment](deployment.md#deploying-this-to-an-existing-production-database) explains how to rehearse it.

### Record 20. Migrations run when the server starts

**Status:** In force.

**Choice.** The API applies pending migrations before it accepts requests, under a database lock so that two servers cannot migrate at once. If a migration fails, the server exits with code 1.

**Alternatives considered.** The code comments name one: serving traffic on a half-migrated schema, which was judged worse than not starting.

**Consequence.** A deployment with a failing migration does not come up. The port opens only after the migrations and the start-up data step have finished. `npm run db:migrate` runs the same code by hand.

### Record 21. The OpenAPI file is the API contract

**Status:** In force. The check of the request bodies and the check in CI were added at the end of December 2026.

**Choice.** `lib/api-spec/openapi.yaml` is the source. The request validators in `lib/api-zod` and the web client in `lib/api-client-react` are generated from it. Existing operation names are kept stable, so that regenerating does not force changes in the web app. Every route whose JSON body is described in the file checks it with the validator generated for that route. The only route that reads a body the file does not describe is `POST /api/attendance/check-in`. The validator only checks: the route goes on with the body as it was sent.

**Alternatives considered.** Saving only the fields that the file lists was left out, because a field missing from the file would be lost without a message. That would affect many fields of a content post today. Refusing fields that the file does not list was left out too. Fixed word lists and formats are not used for request fields, with two exceptions, because the routes accept words in any case and with extra spaces.

**Consequence.** Generated files are not edited by hand. CI generates them again and fails when the result differs. `tests/unit/openapi-contract.test.ts` checks that the file and the server's routes agree. It also fails when a route whose body is described does not have exactly one `validateBody`, with its own validator and after its access guards, and it prints the line to write. A new route that reads a body the file does not describe fails too. When a screen starts to send something new, describe it in the file first: a value of a type that the file does not allow is refused. What a caller notices is in the [API notes](api.md#request-bodies).

### Record 22. One permission registry

**Status:** In force.

**Context.** The server and the web app each had their own list of permissions and modules.

**Choice.** `lib/permissions` defines every permission key, module bundle and role default once. Both sides import it.

**Alternatives considered.** The notes allowed the web app to import the registry through the API validation package. A small separate package was chosen; the reason is not recorded.

**Consequence.** The registry also fixes how far a module reaches. The finance module covers all its sub-modules, but a sub-module such as invoices gives access only to itself. A module adds permissions, but it does not turn an employee into a manager. Users still carry roles in more than one place in the database. See [Known limitations](known-limitations.md#permissions-are-stored-in-two-systems).

## Phase 6 decisions

The project owners made these decisions on 2026-12-17.

### Record 23. Statutory payroll deductions are not calculated (B-28)

**Status:** In force.

**Choice.** Payroll is the monthly salary minus loss of pay plus approved overtime. PF, ESI, professional tax and TDS are not calculated. Reason not recorded.

**Consequence.** Payslips, the payroll page and the payroll API carry the note "Statutory deductions (PF/ESI/PT/TDS) are not calculated by this app." The net figure is therefore not a final take-home amount.

### Record 24. Agency OS runs on one server (B-30, B-57, D-23)

**Status:** In force. The documentation moved from the README to [Deployment](deployment.md#scaling-one-server).

**Context.** The rate limits are counted in memory and uploaded files are on the server's own disk. Neither is shared between servers.

**Choice.** Run one server with one persistent disk, and document what stops working with more. The reason for preferring this is not recorded.

**Alternatives considered.** The deployment guide names what several servers would need: a shared store such as Redis for rate limits and object storage for files.

**Consequence.** Capacity grows by using a larger server, not more servers.

### Record 25. Files move out of the database (D-23)

**Status:** In force.

**Context.** Older versions stored copies of uploaded files as text inside Postgres.

**Choice.** Files live on the upload disk. A command moves the old ones: it copies each file, checks its size and hash, and only then clears the database copy. It can be stopped and run again. Files that fail are left in place and reported.

**Consequence.** The move is not automatic. The operator runs `npm run files:migrate`, as described in [Deployment](deployment.md#moving-files-out-of-postgres).

### Record 26. The Telegram position is saved (B-57)

**Status:** In force.

**Choice.** The position in the Telegram message queue is stored in the settings row (`telegram_update_offset`).

**Consequence.** A restart does not lose messages. The position is saved after each message, so if the server stops while one is being handled, that one message is handled again after the restart. Only one server may poll the bot.

### Record 27. Exposed passwords are replaced, not erased from history (D-09, I-20)

**Status:** In force. The checklist moved from the README to [Security](security.md#security-checklist-for-the-repo-owner).

**Context.** An early commit exposed part of a database password, and the original code had a well-known default administrator password.

**Choice.** Do not rewrite the git history. Give the repository owner a checklist for changing every affected password and secret instead. Reason not recorded.

**Consequence.** The old values stay readable, so they must be changed. The code cannot show whether that has been done.

## Tools and tests

### Record 28. npm is the only package manager

**Status:** In force.

**Choice.** The repository uses npm workspaces and one `package-lock.json`. Reason not recorded.

### Record 29. Tests use a real, local Postgres

**Status:** Superseded in part. Docker is no longer needed.

**Choice.** Tests run against a throwaway Postgres database on the local machine and refuse any database that is not local.

**What changed.** The original text used a Docker container. The test setup now starts an embedded Postgres when nothing is listening on the test port. It ignores `.env` files, so a developer's own database settings cannot redirect it.

## Decisions of 2026-12-29

The project owners decided the main rules of Records 30, 31 and 32 on this date. Where the owners had not decided, the project lead chose a careful default, and the owners can change it. Each record says which is which. The paths below start in `artifacts/api-server/src`, unless a path says otherwise.

### Record 30. Attendance corrections are requested and approved

**Status:** In force. Decided by the project owners, with details chosen by the project lead.

**Context.** A wrong attendance day changes pay, and the app had no way to correct one.

**Choice.** The employee asks for a correction of their own day and gives a reason. Someone with the `attendance.manage` permission approves or rejects it, but never their own request. The same people can also correct another person's day directly, with a reason. Days in a finalized payroll month stay locked. Reason not recorded.

**Chosen by the project lead.** Employees can withdraw their own pending request. The request of a deleted employee can be rejected but not approved. There is no limit on how far back a correction can go, except for finalized months.

**Consequence.** A corrected day follows the same check-in, check-out and overtime rules as a normal day, but a status chosen in the correction wins over the one that follows from the check-in time. If the overtime minutes change, the overtime needs a new review; if none are left, it is removed. A person has at most one pending request per day, and a direct correction closes it. Every request and every direct correction stays in the `attendance_corrections` table. Once a correction is applied, the row also keeps the values of the day before and after. The rules are in `parseCorrection`, `checkCorrection` and `applyCorrection` in `services/attendanceCorrections.ts`, and the check on who may decide is in `decideCorrection` and the `/attendance/corrections` routes in `routes/attendance.ts`.

### Record 31. Changing approved leave, and working on a leave day

**Status:** In force. Decided by the project owners, with details chosen by the project lead.

**Context.** Approved leave could not be changed, although plans change and people sometimes work on a day of leave.

**Choice.** An employee can withdraw a leave request while it is pending. After approval, only someone who may approve leave can cancel it or cut it short. Unused days go back to the balance. Checking in on a day of approved leave works: that day stops being leave and goes back to the balance, and on unpaid leave the person is paid for the day. Finalized payroll months stay locked. Reason not recorded.

**Chosen by the project lead.** Adding or deleting a holiday inside approved leave changes no balance. The Holidays card says how many approved requests include the date and what to do. In the audit log, people who may not see other people's leave see that leave was changed, by whom and for whom, but not its type, dates or reason.

**Not decided by the owners.** A person who approves leave cannot cancel or shorten their own approved leave. The developers added this, following the rule that nobody approves their own leave.

**Consequence.** Days that have passed stay taken; today counts as unused. Only days that were really charged go back. A leave that is cut short keeps the status approved with an earlier end date. A worked day in the middle splits the leave into two approved requests. When no leave day is left, the request becomes `CANCELLED`. The normal half-day rule applies to a late check-in, so it can cost half a day of pay. The withdraw, cancel and cut-short routes are in `routes/leaves.ts`, where `assertEndable` refuses a person's own leave. The days are freed by `cutLeave` and, for a day that was worked, by `releaseLeaveDay`, both in `services/leaveDays.ts`; check-in in `routes/attendance.ts` calls the second one. `redactLeaveAudit` in `routes/users.ts` hides the details. The open points are in [Known limitations](known-limitations.md#hr-and-payroll).

### Record 32. Publishing needs the same approvals as scheduling

**Status:** In force. Decided by the project owners, with one detail chosen by the project lead.

**Context.** Scheduling a post needed the approval of the manager and the client, but a post could be marked as published without either.

**Choice.** A post can be marked as published only when it is approved or scheduled and both approvals are recorded. Nobody can skip this, whatever their role. Reason not recorded.

**Chosen by the project lead.** Approving, rejecting and the client's decision can carry the version of the post that the person was looking at. If the post has changed since, the server refuses with status 409. A request without a version works as before.

**Consequence.** Changing the creative, the client or an existing caption of an approved post withdraws the approval and sends the post back to review, so it must be approved again before it is published. The creative of a published post cannot be replaced. A manager can record the client's approval in the app. "Approve as Client", approving several posts at once and completing the linked task of a post in review record both approvals in one step, so a recorded client approval does not prove that the client answered through the link. Saving the post form uses the same version check, so nobody saves over a change they have not seen. The publishing rule is `assertPublishable` in `lib/contentStages.ts`, used by the edit and publish routes in `routes/content.ts`. `withdrawApproval` and `assertOpenedVersion` in `lib/contentMoves.ts` do the rest, and `decisionRefusal` in `routes/publicCalendar.ts` checks the version for clients. What is not reviewed again is in [Known limitations](known-limitations.md#some-changes-to-an-approved-post-are-not-reviewed-again).

### Record 33. Who may change pay details

**Status:** In force. Chosen by the project lead; the project owners can change it.

**Context.** Payroll needs a salary, a bank account, an IFSC and a PAN for each employee. A person who can change them can redirect or raise a payment.

**Choice.** Only a Super Admin can change a monthly salary. Payroll managers can enter the bank account, IFSC and PAN. For an account with a manager-level role or admin access, only a Super Admin can, except that payroll managers can enter their own. This is the careful reading of the rules that the Team page already had.

**Consequence.** Every change is written to the audit log in the same transaction. The account number and PAN are shortened there to their last four characters, and people without payroll rights see only which fields changed. Finalized payslips do not change. A payroll manager who may not change holidays sees one line on the payroll page that says how to get access. The rule is `canSetBankOf` and the `pay-details` routes in `routes/payroll.ts`, with `isProtectedAccount` in `lib/userGuards.ts`; the audit part is `writePayAudit` and `redactPayAudit` in `lib/payDetails.ts`.

### Record 34. The client portal link can be turned off

**Status:** In force. The working notes do not say who decided it.

**Context.** Anyone who has the portal link can see the client's posts, projects and invoices. A link could be replaced but not removed.

**Choice.** Someone who manages clients can turn the link off. It stops working at once, and a new link can be created later. Creating, renewing and turning off a link are written to the audit log, without the link itself.

**Consequence.** An old link gets the same answer as an unknown one. The shared content calendar has its own link, which keeps working until it is disabled on the Content page. Converting a lead also creates a portal link, which is recorded too and shown only to people who manage clients. The rule is in `changePortalLink` and `auditPortalLink` in `routes/clients.ts`.

### Record 35. The file of a deleted attachment is removed

**Status:** In force. The rule for content posts was chosen by the project lead. The working notes do not say who decided the rest.

**Context.** Deleting an attachment used to leave its file on the disk. The same file can also be used in other places, such as a content post.

**Choice.** After an attachment is deleted, the server searches every table for the file's name, waits 30 seconds and searches again. It removes the file only if nothing refers to it. Any doubt or error keeps the file, because losing a file that is still shown is worse than keeping one that is not needed.

**Chosen by the project lead.** Adding or deleting a task's attachment changes the linked content post only before approval. An approved or published post keeps its creative, so its file stays as well.

**Consequence.** The delete request does not wait for the removal. Nothing tries again after a restart or a failed search; see [Known limitations](known-limitations.md#some-uploaded-files-stay-on-the-disk-for-good). The removal is `removeUnreferencedUpload` in `lib/storedFileCleanup.ts`, and the rule for posts is `changePostCreative` in `routes/attachments.ts`.

### Record 36. Forms ask before typed work is thrown away

**Status:** In force. The working notes do not say who decided it.

**Context.** In most forms, pressing Escape or clicking beside the form closed it and lost everything typed.

**Choice.** When a form holds unsaved changes, Escape, a click outside and the X ask "Discard changes?" first. In most forms the form's own Cancel button does not ask.

**Alternatives considered.** The code comments name the shared confirmation dialog of [Record 5](#record-5-one-shared-confirmation-dialog). It was not used, because the question has to disappear when the form closes underneath it and to give the focus back to the field.

**Consequence.** A form takes part by passing `unsavedChanges` to `Dialog` or `Sheet`. The rule is in `mustConfirmClose` in `artifacts/agency-os/src/lib/unsaved-changes.ts` and in `GuardedDialogRoot` in `artifacts/agency-os/src/components/ui/guarded-dialog-root.tsx`. Pay details, ideas and work reports ask through the shared dialog instead; in the pay details form the Cancel button asks too. Some forms do not ask yet; see [Known limitations](known-limitations.md#not-every-form-asks-before-it-closes).

### Record 37. Error alerts follow the log, and browser reports never alert

**Status:** In force. The working notes do not say who decided it.

**Context.** When the server failed, nobody was told. When a page crashed, the `ERR-` id on the screen was written only to that browser's console, so nobody could look it up.

**Choice.** Every `error` or `fatal` line in the server log can send an alert, in the app to Super Admins and, if it is set up, to Telegram. A crashed page sends its id and error text to the server, which logs it as a warning. A browser report never sends an alert.

**Alternatives considered.** Sending alerts from the shared error handler was not enough: the schedulers, the start-up checks and some routes only write to the log. A hosted error tracker needs an account and a new dependency.

**Consequence.** Writing a line with `logger.error` can wake somebody up, so use `logger.warn` for something that is not a fault of the server. Reports from browsers work without signing in, because the sign-in page and the client pages can crash too. Anybody can send one, so they are limited and stay warnings. An alert leaves out the error's own message, because Telegram is an outside service. Only `index.ts` switches the alerts on, so tests and the demo data never send one. The rules are in `lib/errorAlerts.ts`, `services/errorAlertChannels.ts` and `routes/clientErrors.ts`. How to set them up, and what they cannot do, is in [Monitoring and alerts](deployment.md#monitoring-and-alerts).

## Decisions of 2026-12-30

### Record 38. Nobody gives out or takes over access they do not have

**Status:** In force. Decided by the project owner.

**Context.** The right to manage people comes with the Team module, and an ordinary employee can have it. That person could create an account with a role that had more permissions than they had, and sign in as it. They could also reset the password of a colleague with more access, for example in finance, and sign in as that person.

**Choice.** Anyone but a Super Admin can give a role only if they hold all its permissions themselves. They can reset a password or change someone else's email address only if that person can do nothing that they cannot do. Permissions, module switches and "view all clients" all count. The three permissions that only a Super Admin hands out (`users.manage`, `payroll.manage`, `settings.update`) stay that way, also for someone who holds them.

**Alternatives considered.** Protecting only named roles, such as finance roles, would miss accounts that get their access from a module, an extra role or a personal permission.

**Consequence.** Someone who has only the Team module can reset people with ordinary access, and needs a Super Admin for a colleague with, for example, the Content or Finance module. A Super Admin is not limited. Deactivating or deleting an account and correcting a name or department work as before. An edit by anyone but a Super Admin that leaves the role alone no longer adds a role back that was taken away. The rule is in `lib/accessLimits.ts`. What an account may do is worked out in one place, `lib/accessProfile.ts`, for the caller and for the other account. The tests are in `tests/security/account-takeover.test.ts`.

## Review findings cited in the code

Many comments and test names carry an id from a code review of the project. Those ids are findings, not owner decisions. This section says what each cited one means. The description comes from the code and its tests.

### Findings with a letter and a number

| Id | What it means in the code |
| --- | --- |
| B-19 | When the AI calendar request fails, the server returns an error and saves nothing. It used to save prewritten posts and report success. |
| B-27, BG-11 | Leave requests are checked for valid dates, overlaps and remaining balance, and are approved in one database transaction. For later changes see [Record 31](#record-31-changing-approved-leave-and-working-on-a-leave-day). |
| B-28 | See [Record 23](#record-23-statutory-payroll-deductions-are-not-calculated-b-28). |
| B-29 | Salary, bank and PAN details are visible only to payroll managers and to the employee concerned. For who may change them, see [Record 33](#record-33-who-may-change-pay-details). |
| B-30 | See [Record 24](#record-24-agency-os-runs-on-one-server-b-30-b-57-d-23). |
| B-33, FB-07 | Lists can be loaded in pages of at most 200 rows. Paging is optional, because some screens filter and count the whole list in the browser. |
| B-57 | See [Record 24](#record-24-agency-os-runs-on-one-server-b-30-b-57-d-23) and [Record 26](#record-26-the-telegram-position-is-saved-b-57). |
| BG-08 | Overtime needs approval. See [Record 7](#record-7-overtime-is-paid-at-15-times-the-hourly-rate-after-approval). |
| <a id="d-07"></a>D-07 | Deleting a task hides the task and its subtasks and keeps the rows, so time entries and reports keep their history. |
| D-09, I-20 | See [Record 27](#record-27-exposed-passwords-are-replaced-not-erased-from-history-d-09-i-20). |
| D-16 | The database checks that money is not negative and that a document's total equals its subtotal minus discounts plus tax. The totals check is skipped, with a warning, on an old database whose rows break it. |
| D-22 | The holiday date became a real date column. Other dates and true/false flags stored as text gained format checks. |
| D-23 | See [Record 24](#record-24-agency-os-runs-on-one-server-b-30-b-57-d-23) and [Record 25](#record-25-files-move-out-of-the-database-d-23). |
| FA-13 | An unknown content status falls back to a default label instead of breaking the screen. |
| FA-30 | Dashboard counts treat "accepted" and "approved" quotations as the same outcome, and "rejected" and "declined" likewise. |
| FA-33 | Invoice, project and task lists can be filtered on the server, so a screen does not load everything to show one client. |
| FG-19 | A client's change request is read from its full text, including text that imitates an attachment line. |
| FG-24 | A file is uploaded and attached in one request, so a failure leaves no unattached file behind. |
| FG-47 | The attendance line in a work report comes from real attendance rows. It used to be a fixed sentence. |
| FG-55 | The public calendar opens on a month that has posts, and posts without a date are listed separately. |
| FG-59 | A task linked to several content posts appears once in the task list. |

### Findings with a section number

These numbers are sections of the same review.

| Number | What it means in the code |
| --- | --- |
| 4.1 | Sign-in checks: exact email match and no built-in passwords (Record 2). |
| 4.2, 4.6 | User management checks: only a Super Admin can create or promote a Super Admin, or remove an administrator or manager account or change its role, email or status. Deleting a user keeps the row. |
| 4.3 | Upload checks (Record 3). |
| 4.15 | The web app refreshes only the data a change affects, and polls at most once a minute while the tab is visible. |
| 5.1 | Each request checks access to the individual record, not only to the type of record. |
| 5.1-2 | Token checks: type, cookie, header and version (Record 1). |
| 5.1-17 | Visibility of salary and bank details; the same finding as B-29. |
| 5.2-1 | Fixed project routes are registered before the route that takes an id. |
| 5.2-2 | Synchronising a user's system role keeps the user's other roles. |
| 5.2-4 | Leave rules; the same finding as B-27 and BG-11. |
| 5.2-5 | A work report can only move between allowed statuses, and nobody approves their own report. |
| 5.2-6 | Work report auto-fill uses the recorded hours and counts of the person the report belongs to. |
| 5.2-7 | A decision in the approval centre is applied to the idea or task it concerns. |
| 5.2-8 | An idea can only move between allowed statuses, and two simultaneous approvals create one post and one task. |
| 5.2-9 | Daily operations reports match shoot crew to users and separate leave from absence. |
| 5.2-10 | Shoot changes are validated, double-booked crew are refused by default, and the crew is notified. |
| 5.2-11 | Automatic content assignment uses roles and departments, not fixed names. |
| 5.2-12 | Business dates are calendar dates in India. |
| 5.2-13 | Approving a batch of AI-proposed actions affects only that batch. |
| 5.2-14 | An invalid time zone or date in a daily report request is a clear error. |
| 5.2-15 | Simultaneous comments on a post are all kept. |
| 5.2-16 | Project and milestone ids, statuses and edit rights are checked. |
| 5.2-18 | The script generator states that its result is a template. |
| 5.2-19 | Audit logs are paged. |
| 5.2-21 | "Done" and "Completed" tasks both count as finished everywhere. |
| 5.2-23 | Attendance permission, absence and month-filter checks. |
| 5.2-25 | Meetings have allowed status moves. The two ways of recording a shoot were deliberately not merged; see [Known limitations](known-limitations.md#shoots-can-be-recorded-in-two-places). |
| 5.2-26 | Notification paging, deletion and validation. |
| 5.2-27 | A performance score with too little evidence is shown as missing, not as an invented number. |
| 5.2-28 | Work report access, paging, notifications and deletion. The reports module lets a user see all reports; changing someone else's needs the permission to approve reports. |
| 5.6-2 | All signed-in pages are declared in one route registry. |
| 5.6-29 | Position data in revision requests and pinned comments. |
| 5.6-30, 5.6-31 | Replacing one image keeps the others, and an upload does not force a status, except that new creative on an approved post sends it back to review (Record 32). |
| 5.6-33 | Only a post in review can be approved in the approval studio. |
| 5.6-37 | Allowed stage moves in the approval studio. |
| 5.7-3 | Keyboard and screen-reader support. |
| 5.7-7 | An administrator can reset a user's password, because there is no email flow. Only a Super Admin can reset an administrator or manager account, or one with more access than the person who resets it (Record 38). |
| 5.8-1 | Pages and the Excel library are loaded only when needed. |
| 5.8-2 | Paging stays optional; the same subject as B-33. |
| 5.8-3 | Lists can return only selected fields, and attendance lists can be bounded. |
| 5.8-4 | Invoice template images are read once. |

### Checks from the money and payroll test round

Comments that say "QA", and `tests/integration/phase4-fix-batch.test.ts`, use these labels. They came from a test round on the money and payroll work.

| Label | What it means in the code |
| --- | --- |
| S1 | Rounding is half away from zero, applied to the decimal text of a number. |
| S-2 | The payslip shows the divisor behind the per-day rate (Record 9). |
| S3 | Who may approve overtime (Record 16). |
| S4 | Old overtime is approved by the migration (Record 17). |
| S5 | Finalizing includes everyone who worked in the month, even if they are inactive now. |
| M1 | An unknown company state gives a warning when choosing between IGST and CGST plus SGST. |
| M2 | A typed document number must fit the format, be unused, and not push the counter ahead. |
| M3 | When the Cancel action is offered for an invoice. |
| M4 | GST periods include documents whose stored date also has a time. |
| M5, M6 | Helpers used by the database upgrade. |
| M7 | An overtime approval and a payroll finalization at the same moment cannot lose data. |
| M8 | A received purchase order cannot be received again. |
| M9 | The payslip shows the exact overtime hourly rate. |
| M10 | A month with nobody to pay cannot be finalized. |

## Index of names and ids cited in the code

| Cited as | Where to read |
| --- | --- |
| "Money" | [Money](#money), Record 6 |
| "Payroll and GST rules" | [Payroll and GST rules](#payroll-and-gst-rules), Records 7 to 11 |
| "Phase 4 contracts" | [Phase 4 contracts](#phase-4-contracts), Records 12 to 17 |
| "Overtime approvers" | [Record 16](#record-16-overtime-approvers) |
| "Phase 5 decisions" | [Phase 5 decisions](#phase-5-decisions), Records 18 to 22 |
| "Phase 6 decision" | [Phase 6 decisions](#phase-6-decisions), Records 23 to 27 |
| "owner decision 2026-12-16" on holidays | [Record 9](#record-9-paid-holidays-stay-in-the-pay-divisor) |
| "owner decision 2026-12-16" on legacy overtime | [Record 17](#record-17-old-overtime-is-treated-as-approved) |
| "user decision 2026-12-17", B-28 | [Record 23](#record-23-statutory-payroll-deductions-are-not-calculated-b-28) |
| "Owner rule of 2026-12-29" on attendance corrections (tests) | [Record 30](#record-30-attendance-corrections-are-requested-and-approved) |
| "Owner rules of 2026-12-29" on leave (tests) | [Record 31](#record-31-changing-approved-leave-and-working-on-a-leave-day) |
| "Record 38" in `accessLimits.ts` (and tests) | [Record 38](#record-38-nobody-gives-out-or-takes-over-access-they-do-not-have) |
| "PUBLISHING RULE" in `contentStages.ts` | [Record 32](#record-32-publishing-needs-the-same-approvals-as-scheduling) |
| `pdf-print.ts`, "using the company state (decisions.md)" | [Record 13](#record-13-one-totals-rule-for-invoices-quotations-and-purchase-orders) |
| B-30, D-23 | [Record 24](#record-24-agency-os-runs-on-one-server-b-30-b-57-d-23); for files, [Record 25](#record-25-files-move-out-of-the-database-d-23) |
| B-57 | [Record 26](#record-26-the-telegram-position-is-saved-b-57) |
| D-09, I-20 | [Record 27](#record-27-exposed-passwords-are-replaced-not-erased-from-history-d-09-i-20) |
| B-19, B-27, B-29, B-33, BG-08, BG-11, D-07, D-16, D-22, FA-13, FA-30, FA-33, FB-07, FG-19, FG-24, FG-47, FG-55, FG-59 | [Findings with a letter and a number](#findings-with-a-letter-and-a-number) |
| 4.1 to 4.15 and 5.1 to 5.8-4 | [Findings with a section number](#findings-with-a-section-number) |
| S1 to S5, S-2, M1 to M10 | [Checks from the money and payroll test round](#checks-from-the-money-and-payroll-test-round) |
